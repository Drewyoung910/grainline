// src/app/api/reviews/route.ts
import { NextRequest } from "next/server";
import { auth } from "@clerk/nextjs/server";
import * as Sentry from "@sentry/nextjs";
import { prisma } from "@/lib/db";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { createNotification } from "@/lib/notifications";
import { NOTIFICATION_SOURCE_TYPES } from "@/lib/notificationSources";
import { EMAIL_APP_URL } from "@/lib/emailBaseUrl";
import { sendNewReviewEmail } from "@/lib/email";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { reviewRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { logSecurityEvent } from "@/lib/security";
import { sanitizeRichText, truncateText } from "@/lib/sanitize";
import { containsProfanity, containsSlur, SHOP_TEXT_SLUR_MESSAGE } from "@/lib/profanity";
import { captureProfanityFlag } from "@/lib/profanityTelemetry";
import { isFirstPartyMediaUrl } from "@/lib/urlValidation";
import { filterVerifiedFirstPartyMediaUrlsForUser } from "@/lib/uploadPersistenceVerification";
import { syncReviewDirectUploadReferences } from "@/lib/directUploadLifecycle";
import { refreshSellerRatingSummary } from "@/lib/sellerRatingSummary";
import { publicListingPath } from "@/lib/publicPaths";
import { lockReviewEligibleOrderItem } from "@/lib/orderEligibilityAuthority";
import { revalidateFeaturedMakerCaches } from "@/lib/searchCache";
import { sanitizeEmailOutboxError } from "@/lib/emailOutboxSanitize";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { z } from "zod";
import { userEmailDeliveryRecipient } from "@/lib/userEmailDeliveryAccess";
import { sellerActorReviewListingTarget } from "@/lib/sellerProfilePublicAccess";
import { reviewPhotoSelectionIsComplete } from "@/lib/reviewPhotoState";

const ReviewPhotoUrlsSchema = z.array(z.string().url().refine(
  (u) => isFirstPartyMediaUrl(u),
  { message: "Invalid photo URL" }
)).max(6).optional();

const ReviewSchema = z.object({
  listingId: z.string().min(1),
  ratingX2: z.number().int().min(2).max(10),
  comment: z.string().max(2000).optional().nullable(),
  photoUrls: ReviewPhotoUrlsSchema,
  photos: ReviewPhotoUrlsSchema,
});

const REVIEW_WINDOW_DAYS = 90;
const REVIEW_BODY_MAX_BYTES = 24 * 1024;

export async function POST(req: NextRequest) {
  if (getExplicitCrossOriginPostRejection(req)) {
    return privateJson({ error: "Forbidden" }, { status: 403 });
  }
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: 401 });

  const { success, reset } = await safeRateLimit(reviewRatelimit, userId);
  if (!success) {
    return privateResponse(rateLimitResponse(reset, "Too many review submissions."));
  }

  let parsed;
  try {
    parsed = ReviewSchema.parse(await readBoundedJson(req, REVIEW_BODY_MAX_BYTES));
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
  const { listingId, ratingX2, comment } = parsed;
  const photoUrls = parsed.photoUrls ?? parsed.photos ?? [];

  if (containsSlur(comment)) {
    return privateJson({ error: SHOP_TEXT_SLUR_MESSAGE }, { status: 400 });
  }

  // Mild words are log-only and do not block submission
  if (comment) {
    const profanityResult = containsProfanity(comment);
    if (profanityResult.flagged) {
      captureProfanityFlag({
        source: "review_create",
        matchCount: profanityResult.matches.length,
        extra: { listingId },
      });
    }
  }

  // Who am I?
  let me: Awaited<ReturnType<typeof ensureUserByClerkId>>;
  try {
    me = await ensureUserByClerkId(userId);
  } catch (err) {
    const accountResponse = accountAccessErrorResponse(err);
    if (accountResponse) return accountResponse;
    throw err;
  }

  // Buyers read these as independent. Staff and admin accounts run the site.
  if (me.role !== "USER") {
    return privateJson({ error: "Staff accounts cannot leave reviews." }, { status: 403 });
  }

  // Prevent reviewing own listing
  const listingForOwnerCheck = await sellerActorReviewListingTarget(me.id, listingId);
  if (listingForOwnerCheck?.seller?.userId === me.id) {
    logSecurityEvent("spam_attempt", { userId: me.id, route: "/api/reviews", reason: "self-review attempt" });
    return privateJson({ error: "Cannot review your own listing" }, { status: 403 });
  }
  if (listingForOwnerCheck && listingForOwnerCheck.seller.ownerAccountActive !== true) {
    logSecurityEvent("account_state_violation", {
      userId: me.id,
      route: "/api/reviews",
      reason: "review target seller inactive",
      listingId,
    });
    return privateJson(
      { error: "Reviews are unavailable for this maker." },
      { status: 403 },
    );
  }

  // Ensure no duplicate review
  const exists = await prisma.review.findFirst({
    where: { listingId, reviewerId: me.id },
    select: { id: true },
  });
  if (exists) return privateJson({ error: "Already reviewed" }, { status: 409 });

  // The eligibility query is repeated under a parent Order row lock in the
  // write transaction below. OrderPaymentEvent inserts take the same lock, so
  // review creation and refund/dispute evidence have a deterministic winner.
  const since = new Date(Date.now() - REVIEW_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const urls = await filterVerifiedFirstPartyMediaUrlsForUser({
    urls: photoUrls ?? [],
    max: 6,
    clerkUserId: userId,
    accountUserId: me.id,
    allowedEndpoints: ["reviewPhoto"],
  });
  if (!reviewPhotoSelectionIsComplete(photoUrls, urls)) {
    return privateJson(
      { error: "Use uploaded Grainline images only." },
      { status: 400 },
    );
  }

  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      const eligibleOrderItem = await lockReviewEligibleOrderItem(
        { actorUserId: me.id, listingId, since },
        tx,
      );
      if (!eligibleOrderItem) return null;

      const r = await tx.review.create({
        data: {
          listingId,
          reviewerId: me.id,
          ratingX2,
          comment: truncateText(sanitizeRichText(comment ?? ""), 2000),
          verified: true,
        },
      });

      if (urls.length) {
        await tx.reviewPhoto.createMany({
          data: urls.map((url, i) => ({
            reviewId: r.id,
            url,
            sortOrder: i,
          })),
        });
        await syncReviewDirectUploadReferences({
          client: tx,
          userId: me.id,
          reviewId: r.id,
          requireAllTracked: true,
        });
      }

      await refreshSellerRatingSummary(eligibleOrderItem.sellerProfileId, tx);
      return r;
    });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      return privateJson({ error: "Already reviewed" }, { status: 409 });
    }
    throw error;
  }
  if (!created) {
    return privateJson(
      { error: "You can leave a review after your order has been delivered." },
      { status: 403 },
    );
  }
  // Cache invalidation is also a post-commit side effect. A transient Next
  // cache failure must not make the buyer retry a review that already exists.
  try {
    revalidateFeaturedMakerCaches();
  } catch (error) {
    Sentry.captureException(error, {
      level: "warning",
      tags: { source: "review_cache_refresh" },
      extra: { reviewId: created.id, listingId },
    });
  }

  // The review is already committed. A failed recipient lookup must not turn
  // that success into a retryable request that can only return "Already
  // reviewed" on the next attempt.
  const listing = await sellerActorReviewListingTarget(me.id, listingId).catch(
    (error) => {
      Sentry.captureException(error, {
        level: "warning",
        tags: { source: "review_notification_target" },
        extra: { reviewId: created.id, listingId },
      });
      return null;
    },
  );
  if (listing?.seller.userId && listing.seller.ownerAccountActive === true) {
    const stars = (ratingX2 / 2).toFixed(1).replace(".0", "");
    const reviewerName = me.name ?? "A buyer";
    try {
      await createNotification({
        userId: listing.seller.userId,
        type: "NEW_REVIEW",
        title: `${reviewerName} left you a ${stars}-star review`,
        body: listing.title,
        link: `${publicListingPath(listingId, listing.title)}#reviews`,
        dedupScope: created.id,
        relatedUserId: me.id,
        sourceType: NOTIFICATION_SOURCE_TYPES.REVIEW,
        sourceId: created.id,
      });
    } catch (e) {
      console.error("Failed to create review notification:", sanitizeEmailOutboxError(e));
      Sentry.captureException(e, {
        level: "warning",
        tags: { source: "review_notification" },
        extra: { reviewId: created.id, listingId, sellerUserId: listing.seller.userId },
      });
    }

    try {
      const sellerRecipient = await userEmailDeliveryRecipient(prisma, {
        userId: listing.seller.userId,
        preferenceKey: "EMAIL_NEW_REVIEW",
      });
      if (sellerRecipient) {
        await sendNewReviewEmail({
          sellerEmail: sellerRecipient.email,
          sellerName: sellerRecipient.name ?? "there",
          buyerName: me.name ?? "A buyer",
          listingTitle: listing.title,
          rating: ratingX2 / 2,
          reviewPreview: truncateText(comment ?? "", 200),
          reviewUrl: new URL(`${publicListingPath(listingId, listing.title)}#reviews`, EMAIL_APP_URL).toString(),
        });
      }
    } catch (e) {
      console.error("Failed to send review notification email:", sanitizeEmailOutboxError(e));
      Sentry.captureException(e, {
        level: "warning",
        tags: { source: "review_notification_email" },
        extra: { reviewId: created.id, listingId, sellerUserId: listing.seller.userId },
      });
    }
  }

  return privateJson({ ok: true, id: created.id });
}
