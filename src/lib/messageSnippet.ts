import {
  DELETED_MESSAGE_BODY,
  hasCommissionContext,
  hasCustomRequestContext,
  parseCommissionInterestMessageBody,
  parseCustomOrderLinkMessageBody,
  parseCustomOrderRequestMessageBody,
  parseFileMessageBody,
} from "./messageBodies.ts";

function isImageUrl(s: string) {
  return /^https?:\/\/.+\.(png|jpe?g|gif|webp|avif)$/i.test(s.trim());
}
function isPdfUrl(s: string) {
  return /^https?:\/\/.+\.pdf$/i.test(s.trim());
}

export function formatSnippet(body?: string | null, kind?: string | null) {
  const txt = (body ?? "").toString();
  if (txt === DELETED_MESSAGE_BODY) return txt;
  if (kind === "commission_interest_card") {
    return hasCommissionContext(parseCommissionInterestMessageBody(txt))
      ? "Interested in your commission"
      : "Request details unavailable";
  }
  if (kind === "custom_order_request") {
    return hasCustomRequestContext(parseCustomOrderRequestMessageBody(txt))
      ? "Custom order request"
      : "Request details unavailable";
  }
  if (kind === "custom_order_link") {
    return parseCustomOrderLinkMessageBody(txt).listingId
      ? "Custom listing ready"
      : "Custom listing link unavailable";
  }
  if (!txt) return "No messages yet";

  const f = parseFileMessageBody(txt.trim());
  if (f) {
    const isImg = (f.type?.startsWith("image/") ?? false) || isImageUrl(f.url);
    if (isImg) return "Photo";
    if (f.type === "application/pdf" || isPdfUrl(f.url)) return f.name ?? "PDF";
    return f.name ?? "Attachment";
  }

  // A file the parser refuses, such as one on a retired host, is stored JSON.
  if (kind === "file") return "Attachment";

  if (isImageUrl(txt)) return "Photo";
  if (isPdfUrl(txt)) return "PDF";
  return txt;
}
