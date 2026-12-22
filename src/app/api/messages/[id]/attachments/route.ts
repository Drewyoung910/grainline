import { randomUUID } from "node:crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { RENDERED_ACCOUNT_HEADER } from "@/lib/renderedAccountPrecondition";
import { messageRouteId } from "@/lib/messageInputState";
import { auth } from "@clerk/nextjs/server";
import sharp from "sharp";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { getActorConversation } from "@/lib/conversationMessageAuthority";
import { userConversationParticipants } from "@/lib/userRelationshipAccess";
import { userBlockPairIsBlocked } from "@/lib/blockAccess";
import { messagingUnavailableReason } from "@/lib/messageRecipientState";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { privateMessageAttachmentsEnabled, recordPrivateMessageUpload } from "@/lib/privateMessageAttachments";
import { PRIVATE_MESSAGE_ENDPOINT, PRIVATE_MESSAGE_IMAGE_TYPES, PRIVATE_MESSAGE_INPUT_MAX_BYTES, PRIVATE_MESSAGE_STORED_MAX_BYTES } from "@/lib/privateMessageAttachmentInput";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { assertKnownContentLengthUnder, isMissingContentLengthError, isRequestBodyTooLargeError, isInvalidContentLengthError } from "@/lib/requestBody";
import { uploadRatelimit, uploadHourlyRatelimit, safeRateLimit, rateLimitResponse } from "@/lib/ratelimit";
import { uploadFileSignatureMatches } from "@/lib/uploadVerificationToken";
import { uploadKeyUserSegment } from "@/lib/uploadKey";
import { r2, privateR2BucketName, deletePrivateR2ObjectByKey } from "@/lib/r2";
import { logServerError } from "@/lib/serverErrorLogger";
import { uploadTelemetryKeyHash } from "@/lib/uploadTelemetry";
import { prisma } from "@/lib/db";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!privateMessageAttachmentsEnabled()) return privateJson({ error: "Not found" }, { status: 404 });
  // Unlike public compatibility routes, a new private write requires positive
  // same-origin evidence as well as rejecting contradictory fetch metadata.
  if (req.headers.get("origin") !== new URL(req.url).origin || getExplicitCrossOriginPostRejection(req))
    return privateJson({ error: "Forbidden" }, { status: 403 });
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: 401 });
  if (req.headers.get(RENDERED_ACCOUNT_HEADER) !== userId)
    return privateJson({ error: "Your account changed. Refresh before attaching images." }, { status: 409 });
  const { id } = await params;
  if (!messageRouteId(id)) return privateJson({ error: "Conversation not found" }, { status: 404 });
  let me;
  try { me = await ensureUserByClerkId(userId); } catch (error) {
    const response = accountAccessErrorResponse(error); if (response) return response; throw error;
  }
  for (const limiter of [uploadRatelimit, uploadHourlyRatelimit]) {
    const result = await safeRateLimit(limiter, userId);
    if (!result.success) return privateResponse(rateLimitResponse(result.reset, "Too many uploads. Try again shortly."));
  }
  const conversation = await getActorConversation(me.id, id);
  if (!conversation || (conversation.userAId !== me.id && conversation.userBId !== me.id))
    return privateJson({ error: "Conversation not found" }, { status: 404 });
  const recipientId = conversation.userAId === me.id ? conversation.userBId : conversation.userAId;
  const participants = await userConversationParticipants(prisma, { actorId: me.id, conversationId: id });
  if (messagingUnavailableReason(participants.find(person => person.id === recipientId)) || await userBlockPairIsBlocked(me.id, recipientId))
    return privateJson({ error: "Messaging is unavailable" }, { status: 409 });
  let form;
  try {
    // Keep multipart below the platform's request-body ceiling. Processed
    // durable images retain the existing 8MiB private-storage bound.
    assertKnownContentLengthUnder(req, PRIVATE_MESSAGE_INPUT_MAX_BYTES + 65536);
    form = await req.formData();
  } catch (error) {
    if (isMissingContentLengthError(error)) return privateJson({ error: "Content-Length is required" }, { status: 411 });
    if (isRequestBodyTooLargeError(error)) return privateJson({ error: "Choose an image under 4 MB" }, { status: 413 });
    if (isInvalidContentLengthError(error)) return privateJson({ error: "Invalid upload size" }, { status: 400 });
    return privateJson({ error: "Invalid upload" }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size <= 0 || file.size > PRIVATE_MESSAGE_INPUT_MAX_BYTES
    || !(PRIVATE_MESSAGE_IMAGE_TYPES as readonly string[]).includes(file.type))
    return privateJson({ error: "Choose a JPEG, PNG or WebP image under 4 MB. PDFs are not supported yet." }, { status: 400 });
  let bytes: Buffer;
  try {
    const input = Buffer.from(await file.arrayBuffer());
    if (!uploadFileSignatureMatches(input, file.type)) return privateJson({ error: "Invalid image" }, { status: 400 });
    const image = sharp(input, { failOn: "error", limitInputPixels: 50_000_000 }).rotate();
    bytes = await (file.type === "image/png" ? image.png({ compressionLevel: 9 })
      : file.type === "image/webp" ? image.webp({ quality: 88 }) : image.jpeg({ quality: 90, mozjpeg: true })).toBuffer();
    if (bytes.length <= 0 || bytes.length > PRIVATE_MESSAGE_STORED_MAX_BYTES)
      return privateJson({ error: "Processed image is too large. Choose a smaller image." }, { status: 400 });
  } catch { return privateJson({ error: "This image could not be processed" }, { status: 400 }); }
  const extension = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
  const key = `${PRIVATE_MESSAGE_ENDPOINT}/${uploadKeyUserSegment(userId)}/${id}/${randomUUID()}.${extension}`;
  let stored = false;
  try {
    // Record first so an ambiguous PUT still has an unclaimed lifecycle row
    // for the existing cleanup worker. No read/send is possible without bytes.
    await recordPrivateMessageUpload(me.id, id, key, file.type, bytes.length);
    stored = true;
    await r2.send(new PutObjectCommand({ Bucket: privateR2BucketName(), Key: key, Body: bytes,
      ContentLength: bytes.length, ContentType: file.type, CacheControl: "private, no-store" }));
  } catch {
    // Provider/driver exception payloads can include opaque private keys.
    // Retain the stage and one-way correlation, not the raw exception payload.
    logServerError(new Error("Private message image upload failed"), { source: "private_message_upload", extra: { keyHash: uploadTelemetryKeyHash(key) } });
    if (stored) await deletePrivateR2ObjectByKey(key).catch(() => {
      logServerError(new Error("Private message image cleanup failed"), { source: "private_message_upload_cleanup", extra: { keyHash: uploadTelemetryKeyHash(key) } });
    });
    return privateJson({ error: "The image could not be saved. Please try again." }, { status: 502 });
  }
  return privateJson({ key });
}
