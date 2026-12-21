import { auth } from "@clerk/nextjs/server";
import * as Sentry from "@sentry/nextjs";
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
  expectedUpdatedAt: z.string().datetime().optional(),
  ratingX2: z.number().int().min(2).max(10),
  comment: z.string().max(2000).optional().nullable(),
  photos: ReviewPhotoUrlsSchema,
  photoUrls: ReviewPhotoUrlsSchema,
});
const REVIEW_PATCH_BODY_MAX_BYTES = 24 * 1024;

function refreshCommittedReviewCaches({
  action,
  reviewId,
  listingId,
  targets,
}: {
  action: "edit" | "delete";
  reviewId: string;
  listingId: string;
  targets: Array<{ name: string; refresh: () => void }>;
}) {
  for (const target of targets) {
    try {
      target.refresh();
    } catch (error) {
      Sentry.captureException(error, {
        level: "warning",
        tags: {
          source: "review_cache_refresh",
          action,
          target: target.name,
        },
        extra: { reviewId, listingId },
      });
    }
  }
}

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
  const photos = reviewPatchParsed.photos ?? reviewPatchParsed.photoUrls;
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
      updatedAt: true,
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

  const conflict = () => privateJson(
    { error: "Your review changed or was locked. Copy your draft and reload to see the latest version." },
    { status: HTTP_STATUS.CONFLICT },
  );
  if (!reviewPatchParsed.expectedUpdatedAt) {
    return privateJson(
      { error: "This editor is out of date. Copy your draft and reload before saving." },
      { status: HTTP_STATUS.PRECONDITION_REQUIRED },
    );
  }
  if (reviewPatchParsed.expectedUpdatedAt !== r.updatedAt.toISOString()) return conflict();
  if ((reviewPatchParsed.photos && reviewPatchParsed.photoUrls)
      || (photos && new Set(photos).size !== photos.length)) {
    return privateJson({ error: "Send one list of distinct photos." }, { status: HTTP_STATUS.BAD_REQUEST });
  }

  const oldPhotos = !photos ? [] : await prisma.reviewPhoto.findMany({
    where: { reviewId: id },
    select: { id: true, url: true, sortOrder: true },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
  });
  const oldPhotoUrls = new Set(oldPhotos.map((photo) => photo.url));
  const verifiedPhotos = !photos ? [] : await filterVerifiedFirstPartyMediaUrlsForUser({
    urls: photos,
    max: 6,
    clerkUserId: userId,
    accountUserId: r.reviewerId,
    allowedEndpoints: ["reviewPhoto"],
    existingUrls: [...oldPhotoUrls],
  });
  if (photos && (verifiedPhotos.length !== photos.length || new Set(verifiedPhotos).size !== photos.length)) {
    return privateJson({ error: "Use uploaded Grainline images only." }, { status: HTTP_STATUS.BAD_REQUEST });
  }

  const updatedAt = await prisma.$transaction(async (tx) => {
    const now = Date.now();
    const nextVersion = new Date(Math.max(now, r.updatedAt.getTime() + 1));
    const commentUpdate = hasCommentUpdate
      ? { comment: comment == null || comment.trim() === "" ? null : sanitizeRichText(comment) }
      : {};
    const write = await tx.review.updateMany({
      where: {
        id,
        reviewerId: me.id,
        reviewerAccountActive: true,
        sellerReplyAt: null,
        updatedAt: r.updatedAt,
        createdAt: { gte: new Date(now - 90 * 24 * 60 * 60 * 1000) },
      },
      data: { ratingX2, ...commentUpdate, updatedAt: nextVersion },
    });
    if (write.count !== 1) return null;

    if (photos && (oldPhotos.length !== verifiedPhotos.length
        || verifiedPhotos.some((url, index) => oldPhotos[index]?.url !== url))) {
      const retained = new Set<string>();
      for (const [sortOrder, url] of verifiedPhotos.entries()) {
        const photo = oldPhotos.find((item) => item.url === url);
        if (!photo) {
          await tx.reviewPhoto.create({ data: { reviewId: id, url, sortOrder } });
        } else {
          retained.add(photo.id);
          if (photo.sortOrder !== sortOrder) {
            await tx.reviewPhoto.update({ where: { id: photo.id }, data: { sortOrder } });
          }
        }
      }
      const removed = oldPhotos.filter((item) => !retained.has(item.id)).map((item) => item.id);
      if (removed.length > 0) {
        await tx.reviewPhoto.deleteMany({ where: { reviewId: id, id: { in: removed } } });
      }
      await syncReviewDirectUploadReferences({
        client: tx,
        userId: r.reviewerId,
        reviewId: id,
      });
    }

    await refreshSellerRatingSummary(listingContext.sellerProfileId, tx);
    return nextVersion;
  });
  if (!updatedAt) return conflict();

  refreshCommittedReviewCaches({
    action: "edit",
    reviewId: id,
    listingId: r.listingId,
    targets: [
      { name: "account-reviews", refresh: () => revalidatePath("/account/reviews") },
      { name: "featured-makers", refresh: revalidateFeaturedMakerCaches },
      { name: "listing", refresh: () => revalidatePath(`/listing/${r.listingId}`) },
    ],
  });
  return privateJson({ ok: true, updatedAt: updatedAt.toISOString() });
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
      updatedAt: true,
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

  const expected = req.headers.get("X-Review-Version");
  if (!expected) {
    return privateJson(
      { error: "Reload your reviews before deleting." },
      { status: HTTP_STATUS.PRECONDITION_REQUIRED },
    );
  }
  const deleteConflict = () => privateJson(
    { error: "Your review changed. Reload and check the latest version before deleting." },
    { status: HTTP_STATUS.CONFLICT },
  );
  if (expected !== review.updatedAt.toISOString()) return deleteConflict();

  const removed = await prisma.$transaction(async (tx) => {
    const result = await tx.review.deleteMany({
      where: { id, reviewerId: me.id, updatedAt: review.updatedAt },
    });
    if (result.count !== 1) return false;
    await refreshSellerRatingSummary(listingContext.sellerProfileId, tx);
    return true;
  });
  if (!removed) return deleteConflict();

  refreshCommittedReviewCaches({
    action: "delete",
    reviewId: id,
    listingId: review.listingId,
    targets: [
      { name: "featured-makers", refresh: revalidateFeaturedMakerCaches },
      { name: "listing", refresh: () => revalidatePath(`/listing/${review.listingId}`) },
      { name: "account-reviews", refresh: () => revalidatePath("/account/reviews") },
    ],
  });
  return privateJson({ ok: true });
}
