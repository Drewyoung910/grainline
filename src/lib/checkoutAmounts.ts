const PLATFORM_FEE_RATE = 0.05;
const MIN_SELLER_TRANSFER_CENTS = 100;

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
