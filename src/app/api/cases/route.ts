// src/app/api/cases/route.ts
import { auth } from "@clerk/nextjs/server";
import * as Sentry from "@sentry/nextjs";
import { prisma } from "@/lib/db";
import { ensureUserByClerkId, isAccountAccessError } from "@/lib/ensureUser";
import { createNotification } from "@/lib/notifications";
import { NOTIFICATION_SOURCE_TYPES } from "@/lib/notificationSources";
import { renderCaseOpenedEmail } from "@/lib/email";
import { queueCaseEmail, sendCaseUpdateEmail } from "@/lib/caseEmail";
import {
  caseCreateRatelimit,
  rateLimitResponse,
  safeRateLimit,
} from "@/lib/ratelimit";
import { truncateTextWithEllipsis } from "@/lib/sanitize";
import { normalizeCaseDescriptionBody } from "@/lib/caseMessageBody";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { userEmailDeliveryRecipient } from "@/lib/userEmailDeliveryAccess";
import { logServerError } from "@/lib/serverErrorLogger";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { openCaseWithFixedAuthority } from "@/lib/caseOpenAuthority";
import { getVisibleCaseByOrderId } from "@/lib/caseReadAuthority";
import { getPrismaRawSqlState } from "@/lib/prismaRawSqlError";
import { z } from "zod";

export const runtime = "nodejs";

const CaseCreateSchema = z.object({
  orderId: z.string().min(1),
  reason: z.enum([
    "NOT_RECEIVED",
    "NOT_AS_DESCRIBED",
    "DAMAGED",
    "WRONG_ITEM",
    "OTHER",
  ]),
  description: z.string(),
});
const CASE_CREATE_BODY_MAX_BYTES = 24 * 1024;

async function caseOpenFailureResponse(
  error: unknown,
  actorUserId: string,
  input: z.infer<typeof CaseCreateSchema>,
) {
  const sqlState = getPrismaRawSqlState(error);
  if (sqlState === null) return null;
  if (sqlState === "22023") {
    return privateJson(
      { error: "The requested Case is invalid." },
      { status: 400 },
    );
  }
  if (sqlState === "23503") {
    return privateJson({ error: "Order not found." }, { status: 404 });
  }
  if (sqlState === "42501") {
    return privateJson({ error: "Forbidden." }, { status: 403 });
  }
  if (sqlState === "23505") {
    // A conflict alone cannot tell us whether the buyer changed the draft.
    const existing = await getVisibleCaseByOrderId({ actorUserId, orderId: input.orderId })
      .catch((readError) => {
        logServerError(readError, { source: "case_create_route" });
        return null;
      });
    if (
      existing?.buyerId === actorUserId && existing.orderId === input.orderId
      && (existing.reason !== input.reason || existing.description !== input.description)
    ) {
      return privateJson(
        { error: "This order already has a case. Your changes were not added." },
        { status: 409 },
      );
    }
  }
  if (sqlState === "23505" || sqlState === "23514" || sqlState === "40001") {
    return privateJson(
      { error: "We couldn’t open a new case for this order." },
      { status: 409 },
    );
  }
  return null;
}

export async function POST(req: Request) {
  try {
    const crossOriginRejection = getExplicitCrossOriginPostRejection(req);
    if (crossOriginRejection) {
      return privateJson({ error: "Forbidden" }, { status: 403 });
    }

    const { userId } = await auth();
    if (!userId) return privateJson({ error: "Unauthorized" }, { status: 401 });

    const { success, reset } = await safeRateLimit(caseCreateRatelimit, userId);
    if (!success)
      return privateResponse(
        rateLimitResponse(reset, "Too many case submissions."),
      );

    const me = await ensureUserByClerkId(userId);

    let parsed;
    try {
      parsed = CaseCreateSchema.parse(
        await readBoundedJson(req, CASE_CREATE_BODY_MAX_BYTES),
      );
    } catch (e) {
      if (isRequestBodyTooLargeError(e)) {
        return privateJson(
          { error: "Request body too large" },
          { status: 413 },
        );
      }
      if (isInvalidJsonBodyError(e)) {
        return privateJson({ error: "Invalid JSON" }, { status: 400 });
      }
      if (e instanceof z.ZodError) {
        return privateJson(
          { error: "Invalid input", details: e.issues },
          { status: 400 },
        );
      }
      throw e;
    }
    const { orderId, reason } = parsed;
    const normalizedDescription = normalizeCaseDescriptionBody(parsed.description);
    if (!normalizedDescription.ok) {
      return privateJson(
        {
          error: normalizedDescription.reason === "too_long"
            ? "Description must be at most 2,000 characters."
            : "Description must be at least 20 characters.",
        },
        { status: 400 },
      );
    }
    const description = normalizedDescription.body;

    let result;
    try {
      result = await openCaseWithFixedAuthority({
        actorUserId: me.id,
        orderId,
        reason,
        description,
      });
    } catch (error) {
      const response = await caseOpenFailureResponse(error, me.id, { orderId, reason, description });
      if (response) return response;
      throw error;
    }
    if (result.action === "replay") {
      return privateJson(
        {
          error: result.status === "OPEN"
            ? "A case is already open for this order."
            : "This order already has a case.",
        },
        { status: 409 },
      );
    }

    try {
      await createNotification({
        userId: result.sellerUserId,
        type: "CASE_OPENED",
        title: `${me.name ?? "A buyer"} opened a case`,
        body: truncateTextWithEllipsis(description, 80),
        link: `/dashboard/sales/${result.orderId}`,
        relatedUserId: result.buyerUserId,
        sourceType: NOTIFICATION_SOURCE_TYPES.CASE,
        sourceId: result.caseId,
      });
    } catch (notificationError) {
      Sentry.captureException(notificationError, {
        level: "warning",
        tags: { source: "case_open_notification" },
        extra: {
          caseId: result.caseId,
          orderId: result.orderId,
          sellerId: result.sellerUserId,
        },
      });
    }

    try {
      const sellerRecipient = await userEmailDeliveryRecipient(prisma, {
        userId: result.sellerUserId,
        preferenceKey: "EMAIL_CASE_OPENED",
      });
      if (sellerRecipient) {
        await queueCaseEmail({
          email: renderCaseOpenedEmail({
            orderId: result.orderId,
            seller: { name: sellerRecipient.name, email: sellerRecipient.email },
            buyer: { name: me.name },
            caseDescription: description,
          }),
          caseId: result.caseId,
          dedupKey: `case-opened:${result.caseId}`,
          templateName: "case_opened",
          userId: result.sellerUserId,
          preferenceKey: "EMAIL_CASE_OPENED",
        });
      }
    } catch (emailError) {
      Sentry.captureException(emailError, {
        level: "warning",
        tags: { source: "case_open_email" },
        extra: {
          caseId: result.caseId,
          orderId: result.orderId,
          sellerId: result.sellerUserId,
        },
      });
    }

    await sendCaseUpdateEmail({
      caseId: result.caseId,
      orderId: result.orderId,
      userId: result.buyerUserId,
      side: "BUYER",
      dedupKey: `case-opened-buyer:${result.caseId}`,
      heading: "Your case is open",
      message:
        "We've told the maker. They have 48 hours to respond. If they don't, Grainline staff will step in.",
      templateName: "case_opened",
    });

    return privateJson(
      {
        id: result.caseId,
        orderId: result.orderId,
        buyerId: result.buyerUserId,
        sellerId: result.sellerUserId,
        reason: result.reason,
        status: result.status,
      },
      { status: 201 },
    );
  } catch (err) {
    if (isAccountAccessError(err)) {
      return privateJson(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    logServerError(err, { source: "case_create_route" });
    return privateJson({ error: "Server error" }, { status: 500 });
  }
}
