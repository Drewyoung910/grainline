import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { requireStaffAdminPinForApi } from "@/lib/adminPinApi";
import { prisma } from "@/lib/db";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { cancelMakerBalance } from "@/lib/makerBalanceAuthority";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { adminActionRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { isInvalidJsonBodyError, isRequestBodyTooLargeError, readBoundedJson } from "@/lib/requestBody";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { sanitizeText, truncateText } from "@/lib/sanitize";
import { userClerkGate } from "@/lib/userIdentityAccess";

const CancelSchema = z.object({
  expectedCents: z.number().int().min(1).max(2_147_483_647),
  reason: z.string().min(1).max(2_000),
});

export async function POST(req: Request, { params }: { params: Promise<{ sellerId: string }> }) {
  if (getExplicitCrossOriginPostRejection(req)) {
    return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
  }
  const { userId, sessionId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  const admin = await userClerkGate(prisma, userId);
  if (!admin || admin.banned || admin.deletedAt || admin.role !== "ADMIN") {
    return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
  }
  const pinResponse = await requireStaffAdminPinForApi(req, userId, sessionId);
  if (pinResponse) return pinResponse;
  const { success, reset } = await safeRateLimit(adminActionRatelimit, userId);
  if (!success) return privateResponse(rateLimitResponse(reset, "Too many admin actions."));

  const { sellerId } = await params;
  let body;
  try {
    body = CancelSchema.parse(await readBoundedJson(req, 16 * 1024));
  } catch (error) {
    if (isRequestBodyTooLargeError(error)) {
      return privateJson({ error: "Request body too large" }, { status: HTTP_STATUS.PAYLOAD_TOO_LARGE });
    }
    if (isInvalidJsonBodyError(error) || error instanceof z.ZodError) {
      return privateJson({ error: "Invalid input" }, { status: HTTP_STATUS.BAD_REQUEST });
    }
    throw error;
  }
  const reason = truncateText(sanitizeText(body.reason), 500);
  if (!reason) return privateJson({ error: "Add a reason first." }, { status: HTTP_STATUS.BAD_REQUEST });

  const result = await cancelMakerBalance(getOrderStaffReadClient(), {
    actorUserId: admin.id, sellerProfileId: sellerId, expectedCents: body.expectedCents, reason,
  });
  if (result === "CHANGED") {
    return privateJson({ error: "This balance changed. Check the new amount first." }, { status: HTTP_STATUS.CONFLICT });
  }
  return privateJson({ ok: true });
}
