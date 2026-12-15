import type Stripe from "stripe";
import { isCheckoutSessionId } from "./checkoutSessionHandle.ts";

export { isCheckoutSessionId };

type Session = Stripe.Checkout.Session;
export type SweepSession = Pick<Session, "id" | "mode" | "livemode" | "status" | "payment_status" | "metadata">;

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

export function matchesReservedSession(
  session: Session | null | undefined,
  sessionId: string,
  reservationId: string,
): session is Session {
  return matchesPaymentSession(session, sessionId)
    && typeof reservationId === "string" && reservationId.length > 0
    && session.metadata?.checkoutReservationId === reservationId;
}

// Compare the same fields at creation, after expiry and during repair.
const identityFields = [
  "sellerId", "buyerId", "sellerStripeAccountId", "checkoutReservationId", "checkoutPayloadHash",
  "checkoutLockKey", "listingId", "reservedStock", "cartId", "checkoutGroupId",
] as const;

function sameCheckoutMetadata(expected: Session["metadata"], actual: Session["metadata"]) {
  return !!expected && !!actual && identityFields.every(key => expected[key] === actual[key]);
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

// A resolved provider call alone is insufficient evidence to return stock.
// Let each caller's normal expiry failure path retain the reservation.
export function requireUnpaidExpiry(
  expectedId: string,
  reply: ({ status?: string | null; payment_status?: string | null } & { id: string }) | null | undefined,
) {
  if (!isCheckoutSessionId(expectedId) || reply?.id !== expectedId ||
      checkoutStockReservationRepairAction(reply) !== "restore") {
    throw new Error("Checkout session expiry is unresolved");
  }
}
