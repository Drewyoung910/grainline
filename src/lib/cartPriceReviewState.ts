import { z } from "zod";

// Quotes compare one shop. Payment creation compares the complete cart
// before each shop, including any earlier shop that has reserved stock.
export const reviewedCartSchema = z.array(z.object({
  id: z.string().min(1).max(191),
  quantity: z.number().int().min(1).max(99),
  priceVersion: z.number().int().positive(),
})).min(1).max(50);

type ReviewedLine = z.infer<typeof reviewedCartSchema>[number];

export function cartReviewChanged(reviewed: readonly ReviewedLine[], items: readonly ReviewedLine[]) {
  if (reviewed.length !== items.length) return true;
  const lines = new Map(reviewed.map(line => [line.id, line]));
  if (lines.size !== reviewed.length) return true;
  return items.some(item => {
    const seen = lines.get(item.id);
    return !seen || seen.quantity !== item.quantity || seen.priceVersion !== item.priceVersion;
  });
}

export type CartPriceReview = Readonly<{
  oldPriceCents: number;
  newPriceCents: number;
  oldPriceVersion: number;
  newPriceVersion: number;
}>;

export function cartPriceReviewState(input: CartPriceReview): CartPriceReview | null {
  if (
    input.oldPriceCents === input.newPriceCents
    && input.oldPriceVersion === input.newPriceVersion
  ) {
    return null;
  }
  return Object.freeze({ ...input });
}
