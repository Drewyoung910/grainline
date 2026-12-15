export type CartGiftSelection = Readonly<{
  giftNote: string;
  giftWrapping: boolean;
}>;

export function effectiveCartGiftSelection(
  selection: CartGiftSelection | undefined,
  offersGiftWrapping: boolean,
): CartGiftSelection {
  return Object.freeze({
    giftNote: selection?.giftNote ?? "",
    giftWrapping: offersGiftWrapping && selection?.giftWrapping === true,
  });
}

// The predecessor paid-order writer requires an explicit stored price.
// Preserve null in reservation snapshots and hide unsupported offers instead.
export function canOfferGiftWrapping(seller: {
  offersGiftWrapping?: boolean | null;
  giftWrappingPriceCents?: number | null;
} | null | undefined): boolean {
  const cents = seller?.giftWrappingPriceCents;
  return seller?.offersGiftWrapping === true && cents != null && Number.isSafeInteger(cents) && cents >= 0;
}
