const DEFAULT_STATEMENT_DESCRIPTOR_SUFFIX = "GRAINLINE";
const MAX_STATEMENT_DESCRIPTOR_SUFFIX_LENGTH = 22;

export function stripeStatementDescriptorSuffix(displayName: string | null | undefined) {
  const normalized = (displayName ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_STATEMENT_DESCRIPTOR_SUFFIX_LENGTH)
    .trim();

  // Stripe needs at least one letter here. A shop called "1776" would otherwise
  // send digits only, which Stripe can refuse at checkout.
  return /[A-Z]/.test(normalized) ? normalized : DEFAULT_STATEMENT_DESCRIPTOR_SUFFIX;
}
