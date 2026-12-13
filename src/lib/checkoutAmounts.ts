const PLATFORM_FEE_RATE = 0.05;
const MIN_SELLER_TRANSFER_CENTS = 100;

export type CheckoutAmountInput = {
  itemsSubtotalCents: number;
  shippingAmountCents: number;
  giftWrapCents: number;
};

// Older tabs omit this comparison during a rolling deploy. The browser can
// refuse a changed price, but never sets any component of a charge.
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
    belowMinimumSellerTransfer: sellerTransferBeforeMinimumCents < MIN_SELLER_TRANSFER_CENTS,
  };
}
