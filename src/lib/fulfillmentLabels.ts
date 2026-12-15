import type { FulfillmentStatus } from "@prisma/client";

// Neutral wording for staff screens.
export const FULFILLMENT_STATUS_LABELS: Record<FulfillmentStatus, string> = {
  PENDING: "Not shipped",
  READY_FOR_PICKUP: "Ready for pickup",
  PICKED_UP: "Picked up",
  SHIPPED: "Shipped",
  DELIVERED: "Delivered",
};

export type FulfillmentLabelAudience = "buyer" | "seller" | "staff";

// One name per state for each audience. An unshipped paid order is
// "Preparing" to the buyer (in-stock pieces are already made, so not "being
// made") and a task for the maker: "To ship", or "To get ready" for pickup.
// "Pending" is avoided everywhere: it reads as a pending payment.
export function fulfillmentStatusLabel(
  status: FulfillmentStatus | string | null | undefined,
  options: { audience?: FulfillmentLabelAudience; pickup?: boolean } = {},
): string {
  const key = (status ?? "PENDING") as FulfillmentStatus;
  const audience = options.audience ?? "staff";
  if (key === "PENDING") {
    if (audience === "buyer") return "Preparing";
    if (audience === "seller") return options.pickup ? "To get ready" : "To ship";
  }
  return FULFILLMENT_STATUS_LABELS[key] ?? FULFILLMENT_STATUS_LABELS.PENDING;
}

// Keep shipment history independent of address retention. A carrier title,
// free postage or an absent street cannot establish a pickup agreement.
export function participantFulfillmentMethod(order: {
  fulfillmentMethod: "SHIPPING" | "PICKUP" | null;
  fulfillmentStatus: FulfillmentStatus;
  shipToLine1: string | null;
}): "SHIPPING" | "PICKUP" | null {
  if (order.fulfillmentStatus === "READY_FOR_PICKUP" && order.fulfillmentMethod !== "PICKUP") return null;
  if (order.fulfillmentMethod != null) return order.fulfillmentMethod;
  switch (order.fulfillmentStatus) {
    case "SHIPPED":
    case "DELIVERED": return "SHIPPING";
    case "PICKED_UP": return "PICKUP";
    case "PENDING": return order.shipToLine1?.trim() ? "SHIPPING" : null;
    default: return null;
  }
}

// Display only. A legacy rate name can mention pickup even for a shipment.
export function fulfillmentChargeLabel(method: "SHIPPING" | "PICKUP" | null, title: string | null) {
  if (method === "PICKUP") return "Local pickup";
  if (method === null) return "Delivery option";
  return title ? "Shipping · " + title : "Shipping";
}
