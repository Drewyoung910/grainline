import { createHash } from "node:crypto";

type CheckoutAddress = {
  name: string; line1: string; line2?: string | null; city: string; state: string; postalCode: string;
};
type CustomerParams = {
  email?: string;
  name: string;
  shipping: { name: string; address: {
    line1: string; line2?: string; city: string; state: string; postal_code: string; country: "US";
  } };
  tax: { validate_location: "immediately" };
};
export type TaxCustomerStripeClient = { customers: {
  create: (params: CustomerParams, options: { idempotencyKey: string; timeout: number; maxNetworkRetries: number }) =>
    Promise<{ id: string }>;
} };

export const TAX_ADDRESS_REJECTED_MESSAGE =
  "We couldn’t work out sales tax for this delivery address. Check the street, city, state and ZIP, then try again.";

/**
 * Checkout taxes a sale by the card's billing address unless its customer has
 * a shipping address. This gives Stripe the delivery address the buyer
 * confirmed. The customer is never updated, so a second tab with another
 * address cannot change the tax on an open checkout.
 * Returns null when Stripe cannot place the address.
 */
export async function createCheckoutTaxCustomer(
  { buyerId, email, address }: { buyerId: string; email?: string | null; address: CheckoutAddress },
  stripe: TaxCustomerStripeClient,
): Promise<string | null> {
  const params: CustomerParams = {
    ...(email ? { email } : {}),
    name: address.name,
    shipping: {
      name: address.name,
      address: {
        line1: address.line1,
        ...(address.line2 ? { line2: address.line2 } : {}),
        city: address.city,
        state: address.state,
        postal_code: address.postalCode,
        country: "US",
      },
    },
    tax: { validate_location: "immediately" },
  };
  // The same buyer and address reuse one customer for a day, across shops and retries.
  const key = createHash("sha256").update(JSON.stringify([buyerId, params])).digest("hex");
  try {
    const customer = await stripe.customers.create(params, {
      idempotencyKey: `checkout-tax-customer:${key}`, timeout: 8_000, maxNetworkRetries: 0,
    });
    if (!/^cus_[A-Za-z0-9]+$/.test(customer.id)) throw new Error("Stripe returned an invalid customer");
    return customer.id;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "customer_tax_location_invalid") return null;
    throw error;
  }
}
