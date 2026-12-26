import { extractRouteId } from "./publicPaths.ts";
import { MESSAGE_POLL_LIMIT } from "./messagePolling.ts";
import { sanitizeText, truncateText } from "./sanitize.ts";
import { isR2PublicUrl } from "./urlValidation.ts";
import { parsePrivateMessageAttachment, type PrivateMessageAttachmentMetadata } from "./privateMessageAttachmentInput.ts";

export type FileMessageBody = {
  kind: "file";
  url: string;
  name: string | null;
  type: string | null;
};

export type CommissionInterestMessageBody = {
  commissionId?: string;
  commissionTitle?: string;
  sellerName?: string;
  budgetMinCents?: number | null;
  budgetMaxCents?: number | null;
  timeline?: string | null;
};

export type CustomOrderRequestMessageBody = {
  description?: string;
  dimensions?: string | null;
  budget?: number | null;
  timelineLabel?: string | null;
  listingTitle?: string | null;
};

export type CustomOrderLinkMessageBody = {
  listingId?: string;
  title?: string;
  priceCents?: number;
  currency?: string;
};

export type ThreadMessageEventMessage = {
  id: string;
  senderId: string;
  recipientId: string;
  body: string;
  kind?: string | null;
  isSystemMessage?: boolean | null;
  contextListing?: { id: string; title: string } | null;
  createdAt: string;
  readAt?: string | null;
  attachment?: PrivateMessageAttachmentMetadata;
};

// Account removal replaces the body but intentionally retains the original
// kind for the immutable conversation record.
export const DELETED_MESSAGE_BODY = "[Message deleted]";

const MAX_FILE_MESSAGE_URL_LENGTH = 1000;
const MAX_FILE_MESSAGE_NAME_LENGTH = 200;
const MAX_FILE_MESSAGE_TYPE_LENGTH = 100;
const MAX_STRUCTURED_MESSAGE_SHORT_TEXT_LENGTH = 200;
const MAX_STRUCTURED_MESSAGE_BODY_LENGTH = 5000;
const MAX_STRUCTURED_MESSAGE_CURRENCY_LENGTH = 10;
const FILE_MESSAGE_CONTROL_CHARS = /[\u0000-\u001F\u007F]/g;
const LEGACY_PUBLIC_ATTACHMENT_URL = /^https:\/\/.+\.(?:png|jpe?g|gif|webp|avif|pdf)$/i;

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function optionalCleanNullableString(value: unknown, maxLength: number): string | null | undefined {
  if (value === null) return null;
  if (value === undefined) return undefined;
  if (typeof value !== "string") return undefined;
  const cleaned = truncateText(sanitizeText(value).replace(FILE_MESSAGE_CONTROL_CHARS, ""), maxLength).trim();
  return cleaned || null;
}

function cleanMessageText(text: string): string {
  // A thread renders with pre-wrap. Keep line breaks and tabs, unlike labels.
  return truncateText(
    sanitizeText(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ""),
    MAX_STRUCTURED_MESSAGE_BODY_LENGTH,
  ).trim();
}

function streamMessageBody(body: string, kind: unknown): string {
  if (body === DELETED_MESSAGE_BODY) return body;
  // The same field-level parsers handle cards on first render, poll and stream.
  // Cleaning a serialized JSON envelope first can change escaped text or URLs.
  if (kind === "commission_interest_card" || kind === "custom_order_request" || kind === "custom_order_link") {
    return parseJsonRecord(body) ? body : "";
  }
  if (body.trimStart().startsWith("{") && parseFileMessageBody(body)) return body;
  return cleanMessageText(body);
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optionalNullableNumber(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (value === undefined) return undefined;
  return optionalNumber(value);
}

function publicRouteId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return extractRouteId(value) === value ? value : undefined;
}

export function parseFileMessageBody(
  raw: string,
  isAllowedUrl: (url: string) => boolean = isR2PublicUrl,
): FileMessageBody | null {
  const obj = parseJsonRecord(raw);
  if (!obj || obj.kind !== "file" || typeof obj.url !== "string" || !obj.url.trim()) return null;
  const url = obj.url.trim();
  if (url.length > MAX_FILE_MESSAGE_URL_LENGTH || !isAllowedUrl(url)) return null;
  return {
    kind: "file",
    url,
    name: optionalCleanNullableString(obj.name, MAX_FILE_MESSAGE_NAME_LENGTH) ?? null,
    type: optionalCleanNullableString(obj.type, MAX_FILE_MESSAGE_TYPE_LENGTH) ?? null,
  };
}

export function isLegacyPublicAttachmentMessageBody(raw: string): boolean {
  if (parseFileMessageBody(raw)) return true;
  const candidate = raw.trim();
  return LEGACY_PUBLIC_ATTACHMENT_URL.test(candidate) && isR2PublicUrl(candidate);
}

export function parseCommissionInterestMessageBody(raw: string): CommissionInterestMessageBody {
  const obj = parseJsonRecord(raw);
  if (!obj) return {};
  return {
    commissionId: publicRouteId(obj.commissionId),
    commissionTitle: optionalCleanNullableString(obj.commissionTitle, MAX_STRUCTURED_MESSAGE_SHORT_TEXT_LENGTH) ?? undefined,
    sellerName: optionalCleanNullableString(obj.sellerName, MAX_STRUCTURED_MESSAGE_SHORT_TEXT_LENGTH) ?? undefined,
    budgetMinCents: optionalNullableNumber(obj.budgetMinCents),
    budgetMaxCents: optionalNullableNumber(obj.budgetMaxCents),
    timeline: optionalCleanNullableString(obj.timeline, MAX_STRUCTURED_MESSAGE_SHORT_TEXT_LENGTH),
  };
}

export function parseCustomOrderRequestMessageBody(raw: string): CustomOrderRequestMessageBody {
  const obj = parseJsonRecord(raw);
  if (!obj) return {};
  return {
    description: typeof obj.description === "string" ? cleanMessageText(obj.description) || undefined : undefined,
    dimensions: optionalCleanNullableString(obj.dimensions, MAX_STRUCTURED_MESSAGE_SHORT_TEXT_LENGTH),
    budget: optionalNullableNumber(obj.budget),
    timelineLabel: optionalCleanNullableString(obj.timelineLabel, MAX_STRUCTURED_MESSAGE_SHORT_TEXT_LENGTH),
    listingTitle: optionalCleanNullableString(obj.listingTitle, MAX_STRUCTURED_MESSAGE_SHORT_TEXT_LENGTH),
  };
}

// The inbox, thread, and maker form must agree about whether a stored envelope
// still contains enough context to present as a request.
export function hasCommissionContext(card: CommissionInterestMessageBody): boolean {
  return Boolean(card.commissionId || card.commissionTitle);
}

export function hasCustomRequestContext(req: CustomOrderRequestMessageBody): boolean {
  return Boolean(
    req.description
    || req.dimensions
    || req.listingTitle
    || req.timelineLabel
    || req.budget != null
  );
}

export function parseCustomOrderLinkMessageBody(raw: string): CustomOrderLinkMessageBody {
  const obj = parseJsonRecord(raw);
  if (!obj) return {};
  return {
    listingId: publicRouteId(obj.listingId),
    title: optionalCleanNullableString(obj.title, MAX_STRUCTURED_MESSAGE_SHORT_TEXT_LENGTH) ?? undefined,
    priceCents: optionalNumber(obj.priceCents),
    currency: optionalCleanNullableString(obj.currency, MAX_STRUCTURED_MESSAGE_CURRENCY_LENGTH) ?? undefined,
  };
}

function parseThreadMessage(value: unknown): ThreadMessageEventMessage | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  if (
    typeof obj.id !== "string" ||
    typeof obj.senderId !== "string" ||
    typeof obj.recipientId !== "string" ||
    typeof obj.body !== "string" ||
    typeof obj.createdAt !== "string"
  ) {
    return null;
  }
  return {
    id: obj.id,
    senderId: obj.senderId,
    recipientId: obj.recipientId,
    body: streamMessageBody(obj.body, obj.kind),
    kind: typeof obj.kind === "string" || obj.kind === null ? obj.kind : undefined,
    isSystemMessage: typeof obj.isSystemMessage === "boolean" || obj.isSystemMessage === null
      ? obj.isSystemMessage
      : undefined,
    contextListing: parseContextListing(obj.contextListing),
    createdAt: obj.createdAt,
    readAt: typeof obj.readAt === "string" || obj.readAt === null ? obj.readAt : undefined,
    attachment: parsePrivateMessageAttachment(obj.attachment, obj.id),
  };
}

function parseContextListing(value: unknown): { id: string; title: string } | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const obj = value as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id || obj.id.length > 200) return undefined;
  const title = optionalCleanNullableString(obj.title, MAX_STRUCTURED_MESSAGE_SHORT_TEXT_LENGTH);
  if (!title) return undefined;
  return { id: obj.id, title };
}

export function parseThreadMessagesEvent(raw: string): ThreadMessageEventMessage[] | null {
  const obj = parseJsonRecord(raw);
  if (obj?.type !== "messages" || !Array.isArray(obj.messages)) return null;
  return parseThreadBatch(obj.messages);
}

// A partial page is not a cursor. Advancing past one malformed row would make
// the client skip it permanently on the next reconnect or history request.
function parseThreadBatch(value: unknown): ThreadMessageEventMessage[] | null {
  if (!Array.isArray(value) || value.length > MESSAGE_POLL_LIMIT) return null;
  const messages: ThreadMessageEventMessage[] = [];
  const ids = new Set<string>();
  for (const row of value) {
    const message = parseThreadMessage(row);
    if (!message || !message.id || ids.has(message.id) || !Number.isFinite(Date.parse(message.createdAt))) {
      return null;
    }
    ids.add(message.id);
    messages.push(message);
  }
  return messages;
}

export function parseThreadPage(value: unknown): {
  messages: ThreadMessageEventMessage[];
  hasMoreBefore: boolean;
} | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const page = value as Record<string, unknown>;
  if (page.ok !== true || page.error != null || typeof page.hasMoreBefore !== "boolean") return null;
  const messages = parseThreadBatch(page.messages);
  if (!messages || (page.hasMoreBefore && messages.length === 0)) return null;
  return { messages, hasMoreBefore: page.hasMoreBefore };
}
