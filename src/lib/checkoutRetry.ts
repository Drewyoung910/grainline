import type { CheckoutLock } from "@/lib/checkoutLockState";
import {
  checkoutFormCurrent, checkoutRecoveryOptions, isReadyCheckoutLock, matchesLockedReservation, matchesPaymentSession,
} from "@/lib/checkoutStockReservationRepairState";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { privateJson } from "@/lib/privateResponse";
import { stripe } from "@/lib/stripe";

const conflict = { status: HTTP_STATUS.CONFLICT };
export function heldCheckoutResponse() {
  return privateJson({
    code: "CHECKOUT_HELD",
    error: "Check your earlier checkout before trying to pay again.",
  }, conflict);
}

// A ready lock can outlive payment, expiry or a lost webhook. Only an
// identical retry needs a provider read. Never cancel or replace the winner.
export async function retryCheckout(lock: CheckoutLock | null, expected: {
  buyerId: string;
  sellerId: string;
  sellerStripeAccountId: string;
  lockKey: string;
  payloadHash: string;
  deadline: number;
  signal: AbortSignal;
  destinationCurrent: () => Promise<boolean>;
} & ({ listingId: string } | { cartId: string; checkoutGroupId: string })) {
  if (!isReadyCheckoutLock(lock) || lock.payloadHash !== expected.payloadHash) return heldCheckoutResponse();

  const read = checkoutRecoveryOptions(expected.deadline);
  if (!read || expected.signal.aborted) return heldCheckoutResponse();
  let session;
  try {
    session = await stripe.checkout.sessions.retrieve(lock.sessionId, {}, read);
  } catch {
    return heldCheckoutResponse();
  }
  const metadata = session?.metadata;
  const cart = "cartId" in expected;
  if (!matchesPaymentSession(session, lock.sessionId) || session.ui_mode !== "embedded" ||
      !metadata || metadata.buyerId !== expected.buyerId || metadata.sellerId !== expected.sellerId ||
      metadata.sellerStripeAccountId !== expected.sellerStripeAccountId ||
      metadata.checkoutLockKey !== expected.lockKey || metadata.checkoutPayloadHash !== expected.payloadHash ||
      typeof metadata.checkoutReservationId !== "string" || !metadata.checkoutReservationId.trim() ||
      !matchesLockedReservation(lock, metadata) ||
      (cart ? metadata.cartId !== expected.cartId || metadata.checkoutGroupId !== expected.checkoutGroupId ||
          metadata.listingId !== undefined
        : metadata.listingId !== expected.listingId || metadata.cartId !== undefined ||
          metadata.checkoutGroupId !== undefined)) return heldCheckoutResponse();

  // The order writer can clear the lock before the browser's next lookup.
  // Preserve a confirmed outcome without ever returning the old form.
  if (session.status === "complete" && (session.payment_status === "paid" || session.payment_status === "unpaid")) {
    const paid = session.payment_status === "paid";
    return privateJson({
      code: paid ? "CHECKOUT_PAID" : "CHECKOUT_PROCESSING",
      sessionId: session.id,
      error: paid ? "Payment received. Check your orders." : "Your payment is still processing.",
    }, conflict);
  }
  const tooLate = () => expected.signal.aborted || Date.now() >= expected.deadline ||
    !checkoutFormCurrent(session.expires_at);
  if (session.status !== "open" || session.payment_status !== "unpaid" ||
      session.client_secret !== lock.clientSecret || tooLate() ||
      !(await expected.destinationCurrent()) || tooLate()) return heldCheckoutResponse();

  return privateJson({ clientSecret: lock.clientSecret, sessionId: lock.sessionId, reused: true });
}
