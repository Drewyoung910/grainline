import { GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { findOwnedDirectUploadForKey } from "@/lib/directUploadLifecycle";
import { privateR2BucketName, r2 } from "@/lib/r2";
import { uploadKeyUserSegment } from "@/lib/uploadKey";
import { uploadFileSignatureMatches, uploadContentTypeMatches } from "@/lib/uploadVerificationToken";
import {
  PRIVATE_MESSAGE_ENDPOINT, PRIVATE_MESSAGE_IMAGE_TYPES, PRIVATE_MESSAGE_STORED_MAX_BYTES,
  privateMessageKeyMatches, parsePrivateMessageAttachment, type PrivateMessageAttachmentMetadata,
} from "@/lib/privateMessageAttachmentInput";

type Client = Pick<Prisma.TransactionClient, "$queryRaw">;

// An explicit compatible-app cutover: do not offer an unusable upload button
// before the private catalog and non-public bucket have been accepted.
export function privateMessageAttachmentsEnabled(): boolean {
  return process.env.MESSAGE_PRIVATE_ATTACHMENTS_ENABLED === "true";
}

export async function recordPrivateMessageUpload(userId: string, conversationId: string, key: string, contentType: string, size: number) {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT public.grainline_direct_upload_record_private_message(${userId},${conversationId},${key},${contentType},${size}::integer) AS id
  `;
  if (rows.length !== 1 || !rows[0].id) throw new Error("Private upload was not recorded");
}

export async function verifyPrivateMessageUpload(userId: string, clerkId: string, conversationId: string, key: string): Promise<string | null> {
  if (!privateMessageKeyMatches(key, uploadKeyUserSegment(clerkId), conversationId)) return null;
  const source = await findOwnedDirectUploadForKey({ userId, key });
  if (!source || source.endpoint !== PRIVATE_MESSAGE_ENDPOINT || source.storageClass !== "PRIVATE"
    || source.publicUrl !== null || source.status !== "VERIFIED"
    || !(PRIVATE_MESSAGE_IMAGE_TYPES as readonly string[]).includes(source.contentType)
    || source.expectedSize <= 0 || source.expectedSize > PRIVATE_MESSAGE_STORED_MAX_BYTES) return null;
  const head = await r2.send(new HeadObjectCommand({ Bucket: privateR2BucketName(), Key: key }));
  if (head.ContentLength !== source.expectedSize || !uploadContentTypeMatches(head.ContentType, source.contentType)) return null;
  const object = await r2.send(new GetObjectCommand({ Bucket: privateR2BucketName(), Key: key, Range: "bytes=0-511" }));
  const bytes = await object.Body?.transformToByteArray();
  return bytes && uploadFileSignatureMatches(bytes, source.contentType) ? source.id : null;
}

export async function sendPrivateMessageAttachment(db: Client, userId: string, conversationId: string, uploadId: string, name: string | null, listingId: string | null) {
  const rows = await db.$queryRaw<Array<{ messageId: string; recipientId: string; sentAt: Date; firstResponseSet: boolean }>>`
    SELECT * FROM public.grainline_message_attachment_send(${userId},${conversationId},${uploadId},${name},${listingId})
  `;
  if (rows.length !== 1 || typeof rows[0].messageId !== "string" || typeof rows[0].recipientId !== "string"
    || !(rows[0].sentAt instanceof Date) || !Number.isFinite(rows[0].sentAt.getTime())
    || typeof rows[0].firstResponseSet !== "boolean") throw new TypeError("Invalid private attachment result");
  return rows[0];
}

export async function privateMessageAttachmentMetadata(db: Client, userId: string, conversationId: string, messageIds: string[]) {
  if (messageIds.length === 0) return [];
  if (messageIds.length > 201) throw new TypeError("Attachment page exceeds message bound");
  const rows = await db.$queryRaw<PrivateMessageAttachmentMetadata[]>`
    SELECT * FROM public.grainline_message_attachment_metadata(${userId},${conversationId},${messageIds}::text[])
  `;
  const seen = new Set<string>();
  return rows.map(row => {
    const parsed = parsePrivateMessageAttachment(row, row?.messageId);
    if (!parsed || !messageIds.includes(parsed.messageId) || seen.has(parsed.messageId))
      throw new TypeError("Invalid private attachment metadata");
    seen.add(parsed.messageId);
    return parsed;
  });
}

export async function readPrivateMessageAttachment(userId: string, conversationId: string, attachmentId: string) {
  const rows = await prisma.$queryRaw<Array<{ key: string; contentType: string }>>`
    SELECT * FROM public.grainline_message_attachment_read(${userId},${conversationId},${attachmentId})
  `;
  if (rows.length > 1) throw new TypeError("Invalid private attachment read result");
  const row = rows[0];
  if (!row) return null;
  if (typeof row.key !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(row.key.split("/")[1] ?? "")
    || !privateMessageKeyMatches(row.key, row.key.split("/")[1], conversationId)
    || !(PRIVATE_MESSAGE_IMAGE_TYPES as readonly string[]).includes(row.contentType)) throw new TypeError("Invalid private attachment source");
  return { key: row.key, contentType: row.contentType };
}
