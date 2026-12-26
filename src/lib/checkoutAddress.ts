import { STATE_CODES, type US_STATES } from "./usStates.ts";

// The form submits trimmed strings. Keep limits in the same units as Zod
// without pulling the server sanitizer or Zod into the checkout bundle.
export const addressLimits = {
  name: 100,
  line1: 200,
  line2: 200,
  city: 100,
  phone: 20,
} as const;

// NFKC can expand a single character into several. Check both sizes before
// sanitization so a unit number at the end of a street can never be clipped.
export function addressFieldFits(value: string, limit: number) {
  return value.length <= limit && value.normalize("NFKC").length <= limit;
}

type AddressField = keyof typeof addressLimits;

export function addressLengthErrors(address: Partial<Record<AddressField, string | null>>) {
  const errors: Partial<Record<AddressField, string>> = {};
  for (const field of Object.keys(addressLimits) as AddressField[]) {
    const value = address[field];
    const limit = addressLimits[field];
    if (value != null && !addressFieldFits(value, limit)) {
      errors[field] = `Shorten this field to fit the ${limit}-character limit. Some characters count as more than one.`;
    }
  }
  return errors;
}

export const usPostalCode = /^\d{5}(-\d{4})?$/;

// Recovery is read-only. Reject malformed snapshots without truncating them
// or reinterpreting which address the buyer agreed to at payment time.
export function validCheckoutDestination(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const address = value as Record<string, unknown>;
  const text = (field: unknown, max: number): field is string =>
    typeof field === "string" && field.length <= max && !/[\r\n\u0085\u2028\u2029]/u.test(field);
  return (["name", "line1", "city"] as const).every(key => {
    const field = address[key];
    return text(field, addressLimits[key]) && field.trim().length > 0;
  }) && (["line2", "phone"] as const).every(key =>
    address[key] == null || text(address[key], addressLimits[key])
  ) && STATE_CODES.has(address.state as typeof US_STATES[number]["code"]) &&
    typeof address.postalCode === "string" && usPostalCode.test(address.postalCode);
}
