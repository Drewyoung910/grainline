// What a seller still has to do, worked out from data the page already read.
import { orderTotalCents } from "./orderTotals.ts";
import { fulfillmentStatusLabel } from "./fulfillmentLabels.ts";
import { orderIsPickup } from "./orderProgress.ts";
import { orderPaymentPresentationLabel, orderRefundPresentation, suppressActiveFulfillmentForPaymentState } from "./orderPaymentPresentation.ts";

type QueueOrder = Readonly<{
  id: string;
  currency: string;
  paidAt: Date | null;
  itemsSubtotalCents: number;
  itemCount?: number;
  items?: readonly { priceCents: number; quantity: number }[];
  shippingTitle?: string | null;
  buyerDataPurgedAt?: Date | null;
  shippingAmountCents: number;
  taxAmountCents: number;
  giftWrappingPriceCents: number | null;
  sellerRefundAmountCents: number | null;
  fulfillmentStatus: string | null;
}>;

type RefundOutcome = Readonly<{ amountCents: number | null; status: string | null; currency: string }>;

// Paid, not started, and not refunded away. Matches what the sales list shows
// as active work.
export function ordersAwaitingFulfillment<T extends QueueOrder>(
  orders: readonly T[],
  refundOutcomes: ReadonlyMap<string, RefundOutcome>,
): T[] {
  return orders.filter((order) => {
    const status = order.fulfillmentStatus ?? "PENDING";
    if (status !== "PENDING" || (order.buyerDataPurgedAt && !orderIsPickup(order))) return false;
    const refundOutcome = refundOutcomes.get(order.id) ?? null;
    const state = workshopPaymentState(order, refundOutcome);
    return state !== "UNPAID" && state !== "FULLY_REFUNDED" && state !== "ON_HOLD";
  });
}

// The seller summary can contain only five items. Rebuild a missing subtotal
// only when every item is present. A partial preview could leave just postage.
function workshopPayment(order: QueueOrder, refundOutcome: RefundOutcome | null) {
  const complete = order.itemsSubtotalCents > 0 || (order.items?.length && order.items.length === order.itemCount);
  const total = complete ? orderTotalCents(order) : null;
  const hasRefund = order.sellerRefundAmountCents != null || refundOutcome != null;
  if (total === null && hasRefund) {
    return { total, conflict: true, hasRefund, refundHold: true, paymentState: "REFUND_PROCESSING" as const };
  }
  const payment = orderRefundPresentation({
    paid: order.paidAt != null,
    orderTotalCents: total ?? 0,
    currency: order.currency,
    recordedCents: order.sellerRefundAmountCents,
    refundRecorded: order.sellerRefundAmountCents != null,
    outcome: refundOutcome,
    fulfillmentStatus: order.fulfillmentStatus,
  });
  return { ...payment, total, hasRefund };
}

export function workshopPaymentState(order: QueueOrder, refundOutcome: RefundOutcome | null) {
  const { paymentState, refundHold } = workshopPayment(order, refundOutcome);
  return refundHold ? "ON_HOLD" : paymentState;
}

function checkShipping(order: QueueOrder, payment: ReturnType<typeof workshopPayment>) {
  return Boolean(order.buyerDataPurgedAt && order.paidAt && !orderIsPickup(order)
    && (order.fulfillmentStatus ?? "PENDING") === "PENDING"
    && !payment.refundHold && payment.paymentState !== "FULLY_REFUNDED");
}

// A shop count cannot identify the affected orders. If it failed or is
// positive, let the order page confirm any hold before prompting fulfillment.
function checkForCaseHolds(openCases: number | null = 0) {
  return openCases !== 0;
}

// Show the original order amount separately from any later refund.
// A payment update cannot undo a shipment, delivery or pickup.
export function workshopOrderSummary(order: QueueOrder, outcome: RefundOutcome | null, openCases?: number | null) {
  const payment = workshopPayment(order, outcome);
  const { paymentState, conflict, total, hasRefund } = payment;
  const status = order.fulfillmentStatus ?? "PENDING";
  const pending = status === "PENDING" || status === "READY_FOR_PICKUP";
  const full = paymentState === "FULLY_REFUNDED";
  const shippingReview = checkShipping(order, payment);
  const statusLabel = pending && !order.paidAt ? "Unpaid"
    : pending && full ? "Fully refunded"
    : pending && payment.refundHold ? "On hold"
    : shippingReview ? "Check shipping"
    : status === "PENDING" && checkForCaseHolds(openCases) ? "Pending"
    : fulfillmentStatusLabel(status, { audience: "seller", pickup: orderIsPickup(order) });
  const refundLabel = conflict ? "Refund needs review"
    : (full && !pending) || paymentState === "REFUND_PROCESSING" || paymentState === "PARTIALLY_REFUNDED"
      ? orderPaymentPresentationLabel(paymentState, conflict, outcome) : null;
  return { total, statusLabel, hasRefund, refundLabel, needsReview: conflict, shippingReview };
}

export function orderRefundedAway(order: QueueOrder, refundOutcome: RefundOutcome | null): boolean {
  const state = workshopPaymentState(order, refundOutcome);
  return state !== "ON_HOLD" && suppressActiveFulfillmentForPaymentState(state, order.fulfillmentStatus);
}

// The Workshop header pill. Null means that read failed, which must not change it.
// Each closed label names what is missing. The setup wizard is not one of them:
// publishing needs only Stripe.
export function workshopShopStatus(input: Readonly<{
  vacationMode: boolean;
  chargesEnabled: boolean;
  acceptingNewOrders: boolean | null;
  liveListingCount: number | null;
  // Null means unknown (read failed): the pill says the status is unavailable
  // rather than open or closed. Leaving it out skips the delivery check.
  deliveryReady?: boolean | null;
}>): { label: string; open: boolean; unknown?: true } {
  if (input.vacationMode) return { label: "On vacation", open: false };
  if (!input.chargesEnabled) return { label: "Payouts not connected", open: false };
  if (input.acceptingNewOrders === false) return { label: "Not taking orders", open: false };
  if (input.liveListingCount === 0) return { label: "No live listings", open: false };
  if (input.deliveryReady === false) return { label: "No delivery option", open: false };
  // A setting that decides the status failed to load: say so rather than
  // claim the shop is open or closed.
  if (input.acceptingNewOrders === null || input.liveListingCount === null || input.deliveryReady === null) {
    return { label: "Status unavailable", open: false, unknown: true };
  }
  return { label: "Shop open", open: true };
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

type AttentionOrder = Readonly<{ id: string; name: string }>;

export type WorkshopAttentionInput = Readonly<{
  ordersToShip: number;
  // Photo of the first piece named in orderNames.
  orderImageUrl?: string | null;
  ordersToShipCapped: boolean;
  orderNames: readonly string[];
  awaiting?: readonly AttentionOrder[];
  refundReviews?: readonly AttentionOrder[];
  shippingReviews?: readonly AttentionOrder[];
  unreadMessages: number;
  underReview: number;
  underReviewTitle: string | null;
  rejected: number;
  lowStock: ReadonlyArray<Readonly<{ title: string; stockQuantity: number }>>;
  // Null when unknown, so a failed read isn't taken for an empty shop.
  listingCount?: number | null;
  // Unresolved Cases on this maker's orders (open, in discussion, pending close,
  // or with staff, which includes Cases a bank chargeback opened).
  openCases?: number | null;
  // Formatted, and only when something is owed.
  owed?: string | null;
  // Shop state. Undefined or null means unknown, which adds no row.
  chargesEnabled?: boolean | null;
  liveListingCount?: number | null;
  // False when buyers can't get any delivery option at checkout.
  deliveryReady?: boolean | null;
  // Drafts and hidden listings, the ones Publish or Unhide can put on sale.
  unpublishedCount?: number | null;
}>;

export type WorkshopAttentionRow = Readonly<{
  key: string;
  icon: "truck" | "message" | "alert" | "tag";
  title: string;
  detail: string;
  href: string;
  orderLinks?: readonly { href: string; label: string }[];
  /** The piece to work on next; it replaces the icon when it has a photo. */
  imageUrl?: string | null;
}>;

// Keep the full list available for groups and incomplete windows. A single
// known issue can go straight to the order, even if it is many pages back.
function orderTargets(orders: readonly AttentionOrder[], href = "/dashboard/sales", capped = false) {
  const orderLinks = orders.map(order => ({
    href: `/dashboard/sales/${encodeURIComponent(order.id)}`,
    label: `#${order.id.slice(-8)} · ${order.name}`,
  }));
  return orderLinks.length === 1 && !capped ? { href: orderLinks[0].href } : { href, orderLinks };
}

// Most urgent first: money already paid, then people waiting, then shop state.
export function workshopAttentionRows(input: WorkshopAttentionInput): WorkshopAttentionRow[] {
  const rows: WorkshopAttentionRow[] = [];
  if (input.openCases && input.openCases > 0) {
    rows.push({
      key: "cases",
      icon: "alert",
      title: plural(input.openCases, "open case"),
      detail: "Open the order to see the case and any reply deadline",
      href: "/dashboard/sales",
    });
  }
  if (input.refundReviews?.length) {
    const first = input.refundReviews[0];
    rows.push({
      key: "refund-review",
      icon: "alert",
      title: input.refundReviews.length === 1 ? "Refund needs review" : "Refunds need review",
      detail: input.refundReviews.length === 1
        ? `Check order #${first.id.slice(-8)} with support. Do not issue another refund.`
        : `Check ${input.refundReviews.length} orders with support. Do not repeat these refunds.`,
      ...orderTargets(input.refundReviews),
    });
  }
  if (input.shippingReviews?.length) {
    const first = input.shippingReviews[0];
    rows.push({
      key: "shipping-review",
      icon: "alert",
      title: "Check shipping",
      detail: input.shippingReviews.length > 1
        ? `Check shipping details for ${input.shippingReviews.length} orders.`
        : `Check shipping details for order #${first.id.slice(-8)} before shipping.`,
      ...orderTargets(input.shippingReviews),
    });
  }
  if (input.ordersToShip > 0) {
    const checkHolds = checkForCaseHolds(input.openCases);
    const noun = checkHolds ? "pending order" : "order";
    const count = input.ordersToShipCapped ? `${input.ordersToShip}+ ${noun}s` : plural(input.ordersToShip, noun);
    const names = [...new Set(input.orderNames)].slice(0, 3).join(" · ");
    rows.push({
      key: "orders",
      icon: "truck",
      title: checkHolds ? count : `${count} to fulfill`,
      detail: checkHolds
        ? ["Check for holds before shipping or pickup", names].filter(Boolean).join(" · ")
        : names || "Paid and waiting on you",
      ...orderTargets(input.awaiting ?? [], "/dashboard/sales", input.ordersToShipCapped),
      imageUrl: input.orderImageUrl ?? null,
    });
  } else if (input.ordersToShipCapped) {
    // Only the newest orders were read. An older one could still be waiting, so
    // this must not read as nothing to do.
    rows.push({
      key: "older-orders",
      icon: "truck",
      title: "Check your older orders",
      detail: "Only your newest 50 orders were checked here",
      href: "/dashboard/sales",
    });
  }
  if (input.owed) {
    rows.push({
      key: "balance",
      icon: "alert",
      title: `You owe ${input.owed}`,
      detail: "Your next sale pays this first. See what it’s for",
      href: "/dashboard/balance",
    });
  }
  if (input.unreadMessages > 0) {
    rows.push({
      key: "messages",
      icon: "message",
      title: `${plural(input.unreadMessages, "unread message")}`,
      detail: "Replying quickly counts toward your Guild response rate",
      href: "/messages?workspace=workshop",
    });
  }
  if (input.rejected > 0) {
    rows.push({
      key: "rejected",
      icon: "alert",
      title: `${plural(input.rejected, "listing")} sent back`,
      detail: "Edit and resubmit to go live",
      href: "/dashboard/listings?status=rejected",
    });
  }
  if (input.underReview > 0) {
    rows.push({
      key: "review",
      icon: "alert",
      title: `${plural(input.underReview, "listing")} under review`,
      detail: input.underReviewTitle
        ? `${input.underReviewTitle} · we'll notify you when it's decided`
        : "We'll notify you when it's decided",
      href: "/dashboard/listings?status=review",
    });
  }
  if (input.lowStock.length > 0) {
    rows.push({
      key: "low-stock",
      icon: "tag",
      title: "Running low",
      detail: input.lowStock.map((item) => `${item.title}: ${item.stockQuantity} left`).join(" · "),
      href: "/dashboard/listings?status=stock",
    });
  }
  if (input.chargesEnabled === false) {
    rows.push({
      key: "payouts",
      icon: "alert",
      title: "Connect payouts to go live",
      detail: "Buyers can't see or buy your pieces until Stripe payouts are set up",
      href: "/dashboard/seller",
    });
  }
  if (input.deliveryReady === false) {
    rows.push({
      key: "delivery",
      icon: "alert",
      title: "Add a way to deliver",
      detail: "Buyers can't check out until you set a flat rate, local pickup, or your ship-from address",
      href: "/dashboard/seller?section=shipping",
    });
  }
  // Only when publishing is possible and there is something to publish: not
  // without payouts, and not for a shop that is only sold out, sold, in review
  // or private custom pieces.
  if (
    input.chargesEnabled !== false
    && input.liveListingCount === 0
    && (input.unpublishedCount ?? 0) > 0
  ) {
    rows.push({
      key: "nothing-live",
      icon: "tag",
      title: "Nothing is live",
      detail: "Publish a draft or unhide a listing so buyers can order",
      href: "/dashboard/listings",
    });
  }
  if (input.listingCount === 0) {
    rows.push({
      key: "first-listing",
      icon: "tag",
      title: "List your first piece",
      detail: "Nothing listed yet. An empty bench doesn't sell much",
      href: "/dashboard/listings/new",
    });
  }
  return rows;
}

// The Listings page filter. Anything unrecognized falls back to all.
export const WORKSHOP_LISTING_FILTERS = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "stock", label: "In stock" },
  { value: "review", label: "Under review" },
  { value: "rejected", label: "Sent back" },
  { value: "draft", label: "Drafts" },
  { value: "hidden", label: "Hidden" },
  { value: "soldout", label: "Sold out" },
  { value: "sold", label: "Sold" },
] as const;

export type WorkshopListingFilter = (typeof WORKSHOP_LISTING_FILTERS)[number]["value"];

export function parseWorkshopListingFilter(raw: unknown): WorkshopListingFilter {
  return WORKSHOP_LISTING_FILTERS.some((filter) => filter.value === raw) ? (raw as WorkshopListingFilter) : "all";
}

const FILTER_STATUS: Partial<Record<WorkshopListingFilter, string>> = {
  active: "ACTIVE",
  review: "PENDING_REVIEW",
  rejected: "REJECTED",
  draft: "DRAFT",
  hidden: "HIDDEN",
  soldout: "SOLD_OUT",
  sold: "SOLD",
};

export function workshopListingFilterStatus(filter: WorkshopListingFilter): string | null {
  return FILTER_STATUS[filter] ?? null;
}

// Counts per tab from per-status totals. "In stock" needs its own count.
export function workshopListingFilterCounts(
  statusCounts: Readonly<Record<string, number>>,
  inStockCount: number,
): Record<WorkshopListingFilter, number> {
  const total = Object.values(statusCounts).reduce((sum, value) => sum + value, 0);
  const counts = { all: total, stock: inStockCount } as Record<WorkshopListingFilter, number>;
  for (const filter of WORKSHOP_LISTING_FILTERS) {
    const status = FILTER_STATUS[filter.value];
    if (status) counts[filter.value] = statusCounts[status] ?? 0;
  }
  return counts;
}
