import { formatCurrencyCents } from "./money.ts";

// Database-written notification copy states money as "69.28 USD". Show it the
// way the rest of the site does ("$69.28"). Display-only: stored text, emails
// and exports keep their original wording.
const AMOUNT_WITH_CODE = /(?<![\w.,\p{Sc}])(\d{1,12}|\d{1,3}(?:,\d{3}){1,3})\.(\d{2}) (USD|CAD|EUR|GBP|AUD)\b/gu;

// The notification RPC supplies these strings without a settlement status.
// Only adapt refund events. Quoted text in a message must remain intact.
function refundEventText(text: string): string {
  switch (text) {
    case "Payment refunded":
    case "Refund issued":
      return "Refund started";
    case "Your refund has been issued.":
      return "We started a refund for your order.";
    case "This payment was refunded because the checkout was no longer eligible to complete.":
    case "Your payment was refunded because this order could not be completed.":
      return "We started a refund because checkout could not be completed.";
    case "Full refund issued":
    case "Partial refund issued":
      return text.replace("issued", "approved");
    default:
      if (text.startsWith("A partial refund ") || text.startsWith("A full refund ")) {
        return text.replace(/ has been issued to your original payment method\.$/, " was approved for your case.");
      }
      return text.replace(/^Your maker issued a refund of /, "Your maker started a refund of ");
  }
}

export function presentNotificationText(text: string, type?: string): string {
  if (type === "REFUND_ISSUED") text = refundEventText(text);
  return text.replace(AMOUNT_WITH_CODE, (_match, whole: string, fraction: string, code: string) => {
    const cents = Number(whole.replaceAll(",", "")) * 100 + Number(fraction);
    if (!Number.isSafeInteger(cents)) return _match;
    return formatCurrencyCents(cents, code.toLowerCase());
  });
}
