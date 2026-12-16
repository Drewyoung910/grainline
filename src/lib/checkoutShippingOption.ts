import { shippingServiceTitle } from "./shippingRateBounds.ts";
import type { SelectedShippingRate } from "../types/checkout";
export function checkoutShippingOption(rate: SelectedShippingRate, currency: string) {
  return {
    shipping_rate_data: {
      type: "fixed_amount" as const,
      fixed_amount: { amount: rate.amountCents, currency },
      display_name: shippingServiceTitle(rate),
      tax_behavior: "exclusive" as const,
      metadata: {
        objectId: rate.objectId,
        estDays: rate.estDays === null ? "" : String(rate.estDays),
      },
    },
  };
}
