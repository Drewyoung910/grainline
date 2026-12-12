import { formatCurrencyCents } from "./money.ts";

// Database-written notification copy states money as "69.28 USD". Show it the
// way the rest of the site does ("$69.28"). Display-only: stored text, emails
// and exports keep their original wording.
const AMOUNT_WITH_CODE = /\b(\d{1,12})\.(\d{2}) (USD|CAD|EUR|GBP|AUD)\b/g;

export function presentNotificationText(text: string): string {
  return text.replace(AMOUNT_WITH_CODE, (_match, whole: string, fraction: string, code: string) => {
    const cents = Number(whole) * 100 + Number(fraction);
    if (!Number.isSafeInteger(cents)) return _match;
    return formatCurrencyCents(cents, code.toLowerCase());
  });
}
