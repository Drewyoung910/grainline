const PLATFORM_FEE_RATE = 0.05;
const MIN_SELLER_TRANSFER_CENTS = 100;
// Room for the card and tax costs taken after payment. Only the smallest
// orders are affected. The real cost comes from the paid charge.
const LATER_COST_ROOM_RATE = 0.07;
const LATER_COST_ROOM_CENTS = 30;

// The paid order writer adds tax to the reviewed merchandise, wrap and shipping amounts.
export type CheckoutLineItem = {
  quantity: number;
  price_data: {
    currency: string;
    tax_behavior: "exclusive";
    unit_amount: number;
    product_data: { name: string; images?: string[]; metadata?: Record<string, string>; tax_code?: string };
  };
};

export type CheckoutAmountInput = {
  itemsSubtotalCents: number;
  shippingAmountCents: number;
  giftWrapCents: number;
};

// Older tabs omit this check. Reviewed amounts can only stop a new checkout.
// The listing and maker profile still determine every line and transfer.
export function checkoutPriceChanged(
  reviewed: { itemsCents: number; wrapCents: number } | undefined,
  itemsSubtotalCents: number,
  giftWrapCents: number,
) {
  return reviewed !== undefined &&
    (reviewed.itemsCents !== itemsSubtotalCents || reviewed.wrapCents !== giftWrapCents);
}

export function calculateCheckoutAmounts({
  itemsSubtotalCents,
  shippingAmountCents,
  giftWrapCents,
}: CheckoutAmountInput) {
  const platformFeeCents = Math.round(itemsSubtotalCents * PLATFORM_FEE_RATE);
  const preTaxTotalCents = itemsSubtotalCents + shippingAmountCents + giftWrapCents;
  const sellerTransferBeforeMinimumCents = preTaxTotalCents - platformFeeCents;

  return {
    platformFeeCents,
    preTaxTotalCents,
    sellerTransferBeforeMinimumCents,
    sellerTransferAmountCents: sellerTransferBeforeMinimumCents,
    belowMinimumSellerTransfer: sellerTransferBeforeMinimumCents
      - Math.ceil(preTaxTotalCents * LATER_COST_ROOM_RATE) - LATER_COST_ROOM_CENTS < MIN_SELLER_TRANSFER_CENTS,
  };
}
