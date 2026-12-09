export function sellerOnboardingCanComplete(input: Readonly<{
  stripeReady: boolean;
  listingCount: number;
  deliveryReady: boolean;
}>): boolean {
  return input.stripeReady && input.listingCount > 0 && input.deliveryReady;
}
