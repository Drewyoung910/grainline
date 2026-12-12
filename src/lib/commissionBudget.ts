import { DEFAULT_CURRENCY, formatCurrencyCents } from "./money.ts";

export function formatCommissionBudgetRange(
  minCents: number | null | undefined,
  maxCents: number | null | undefined,
  currency: string | null | undefined = DEFAULT_CURRENCY,
) {
  // Older rows can hold 0, which means no budget was given.
  const min = minCents || null;
  const max = maxCents || null;
  // Budgets are rough, so whole dollars drop the ".00" ($400–$900).
  const money = (cents: number) => formatCurrencyCents(cents, currency).replace(/\.00$/u, "");
  if (min != null && max != null) {
    return `${money(min)}\u2013${money(max)}`;
  }
  if (min != null) return `From ${money(min)}`;
  if (max != null) return `Up to ${money(max)}`;
  return null;
}
