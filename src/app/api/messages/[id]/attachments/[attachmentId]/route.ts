import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { messageRouteId } from "@/lib/messageInputState";
import { auth } from "@clerk/nextjs/server";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { getActorConversation } from "@/lib/conversationMessageAuthority";
import { privateJson } from "@/lib/privateResponse";
import { privateMessageAttachmentsEnabled, readPrivateMessageAttachment } from "@/lib/privateMessageAttachments";
import { requireStaffAdminPinForApi } from "@/lib/adminPinApi";
import { r2, privateR2BucketName } from "@/lib/r2";
import { messageAttachmentReadRatelimit, safeRateLimit, rateLimitResponse } from "@/lib/ratelimit";
import { privateResponse } from "@/lib/privateResponse";

export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ id: string; attachmentId: string }> }) {
  if (!privateMessageAttachmentsEnabled()) return privateJson({ error: "Not found" }, { status: 404 });
  const { userId, sessionId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: 401 });
  const limit = await safeRateLimit(messageAttachmentReadRatelimit, userId);
  if (!limit.success) return privateResponse(rateLimitResponse(limit.reset, "Too many attachment requests"));
  let me;
  try { me = await ensureUserByClerkId(userId); } catch (error) {
    const response = accountAccessErrorResponse(error); if (response) return response; throw error;
  }
  const { id, attachmentId } = await params;
  if (!messageRouteId(id) || !messageRouteId(attachmentId)) return privateJson({ error: "Not found" }, { status: 404 });
  const conversation = await getActorConversation(me.id, id);
  if (!conversation) return privateJson({ error: "Not found" }, { status: 404 });
  if (conversation.userAId !== me.id && conversation.userBId !== me.id) {
    const rejection = await requireStaffAdminPinForApi(req, userId, sessionId);
    if (rejection) return rejection;
  }
  // The DB repeats the participant/exact unresolved-report test at read time.
  const source = await readPrivateMessageAttachment(me.id, id, attachmentId);
  if (!source) return privateJson({ error: "Not found" }, { status: 404 });
  const url = await getSignedUrl(r2, new GetObjectCommand({ Bucket: privateR2BucketName(), Key: source.key,
    ResponseContentType: source.contentType, ResponseContentDisposition: "inline", ResponseCacheControl: "private, no-store" }), { expiresIn: 60 });
  return new Response(null, { status: 307, headers: { Location: url,
    "Cache-Control": "private, no-store, max-age=0", Pragma: "no-cache",
    "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" } });
}
