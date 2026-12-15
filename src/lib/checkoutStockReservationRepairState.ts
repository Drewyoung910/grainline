import type Stripe from "stripe";
import type { CheckoutReservationTransition } from "./checkoutStockReservationAuthority.ts";

type Session = Stripe.Checkout.Session;
export type SweepSession = Pick<Session, "id" | "mode" | "livemode" | "status" | "payment_status" | "metadata">;

// Allow a minute of clock skew above the provider's 30-minute minimum.
// A single cart must prepare every maker's form within one such window.
export const CHECKOUT_FORM_LIFETIME_SECONDS = 31 * 60;

// Receipts require full metadata. Recovery also handles older sessions,
// where a reservation or timestamp may be absent. Reject contradictions
// across the entire group, including pairs on either side of the primary.
export function checkoutGroupConflicts(
  entries: readonly { sellerId?: string; reservationId?: string; created?: number }[],
  declaredShops: number | undefined,
) {
  if (declaredShops !== undefined && entries.length > declaredShops) return true;
  const sellers = new Set<string>();
  const reservations = new Set<string>();
  let first = Infinity;
  let last = -Infinity;
  for (const { sellerId, reservationId, created } of entries) {
    if (typeof sellerId !== "string" || !sellerId || sellerId.trim() !== sellerId ||
        sellerId.length > 191 || sellers.has(sellerId)) return true;
    sellers.add(sellerId);
    if (reservationId !== undefined) {
      if (!reservationId || reservationId.trim() !== reservationId ||
          reservationId.length > 191 || reservations.has(reservationId)) return true;
      reservations.add(reservationId);
    }
    if (created !== undefined) {
      if (!Number.isSafeInteger(created) || created <= 0) return true;
      first = Math.min(first, created);
      last = Math.max(last, created);
    }
  }
  return last - first > CHECKOUT_FORM_LIFETIME_SECONDS;
}

// Session handles can appear in receipt links. A client secret has the
// same prefix and often the same alphabet, but must never travel as an ID.
export function isCheckoutSessionId(value: unknown): value is string {
  return typeof value === "string" && /^cs_[A-Za-z0-9_]{1,252}$/.test(value) && !value.includes("_secret_");
}

// Both creation endpoints return an explicit handle. A missing handle or
// ambiguous reuse flag cannot authorize a payment or automatic cancellation.
export function isCheckoutFormReply(value: unknown): value is {
  sessionId: string; clientSecret: string; reused?: boolean;
} {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return data.code === undefined && data.error === undefined &&
    data.completedSessionId == null && data.processingSessionId == null && data.cancellationSessionId == null &&
    (data.reused === undefined || typeof data.reused === "boolean") &&
    isCheckoutSessionId(data.sessionId) && clientSecretMatchesSession(data.sessionId, data.clientSecret);
}

// Redis is read as JSON. A truthy value alone cannot identify the
// payment panel to reopen, including when another tab won acquisition.
export function isReadyCheckoutLock(lock: {
  state?: unknown; sessionId?: unknown; clientSecret?: unknown; payloadHash?: unknown; reservationId?: unknown;
  formHash?: unknown;
} | null): lock is {
  state: "ready"; sessionId: string; clientSecret: string; payloadHash: string; reservationId?: string;
  formHash?: unknown;
} {
  return lock?.state === "ready" &&
    (lock.reservationId === undefined || (typeof lock.reservationId === "string" && !!lock.reservationId.trim())) &&
    typeof lock.payloadHash === "string" && /^[A-Za-z0-9_-]{32}$/.test(lock.payloadHash) &&
    isCheckoutSessionId(lock.sessionId) &&
    clientSecretMatchesSession(lock.sessionId, lock.clientSecret);
}

// Check identity on both reads and expiry replies. Each consumer
// separately verifies which payment states allow its next action.
export function matchesPaymentSession<T extends { id?: unknown; mode?: unknown; livemode?: unknown }>(
  session: T | null | undefined,
  sessionId: string,
): session is T {
  return !!session && isCheckoutSessionId(sessionId)
    && session.id === sessionId && session.mode === "payment"
    && typeof session.livemode === "boolean"
    && (!sessionId.startsWith("cs_live_") || session.livemode)
    && (!sessionId.startsWith("cs_test_") || !session.livemode);
}

// Newly published locks bind the database reservation. Earlier deployments
// wrote only the session ID, buyer-bound payload hash and secret.
export function matchesLockedReservation(
  lock: { reservationId?: string },
  metadata: Record<string, string> | null | undefined,
) {
  return lock.reservationId === undefined || metadata?.checkoutReservationId === lock.reservationId;
}

// A live read can become stale during later order-history and seller checks.
// Compare provider seconds with the server clock just before sending a form.
export function checkoutFormCurrent(expiresAt: unknown, now = Date.now()) {
  return typeof expiresAt === "number" && Number.isSafeInteger(expiresAt) && expiresAt > now / 1000;
}

export function matchesReservedSession(
  session: Session | null | undefined,
  sessionId: string,
  reservationId: string,
): session is Session {
  return matchesPaymentSession(session, sessionId)
    && typeof reservationId === "string" && reservationId.length > 0
    && session.metadata?.checkoutReservationId === reservationId;
}

export function clientSecretMatchesSession(
  sessionId: string,
  clientSecret: unknown,
): clientSecret is string {
  if (typeof clientSecret !== "string" || clientSecret.length > 1024)
    return false;
  const prefix = `${sessionId}_secret_`;
  if (!clientSecret.startsWith(prefix)) return false;
  const suffix = clientSecret.slice(prefix.length);
  return (
    suffix.length > 0 && /^(?:[A-Za-z0-9_]|%[0-9A-Fa-f]{2})+$/.test(suffix)
  );
}

// Compare the same fields at creation, after expiry and during repair.
const identityFields = [
  "sellerId", "buyerId", "sellerStripeAccountId", "checkoutReservationId", "checkoutPayloadHash",
  "checkoutLockKey", "listingId", "reservedStock", "cartId", "checkoutGroupId",
] as const;

function sameCheckoutMetadata(expected: Session["metadata"], actual: Session["metadata"]) {
  return !!expected && !!actual && identityFields.every(key => expected[key] === actual[key]);
}

export type CreatedCheckout = {
  sessionId: string;
  livemode: boolean;
  metadata: Record<string, string>;
};

// Use the server's outbound metadata on both creation and cleanup. The
// older sessions inspected by repair jobs may predate some of these keys.
export function matchesCheckoutAttempt(
  session: Session | null | undefined,
  expected: Pick<CreatedCheckout, "sessionId" | "metadata">,
): session is Session {
  const { sessionId, metadata } = expected;
  return typeof sessionId === "string" && sessionId.length <= 255
    && /^cs_(test_|live_)?[A-Za-z0-9]+$/.test(sessionId)
    && !!metadata.sellerId && !!metadata.sellerStripeAccountId && !!metadata.buyerId
    && !!metadata.checkoutPayloadHash && !!metadata.checkoutLockKey
    && matchesReservedSession(session, sessionId, metadata.checkoutReservationId)
    && sameCheckoutMetadata(metadata, session.metadata);
}

export function checkoutStockReservationRepairAction(session: {
  status?: string | null;
  payment_status?: string | null;
}) {
  if (session.payment_status === "paid") return "paid";
  if (session.payment_status !== "unpaid") return "skip_unrecognized";
  if (session.status === "complete") return "completed_unpaid";
  if (session.status === "expired") return "restore";
  if (session.status === "open") return "expire_and_restore";
  return "skip_unrecognized";
}

// Recompute immediately before each provider operation. Never pass zero,
// which would select the SDK's default (longer than the route lifetime).
export function checkoutRecoveryOptions(deadline: number) {
  const timeout = Math.min(5_000, deadline - Date.now());
  return timeout >= 250 ? { timeout, maxNetworkRetries: 0 } : null;
}

// Keep older sessions with absent optional fields, but never accept a
// different binding on the second response, including a removed field.
export function sameCheckoutIdentity(listed: SweepSession, current: SweepSession) {
  return matchesPaymentSession(current, listed.id) && current.livemode === listed.livemode &&
    sameCheckoutMetadata(listed.metadata, current.metadata);
}

export function assertSweepSession(
  listed: SweepSession,
  current: SweepSession,
  expectedStatus: "open" | "expired",
) {
  if (!sameCheckoutIdentity(listed, current)) {
    throw new Error("Checkout session identity changed");
  }
  if (current.status !== expectedStatus || current.payment_status !== "unpaid") {
    throw new Error("Checkout session state is unresolved");
  }
}

export function assertSweepResolution(result: CheckoutReservationTransition["result"]) {
  if (result !== "restored" && result !== "terminal" && result !== "completed") {
    throw new Error("Checkout reservation is unresolved");
  }
}

export type RollbackOutcome = "restored" | "paid" | "processing" | "unknown";

// Both checkout surfaces use the same endpoint. An omitted or ambiguous
// result stays unknown, even when another shop has a definitive outcome.
export function checkoutRollbackOutcomes(ids: readonly string[], reply: unknown) {
  const outcomes = new Map<string, RollbackOutcome>(ids.map(id => [id, "unknown"]));
  const data = reply as { ok?: unknown; results?: unknown } | null;
  if (typeof data?.ok !== "boolean" || !Array.isArray(data.results)) return outcomes;
  const rows = data.results;
  if (rows.some(row => !outcomes.has(row?.sessionId)) ||
      data.ok !== rows.every(row => row.status === "restored")) return outcomes;

  const seen = new Set<string>();
  for (const { sessionId, status, reason } of rows) {
    if (seen.has(sessionId)) {
      outcomes.set(sessionId, "unknown");
      continue;
    }
    seen.add(sessionId);
    if (status === "restored" && reason == null) outcomes.set(sessionId, "restored");
    if (status === "failed" && reason === "already_paid") outcomes.set(sessionId, "paid");
    if (status === "failed" && reason === "already_completed") outcomes.set(sessionId, "processing");
  }
  return outcomes;
}
