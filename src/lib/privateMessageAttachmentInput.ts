import { sanitizeText, truncateText } from "./sanitize.ts";
import { codePointLength } from "./textLength.ts";

export const PRIVATE_MESSAGE_ENDPOINT = "messagePrivateImage";
export const PRIVATE_MESSAGE_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const PRIVATE_MESSAGE_INPUT_MAX_BYTES = 4 * 1024 * 1024;
export const PRIVATE_MESSAGE_STORED_MAX_BYTES = 8 * 1024 * 1024;
export const PRIVATE_MESSAGE_MAX_ATTACHMENTS = 6;

export type PendingPrivateMessageAttachment = { key: string; name: string | null };
export type PrivateMessageAttachmentMetadata = {
  id: string;
  messageId: string;
  originalName: string | null;
  contentType: string;
  byteSize: number;
};

export function parsePrivateMessageAttachment(value: unknown, messageId: string): PrivateMessageAttachmentMetadata | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !/^[A-Za-z0-9._:-]{1,191}$/.test(row.id) || row.messageId !== messageId
    || (row.originalName !== null && (typeof row.originalName !== "string" || codePointLength(row.originalName) > 200))
    || typeof row.contentType !== "string" || !(PRIVATE_MESSAGE_IMAGE_TYPES as readonly string[]).includes(row.contentType)
    || typeof row.byteSize !== "number" || !Number.isInteger(row.byteSize)
    || row.byteSize <= 0 || row.byteSize > PRIVATE_MESSAGE_STORED_MAX_BYTES) return undefined;
  return { id: row.id, messageId, originalName: row.originalName as string | null, contentType: row.contentType, byteSize: row.byteSize };
}

export function privateMessageKeyMatches(key: string, clerkSegment: string, conversationId: string): boolean {
  const parts = key.split("/");
  return key.length <= 500 && !key.includes("..") && !/[\u0000-\u001f\u007f]/.test(key)
    && parts.length === 4 && parts[0] === PRIVATE_MESSAGE_ENDPOINT && parts[1] === clerkSegment
    && parts[2] === conversationId && /^[A-Za-z0-9._-]+\.(?:jpg|png|webp)$/.test(parts[3]);
}

// Reject the whole submit, rather than silently dropping an invalid file or
// accepting the former public {url,type} payload alongside private keys.
export function parsePendingPrivateMessageAttachments(raw: string): PendingPrivateMessageAttachment[] | null {
  if (!raw.trim()) return [];
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(value) || value.length > PRIVATE_MESSAGE_MAX_ATTACHMENTS) return null;
  const keys = new Set<string>();
  const result: PendingPrivateMessageAttachment[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)
      || Object.keys(item).some(key => key !== "key" && key !== "name")
      || typeof item.key !== "string" || item.key.length > 500
      || !item.key.startsWith(`${PRIVATE_MESSAGE_ENDPOINT}/`) || keys.has(item.key)
      || (item.name !== null && item.name !== undefined && typeof item.name !== "string")) return null;
    if (typeof item.name === "string" && codePointLength(item.name) > 200) return null;
    keys.add(item.key);
    // Older pickers sliced UTF-16 and could leave an unpaired surrogate.
    // Apply the storage bound after normalization as well as on input.
    const cleaned = typeof item.name === "string"
      ? sanitizeText(item.name.replace(/\p{Surrogate}/gu, "�")).replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
      : "";
    result.push({ key: item.key, name: truncateText(cleaned, 200).trim() || null });
  }
  return result;
}
