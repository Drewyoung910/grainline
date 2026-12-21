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
  // Checkout writes this before the maker has done any preparation. Adapt
  // only the exact buyer-facing form so the shop name is preserved and other
  // user-authored text remains unchanged.
  if (type === "NEW_ORDER" && text.startsWith("Your order from ") && text.endsWith(" is being prepared")) {
    text = text.replace(/ is being prepared$/, " was confirmed.");
  }
  // A pickup-ready or shipped event records a maker action; it is not proof
  // of the buyer's current plans or a carrier's latest state.
  if (type === "ORDER_SHIPPED") {
    if (text === "Ready for pickup!") return "Order marked ready for pickup";
    if (text === "Your order is ready for pickup.") {
      return "Message your maker to arrange a pickup time.";
    }
    if (text === "Your piece is on its way!") return "Order marked as shipped";
    if (text === "Your order has been shipped") return "Check your order for shipping updates.";
    if (text === "View your order to track each package.") return "Check your order for package tracking.";
    if (text.startsWith("Shipped via ")) return `Carrier: ${text.slice("Shipped via ".length)}`;
  }
  if (type === "REFUND_ISSUED") text = refundEventText(text);
  return text.replace(AMOUNT_WITH_CODE, (_match, whole: string, fraction: string, code: string) => {
    const cents = Number(whole.replaceAll(",", "")) * 100 + Number(fraction);
    if (!Number.isSafeInteger(cents)) return _match;
    return formatCurrencyCents(cents, code.toLowerCase());
  });
}
