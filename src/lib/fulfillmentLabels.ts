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

// Legacy orders can lack a method. A recorded milestone is stronger display
// evidence than a rate name or an address that may have since been removed.
// Receipt eligibility still uses the original method.
export function recordedFulfillmentMethod(order: {
  fulfillmentMethod: "SHIPPING" | "PICKUP" | null;
  fulfillmentStatus: FulfillmentStatus;
}) {
  if (order.fulfillmentMethod !== null) return order.fulfillmentMethod;
  switch (order.fulfillmentStatus) {
    case "SHIPPED":
    case "DELIVERED":
      return "SHIPPING";
    case "READY_FOR_PICKUP":
    case "PICKED_UP":
      return "PICKUP";
    default:
      return null;
  }
}
