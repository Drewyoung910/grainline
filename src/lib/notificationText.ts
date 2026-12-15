import { formatCurrencyCents } from "./money.ts";

// Database-written notification copy states money as "69.28 USD". Show it the
// way the rest of the site does ("$69.28"). Display-only: stored text, emails
// and exports keep their original wording.
const AMOUNT_WITH_CODE = /(?<![\w.,\p{Sc}])(\d{1,12}|\d{1,3}(?:,\d{3}){1,3})\.(\d{2}) (USD|CAD|EUR|GBP|AUD)\b/gu;

export function presentNotificationText(text: string): string {
  return text.replace(AMOUNT_WITH_CODE, (_match, whole: string, fraction: string, code: string) => {
    const cents = Number(whole.replaceAll(",", "")) * 100 + Number(fraction);
    if (!Number.isSafeInteger(cents)) return _match;
    return formatCurrencyCents(cents, code.toLowerCase());
  });
}

// A notification is a historical snapshot. The old database templates
// claimed settlement even for a pending refund. Keep the amount and reason
// in both displays without modifying stored records or exported history.
export function presentNotification({ type, title, body }: {
  type: string;
  title: string;
  body: string;
}) {
  if (type === "REFUND_ISSUED") {
    if (title === "Payment refunded" && body === "This payment was refunded because the checkout was no longer eligible to complete.") {
      return { title: "Refund submitted", body: "We couldn’t complete checkout. Check your order for the refund status." };
    }
    if (title === "Refund from maker" && body.startsWith("Your maker issued a refund of ")) {
      body = body.replace("issued a refund", "submitted a refund");
    } else if (title === "Full refund issued" || title === "Partial refund issued") {
      title = title.replace("issued", "approved");
      body = body.replace("has been issued to your original payment method.", "was approved. Check your order for updates.");
    }
  }
  return { title: presentNotificationText(title), body: presentNotificationText(body) };
}
