import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import * as Sentry from "@sentry/nextjs";
import { createNotification } from "@/lib/notifications";
import { NOTIFICATION_SOURCE_TYPES } from "@/lib/notificationSources";
import { sendCustomOrderRequest } from "@/lib/email";
import { commissionAttemptRatelimit, customOrderRequestRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { sellerOrderBlockMessage, sellerOrderBlockReason } from "@/lib/sellerOrderState";
import { sanitizeText, truncateText } from "@/lib/sanitize";
import { codePointLength } from "@/lib/textLength";
import { parseMoneyInputToCents } from "@/lib/money";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { z } from "zod";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { createCustomOrderRequestMessage } from "@/lib/customOrderRequestAccess";
import {
  CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH,
  CUSTOM_ORDER_REQUEST_VIEWER_HEADER,
  hasUsefulCustomOrderDescription,
} from "@/lib/customOrderRequestInput";
import { userClerkActor } from "@/lib/userIdentityAccess";
import { userEmailDeliveryRecipient } from "@/lib/userEmailDeliveryAccess";
import { userCustomOrderSellerState } from "@/lib/userRelationshipAccess";
import { userBlockPairIsBlocked } from "@/lib/blockAccess";
import { listingPublicCatalogPage } from "@/lib/listingPublicCatalogAccess";

const BudgetInputSchema = z.union([z.string().max(20), z.number().finite()]);

const CustomOrderRequestSchema = z.object({
  sellerUserId: z.string().min(1),
  description: z.string().trim().min(CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH).max(500),
  dimensions: z.string().max(200).optional().nullable(),
  budget: BudgetInputSchema.optional().nullable(),
  timeline: z.enum(["no_rush", "2_months", "1_month", "2_weeks"]).optional().nullable(),
  listingId: z.string().min(1).optional().nullable(),
  listingTitle: z.string().max(200).optional().nullable(),
});
const CUSTOM_ORDER_REQUEST_BODY_MAX_BYTES = 24 * 1024;

export async function POST(req: Request) {
  const crossOriginRejection = getExplicitCrossOriginPostRejection(req);
  if (crossOriginRejection) {
    return privateJson({ error: "Forbidden" }, { status: 403 });
  }

  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: 401 });
  const renderedViewerId = req.headers.get(CUSTOM_ORDER_REQUEST_VIEWER_HEADER);
  if (!renderedViewerId || renderedViewerId !== userId) {
    return privateJson(
      {
        error: renderedViewerId
          ? "Your account changed. Refresh before sending a request."
          : "This page is out of date. Refresh before sending a request.",
      },
      { status: 409 },
    );
  }
  const { success: attemptOk, reset: attemptReset } = await safeRateLimit(commissionAttemptRatelimit, `custom-order:${userId}`);
  if (!attemptOk) {
    return privateResponse(rateLimitResponse(attemptReset, "Too many attempts."));
  }

  const me = await userClerkActor(prisma, userId);
  if (!me) return privateJson({ error: "Unauthorized" }, { status: 401 });
  if (me.banned || me.deletedAt) return privateJson({ error: "Account is suspended" }, { status: 403 });

  let parsed;
  try {
    parsed = CustomOrderRequestSchema.parse(await readBoundedJson(req, CUSTOM_ORDER_REQUEST_BODY_MAX_BYTES));
  } catch (e) {
    if (isRequestBodyTooLargeError(e)) {
      return privateJson({ error: "Request body too large" }, { status: 413 });
    }
    if (isInvalidJsonBodyError(e)) {
      return privateJson({ error: "Invalid JSON" }, { status: 400 });
    }
    if (e instanceof z.ZodError) {
      return privateJson({ error: "Invalid input", details: e.issues }, { status: 400 });
    }
    throw e;
  }

  const { sellerUserId, description, dimensions, budget, timeline, listingId } = parsed;
  // A fraction can expand during cleanup. Check the final measurements
  // before spending the daily quota so the buyer can correct them.
  const cleanedDescription = sanitizeText(description.trim());
  const cleanedDimensions = dimensions ? sanitizeText(dimensions.trim()) : null;
  if (!hasUsefulCustomOrderDescription(cleanedDescription)) {
    return privateJson({
      error: `Please give the maker at least ${CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH} characters of description after formatting is removed.`,
    }, { status: 400 });
  }
  if (codePointLength(cleanedDescription) > 500) {
    return privateJson({ error: "Shorten the description to 500 characters. Fractions can count as several characters." }, { status: 400 });
  }
  if (cleanedDimensions && codePointLength(cleanedDimensions) > 200) {
    return privateJson({ error: "Shorten the dimensions to 200 characters. Fractions can count as several characters." }, { status: 400 });
  }

  if (me.id === sellerUserId) {
    return privateJson({ error: "Cannot message yourself" }, { status: 400 });
  }

  // Block check — cannot send custom order request if either user blocked the other
  if (await userBlockPairIsBlocked(me.id, sellerUserId)) {
    return privateJson({ error: "Unable to send request." }, { status: 403 });
  }

  const seller = await userCustomOrderSellerState(prisma, {
    buyerId: me.id,
    sellerUserId,
  });
  if (!seller) return privateJson({ error: "Seller not found" }, { status: 404 });
  if (seller.banned || seller.deletedAt) return privateJson({ error: "Seller not found" }, { status: 404 });
  if (!seller.sellerProfileId) return privateJson({ error: "This user is not a seller." }, { status: 400 });
  if (!seller.acceptsCustomOrders) return privateJson({ error: "This seller is not accepting custom orders." }, { status: 400 });
  const sellerBlockReason = sellerOrderBlockReason({
    acceptingNewOrders: seller.acceptingNewOrders,
    stripeAccountVersion: seller.stripeAccountVersion,
    vacationMode: seller.vacationMode,
    user: seller,
  });
  if (sellerBlockReason) {
    return privateJson({ error: sellerOrderBlockMessage(sellerBlockReason) }, { status: 400 });
  }
  if (!seller.chargesEnabled || !seller.stripeAccountId) {
    return privateJson({ error: "This seller is not accepting new orders right now." }, { status: 400 });
  }

  if (listingId) {
    const { listings: [listing] } = await listingPublicCatalogPage(
      me.id,
      {
        sellerId: seller.sellerProfileId,
        listingIds: [listingId],
      },
      0,
      1,
    );
    if (!listing) {
      return privateJson({ error: "Invalid listing context." }, { status: 400 });
    }
  }

  const budgetCents = budget != null ? parseMoneyInputToCents(budget) : null;
  if (budget != null && (budgetCents === null || budgetCents <= 0)) {
    return privateJson({ error: "Budget must be a valid dollar amount." }, { status: 400 });
  }
  if (budgetCents !== null && budgetCents > 10_000_000) {
    return privateJson({ error: "Budget cannot exceed $100,000." }, { status: 400 });
  }
  const timelineStr = timeline ?? null;

  // Spend the daily quota only once the request is known to be acceptable.
  const { success, reset } = await safeRateLimit(customOrderRequestRatelimit, userId);
  if (!success) return privateResponse(rateLimitResponse(reset, "Too many custom order requests."));

  const requestMessage = await createCustomOrderRequestMessage({
    buyerUserId: me.id,
    sellerUserId,
    description: cleanedDescription,
    dimensions: cleanedDimensions,
    budgetCents,
    timeline: timelineStr,
    listingId: listingId ?? null,
  });
  if (!requestMessage.ok) {
    return privateJson({ error: "Unable to send request." }, { status: 409 });
  }

  try {
    await createNotification({
      userId: sellerUserId,
      type: "CUSTOM_ORDER_REQUEST",
      title: `${me.name ?? "A customer"} wants something made`,
      body: truncateText(cleanedDescription, 60),
      link: `/messages/${requestMessage.conversationId}`,
      relatedUserId: me.id,
      sourceType: NOTIFICATION_SOURCE_TYPES.MESSAGE,
      sourceId: requestMessage.messageId,
    });
  } catch (error) {
    Sentry.captureException(error, {
      level: "warning",
      tags: { source: "custom_order_request_notification" },
      extra: { conversationId: requestMessage.conversationId, buyerId: me.id, sellerUserId },
    });
  }

  try {
    const sellerRecipient = await userEmailDeliveryRecipient(prisma, {
      userId: sellerUserId,
      preferenceKey: "EMAIL_CUSTOM_ORDER",
    });
    if (sellerRecipient) {
      await sendCustomOrderRequest({
        seller: {
          displayName: seller.displayName ?? sellerRecipient.name,
          email: sellerRecipient.email,
        },
        buyerName: me.name,
        description: cleanedDescription,
        conversationId: requestMessage.conversationId,
      });
    }
  } catch (error) {
    Sentry.captureException(error, {
      tags: { source: "custom_order_request_email" },
      extra: { conversationId: requestMessage.conversationId, buyerId: me.id, sellerUserId },
    });
  }

  return privateJson({ conversationId: requestMessage.conversationId });
}
