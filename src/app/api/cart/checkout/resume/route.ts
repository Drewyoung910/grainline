import { matchesCheckoutForm } from "@/lib/checkoutForm";
import { validCheckoutDestination } from "@/lib/checkoutAddress";
import { isPickupRateObjectId } from "@/lib/shippingQuoteState";
import { checkoutAccountConflict } from "@/lib/checkoutRequest";
import { auth } from "@clerk/nextjs/server";
import { ensureUserByClerkId, isAccountAccessError } from "@/lib/ensureUser";
import {
  cartCheckoutLockKey,
  getCheckoutLock,
} from "@/lib/checkoutSessionLock";
import {
  checkoutFormCurrent,
  checkoutGroupConflicts,
  isReadyCheckoutLock,
  matchesLockedReservation,
  matchesPaymentSession,
} from "@/lib/checkoutStockReservationRepairState";
import { cartGroupMember, createCartHandoffIndex } from "@/lib/cartHandoff";
import { mapWithConcurrency } from "@/lib/concurrency";
import { stripe } from "@/lib/stripe";
import {
  cartReadRatelimit,
  checkoutRatelimit,
  rateLimitResponse,
  safeRateLimit,
} from "@/lib/ratelimit";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { logServerError } from "@/lib/serverErrorLogger";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { checkoutDestinationsMatch, type CheckoutDestination } from "@/lib/sellerCheckoutPrivateAccess";
import { ownerCartForCheckoutResume } from "@/lib/cartOwnerAccess";
import { resumeCheckoutStockReservations } from "@/lib/checkoutStockReservationAuthority";
import { getBlockedUserIdsFor } from "@/lib/blocks";

export const runtime = "nodejs";
export const maxDuration = 30;

// Bound external reads per request and leave time to send a retry response.
// The optional cart banner gets one provider timeout across the whole cart.
const READ_CONCURRENCY = 4;
// grainline_checkout_reservation_resume returns at most 20 completed rows,
// without a has-more flag. A full page is not proof of a complete receipt.
const RESUME_HISTORY_LIMIT = 20;
const LOOKUP_MS = 5_000;
const RECOVERY_MS = 24_000;

const observePayment = createCartHandoffIndex();

type ResumedShippingAddress = {
  name: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  postalCode: string;
  phone: string | null;
};

function shippingAddressFromMetadata(
  metadata: Record<string, string>,
): ResumedShippingAddress | null {
  if (metadata.quotedToCountry !== undefined && metadata.quotedToCountry !== "US") return null;
  const address = {
    name: metadata.quotedToName,
    line1: metadata.quotedToLine1,
    line2: metadata.quotedToLine2 === "" ? null : metadata.quotedToLine2 ?? null,
    city: metadata.quotedToCity,
    state: metadata.quotedToState,
    postalCode: metadata.quotedToPostalCode,
    phone: metadata.quotedToPhone === "" ? null : metadata.quotedToPhone ?? null,
  };
  return validCheckoutDestination(address) ? address : null;
}

function unverifiedCheckout() {
  return privateJson(
    { error: "We couldn't verify your existing checkout. Please try again shortly." },
    { status: HTTP_STATUS.SERVICE_UNAVAILABLE },
  );
}

export async function GET(req: Request) {
  const started = Date.now();
  try {
    const { userId } = await auth();
    if (!userId)
      return privateJson(
        { error: "Sign in required" },
        { status: HTTP_STATUS.UNAUTHORIZED },
      );
    const accountConflict = checkoutAccountConflict(req, userId);
    if (accountConflict) return accountConflict;

    // The cart asks this on every load, so it must not spend checkout attempts
    // or look up finished sessions at Stripe.
    const openOnly = new URL(req.url).searchParams.get("open") === "1";
    const { success, reset } = await safeRateLimit(
      openOnly ? cartReadRatelimit : checkoutRatelimit,
      // Share the recovery budget with Buy Now, separate from creating payments.
      openOnly ? userId : `resume:${userId}`,
    );
    if (!success)
      return privateResponse(
        rateLimitResponse(reset, "Too many payment status checks."),
      );

    const me = await ensureUserByClerkId(userId);
    const cart = await ownerCartForCheckoutResume(me.id);

    const cartId = cart?.id ?? null;
    // Both sources of session IDs are server-owned. The client cannot
    // select an ID, mark anything paid or skip lock and database reads.
    const handoff = !!cartId && !openOnly && req.headers.get("X-Checkout-Handoff") === "1";
    const paymentChecks: ((time: number) => boolean)[] = [];
    const sellers = new Map<string, { name: string; userId: string; listingIds: string[] }>();
    for (const item of cart?.items ?? []) {
      const shop = sellers.get(item.listing.sellerId);
      if (shop) {
        shop.listingIds.push(item.listing.id);
      } else {
        sellers.set(item.listing.sellerId, {
          name: item.listing.seller.displayName,
          userId: item.listing.seller.userId,
          listingIds: [item.listing.id],
        });
      }
    }
    const blockedUserIds = await getBlockedUserIdsFor(me.id);

    const destinations: CheckoutDestination[] = [];
    const clientSecrets: {
      sellerId: string;
      sellerName: string;
      secret: string;
      pickup?: true;
      unitCount?: number;
      sessionId: string;
    }[] = [];
    // A finished payment can outlive its cart line. Use its group only
    // when there is no payment left to resume or wait for.
    const paid = new Map<string, { groupId: string; sellerId: string }>();
    const completedSellerIds: string[] = [];
    const completedSessionIds: string[] = [];
    const processingSessions: { sellerId: string; sessionId: string }[] = [];
    let shippingAddress: ResumedShippingAddress | null = null;
    let earliestExpiry = Infinity;
    let termsChanged = false;
    let multipleCheckouts = false;
    // Select the active group only after discovering all locks. Never
    // mix evidence from an earlier purchase into a new checkout.
    const members: ReturnType<typeof cartGroupMember>[] = [];
    let activeCheckoutGroupId: string | null = null;

    const deadline = started + (openOnly ? LOOKUP_MS : RECOVERY_MS);
    const remaining = () => req.signal.aborted ? 0 : Math.max(0, deadline - Date.now());
    // A failed live lookup already blocks full recovery. The optional
    // banner and past orders can still use independently verified results,
    // but stop starting work after a wave of failures. Log once per request.
    const liveFailureLimit = openOnly ? READ_CONCURRENCY : 1;
    let failures = 0;
    function failedRead(error: unknown, source: string) {
      failures += 1;
      if (failures === 1) logServerError(error, { source, level: "warning" });
    }

    // Fetch independently, then evaluate in cart order. Response timing must
    // never choose the payment group, address or first maker to display.
    const unheld = new Set<string>();
    // Distinguish a missed optional lookup from a payment we know exists
    // but cannot classify. The latter must never look like an empty cart.
    let observedHold = false;
    const lookups = await mapWithConcurrency([...sellers], READ_CONCURRENCY, async ([sellerId, seller]) => {
      if (!cartId || !remaining() || failures >= liveFailureLimit) return "unknown";
      const checkoutLockKey = cartCheckoutLockKey(cartId, sellerId);
      try {
        const lock = await getCheckoutLock(checkoutLockKey);
        if (lock === null) {
          unheld.add(sellerId);
          return null;
        }
        observedHold = true;
        const timeout = Math.min(LOOKUP_MS, remaining());
        if (!isReadyCheckoutLock(lock) || !timeout || failures >= liveFailureLimit) return "unknown";
        // Older locks without a reservation binding always go to Stripe.
        const observed = observePayment(me.id, cartId, lock.sessionId, Date.now(),
          handoff && lock.reservationId ? {
            lock: [sellerId, checkoutLockKey, lock.payloadHash, lock.reservationId, lock.clientSecret],
          } : undefined);
        if (observed) paymentChecks.push(observed.current);
        if (observed?.prior) return { prior: observed.prior, sessionId: lock.sessionId };
        const session = await stripe.checkout.sessions.retrieve(
          lock.sessionId,
          {},
          { timeout, maxNetworkRetries: 0 },
        );
        return { sellerId, seller, lock, checkoutLockKey, session, observed };
      } catch (error) {
        failedRead(error, openOnly ? "cart_checkout_resume_open_retrieve" : "cart_checkout_resume");
        return "unknown";
      }
    });
    let incomplete = false;
    for (const lookup of lookups) {
      if (lookup.status === "rejected") throw lookup.reason;
      if (lookup.value === "unknown") {
        if (!openOnly) return unverifiedCheckout();
        incomplete = true;
        continue;
      }
      if (!lookup.value) continue;
      if (lookup.value.prior) {
        const { prior, sessionId } = lookup.value;
        paid.set(sessionId, { groupId: prior.groupId, sellerId: prior.sellerId });
        members.push(prior);
        continue;
      }
      const { sellerId, seller, lock, checkoutLockKey, session, observed } = lookup.value;
      const metadata = session?.metadata ?? {};
      if (
        !matchesPaymentSession(session, lock.sessionId) ||
        !matchesLockedReservation(lock, metadata) ||
        session.ui_mode !== "embedded" ||
        metadata.buyerId !== me.id ||
        metadata.cartId !== cartId ||
        metadata.listingId !== undefined ||
        metadata.sellerId !== sellerId ||
        metadata.checkoutLockKey !== checkoutLockKey ||
        metadata.checkoutPayloadHash !== lock.payloadHash ||
        typeof metadata.checkoutGroupId !== "string" ||
        !metadata.checkoutGroupId.trim() ||
        metadata.checkoutGroupId.length > 100
      ) {
        if (!openOnly) return unverifiedCheckout();
        incomplete = true;
        continue;
      }

      // An expired or blocked open checkout must not select the group
      // or supply a delivery address for another seller's payment.
      if (session.status === "expired" && session.payment_status === "unpaid")
        continue;
      if (session.status === "complete") {
        if (session.payment_status !== "paid" && session.payment_status !== "unpaid") {
          if (!openOnly) return unverifiedCheckout();
          incomplete = true;
          continue;
        }
      } else if (
        session.status !== "open" || session.payment_status !== "unpaid" ||
        session.client_secret !== lock.clientSecret || !checkoutFormCurrent(session.expires_at, Date.now())
      ) {
        if (!openOnly) return unverifiedCheckout();
        incomplete = true;
        continue;
      }
      if (session.payment_status === "paid") {
        if (!openOnly) {
          const member = cartGroupMember(metadata, session);
          members.push(member);
          observed?.paid(member);
        }
        paid.set(session.id, { groupId: metadata.checkoutGroupId, sellerId });
        continue;
      }
      if (session.status === "open" && blockedUserIds.has(seller.userId)) continue;
      if (!openOnly) members.push(cartGroupMember(metadata, session));
      activeCheckoutGroupId ??= metadata.checkoutGroupId;
      if (activeCheckoutGroupId !== metadata.checkoutGroupId) multipleCheckouts = true;
      if (session.status === "complete") {
        processingSessions.push({ sellerId, sessionId: session.id });
        continue;
      }
      let unitCount: number | undefined;
      if (!openOnly) {
        // One summary covers every open payment. Once any shop disagrees
        // or lacks an address, keep this group cancellation-only.
        if (!matchesCheckoutForm(lock, session)) termsChanged = true;
        else if (lock.formHash !== undefined && metadata.cartUnitCount !== undefined) {
          const count = Number(metadata.cartUnitCount);
          if (Number.isSafeInteger(count) && count > 0 && String(count) === metadata.cartUnitCount) unitCount = count;
          else termsChanged = true;
        }
        earliestExpiry = Math.min(earliestExpiry, session.expires_at);
        destinations.push({ sellerId, sellerStripeAccountId: metadata.sellerStripeAccountId, listingIds: seller.listingIds });
        const address = shippingAddressFromMetadata(metadata);
        if (!clientSecrets.length) shippingAddress = address;
        else if (shippingAddress) {
          const fields = Object.keys(shippingAddress) as (keyof ResumedShippingAddress)[];
          if (fields.some(key => shippingAddress?.[key] !== address?.[key])) shippingAddress = null;
        }
      }
      clientSecrets.push({
        sellerId,
        sellerName: seller.name,
        secret: lock.clientSecret,
        ...(unitCount !== undefined ? { unitCount } : {}),
        ...(isPickupRateObjectId(metadata.selectedRateObjectId) ? { pickup: true as const } : {}),
        sessionId: session.id,
      });
    }

    // A partial list cannot authorize cleanup. A complete list spanning
    // different attempts cannot authorize a combined payment or receipt.
    if (incomplete && observedHold) {
      return privateJson({
        verificationRequired: true, clientSecrets: [], completedSessionIds: [],
        processingSessions: [], shippingAddress: null,
        ...(paid.size ? { paymentSeen: true } : {}),
      });
    }
    // A buyer rechecking separate holds needs to identify which pending
    // sessions settled. Never pick a payment form or join receipts here.
    // Only report live, buyer-bound locks. The hint selects no session.
    const groups = new Set([...paid.values()].map(entry => entry.groupId));
    if (activeCheckoutGroupId) groups.add(activeCheckoutGroupId);
    if (!openOnly && paid.size && (multipleCheckouts || groups.size > 1) &&
        req.headers.get("X-Checkout-Separate") === "1") {
      const now = Date.now();
      if (!remaining() || paymentChecks.some(current => !current(now))) return unverifiedCheckout();
      return privateJson({
        verificationRequired: true, clientSecrets: [], completedSessionIds: [],
        processingSessions: [], shippingAddress: null,
        separateStatus: [
          ...clientSecrets.map(({ sellerId, sessionId }) => ({ sellerId, sessionId, status: "open" })),
          ...processingSessions.map(entry => ({ ...entry, status: "processing" })),
          ...[...paid].map(([sessionId, { sellerId }]) => ({ sellerId, sessionId, status: "paid" })),
        ],
      });
    }
    if (multipleCheckouts) {
      return privateJson({
        // Older clients must ask for verification rather than assume no holds.
        verificationRequired: true, clientSecrets: [], completedSessionIds: [],
        processingSessions: [], shippingAddress: null,
        ...(paid.size ? { paymentSeen: true } : {}),
        separateCheckouts: [
          ...clientSecrets.map(({ sellerId, sessionId }) => ({ sellerId, sessionId, processing: false })),
          ...processingSessions.map(entry => ({ ...entry, processing: true })),
        ],
      });
    }
    if (openOnly) {
      // Keep the existing keys for cached clients. The cart banner needs
      // only seller/session handles, never credentials or the buyer's address.
      return privateJson({
        // A paid lock can outlive the provider redirect while the order is
        // recorded. Don't hide a different shop's resumable checkout.
        ...(paid.size && !clientSecrets.length && !processingSessions.length
          ? { verificationRequired: true, paidCheckout: true }
          : paid.size ? { paymentSeen: true } : {}),
        clientSecrets: clientSecrets.map(({ sellerId, sessionId }) => ({ sellerId, sessionId })),
        completedSessionIds: [],
        processingSessions,
        shippingAddress: null,
      });
    }

    // A full reload has no client-side record of which attempt was last.
    // Cart ordering cannot choose a receipt across independent purchases.
    if (!activeCheckoutGroupId && groups.size > 1) {
      return privateJson({ code: "SEPARATE_PAID_CHECKOUTS" }, { status: HTTP_STATUS.CONFLICT });
    }
    for (const [sessionId, { groupId, sellerId }] of paid) {
      activeCheckoutGroupId ??= groupId;
      if (groupId !== activeCheckoutGroupId) continue;
      completedSessionIds.push(sessionId);
      completedSellerIds.push(sellerId);
    }
    if (!remaining()) return unverifiedCheckout();
    const recentCompletedReservationRows =
      await resumeCheckoutStockReservations({
        buyerId: me.id,
        checkoutGroupId: activeCheckoutGroupId,
      });
    const completedCheckoutGroupId =
      activeCheckoutGroupId ??
      recentCompletedReservationRows[0]?.checkoutGroupId ??
      null;
    const recentCompletedReservations = completedCheckoutGroupId
      ? recentCompletedReservationRows
      : [];

    // A webhook may commit between the provider read and the reservation
    // query. Never return a payable form for a now-completed reservation.
    if (recentCompletedReservations.some(row =>
      row.checkoutGroupId === completedCheckoutGroupId &&
      clientSecrets.some(entry => entry.sessionId === row.stripeSessionId)
    )) return unverifiedCheckout();

    // If the only evidence of payment is temporarily unreadable, do not
    // send the buyer back to start over. Keep other verified sellers usable.
    let unresolvedOrder = false;
    const seen = new Set([...completedSessionIds, ...processingSessions.map(item => item.sessionId)]);
    const history = recentCompletedReservations.filter(reservation => {
      const id = reservation.stripeSessionId;
      if (!id || reservation.checkoutGroupId !== completedCheckoutGroupId || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    const orders = await mapWithConcurrency(history, READ_CONCURRENCY, async reservation => {
      const timeout = Math.min(LOOKUP_MS, remaining());
      if (!timeout || failures >= READ_CONCURRENCY) return null;
      try {
        // A webhook may have retired the lock. Require the buyer's
        // completed row in the same active group, never a fallback receipt.
        const observed = observePayment(me.id, cartId, reservation.stripeSessionId, Date.now(),
          handoff && activeCheckoutGroupId ? { groupId: activeCheckoutGroupId } : undefined);
        if (observed) paymentChecks.push(observed.current);
        if (observed?.prior) return { reservation, prior: observed.prior };
        const session = await stripe.checkout.sessions.retrieve(
          reservation.stripeSessionId,
          {},
          { timeout, maxNetworkRetries: 0 },
        );
        return { reservation, session, observed };
      } catch (error) {
        failedRead(error, "cart_checkout_resume_completed_session_retrieve");
        return null;
      }
    });
    for (const order of orders) {
      if (order.status === "rejected") throw order.reason;
      if (!order.value) {
        unresolvedOrder = true;
        continue;
      }
      if (order.value.prior) {
        const { prior, reservation } = order.value;
        members.push(prior);
        completedSessionIds.push(reservation.stripeSessionId);
        completedSellerIds.push(prior.sellerId);
        continue;
      }
      const { reservation, session } = order.value;
      if (
        !matchesPaymentSession(session, reservation.stripeSessionId) ||
        session.status !== "complete" ||
        session.ui_mode !== "embedded"
      ) {
        unresolvedOrder = true;
        continue;
      }
      const metadata = session.metadata ?? {};
      if (
        metadata.buyerId !== me.id ||
        !metadata.cartId || metadata.listingId !== undefined ||
        metadata.checkoutGroupId !== completedCheckoutGroupId
      ) {
        unresolvedOrder = true;
        continue;
      }
      if (cartId && metadata.cartId !== cartId) continue;
      const member = cartGroupMember(metadata, session);
      if (session.payment_status === "paid") {
        members.push(member);
        order.value.observed?.paid(member);
        completedSessionIds.push(session.id);
        if (typeof metadata.sellerId === "string" && metadata.sellerId.trim()) completedSellerIds.push(metadata.sellerId);
      } else if (
        session.payment_status === "unpaid" &&
        typeof metadata.sellerId === "string" &&
        metadata.sellerId
      ) {
        members.push(member);
        processingSessions.push({
          sellerId: metadata.sellerId,
          sessionId: session.id,
        });
      } else {
        unresolvedOrder = true;
      }
    }

    if (
      unresolvedOrder &&
      !clientSecrets.length &&
      !completedSessionIds.length &&
      !processingSessions.length
    ) return unverifiedCheckout();

    const group = members.filter(entry => entry.groupId === completedCheckoutGroupId);
    const originalShops = group.find(entry => entry.count !== undefined)?.count;
    // Expired forms can leave fewer sessions. Never let a contradiction
    // authorize another payment, even when a paid lock moved to history.
    const conflict = group.some(entry => entry.invalid ||
      entry.modern !== group[0].modern || entry.livemode !== group[0].livemode ||
      (entry.count !== undefined && entry.count !== originalShops)) ||
      checkoutGroupConflicts(group, originalShops);
    const partial = conflict || (originalShops ?? 0) > group.length || unresolvedOrder ||
      recentCompletedReservations.length >= RESUME_HISTORY_LIMIT;
    const participants = new Set(group.map(entry => entry.sellerId));
    const skippedGiftSellerIds = completedCheckoutGroupId && !partial && !processingSessions.length &&
      originalShops === group.length && group.every(entry => entry.otherMakersInCart && entry.count !== undefined)
      ? [...sellers.keys()].filter(id => unheld.has(id) && !participants.has(id))
      : [];
    // No form can open during processing or without one verified address.
    // Preserve every handle for recovery, never send unused credentials.
    let holdOnly = clientSecrets.length > 0 &&
      (conflict || termsChanged || !shippingAddress || processingSessions.length > 0);
    if (clientSecrets.length && !holdOnly) {
      // Optional receipt history can spend the provider budget. Keep the
      // final database check inside the route's remaining response window.
      const tooLate = () => req.signal.aborted || Date.now() >= started + maxDuration * 1000 - 1000 ||
        !checkoutFormCurrent(earliestExpiry, Date.now());
      if (tooLate()) return unverifiedCheckout();
      holdOnly = !(await checkoutDestinationsMatch(me.id, destinations));
      if (tooLate()) return unverifiedCheckout();
    }
    // A second tab can recheck a shop during the history or payout
    // reads. Do not publish an answer superseded on this worker.
    const finished = Date.now();
    if (paymentChecks.some(current => !current(finished))) return unverifiedCheckout();
    // Compare only after selecting and verifying the buyer's group.
    // A lost create reply has no session ID. The hint cannot select
    // another attempt or change which sessions we read.
    const expectedGroup = req.headers.get("X-Checkout-Group");
    return privateJson({
      ...(expectedGroup ? { checkoutGroupMatches: expectedGroup === completedCheckoutGroupId } : {}),
      ...(holdOnly ? { holdOnly: true } : {}),
      clientSecrets: holdOnly ? clientSecrets.map(({ sellerId, sessionId }) => ({ sellerId, sessionId })) : clientSecrets,
      completedSessionIds,
      // A paid cart lock outside this group can warrant an orders link,
      // but never add that session to this payment sequence or receipt.
      ...([...paid.values()].some(entry => entry.groupId !== completedCheckoutGroupId)
        ? { paymentSeen: true } : {}),
      ...(skippedGiftSellerIds.length ? { skippedGiftSellerIds } : {}),
      ...(completedSellerIds.length && (clientSecrets.length || processingSessions.length || skippedGiftSellerIds.length)
        ? { completedSellerIds } : {}),
      processingSessions,
      shippingAddress: holdOnly ? null : shippingAddress,
      ...(partial ? { receiptMayBePartial: true } : {}),
    });
  } catch (err) {
    if (isAccountAccessError(err)) {
      return privateJson(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    logServerError(err, {
      source: "cart_checkout_resume",
      tags: { route: "/api/cart/checkout/resume" },
    });
    return privateJson(
      { error: "Server error" },
      { status: HTTP_STATUS.INTERNAL_SERVER_ERROR },
    );
  }
}
