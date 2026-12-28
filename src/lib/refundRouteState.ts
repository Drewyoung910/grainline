import { HTTP_STATUS } from "./httpStatus.ts";
import {
  REFUND_AMBIGUOUS_SENTINEL,
  REFUND_LOCK_SENTINEL,
} from "./refundLockState.ts";
import type { SellerRefundPreflightDecision } from "./orderSellerRefundPreflightAuthority.ts";

type RefundResolution = "FULL" | "PARTIAL" | "REFUND_FULL" | "REFUND_PARTIAL" | "DISMISSED";

type OrderRefundTotals = {
  chargedTotalCents?: number | null;
  itemsSubtotalCents: number | null;
  shippingAmountCents: number | null;
  giftWrappingPriceCents: number | null;
  taxAmountCents: number | null;
};

export const STRIPE_DISPUTE_CLOSED_STATUSES = new Set(["won", "lost", "prevented", "warning_closed"]);
export const NON_BLOCKING_REFUND_LEDGER_STATUSES = ["failed", "canceled", "cancelled"] as const;

export function orderRefundTotalCents(order: OrderRefundTotals) {
  if (
    order.chargedTotalCents != null
    && Number.isSafeInteger(order.chargedTotalCents)
    && order.chargedTotalCents >= 0
  ) {
    return order.chargedTotalCents;
  }
  return (
    (order.itemsSubtotalCents ?? 0) +
    (order.shippingAmountCents ?? 0) +
    (order.giftWrappingPriceCents ?? 0) +
    (order.taxAmountCents ?? 0)
  );
}

export function refundAmountForResolution(
  resolution: RefundResolution,
  order: OrderRefundTotals,
  requestedAmountCents: number | null | undefined,
) {
  if (resolution === "FULL" || resolution === "REFUND_FULL") {
    return orderRefundTotalCents(order);
  }
  return requestedAmountCents ?? null;
}

export function partialRefundInputError(
  resolution: RefundResolution,
  requestedAmountCents: number | null | undefined,
) {
  if ((resolution === "PARTIAL" || resolution === "REFUND_PARTIAL") && (!requestedAmountCents || requestedAmountCents <= 0)) {
    return "Refund amount is required and must be positive for partial refunds.";
  }
  return null;
}

export function partialRefundExceedsOrderTotal(
  resolution: RefundResolution,
  requestedAmountCents: number | null | undefined,
  order: OrderRefundTotals,
) {
  if (resolution !== "PARTIAL" && resolution !== "REFUND_PARTIAL") return false;
  if (!requestedAmountCents || requestedAmountCents <= 0) return false;
  return requestedAmountCents > orderRefundTotalCents(order);
}

export function isOpenStripeDisputeStatus(status: string | null | undefined) {
  return !STRIPE_DISPUTE_CLOSED_STATUSES.has((status ?? "").toLowerCase());
}

export function isBlockingRefundLedgerEvent(event: {
  eventType?: string | null | undefined;
  status?: string | null | undefined;
}) {
  if (event.eventType !== "REFUND") return false;
  return !NON_BLOCKING_REFUND_LEDGER_STATUSES.includes(
    (event.status ?? "").toLowerCase() as (typeof NON_BLOCKING_REFUND_LEDGER_STATUSES)[number],
  );
}

export function sellerRefundConflictResponse(sellerRefundId: string | null | undefined) {
  if (!sellerRefundId) return null;
  if (sellerRefundId === REFUND_LOCK_SENTINEL) {
    return {
      status: HTTP_STATUS.CONFLICT,
      error: "A refund is already being processed for this order.",
    };
  }
  if (sellerRefundId === REFUND_AMBIGUOUS_SENTINEL) {
    return {
      status: HTTP_STATUS.CONFLICT,
      error: "A refund attempt needs manual reconciliation before another refund can be issued.",
    };
  }
  return {
    status: HTTP_STATUS.BAD_REQUEST,
    error: "A refund has already been issued for this order.",
  };
}

// LABEL_BLOCKED covers both purchased labels and unconfirmed purchases.
const postageHoldMessage =
  "You can’t refund this order here. Contact support to check the shipping label status and any postage charges.";

export function sellerRefundPreflightConflictResponse(
  decision: SellerRefundPreflightDecision,
) {
  switch (decision) {
    case "READY":
      return null;
    case "FORBIDDEN":
      return { status: HTTP_STATUS.FORBIDDEN, error: "Forbidden." };
    case "NOT_FOUND":
      return { status: HTTP_STATUS.NOT_FOUND, error: "Order not found." };
    case "OPEN_DISPUTE":
      return {
        status: HTTP_STATUS.CONFLICT,
        error:
          "This payment has an open Stripe dispute. Resolve the dispute before issuing a seller refund.",
      };
    case "PROCESSING":
      return {
        status: HTTP_STATUS.CONFLICT,
        error: "A refund is already being processed for this order.",
      };
    case "AMBIGUOUS":
      return {
        status: HTTP_STATUS.CONFLICT,
        error:
          "A refund attempt needs manual reconciliation before another refund can be issued.",
      };
    case "RECORDED":
      return {
        status: HTTP_STATUS.BAD_REQUEST,
        error: "A refund has already been issued for this order.",
      };
    case "LABEL_BLOCKED":
      return {
        status: HTTP_STATUS.CONFLICT,
        error: postageHoldMessage,
      };
    case "NO_PAYMENT":
      return {
        status: HTTP_STATUS.BAD_REQUEST,
        error:
          "Order has no Stripe payment intent. Refund must be processed manually.",
      };
    case "STATE_CHANGED":
      return {
        status: HTTP_STATUS.CONFLICT,
        error: "Refund state changed while processing. Refresh and try again.",
      };
  }
}

export function orderHasRefundLedger(order: {
  sellerRefundId?: string | null | undefined;
  paymentRefundBlocked?: boolean | null | undefined;
  paymentEvents?: Array<{ eventType?: string | null | undefined; status?: string | null | undefined }> | null | undefined;
}) {
  return Boolean(order.sellerRefundId) ||
    Boolean(order.paymentRefundBlocked) ||
    Boolean(order.paymentEvents?.some(isBlockingRefundLedgerEvent));
}

export function sellerRefundIdAfterStaleRelease(
  sellerRefundId: string | null | undefined,
  releasedStaleLockCount: number,
) {
  if (sellerRefundId === REFUND_LOCK_SENTINEL && releasedStaleLockCount > 0) return null;
  return sellerRefundId ?? null;
}

export function orderHasPurchasedLabel(order: { labelStatus?: string | null | undefined }) {
  return order.labelStatus === "PURCHASED";
}

const ACTIVE_LABEL_CLAIM_STATUSES = new Set([
  "PROVIDER_PENDING",
  "PROVIDER_AMBIGUOUS",
  "PROVIDER_RECORDED",
]);

export function orderHasBlockingLabelOperation(order: {
  labelStatus?: string | null | undefined;
  labelClaimStatus?: string | null | undefined;
}) {
  return orderHasPurchasedLabel(order)
    || ACTIVE_LABEL_CLAIM_STATUSES.has(order.labelClaimStatus ?? "");
}

export function refundLockAcquisitionConflictResponse(order: {
  sellerRefundId?: string | null | undefined;
  labelStatus?: string | null | undefined;
  labelClaimStatus?: string | null | undefined;
  paymentRefundBlocked?: boolean | null | undefined;
  paymentEvents?: Array<{ eventType?: string | null | undefined; status?: string | null | undefined }> | null | undefined;
} | null | undefined, hasOpenDispute = false) {
  const refundConflict = sellerRefundConflictResponse(order?.sellerRefundId);
  if (refundConflict) return refundConflict;

  if (order && orderHasRefundLedger(order)) {
    return {
      status: HTTP_STATUS.BAD_REQUEST,
      error: "A refund has already been issued for this order.",
    };
  }

  if (hasOpenDispute) {
    return {
      status: HTTP_STATUS.CONFLICT,
      error: "This payment has an open Stripe dispute. Resolve the dispute before issuing a seller refund.",
    };
  }

  if (order && orderHasBlockingLabelOperation(order)) {
    return {
      status: HTTP_STATUS.CONFLICT,
      error: postageHoldMessage,
    };
  }

  return {
    status: HTTP_STATUS.CONFLICT,
    error: "Refund state changed while processing. Refresh and try again.",
  };
}

export function latestRefundLedgerEvent<T extends {
  eventType?: string | null | undefined;
  status?: string | null | undefined;
}>(paymentEvents: T[] | null | undefined): T | null {
  return paymentEvents?.find(isBlockingRefundLedgerEvent) ?? null;
}

type RefundStockRestoreItem = {
  listingId: string;
  quantity: number;
  listing: { listingType: string | null | undefined };
};

export type RequestedRefundStockRestore = {
  listingId: string;
  quantity: number;
};

export function refundStockRestoreQuantities(items: RefundStockRestoreItem[]) {
  const quantitiesByListing = new Map<string, number>();

  for (const item of items) {
    if (item.listing.listingType !== "IN_STOCK" || item.quantity <= 0) continue;
    quantitiesByListing.set(
      item.listingId,
      (quantitiesByListing.get(item.listingId) ?? 0) + item.quantity,
    );
  }

  return [...quantitiesByListing.entries()].map(([listingId, quantity]) => ({
    listingId,
    quantity,
  }));
}

export function requestedRefundStockRestoreQuantities(
  items: RefundStockRestoreItem[],
  requestedRestores: RequestedRefundStockRestore[],
) {
  const restorableQuantities = new Map(
    refundStockRestoreQuantities(items).map((restore) => [restore.listingId, restore.quantity]),
  );
  const requestedQuantities = new Map<string, number>();

  for (const restore of requestedRestores) {
    const maxQuantity = restorableQuantities.get(restore.listingId);
    if (!maxQuantity) {
      return {
        ok: false as const,
        error: "Stock can only be restored for in-stock listings in this order.",
      };
    }
    requestedQuantities.set(
      restore.listingId,
      (requestedQuantities.get(restore.listingId) ?? 0) + restore.quantity,
    );
    const requestedQuantity = requestedQuantities.get(restore.listingId) ?? 0;
    if (requestedQuantity > maxQuantity) {
      return {
        ok: false as const,
        error: `Cannot restore more than ${maxQuantity} purchased for this listing.`,
      };
    }
  }

  return {
    ok: true as const,
    restores: [...requestedQuantities.entries()].map(([listingId, quantity]) => ({
      listingId,
      quantity,
    })),
  };
}

export function refundMayRestoreStock(order: { fulfillmentStatus?: string | null | undefined }) {
  return !["SHIPPED", "DELIVERED", "PICKED_UP"].includes(order.fulfillmentStatus ?? "");
}

export function shouldReactivateRefundedListing(listing: {
  status: string | null | undefined;
  listingType: string | null | undefined;
  stockQuantity: number | null | undefined;
  isPrivate?: boolean | null | undefined;
}) {
  return (
    listing.status === "SOLD_OUT" &&
    listing.listingType === "IN_STOCK" &&
    (listing.stockQuantity ?? 0) > 0 &&
    listing.isPrivate !== true
  );
}

/** The database refuses a refund (55P03) while Stripe's fees for the order are unconfirmed. */
export const ORDER_FEES_UNCONFIRMED_MESSAGE =
  "Stripe is still confirming the fees on this order. This usually takes a few minutes, but can take up to a day. No refund was started. Try again later.";
