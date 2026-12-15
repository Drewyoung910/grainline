import { participantPaymentFromRow } from "./orderParticipantDetailState.ts";
import { isTextWithinCodePointRange } from "./textLength.ts";

const ORDER_ID_PATTERN = /^[A-Za-z0-9._:-]{1,191}$/;
const CURRENCY_PATTERN = /^[A-Za-z]{3}$/;
const MAX_EPOCH_MILLIS = 253402300799999;
const MAX_CENTS = Number.MAX_SAFE_INTEGER;
const FULFILLMENT_STATUSES = new Set([
  "PENDING",
  "READY_FOR_PICKUP",
  "PICKED_UP",
  "SHIPPED",
  "DELIVERED",
]);

export type OrderListCursor = Readonly<{
  createdAtEpochMillis: number;
  orderId: string;
}>;

export type BuyerOrderListRow = Readonly<{
  id: string;
  createdAt: Date;
  paidAt: Date | null;
  currency: string;
  itemsSubtotalCents: number;
  shippingTitle: string | null;
  shippingAmountCents: number;
  taxAmountCents: number;
  giftWrappingPriceCents: number | null;
  sellerRefundAmountCents: number | null;
  fulfillmentStatus: "PENDING" | "READY_FOR_PICKUP" | "PICKED_UP" | "SHIPPED" | "DELIVERED";
}>;

export type SellerOrderListRow = BuyerOrderListRow & Readonly<{
  sellerNotesPresent: boolean;
  buyerName: string | null;
  buyerDataPurgedAt: Date | null;
  buyerDeletedAt: Date | null;
}>;

export type OrderSummaryItem = Readonly<{
  id: string;
  listingId: string;
  priceCents: number;
  quantity: number;
  title: string;
  imageUrl: string | null;
  sellerName: string;
}>;

type SummaryPayment = Readonly<{
  fulfillmentMethod: "SHIPPING" | "PICKUP" | null;
  sellerRefundAmountCents: number | null;
  handoffHold: "DEAUTHORIZED" | "PURGED" | "CASE" | "POSTAGE" | "UNKNOWN" | null;
  sellerRefundState: ReturnType<typeof participantPaymentFromRow>["sellerRefundState"] | null;
  reviewNeeded: boolean;
}>;

export type BuyerOrderSummaryRow = BuyerOrderListRow & SummaryPayment & Readonly<{
  labelCarrier: string | null;
  labelTrackingNumber: string | null;
  itemCount: number;
  items: OrderSummaryItem[];
}>;

export type SellerOrderSummaryRow = SellerOrderListRow & SummaryPayment & Readonly<{
  itemCount: number;
  items: OrderSummaryItem[];
}>;

export type OrderListPage<T> = Readonly<{
  rows: T[];
  cursor: OrderListCursor | null;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredText(value: unknown, label: string, maxLength: number) {
  if (!isTextWithinCodePointRange(value, 1, maxLength)) {
    throw new TypeError(`Order list ${label} is invalid`);
  }
  return value;
}

function optionalText(value: unknown, label: string, maxLength: number) {
  if (value == null) return null;
  if (!isTextWithinCodePointRange(value, 0, maxLength)) {
    throw new TypeError(`Order list ${label} is invalid`);
  }
  return value;
}

function safeInteger(value: unknown, label: string, min: number, max: number) {
  const normalized =
    typeof value === "bigint"
      ? Number(value)
      : typeof value === "string" && /^-?\d+$/.test(value)
        ? Number(value)
        : value;
  if (!Number.isSafeInteger(normalized) || Number(normalized) < min || Number(normalized) > max) {
    throw new TypeError(`Order list ${label} is invalid`);
  }
  return Number(normalized);
}

function optionalSafeInteger(value: unknown, label: string, min: number, max: number) {
  return value == null ? null : safeInteger(value, label, min, max);
}

function dateFromEpochMillis(value: unknown, label: string) {
  return new Date(safeInteger(value, label, 0, MAX_EPOCH_MILLIS));
}

function optionalDateFromEpochMillis(value: unknown, label: string) {
  return value == null ? null : dateFromEpochMillis(value, label);
}

function baseBuyerRow(value: unknown): BuyerOrderListRow {
  if (!isRecord(value)) throw new TypeError("Order list row is invalid");
  const id = requiredText(value.order_id, "order id", 191);
  if (!ORDER_ID_PATTERN.test(id)) throw new TypeError("Order list order id is invalid");
  const currency = requiredText(value.currency, "currency", 3).toLowerCase();
  if (!CURRENCY_PATTERN.test(currency)) throw new TypeError("Order list currency is invalid");
  const fulfillmentStatus = requiredText(value.fulfillment_status, "fulfillment status", 32);
  if (!FULFILLMENT_STATUSES.has(fulfillmentStatus)) {
    throw new TypeError("Order list fulfillment status is invalid");
  }

  return {
    id,
    createdAt: dateFromEpochMillis(value.created_at_epoch_millis, "created time"),
    paidAt: optionalDateFromEpochMillis(value.paid_at_epoch_millis, "paid time"),
    currency,
    itemsSubtotalCents: safeInteger(
      value.items_subtotal_cents,
      "items subtotal",
      0,
      MAX_CENTS,
    ),
    shippingTitle: optionalText(value.shipping_title, "shipping title", 200),
    shippingAmountCents: safeInteger(
      value.shipping_amount_cents,
      "shipping amount",
      0,
      MAX_CENTS,
    ),
    taxAmountCents: safeInteger(value.tax_amount_cents, "tax amount", 0, MAX_CENTS),
    giftWrappingPriceCents: optionalSafeInteger(
      value.gift_wrapping_price_cents,
      "gift wrapping price",
      0,
      MAX_CENTS,
    ),
    sellerRefundAmountCents: optionalSafeInteger(
      value.seller_refund_amount_cents,
      "seller refund amount",
      0,
      MAX_CENTS,
    ),
    fulfillmentStatus: fulfillmentStatus as BuyerOrderListRow["fulfillmentStatus"],
  };
}

function summaryItems(value: Record<string, unknown>) {
  const itemCount = safeInteger(value.item_count, "item count", 0, 2_147_483_647);
  if (!Array.isArray(value.items) || value.items.length > 5 || value.items.length > itemCount) {
    throw new TypeError("Order list summary items are invalid");
  }
  const items = value.items.map((candidate) => {
    if (!isRecord(candidate)) throw new TypeError("Order list summary item is invalid");
    const id = requiredText(candidate.id, "item id", 191);
    const listingId = requiredText(candidate.listingId, "listing id", 191);
    if (!ORDER_ID_PATTERN.test(id) || !ORDER_ID_PATTERN.test(listingId)) {
      throw new TypeError("Order list summary item identity is invalid");
    }
    const priceCents = safeInteger(candidate.priceCents, "item price", 0, MAX_CENTS);
    const title = optionalText(candidate.title, "item title", 200)?.trim();
    const sellerName = optionalText(candidate.sellerName, "item seller name", 100)?.trim();
    return {
      id,
      listingId,
      priceCents,
      quantity: safeInteger(candidate.quantity, "item quantity", 1, 10_000),
      title: title && title.length > 0 ? title : "Purchased item",
      imageUrl: optionalText(candidate.imageUrl, "item image URL", 2048),
      sellerName: sellerName && sellerName.length > 0 ? sellerName : "Maker",
    };
  });
  return { itemCount, items };
}

export function buyerOrderListPageFromRows(
  values: unknown[],
  requestedLimit: number,
): OrderListPage<BuyerOrderListRow> {
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
    throw new TypeError("Buyer Order list limit is invalid");
  }
  if (values.length > requestedLimit) throw new TypeError("Buyer Order list exceeded its limit");
  const rows = values.map(baseBuyerRow);
  const last = rows.at(-1);
  return {
    rows,
    cursor: last && rows.length === requestedLimit
      ? { createdAtEpochMillis: last.createdAt.getTime(), orderId: last.id }
      : null,
  };
}

export function sellerOrderListPageFromRows(
  values: unknown[],
  requestedLimit: number,
): OrderListPage<SellerOrderListRow> {
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
    throw new TypeError("Seller Order list limit is invalid");
  }
  if (values.length > requestedLimit) throw new TypeError("Seller Order list exceeded its limit");
  const rows = values.map((value) => {
    if (!isRecord(value)) throw new TypeError("Seller Order list row is invalid");
    if (typeof value.seller_notes_present !== "boolean") {
      throw new TypeError("Seller Order list notes flag is invalid");
    }
    return {
      ...baseBuyerRow(value),
      sellerNotesPresent: value.seller_notes_present,
      buyerName: optionalText(value.buyer_name, "buyer name", 200),
      buyerDataPurgedAt: optionalDateFromEpochMillis(
        value.buyer_data_purged_at_epoch_millis,
        "buyer purge time",
      ),
      buyerDeletedAt: optionalDateFromEpochMillis(
        value.buyer_deleted_at_epoch_millis,
        "buyer deletion time",
      ),
    };
  });
  const last = rows.at(-1);
  return {
    rows,
    cursor: last && rows.length === requestedLimit
      ? { createdAtEpochMillis: last.createdAt.getTime(), orderId: last.id }
      : null,
  };
}

function summaryPayment(value: Record<string, unknown>, row: BuyerOrderListRow, audience: "buyer" | "seller"): SummaryPayment {
  const payment = value.handoff_payment;
  if (payment == null) {
    return {
      fulfillmentMethod: null,
      handoffHold: row.fulfillmentStatus === "PENDING" || row.fulfillmentStatus === "READY_FOR_PICKUP" ? "UNKNOWN" : null,
      sellerRefundState: null, sellerRefundAmountCents: row.sellerRefundAmountCents, reviewNeeded: false,
    };
  }
  if (!isRecord(payment)) throw new TypeError("Order handoff is invalid");
  const hold = payment.handoff_hold;
  const postage = hold === "POSTAGE" && audience === "seller" && row.fulfillmentStatus === "PENDING"
    && row.paidAt != null && payment.fulfillment_method !== "PICKUP";
  if (hold !== null && hold !== "DEAUTHORIZED" && hold !== "PURGED" && hold !== "CASE" && hold !== "UNKNOWN" && !postage) {
    throw new TypeError("Order handoff reason is invalid");
  }
  const fulfillmentMethod = payment.fulfillment_method;
  if (fulfillmentMethod !== null && fulfillmentMethod !== "SHIPPING" && fulfillmentMethod !== "PICKUP") {
    throw new TypeError("Order handoff method is invalid");
  }
  const unconfirmed = fulfillmentMethod === null
    || (row.fulfillmentStatus === "READY_FOR_PICKUP" && fulfillmentMethod !== "PICKUP");
  // A claim may explicitly mask the summary amount. Never restore it with ??.
  return {
    fulfillmentMethod,
    handoffHold: hold ?? (unconfirmed ? "UNKNOWN" : null),
    ...participantPaymentFromRow(payment),
  };
}

export function buyerOrderSummaryPageFromRows(
  values: unknown[],
  requestedLimit: number,
): OrderListPage<BuyerOrderSummaryRow> {
  const page = buyerOrderListPageFromRows(values, requestedLimit);
  return {
    rows: page.rows.map((row, index) => {
      const value = values[index];
      if (!isRecord(value)) throw new TypeError("Buyer Order summary row is invalid");
      return {
        ...row,
        ...summaryPayment(value, row, "buyer"),
        labelCarrier: optionalText(value.label_carrier, "label carrier", 100),
        labelTrackingNumber: optionalText(
          value.label_tracking_number,
          "label tracking number",
          100,
        ),
        ...summaryItems(value),
      };
    }),
    cursor: page.cursor,
  };
}

export function sellerOrderSummaryPageFromRows(
  values: unknown[],
  requestedLimit: number,
): OrderListPage<SellerOrderSummaryRow> {
  const page = sellerOrderListPageFromRows(values, requestedLimit);
  return {
    rows: page.rows.map((row, index) => {
      const value = values[index];
      if (!isRecord(value)) throw new TypeError("Seller Order summary row is invalid");
      return {
        ...row, ...summaryPayment(value, row, "seller"), ...summaryItems(value),
      };
    }),
    cursor: page.cursor,
  };
}

export function orderCountFromRows(values: unknown[], label: string) {
  if (values.length !== 1 || !isRecord(values[0])) {
    throw new TypeError(`${label} Order count row is invalid`);
  }
  return safeInteger(values[0].value, `${label} count`, 0, MAX_CENTS);
}

export const SELLER_ORDER_LIST_GROUPS = Object.freeze(["ALL", "TO_SHIP", "SENT", "DONE"] as const);
export type SellerOrderListGroup = (typeof SELLER_ORDER_LIST_GROUPS)[number];

export type SellerOrderGroupRow = SellerOrderSummaryRow & Readonly<{
  shipBy: Date | null;
  listGroup: Exclude<SellerOrderListGroup, "ALL">;
}>;

export type SellerOrderGroupCounts = Readonly<Record<SellerOrderListGroup, number>>;

export function sellerOrderGroupPageFromRows(
  values: unknown[],
  requestedLimit: number,
  group: SellerOrderListGroup,
): OrderListPage<SellerOrderGroupRow> {
  const page = sellerOrderSummaryPageFromRows(values, requestedLimit);
  return {
    rows: page.rows.map((row, index) => {
      const value = values[index];
      if (!isRecord(value)) throw new TypeError("Seller Order group row is invalid");
      const listGroup = value.list_group;
      if (listGroup !== "TO_SHIP" && listGroup !== "SENT" && listGroup !== "DONE") {
        throw new TypeError("Seller Order group is invalid");
      }
      if (group !== "ALL" && listGroup !== group) {
        throw new TypeError("Seller Order group page drifted");
      }
      return {
        ...row,
        shipBy: optionalDateFromEpochMillis(value.processing_deadline_epoch_millis, "ship-by time"),
        listGroup,
      };
    }),
    cursor: page.cursor,
  };
}

export function sellerOrderGroupCountsFromRows(values: unknown[]): SellerOrderGroupCounts {
  if (values.length !== 1 || !isRecord(values[0])) {
    throw new TypeError("Seller Order group-count row is invalid");
  }
  const row = values[0];
  const counts = {
    ALL: safeInteger(row.all_count, "all count", 0, MAX_CENTS),
    TO_SHIP: safeInteger(row.to_ship_count, "to-ship count", 0, MAX_CENTS),
    SENT: safeInteger(row.sent_count, "sent count", 0, MAX_CENTS),
    DONE: safeInteger(row.done_count, "done count", 0, MAX_CENTS),
  };
  if (counts.TO_SHIP + counts.SENT + counts.DONE !== counts.ALL) {
    throw new TypeError("Seller Order group counts are inconsistent");
  }
  return counts;
}
