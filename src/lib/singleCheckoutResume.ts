import { matchesCheckoutForm, type CheckoutForm } from "./checkoutForm.ts";
import { isPickupRateObjectId } from "./shippingQuoteState.ts";
import { checkoutFormCurrent, isReadyCheckoutLock, matchesLockedReservation, matchesPaymentSession } from "./checkoutStockReservationRepairState.ts";
import {
  sellerOrderBlockReason,
  type SellerOrderState,
} from "./sellerOrderState.ts";

type ReadyCheckoutLock = {
  state?: unknown;
  reservationId?: unknown;
  formHash?: unknown;
  payloadHash?: unknown;
  sessionId?: unknown;
  clientSecret?: unknown;
};

type CheckoutSession = CheckoutForm & {
  id?: unknown;
  status?: unknown;
  payment_status?: unknown;
  mode?: unknown;
  livemode?: unknown;
  ui_mode?: unknown;
  client_secret?: unknown;
};

export type SingleCheckoutResumeResult =
  | {
      clientSecret: string;
      pickup?: true;
      quantity?: number;
      sessionId: string;
      completedSessionId: null;
      processingSessionId: null;
    }
  | {
      clientSecret: null;
      sessionId: null;
      completedSessionId: string;
      processingSessionId: null;
    }
  | {
      clientSecret: null;
      sessionId: null;
      completedSessionId: null;
      processingSessionId: string;
    };

const CHECKOUT_SESSION_ID_PATTERN = /^cs_(?:test|live)_[A-Za-z0-9_]+$/;
const CHECKOUT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,191}$/;

type SingleCheckoutResumeSource = {
  status: unknown;
  isPrivate: unknown;
  reservedForUserId: unknown;
  seller:
    | (SellerOrderState & {
        id?: unknown;
        userId?: unknown;
        stripeAccountSupported?: unknown;
        chargesEnabled?: unknown;
      })
    | null;
};

export function singleCheckoutResumeSourceIsAvailable(
  listing: SingleCheckoutResumeSource | null,
  buyerId: string,
): boolean {
  const seller = listing?.seller;
  const sellerUser = seller?.user;
  const localAccountActive =
    seller && "ownerAccountActive" in seller
      ? seller.ownerAccountActive === true
      : sellerUser?.banned === false && sellerUser.deletedAt === null;
  return Boolean(
    listing &&
    seller &&
    buyerId.length > 0 &&
    listing.status === "ACTIVE" &&
    typeof listing.isPrivate === "boolean" &&
    (!listing.isPrivate || listing.reservedForUserId === buyerId) &&
    typeof seller.id === "string" &&
    seller.id.length > 0 &&
    typeof seller.userId === "string" &&
    seller.userId.length > 0 &&
    seller.userId !== buyerId &&
    seller.stripeAccountSupported === true &&
    seller.chargesEnabled === true &&
    seller.vacationMode === false &&
    seller.acceptingNewOrders === true &&
    localAccountActive &&
    !sellerOrderBlockReason(seller),
  );
}

export function resolveSingleCheckoutResume(
  lock: ReadyCheckoutLock | null,
  session: CheckoutSession | null,
  expected: {
    buyerId: string;
    listingId: string;
    sellerId?: string;
    sellerStripeAccountId?: string;
    checkoutLockKey: string;
  },
): SingleCheckoutResumeResult | "expired" | "cancel_only" | null {
  if (
    !isReadyCheckoutLock(lock) ||
    !CHECKOUT_SESSION_ID_PATTERN.test(lock.sessionId) ||
    !matchesPaymentSession(session, lock.sessionId) ||
    session.ui_mode !== "embedded"
  ) {
    return null;
  }

  const metadata = session.metadata;
  if (
    !metadata ||
    !matchesLockedReservation(lock, metadata) ||
    metadata.buyerId !== expected.buyerId ||
    metadata.listingId !== expected.listingId ||
    metadata.cartId !== undefined || metadata.checkoutGroupId !== undefined ||
    typeof metadata.sellerId !== "string" ||
    !CHECKOUT_ID_PATTERN.test(metadata.sellerId) ||
    metadata.checkoutLockKey !== expected.checkoutLockKey ||
    metadata.checkoutPayloadHash !== lock.payloadHash
  ) {
    return null;
  }

  if (session.status === "expired" && session.payment_status === "unpaid") {
    return "expired";
  }

  if (session.status === "complete" && session.payment_status === "paid") {
    return {
      clientSecret: null,
      sessionId: null,
      completedSessionId: lock.sessionId,
      processingSessionId: null,
    };
  }

  if (session.status === "complete" && session.payment_status === "unpaid") {
    return {
      clientSecret: null,
      sessionId: null,
      completedSessionId: null,
      processingSessionId: lock.sessionId,
    };
  }

  if (
    typeof expected.sellerId !== "string" ||
    metadata.sellerId !== expected.sellerId ||
    !expected.sellerStripeAccountId ||
    session.status !== "open" ||
    !checkoutFormCurrent(session.expires_at) ||
    session.payment_status !== "unpaid" ||
    session.client_secret !== lock.clientSecret
  ) {
    return null;
  }

  // The buyer may still release their exact reservation. Never expose
  // the original form, or authorize cancellation from a partial binding.
  // Only report a count bound by the stored form fingerprint. Older locks
  // cannot attest to the quantity, even if their session has a plausible one.
  const quantity = lock.formHash !== undefined ? metadata.quantity : undefined;
  const inconsistentCount = lock.formHash !== undefined &&
    (quantity !== undefined || metadata.reservedStock !== undefined) &&
    (typeof quantity !== "string" || !/^[1-9][0-9]?$/.test(quantity) ||
      metadata.reservedStock !== `${expected.listingId}:${quantity}`);
  if (metadata.sellerStripeAccountId !== expected.sellerStripeAccountId || inconsistentCount || !matchesCheckoutForm(lock, session)) {
    return metadata.checkoutReservationId && CHECKOUT_ID_PATTERN.test(metadata.checkoutReservationId)
      ? "cancel_only" : null;
  }

  return {
    clientSecret: session.client_secret,
    ...(quantity !== undefined ? { quantity: Number(quantity) } : {}),
    ...(isPickupRateObjectId(metadata.selectedRateObjectId) ? { pickup: true as const } : {}),
    sessionId: lock.sessionId,
    completedSessionId: null,
    processingSessionId: null,
  };
}
