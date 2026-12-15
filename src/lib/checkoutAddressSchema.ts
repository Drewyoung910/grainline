import { z } from "zod";
import { normalizeCheckoutShippingAddress } from "./addressFields.ts";
import { addressFieldFits, addressLimits, usPostalCode } from "./checkoutAddress.ts";

function addressText(limit: number) {
  return z.string().refine(value => addressFieldFits(value, limit), "Address field is too long.");
}

// Quotes and payments use two-letter codes. Address book clients can also
// supply a complete state name, resolved before storing the same code.
function addressSchema(state: z.ZodString) {
  return z.object({
    name: addressText(addressLimits.name),
    line1: addressText(addressLimits.line1),
    line2: addressText(addressLimits.line2).nullish(),
    city: addressText(addressLimits.city),
    state,
    postalCode: z.string().regex(usPostalCode),
    phone: addressText(addressLimits.phone).nullish(),
  }).transform(normalizeCheckoutShippingAddress)
    .refine(address => Boolean(address.state), { path: ["state"], message: "Select a valid US state." })
    .refine(address => Boolean(address.name && address.line1 && address.city), "Shipping address is incomplete.");
}

export const checkoutAddressSchema = addressSchema(z.string().length(2));
export const savedAddressSchema = addressSchema(z.string().max(50));
