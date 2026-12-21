import { auth } from "@clerk/nextjs/server";
import * as Sentry from "@sentry/nextjs";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import { logAdminActionOrThrow } from "@/lib/audit";
import { refreshSellerRatingSummary } from "@/lib/sellerRatingSummary";
import { adminActionRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { revalidateFeaturedMakerCaches } from "@/lib/searchCache";
import { requireStaffAdminPinForApi } from "@/lib/adminPinApi";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { listingStaffReferenceTargets } from "@/lib/listingStaffAccess";
import { withDbUserContext } from "@/lib/dbUserContext";

function refreshCommittedAdminReview(
  target: "featured-makers" | "listing",
  reviewId: string,
  listingId: string,
  refresh: () => void,
) {
  try {
    refresh();
  } catch (error) {
    Sentry.captureException(error, {
      level: "warning",
      tags: { source: "admin_review_cache_refresh", target },
      extra: { reviewId, listingId },
    });
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (getExplicitCrossOriginPostRejection(request)) {
    return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
  }
  const { userId, sessionId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });

  const admin = await userClerkGate(prisma, userId);
  if (!admin || admin.banned || admin.deletedAt || admin.role !== "ADMIN") {
    return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
  }
  const pinResponse = await requireStaffAdminPinForApi(request, userId, sessionId);
  if (pinResponse) return pinResponse;
  const { success, reset } = await safeRateLimit(adminActionRatelimit, userId);
  if (!success) return privateResponse(rateLimitResponse(reset, "Too many admin actions."));

  const { id } = await params;
  const review = await prisma.review.findUnique({
    where: { id },
    select: {
      id: true,
      listingId: true,
      reviewerId: true,
    },
  });
  if (!review) return privateJson({ error: "Not found" }, { status: HTTP_STATUS.NOT_FOUND });
  const [listing] = await listingStaffReferenceTargets(getOrderStaffReadClient(), {
    actorId: admin.id,
    listingIds: [review.listingId],
  });
  if (!listing) return privateJson({ error: "Not found" }, { status: HTTP_STATUS.NOT_FOUND });

  await withDbUserContext(admin.id, async (tx) => {
    await tx.review.delete({ where: { id } });
    await refreshSellerRatingSummary(listing.sellerProfileId, tx);
    await logAdminActionOrThrow({
      client: tx,
      adminId: admin.id,
      action: "DELETE_REVIEW",
      targetType: "Review",
      targetId: id,
      metadata: { listingId: review.listingId, reviewerId: review.reviewerId },
    });
  });
  refreshCommittedAdminReview(
    "featured-makers",
    id,
    review.listingId,
    revalidateFeaturedMakerCaches,
  );
  refreshCommittedAdminReview(
    "listing",
    id,
    review.listingId,
    () => revalidatePath(`/listing/${review.listingId}`),
  );
  return privateJson({ ok: true });
}
