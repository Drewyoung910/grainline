import * as Sentry from "@sentry/nextjs";
import { matchesCheckoutForm } from "@/lib/checkoutForm";
import { markCheckoutLockReady } from "@/lib/checkoutSessionLock";
import { hashIdentifierForTelemetry } from "@/lib/privacyTelemetry";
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

type FormRequest = {
  lockKey: string;
  payloadHash: string;
  deadline: number;
  signal: AbortSignal;
  destinationCurrent: () => Promise<boolean>;
};

function tooLate(request: FormRequest, expiresAt: number) {
  return request.signal.aborted || Date.now() >= request.deadline || !checkoutFormCurrent(expiresAt);
}

// Only called after binding the reservation. Null leaves cleanup to the
// creator. Once published, another tab may already be using the form.
export async function publishCheckout(
  request: FormRequest,
  form: {
    route: "single_checkout" | "cart_checkout_seller";
    ownerToken: string;
    reservationId: string;
    sessionId: string;
    clientSecret: string;
    formHash: string;
    expiresAt: number;
  },
) {
  if (tooLate(request, form.expiresAt) || !(await request.destinationCurrent()) ||
      tooLate(request, form.expiresAt)) return null;

  const lockContext = {
    tags: { source: "checkout_lock_ready", route: form.route },
    extra: { checkoutLockKeyHash: hashIdentifierForTelemetry(request.lockKey) },
  };
  try {
    const ready = await markCheckoutLockReady(
      request.lockKey, request.payloadHash, form.ownerToken, form.sessionId,
      form.clientSecret, form.reservationId, form.formHash,
    );
    if (ready === null) return heldCheckoutResponse();
    if (!ready) {
      Sentry.captureMessage("Checkout lock ready transition rejected", { ...lockContext, level: "warning" });
      return null;
    }
  } catch {
    // A Redis error can include command arguments. Never report the
    // serialized lock or cancel a payment another tab may have opened.
    Sentry.captureMessage("Checkout lock publication unconfirmed", { ...lockContext, level: "warning" });
    return heldCheckoutResponse();
  }
  if (tooLate(request, form.expiresAt)) return heldCheckoutResponse();
  return privateJson({ clientSecret: form.clientSecret, sessionId: form.sessionId });
}

// A ready lock can outlive payment, expiry or a lost webhook. Only an
// identical retry needs a provider read. Never cancel or replace the winner.
export async function retryCheckout(lock: CheckoutLock | null, expected: FormRequest & {
  buyerId: string;
  sellerId: string;
  sellerStripeAccountId: string;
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
  if (session.status !== "open" || session.payment_status !== "unpaid" ||
      session.client_secret !== lock.clientSecret || !matchesCheckoutForm(lock, session) ||
      tooLate(expected, session.expires_at) || !(await expected.destinationCurrent()) ||
      tooLate(expected, session.expires_at)) return heldCheckoutResponse();

  return privateJson({ clientSecret: lock.clientSecret, sessionId: lock.sessionId, reused: true });
}
