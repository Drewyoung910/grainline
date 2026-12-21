import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { sanitizeRichText } from "@/lib/sanitize";
import { containsProfanity, containsSlur, SHOP_TEXT_SLUR_MESSAGE } from "@/lib/profanity";
import { captureProfanityFlag } from "@/lib/profanityTelemetry";
import { filterVerifiedFirstPartyMediaUrlsForUser } from "@/lib/uploadPersistenceVerification";
import { syncReviewDirectUploadReferences } from "@/lib/directUploadLifecycle";
import { rateLimitResponse, reviewRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { refreshSellerRatingSummary } from "@/lib/sellerRatingSummary";
import { revalidateFeaturedMakerCaches } from "@/lib/searchCache";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { listingActorReviewContexts } from "@/lib/listingReviewHistoryAccess";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";

const ReviewPhotoUrlsSchema = z.array(z.string().url()).max(6).optional();

const ReviewPatchSchema = z.object({
  ratingX2: z.number().int().min(2).max(10),
  comment: z.string().max(2000).optional().nullable(),
  photos: ReviewPhotoUrlsSchema,
  photoUrls: ReviewPhotoUrlsSchema,
});
const REVIEW_PATCH_BODY_MAX_BYTES = 24 * 1024;

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (getExplicitCrossOriginPostRejection(req)) {
    return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
  }
  const { id } = await params;
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });

  const { success, reset } = await safeRateLimit(reviewRatelimit, userId);
  if (!success) return privateResponse(rateLimitResponse(reset, "Too many review edits."));

  let reviewPatchParsed;
  try {
    reviewPatchParsed = ReviewPatchSchema.parse(await readBoundedJson(req, REVIEW_PATCH_BODY_MAX_BYTES));
  } catch (e) {
    if (isRequestBodyTooLargeError(e)) {
      return privateJson({ error: "Request body too large" }, { status: HTTP_STATUS.PAYLOAD_TOO_LARGE });
    }
    if (isInvalidJsonBodyError(e)) {
      return privateJson({ error: "Invalid JSON" }, { status: HTTP_STATUS.BAD_REQUEST });
    }
    if (e instanceof z.ZodError) {
      return privateJson({ error: "Invalid input", details: e.issues }, { status: HTTP_STATUS.BAD_REQUEST });
    }
    throw e;
  }
  const { ratingX2, comment } = reviewPatchParsed;
  const photos = reviewPatchParsed.photos ?? reviewPatchParsed.photoUrls ?? [];
  const hasCommentUpdate = Object.prototype.hasOwnProperty.call(reviewPatchParsed, "comment");
  if (containsSlur(comment)) {
    return privateJson({ error: SHOP_TEXT_SLUR_MESSAGE }, { status: HTTP_STATUS.BAD_REQUEST });
  }
  if (typeof comment === "string" && comment.trim()) {
    const profanityResult = containsProfanity(comment);
    if (profanityResult.flagged) {
      captureProfanityFlag({
        source: "review_edit",
        matchCount: profanityResult.matches.length,
        extra: { reviewId: id },
      });
    }
  }

  // ensure owner & editable
  const me = await userClerkGate(prisma, userId);
  if (!me) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  if (me.banned || me.deletedAt) return privateJson({ error: "Account is suspended" }, { status: HTTP_STATUS.FORBIDDEN });

  const r = await prisma.review.findUnique({
    where: { id },
    select: {
      id: true,
      reviewerId: true,
      createdAt: true,
      listingId: true,
      sellerReplyAt: true,
    },
  });
  if (!r || r.reviewerId !== me.id) {
    return privateJson({ error: "Not found" }, { status: HTTP_STATUS.NOT_FOUND });
  }
  const [listingContext] = await listingActorReviewContexts(me.id, [r.id]);
  if (!listingContext || listingContext.listingId !== r.listingId) {
    return privateJson({ error: "Not found" }, { status: HTTP_STATUS.NOT_FOUND });
  }
  if (r.sellerReplyAt) {
    return privateJson({ error: "Locked: seller has replied" }, { status: HTTP_STATUS.FORBIDDEN });
  }
  const days = (Date.now() - new Date(r.createdAt).getTime()) / (1000 * 60 * 60 * 24);
  if (days > 90) {
    return privateJson({ error: "Edit window expired" }, { status: HTTP_STATUS.FORBIDDEN });
  }

  const oldPhotos = await prisma.reviewPhoto.findMany({
    where: { reviewId: id },
    select: { url: true },
  });
  const oldPhotoUrls = new Set(oldPhotos.map((photo) => photo.url));
  const verifiedPhotos = await filterVerifiedFirstPartyMediaUrlsForUser({
    urls: photos,
    max: 6,
    clerkUserId: userId,
    accountUserId: r.reviewerId,
    allowedEndpoints: ["reviewPhoto"],
    existingUrls: [...oldPhotoUrls],
  });
  if (verifiedPhotos.length !== photos.length) {
    return privateJson({ error: "Use uploaded Grainline images only." }, { status: HTTP_STATUS.BAD_REQUEST });
  }

  await prisma.$transaction(async (tx) => {
    const commentUpdate = hasCommentUpdate
      ? { comment: comment == null || comment.trim() === "" ? null : sanitizeRichText(comment) }
      : {};
    await tx.review.update({
      where: { id },
      data: { ratingX2, ...commentUpdate },
    });

    // Replace photos
    await tx.reviewPhoto.deleteMany({ where: { reviewId: id } });
    await tx.reviewPhoto.createMany({
      data: verifiedPhotos.map((url, i) => ({
        reviewId: id,
        url,
        sortOrder: i,
      })),
    });
    await syncReviewDirectUploadReferences({
      client: tx,
      userId: r.reviewerId,
      reviewId: id,
    });

    await refreshSellerRatingSummary(listingContext.sellerProfileId, tx);
  });

  // revalidate listing page
  revalidateFeaturedMakerCaches();
  revalidatePath(`/listing/${r.listingId}`);
  return privateJson({ ok: true });
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (getExplicitCrossOriginPostRejection(req)) {
    return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
  }
  const { id } = await params;
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });

  const { success, reset } = await safeRateLimit(reviewRatelimit, userId);
  if (!success) return privateResponse(rateLimitResponse(reset, "Too many review updates."));

  const me = await userClerkGate(prisma, userId);
  if (!me) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  if (me.banned || me.deletedAt) return privateJson({ error: "Account is suspended" }, { status: HTTP_STATUS.FORBIDDEN });

  const review = await prisma.review.findUnique({
    where: { id },
    select: {
      id: true,
      reviewerId: true,
      listingId: true,
    },
  });
  if (!review || review.reviewerId !== me.id) {
    return privateJson({ error: "Not found" }, { status: HTTP_STATUS.NOT_FOUND });
  }
  const [listingContext] = await listingActorReviewContexts(me.id, [review.id]);
  if (!listingContext || listingContext.listingId !== review.listingId) {
    return privateJson({ error: "Not found" }, { status: HTTP_STATUS.NOT_FOUND });
  }

  await prisma.$transaction(async (tx) => {
    await tx.review.delete({ where: { id } });
    await refreshSellerRatingSummary(listingContext.sellerProfileId, tx);
  });

  revalidateFeaturedMakerCaches();
  revalidatePath(`/listing/${review.listingId}`);
  revalidatePath("/account/reviews");
  return privateJson({ ok: true });
}
