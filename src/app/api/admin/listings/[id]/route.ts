import { auth } from "@clerk/nextjs/server";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import { adminActionRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { expireOpenCheckoutSessionsForListing } from "@/lib/checkoutSessionExpiry";
import { syncGuildMemberListingThreshold } from "@/lib/guildListingThreshold";
import { revalidateFeaturedMakerCaches, revalidateListingSearchCaches } from "@/lib/searchCache";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { requireStaffAdminPinForApi } from "@/lib/adminPinApi";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { renderListingRemovedEmail, sendRenderedEmail } from "@/lib/email";
import { userEmailDeliveryRecipient } from "@/lib/userEmailDeliveryAccess";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { sellerStaffListingDetailProfile } from "@/lib/sellerProfileListingDetailAccess";
import { sellerProfileStaffListingRemovalTransition } from "@/lib/sellerProfileStaffAccess";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { sanitizeText, truncateText } from "@/lib/sanitize";

const RemoveListingSchema = z.object({
  reason: z.string().max(500),
  reviewedAt: z.iso.datetime({ offset: true }),
});
const ADMIN_LISTING_REMOVE_BODY_MAX_BYTES = 16 * 1024;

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

  let body: z.infer<typeof RemoveListingSchema>;
  try {
    body = RemoveListingSchema.parse(
      await readBoundedJson(request, ADMIN_LISTING_REMOVE_BODY_MAX_BYTES),
    );
  } catch (error) {
    if (isRequestBodyTooLargeError(error)) {
      return privateJson(
        { error: "Request body too large" },
        { status: HTTP_STATUS.PAYLOAD_TOO_LARGE },
      );
    }
    if (isInvalidJsonBodyError(error) || error instanceof z.ZodError) {
      return privateJson(
        { error: "A reason and current review version are required." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }
    throw error;
  }
  const reason = truncateText(sanitizeText(body.reason), 500).trim();
  if (!reason) {
    return privateJson({ error: "A reason is required." }, { status: HTTP_STATUS.BAD_REQUEST });
  }

  const { id } = await params;
  const transition = await sellerProfileStaffListingRemovalTransition(
    getOrderStaffReadClient(),
    {
      actorId: admin.id,
      listingId: id,
      reason,
      reviewedAt: new Date(body.reviewedAt),
    },
  );
  if (!transition) {
    return privateJson({ error: "Not found" }, { status: HTTP_STATUS.NOT_FOUND });
  }
  if (transition.blockReason === "LISTING_VERSION_CHANGED") {
    return privateJson(
      { error: "Listing changed after this review card loaded. Refresh and review the current version." },
      { status: HTTP_STATUS.CONFLICT },
    );
  }
  if (!transition.applied || !transition.auditId) {
    throw new Error("Listing removal transition did not return its audit authority");
  }
  const listing = transition.listing;

  await syncGuildMemberListingThreshold(listing.sellerId).catch((error) => {
    Sentry.captureException(error, {
      level: "warning",
      tags: { source: "admin_listing_remove_guild_threshold" },
      extra: { listingId: id, sellerId: listing.sellerId },
    });
  });

  revalidatePath("/browse");
  revalidatePath(`/listing/${id}`);
  revalidatePath(`/seller/${listing.sellerId}`);
  revalidatePath(`/seller/${listing.sellerId}/shop`);
  revalidateListingSearchCaches();
  revalidateFeaturedMakerCaches();

  after(async () => {
    await expireOpenCheckoutSessionsForListing({
      listingId: id,
      sellerId: listing.sellerId,
      source: "admin_listing_remove",
    });
  });

  try {
    const seller = await sellerStaffListingDetailProfile(getOrderStaffReadClient(), admin.id, id);
    const recipient = seller && await userEmailDeliveryRecipient(prisma, { userId: seller.userId });
    if (recipient) {
      await sendRenderedEmail(renderListingRemovedEmail({
        to: recipient.email,
        listingTitle: listing.title,
        reason,
      }));
    }
  } catch (error) {
    Sentry.captureException(error, {
      level: "warning",
      tags: { source: "admin_listing_remove_email" },
      extra: { listingId: id, sellerId: listing.sellerId },
    });
  }

  return privateJson({ ok: true });
}
