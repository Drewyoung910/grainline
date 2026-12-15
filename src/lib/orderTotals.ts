type OrderTotalItem = {
  priceCents: number;
  quantity: number;
};

export type OrderTotalInput = {
  chargedTotalCents?: number | null;
  itemsSubtotalCents?: number | null;
  shippingAmountCents?: number | null;
  taxAmountCents?: number | null;
  giftWrappingPriceCents?: number | null;
  items?: readonly OrderTotalItem[];
};

export function orderItemsSubtotalCents(order: OrderTotalInput) {
  if (order.itemsSubtotalCents != null && order.itemsSubtotalCents > 0) {
    return order.itemsSubtotalCents;
  }

  return order.items?.reduce((sum, item) => sum + item.priceCents * item.quantity, 0) ?? 0;
}

export function orderTotalCents(
  order: OrderTotalInput,
  opts: { itemsSubtotalCents?: number } = {},
) {
  if (
    order.chargedTotalCents != null
    && Number.isSafeInteger(order.chargedTotalCents)
    && order.chargedTotalCents >= 0
  ) {
    return order.chargedTotalCents;
  }
  const itemsSubtotalCents = opts.itemsSubtotalCents ?? orderItemsSubtotalCents(order);
  return (
    itemsSubtotalCents +
    (order.shippingAmountCents ?? 0) +
    (order.taxAmountCents ?? 0) +
    (order.giftWrappingPriceCents ?? 0)
  );
}

// A participant list includes at most five checkout snapshots. Reconstruct a
// missing subtotal only if every line is present and the total is exact.
export function orderTotalCentsForSummary(order: OrderTotalInput & {
  itemCount: number;
  items: readonly OrderTotalItem[];
}): number | null {
  if (!order.itemsSubtotalCents && (!order.itemCount || order.items.length !== order.itemCount)) {
    return null;
  }
  const total = orderTotalCents(order);
  return Number.isSafeInteger(total) ? total : null;
}

// Queue rows have only a sample of item titles. Never reconstruct the
// subtotal from them or present a missing subtotal as a verified total.
export function staffTotalWarning(order: Omit<OrderTotalInput, "items">) {
  if (!order.itemsSubtotalCents) return "Missing subtotal";
  if (order.chargedTotalCents != null &&
      orderTotalCents({ ...order, chargedTotalCents: null }) !== order.chargedTotalCents) {
    return "Check totals";
  }
  return null;
}
