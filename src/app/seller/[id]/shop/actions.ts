"use server";
import { auth } from "@clerk/nextjs/server";
import * as Sentry from "@sentry/nextjs";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { deleteListingWithCleanup, listingDeletePublicError } from "@/lib/listingDelete";
import { ListingStatus } from "@prisma/client";
import { fanOutListingToFollowers } from "@/lib/followerListingNotifications";
import {
  deleteListingBlockReason,
  hideListingBlockReason,
  markAvailableBlockReason,
  publishListingBlockReason,
  unhideListingBlockReason,
  withdrawReviewBlockReason,
} from "@/lib/listingActionState";
import { backfillEmptyAltTexts } from "@/lib/photoAltTextBackfill";
import { planPhotoAltTextBackfill } from "@/lib/photoAltTextBackfillState";
import { maybeGrantFoundingMaker } from "@/lib/foundingMaker";
import { sendFirstListingCongratsIfFirst } from "@/lib/firstListingEmail";
import { expireOpenCheckoutSessionsForListing } from "@/lib/checkoutSessionExpiry";
import { listingMutationRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { syncGuildMemberListingThreshold } from "@/lib/guildListingThreshold";
import { revalidateFeaturedMakerCaches, revalidateListingSearchCaches } from "@/lib/searchCache";
import { logServerError } from "@/lib/serverErrorLogger";
import { sendCustomOrderReadyLink } from "@/lib/customOrderReadyLink";
import {
  sellerOwnerCore,
  sellerOwnerListingPublishReview,
} from "@/lib/sellerProfileOwnerAccess";
import {
  listingOwnerAiReviewContext,
  listingOwnerEditor,
  listingOwnerTransition,
} from "@/lib/listingOwnerAccess";
import { applyVersionBoundListingAiReviewTransition } from "@/lib/listingAiReviewTransition";

const customOrderReadyWarning = "Listing is live, but the buyer was not notified. Contact support; delivery is safe to retry.";

type PhotoFill = { id: string; altText: string };
type PublishListingResult =
  | { status: "ACTIVE" | "PENDING_REVIEW"; warning?: string; photoFills?: PhotoFill[] }
  | { error: string };
async function findOwnedListing(
  listingId: string,
  ownerId: string,
  seller: { sellerProfileId: string; displayName: string },
) {
  const listing = await listingOwnerEditor(ownerId, listingId);
  if (!listing || listing.sellerId !== seller.sellerProfileId) return null;
  return {
    ...listing,
    seller: { userId: ownerId, displayName: seller.displayName },
  };
}

type OwnedListing = NonNullable<Awaited<ReturnType<typeof findOwnedListing>>>;
type OwnedListingResult =
  | { ok: true; listing: OwnedListing }
  | { ok: false; error: string };

// Ensure the calling user owns this listing and the action is rate-limited.
async function getOwnedListing(listingId: string): Promise<OwnedListingResult> {
  const { userId } = await auth();
  if (!userId) return { ok: false, error: "Sign in to update listings." };

  const { success } = await safeRateLimit(listingMutationRatelimit, userId);
  if (!success) return { ok: false, error: "Too many listing updates. Try again shortly." };

  const me = await userClerkGate(prisma, userId);
  if (!me) return { ok: false, error: "Account not found." };
  if (me.banned || me.deletedAt) return { ok: false, error: "Account access is restricted." };

  const seller = await sellerOwnerCore(me.id);
  if (!seller) return { ok: false, error: "Listing not found." };
  const listing = await findOwnedListing(listingId, me.id, seller);
  if (!listing) return { ok: false, error: "Listing not found." };
  return { ok: true, listing };
}

function revalidateListingSurfaces(listingId: string, sellerId: string) {
  const refreshes: Array<{ surface: string; refresh: () => void }> = [
    { surface: "listing-search", refresh: revalidateListingSearchCaches },
    { surface: "featured-maker", refresh: revalidateFeaturedMakerCaches },
    { surface: "seller-shop", refresh: () => revalidatePath(`/seller/${sellerId}/shop`) },
    { surface: "seller-profile", refresh: () => revalidatePath(`/seller/${sellerId}`) },
    { surface: "listing", refresh: () => revalidatePath(`/listing/${listingId}`) },
    { surface: "dashboard", refresh: () => revalidatePath("/dashboard") },
    { surface: "browse", refresh: () => revalidatePath("/browse") },
  ];

  for (const { surface, refresh } of refreshes) {
    try {
      refresh();
    } catch (error) {
      try {
        logServerError(error, {
          source: "listing_committed_cache_refresh",
          level: "warning",
          extra: { listingId, sellerId, surface },
        });
      } catch {
        // Reporting must not replace an already-committed listing result.
      }
    }
  }
}

function queueCheckoutSessionExpiryForListing(listingId: string, sellerId: string, source: string) {
  try {
    after(async () => {
      try {
        await expireOpenCheckoutSessionsForListing({
          listingId,
          sellerId,
          source,
        });
      } catch (error) {
        logServerError(error, {
          source: "listing_checkout_expiry_followup",
          level: "warning",
          extra: { listingId, sellerId, trigger: source },
        });
      }
    });
  } catch (error) {
    try {
      logServerError(error, {
        source: "listing_checkout_expiry_schedule",
        level: "warning",
        extra: { listingId, sellerId, trigger: source },
      });
    } catch {
      // Reporting must not replace an already-committed listing result.
    }
  }
}

async function runListingPostCommitFollowup(
  listingId: string,
  sellerId: string,
  source: string,
  followup: () => Promise<unknown>,
) {
  try {
    await followup();
  } catch (error) {
    try {
      logServerError(error, {
        source,
        level: "warning",
        extra: { listingId, sellerProfileId: sellerId },
      });
    } catch {
      // Reporting must not replace an already-committed listing result.
    }
  }
}

// Only a live listing can be hidden, so a HIDDEN one was already announced. Unhiding
// it is not news, however long it was away.
function shouldNotifyFollowersOnActivation(listing: { status: ListingStatus }) {
  return (
    listing.status === ListingStatus.DRAFT ||
    listing.status === ListingStatus.PENDING_REVIEW ||
    listing.status === ListingStatus.REJECTED
  );
}

function queueFollowerFanoutForActiveListing(listing: {
  id: string;
  title: string;
  priceCents: number;
  currency: string | null;
  sellerId: string;
  seller: { displayName: string | null };
}) {
  after(async () => {
    try {
      await fanOutListingToFollowers({
        sellerProfileId: listing.sellerId,
        sellerDisplayName: listing.seller.displayName,
        listing,
      });
    } catch (error) {
      // Non-fatal: listing activation should not roll back if follower fan-out fails.
      Sentry.captureException(error, {
        level: "warning",
        tags: { source: "listing_activation_follower_fanout" },
        extra: { listingId: listing.id, sellerProfileId: listing.sellerId },
      });
    }
  });
}

// Runs after the listing change has committed. A failure here must not turn
// a successful hide, sale or publish into an error (or, for publish, into
// the AI-error hold using the listing's old version); log it like Delete does.
async function syncThreshold(sellerId: string) {
  await syncGuildMemberListingThreshold(sellerId).catch((error) => {
    logServerError(error, {
      source: "seller_listing_status_guild_threshold",
      level: "warning",
      extra: { sellerId },
    });
  });
}

export async function hideListingAction(listingId: string) {
  const owned = await getOwnedListing(listingId);
  if (!owned.ok) return { ok: false, error: owned.error };
  const listing = owned.listing;
  const blockReason = hideListingBlockReason(listing);
  if (blockReason) return { ok: false, error: blockReason };
  const result = await listingOwnerTransition(listing.seller.userId, {
    listingId,
    operation: "HIDE",
  });
  if (!result) return { ok: false, error: "Listing state changed; refresh and try again." };
  await syncThreshold(listing.sellerId);
  queueCheckoutSessionExpiryForListing(listingId, listing.sellerId, "listing_hide");
  revalidateListingSurfaces(listingId, listing.sellerId);
  return { ok: true };
}

export async function unhideListingAction(listingId: string) {
  const owned = await getOwnedListing(listingId);
  if (!owned.ok) return { error: owned.error };
  const listing = owned.listing;
  const blockReason = unhideListingBlockReason(listing);
  if (blockReason) return { error: blockReason };
  return publishListingAction(listingId);
}

export async function markSoldAction(listingId: string) {
  const owned = await getOwnedListing(listingId);
  if (!owned.ok) return { ok: false, error: owned.error };
  const listing = owned.listing;
  // Only ACTIVE and SOLD_OUT can be marked as sold
  if (listing.status !== "ACTIVE" && listing.status !== "SOLD_OUT") {
    return { ok: false, error: "Only active or sold-out listings can be marked sold." };
  }
  const result = await listingOwnerTransition(listing.seller.userId, {
    listingId,
    operation: "MARK_SOLD",
  });
  if (!result) return { ok: false, error: "Listing state changed; refresh and try again." };
  await syncThreshold(listing.sellerId);
  queueCheckoutSessionExpiryForListing(listingId, listing.sellerId, "listing_mark_sold");
  revalidateListingSurfaces(listingId, listing.sellerId);
  return { ok: true };
}

export async function deleteListingAction(listingId: string) {
  const owned = await getOwnedListing(listingId);
  if (!owned.ok) return { ok: false, error: owned.error };
  const listing = owned.listing;
  const blockReason = deleteListingBlockReason(listing);
  if (blockReason) return { ok: false, error: blockReason };
  let outcome: "deleted" | "archived";
  try {
    outcome = await deleteListingWithCleanup(listingId, listing.seller.userId);
  } catch (error) {
    return {
      ok: false,
      error: listingDeletePublicError(error) ?? "Could not delete this listing.",
    };
  }
  await syncGuildMemberListingThreshold(listing.sellerId).catch((error) => {
    Sentry.captureException(error, {
      level: "warning",
      tags: { source: "seller_listing_delete_guild_threshold" },
      extra: { listingId, sellerId: listing.sellerId },
    });
  });
  queueCheckoutSessionExpiryForListing(
    listingId,
    listing.sellerId,
    outcome === "archived" ? "listing_delete_archive" : "listing_delete_hard",
  );
  revalidateListingSurfaces(listingId, listing.sellerId);
  return { ok: true, outcome };
}

export async function withdrawListingReviewAction(listingId: string) {
  const owned = await getOwnedListing(listingId);
  if (!owned.ok) return { ok: false, error: owned.error };
  const listing = owned.listing;
  const blockReason = withdrawReviewBlockReason(listing);
  if (blockReason) return { ok: false, error: blockReason };

  const result = await listingOwnerTransition(listing.seller.userId, {
    listingId,
    operation: "WITHDRAW_REVIEW",
    expectedUpdatedAt: listing.updatedAt,
  });
  if (!result) return { ok: false, error: "Listing state changed; refresh and try again." };

  revalidateListingSurfaces(listingId, listing.sellerId);
  return { ok: true };
}

export async function markAvailableAction(listingId: string) {
  const owned = await getOwnedListing(listingId);
  if (!owned.ok) return { error: owned.error };
  const listing = owned.listing;
  const blockReason = markAvailableBlockReason(listing);
  if (blockReason) return { error: blockReason };
  // Seller-initiated reactivation must go through AI/admin review.
  if (listing.status === "REJECTED") return { error: "Rejected listings must be edited and resubmitted." };
  return publishListingAction(listingId);
}

export async function publishListingAction(listingId: string, expectedRevision?: number): Promise<PublishListingResult> {
  const owned = await getOwnedListing(listingId);
  if (!owned.ok) return { error: owned.error };
  const listing = owned.listing;
  if (expectedRevision !== undefined && listing.updatedAt.getTime() !== expectedRevision) {
    return { error: "This listing changed after your save. Reload it and review the latest version before publishing." };
  }
  const blockReason = publishListingBlockReason(listing);
  if (blockReason) return { error: blockReason };

  const sellerReview = await sellerOwnerListingPublishReview(
    listing.seller.userId,
    listing.sellerId,
  );
  // Two different fixes, so two messages: reconnecting a bank that is
  // already connected would not end vacation mode.
  if (!sellerReview?.chargesEnabled) {
    return { error: "Connect your bank account in Shop Settings to publish." };
  }
  if (sellerReview.vacationMode) {
    return { error: "Your shop is on vacation. Turn off vacation mode in Shop Settings to publish." };
  }

  let committed: "ACTIVE" | "PENDING_REVIEW" | undefined;
  let warning: string | undefined;
  let photoFills: PhotoFill[] | undefined;

  try {
    const listingCount = sellerReview.publishReviewListingCount;

    const { reviewListingWithAI } = await import("@/lib/ai-review");
    const { logAdminAction } = await import("@/lib/audit");

    const aiContext = await listingOwnerAiReviewContext(
      listing.seller.userId,
      listing.id,
    );
    if (
      !aiContext
      || aiContext.sellerProfileId !== listing.sellerId
      || aiContext.listingUpdatedAt.getTime() !== listing.updatedAt.getTime()
    ) {
      return { error: "Listing state changed; refresh and try again." };
    }
    const reviewedImageUrls = [...aiContext.photoUrls];

    const aiResult = await reviewListingWithAI({
      listingId: listing.id,
      sellerId: listing.sellerId,
      title: listing.title,
      description: listing.description,
      priceCents: listing.priceCents,
      currency: listing.currency,
      category: listing.category ?? null,
      tags: [...listing.tags],
      sellerName: sellerReview.displayName,
      listingCount,
      imageUrls: reviewedImageUrls,
      metaDescription: listing.metaDescription,
      materials: [...listing.materials],
      variantLabels: listing.variantGroups.flatMap((group) => [
        group.name,
        ...group.options.map((option) => option.label),
      ]),
      photoAltTexts: listing.photos.map((photo) => photo.altText),
      recentListingTitles: aiContext.recentTitles.map((title) => ({ title })),
    }).catch((error) => {
      logServerError(error, {
        source: "listing_publish_ai_review",
        level: "warning",
        extra: { listingId: listing.id, sellerProfileId: listing.sellerId },
      });
      return {
        approved: false,
        flags: ["AI review error"],
        confidence: 0,
        reason: "AI error, sending to staff review",
        altTexts: [] as string[],
      };
    });

    const shouldHold = !aiResult.approved || aiResult.flags.length > 0 || aiResult.confidence < 0.8;

    if (shouldHold) {
      const updateResult = await applyVersionBoundListingAiReviewTransition(
        listing.seller.userId,
        {
          listingId,
          reviewedAt: listing.updatedAt,
          sourceStatus: listing.status,
          status: ListingStatus.PENDING_REVIEW,
          flags: aiResult.flags,
          score: aiResult.confidence,
        },
      );
      if (!updateResult) {
        return { error: "Listing state changed; refresh and try again." };
      }
      committed = "PENDING_REVIEW";
      queueCheckoutSessionExpiryForListing(listingId, listing.sellerId, "listing_ai_hold");
      revalidateListingSurfaces(listingId, listing.sellerId);
      await runListingPostCommitFollowup(
        listingId,
        listing.sellerId,
        "listing_publish_alt_text_backfill",
        () => backfillEmptyAltTexts(listing.seller.userId, listing.id, aiResult.altTexts, reviewedImageUrls),
      );
      await runListingPostCommitFollowup(
        listingId,
        listing.sellerId,
        "listing_publish_ai_hold_audit",
        () => logAdminAction({
          adminId: listing.seller.userId,
          action: "AI_HOLD_LISTING",
          targetType: "LISTING",
          targetId: listingId,
          reason: aiResult.reason,
          metadata: { flags: aiResult.flags, confidence: aiResult.confidence },
        }),
      );
      return { status: "PENDING_REVIEW" };
    } else {
      const shouldNotifyFollowers = shouldNotifyFollowersOnActivation(listing);
      const updateResult = await applyVersionBoundListingAiReviewTransition(
        listing.seller.userId,
        {
          listingId,
          reviewedAt: listing.updatedAt,
          sourceStatus: listing.status,
          status: ListingStatus.ACTIVE,
          flags: aiResult.flags,
          score: aiResult.confidence,
        },
      );
      if (!updateResult) {
        return { error: "Listing state changed; refresh and try again." };
      }
      committed = "ACTIVE";
      revalidateListingSurfaces(listingId, listing.sellerId);
      await runListingPostCommitFollowup(
        listingId,
        listing.sellerId,
        "listing_publish_alt_text_backfill",
        () => backfillEmptyAltTexts(listing.seller.userId, listing.id, aiResult.altTexts, reviewedImageUrls),
      );
      if (expectedRevision !== undefined && aiResult.altTexts?.length) {
        // Only the editor needs this receipt if a later step leaves it open.
        photoFills = planPhotoAltTextBackfill([...listing.photos], aiResult.altTexts, reviewedImageUrls)
          .map(({ id, altText }) => ({ id, altText }));
      }
      if (listing.isPrivate && listing.reservedForUserId && listing.customOrderConversationId) {
        try {
          const readyLink = await sendCustomOrderReadyLink({
            listingId,
            sellerUserId: listing.seller.userId,
          });
          if (!readyLink.messageDelivered) warning = customOrderReadyWarning;
        } catch (error) {
          warning = customOrderReadyWarning;
          logServerError(error, {
            source: "listing_publish_custom_order_ready_delivery",
            level: "warning",
            extra: { listingId, sellerProfileId: listing.sellerId },
          });
        }
      }
      await syncThreshold(listing.sellerId);
      // First active listing for this seller might earn the Founding Maker badge.
      await maybeGrantFoundingMaker(listing.sellerId);
      if (!listing.isPrivate) {
        await sendFirstListingCongratsIfFirst({
          sellerProfileId: listing.sellerId,
          sellerUserId: listing.seller.userId,
          sellerDisplayName: listing.seller.displayName,
          listing,
        });
      }
      if (shouldNotifyFollowers && !listing.isPrivate) {
        queueFollowerFanoutForActiveListing(listing);
      }
      return { status: "ACTIVE", ...(warning ? { warning, ...(photoFills ? { photoFills } : {}) } : {}) };
    }
  } catch (error) {
    logServerError(error, {
      source: "listing_publish_ai_review_followup",
      level: "warning",
      extra: { listingId, sellerProfileId: listing.sellerId },
    });
    if (committed) {
      return {
        status: committed,
        ...(photoFills ? { photoFills } : {}),
        warning: warning ?? (committed === "ACTIVE"
          ? "Listing is live. Some follow-up steps could not be confirmed. Check the listing before taking further action."
          : "Listing is awaiting staff review. No need to resubmit."),
      };
    }
    // Fail closed: AI review error → send to admin review (not ACTIVE)
    const updateResult = await applyVersionBoundListingAiReviewTransition(
      listing.seller.userId,
      {
        listingId,
        reviewedAt: listing.updatedAt,
        sourceStatus: listing.status,
        status: ListingStatus.PENDING_REVIEW,
        flags: ["AI review error"],
        score: 0,
      },
    ).catch((updateError) => {
      logServerError(updateError, {
        source: "listing_publish_ai_error_mark_failed",
        level: "error",
        extra: { listingId, sellerProfileId: listing.sellerId },
      });
      return false;
    });
    if (!updateResult) {
      return { error: "Listing state changed; refresh and try again." };
    }
    queueCheckoutSessionExpiryForListing(listingId, listing.sellerId, "listing_ai_error_hold");
    revalidateListingSurfaces(listingId, listing.sellerId);
    return { status: "PENDING_REVIEW" as const };
  }
}
