import assert from "node:assert/strict";
import test from "node:test";
import { ListingStatus } from "@prisma/client";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const LISTING_ID = "listing-1";
const SELLER_ID = "seller-1";

function loadPublishAction({
  approved,
  auditError = null,
  backfillError = null,
  listingSearchRefreshError = null,
  undeliveredCustomOrder = false,
} = {}) {
  const events = [];
  const transitions = [];
  const loggedSources = [];
  const listing = {
    id: LISTING_ID,
    sellerId: SELLER_ID,
    title: "Walnut desk",
    description: "A handmade desk",
    priceCents: 125_000,
    currency: "usd",
    category: "furniture",
    tags: ["desk"],
    materials: ["walnut"],
    metaDescription: null,
    status: ListingStatus.DRAFT,
    updatedAt: new Date("2026-12-20T12:00:00.000Z"),
    isPrivate: undeliveredCustomOrder,
    reservedForUserId: undeliveredCustomOrder ? "buyer-1" : null,
    customOrderConversationId: undeliveredCustomOrder ? "conversation-1" : null,
    photos: [{ url: "https://example.test/desk.jpg", altText: null }],
    variantGroups: [],
  };

  const actions = loadWithStubs("src/app/seller/[id]/shop/actions.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-1" }) },
    "@sentry/nextjs": { captureException: () => {} },
    "@prisma/client": { ListingStatus },
    "next/cache": {
      revalidatePath: (path) => events.push(`path:${path}`),
    },
    "next/server": {
      after: () => events.push("checkout-expiry-scheduled"),
    },
    "@/lib/db": { prisma: {} },
    "@/lib/userIdentityAccess": {
      userClerkGate: async () => ({ id: "user-1", banned: false, deletedAt: null }),
    },
    "@/lib/ratelimit": {
      listingMutationRatelimit: {},
      safeRateLimit: async () => ({ success: true }),
    },
    "@/lib/sellerProfileOwnerAccess": {
      sellerOwnerCore: async () => ({ sellerProfileId: SELLER_ID, displayName: "Oak Shop" }),
      sellerOwnerListingPublishReview: async () => ({
        chargesEnabled: true,
        vacationMode: false,
        publishReviewListingCount: 2,
        displayName: "Oak Shop",
      }),
    },
    "@/lib/listingOwnerAccess": {
      listingOwnerEditor: async () => listing,
      listingOwnerAiReviewContext: async () => ({
        sellerProfileId: SELLER_ID,
        listingUpdatedAt: listing.updatedAt,
        photoUrls: listing.photos.map((photo) => photo.url),
        recentTitles: [],
      }),
      listingOwnerTransition: async () => true,
    },
    "@/lib/listingAiReviewTransition": {
      applyVersionBoundListingAiReviewTransition: async (_userId, input) => {
        transitions.push(input.status);
        events.push(`transition:${input.status}`);
        return true;
      },
    },
    "@/lib/listingActionState": {
      deleteListingBlockReason: () => null,
      hideListingBlockReason: () => null,
      markAvailableBlockReason: () => null,
      publishListingBlockReason: () => null,
      unhideListingBlockReason: () => null,
      withdrawReviewBlockReason: () => null,
    },
    "@/lib/ai-review": {
      reviewListingWithAI: async () => ({
        approved,
        flags: [],
        confidence: approved ? 0.99 : 0.2,
        reason: approved ? "Approved" : "Needs review",
        altTexts: ["Walnut desk"],
      }),
    },
    "@/lib/audit": {
      logAdminAction: async () => {
        events.push("audit");
        if (auditError) throw auditError;
      },
    },
    "@/lib/photoAltTextBackfill": {
      backfillEmptyAltTexts: async () => {
        events.push("alt-text");
        if (backfillError) throw backfillError;
      },
    },
    "@/lib/checkoutSessionExpiry": {
      expireOpenCheckoutSessionsForListing: async () => ({ checked: 0, expired: 0, failed: 0 }),
    },
    "@/lib/searchCache": {
      revalidateListingSearchCaches: () => {
        events.push("search-cache");
        if (listingSearchRefreshError) throw listingSearchRefreshError;
      },
      revalidateFeaturedMakerCaches: () => events.push("featured-cache"),
    },
    "@/lib/guildListingThreshold": {
      syncGuildMemberListingThreshold: async () => events.push("guild-threshold"),
    },
    "@/lib/foundingMaker": {
      maybeGrantFoundingMaker: async () => {
        events.push("founding-maker");
        return false;
      },
    },
    "@/lib/firstListingEmail": {
      sendFirstListingCongratsIfFirst: async () => events.push("first-listing-email"),
    },
    "@/lib/followerListingNotifications": {
      fanOutListingToFollowers: async () => {},
    },
    "@/lib/customOrderReadyLink": {
      sendCustomOrderReadyLink: async () => ({ messageDelivered: !undeliveredCustomOrder }),
    },
    "@/lib/serverErrorLogger": {
      logServerError: (_error, context) => loggedSources.push(context.source),
    },
  });

  return {
    publish: () => actions.publishListingAction(LISTING_ID),
    events,
    transitions,
    loggedSources,
  };
}

test("a committed review hold schedules cleanup before a failed audit and is not replayed", async () => {
  const harness = loadPublishAction({
    approved: false,
    auditError: new Error("audit unavailable"),
  });

  const result = await harness.publish();

  assert.deepEqual(result, { status: "PENDING_REVIEW" });
  assert.deepEqual(harness.transitions, [ListingStatus.PENDING_REVIEW]);
  assert.ok(
    harness.events.indexOf("checkout-expiry-scheduled") < harness.events.indexOf("audit"),
    "checkout cleanup must be scheduled before the noncritical audit write",
  );
  assert.ok(
    harness.events.indexOf("search-cache") < harness.events.indexOf("audit"),
    "committed listing caches must be refreshed before the noncritical audit write",
  );
  assert.ok(harness.loggedSources.includes("listing_publish_ai_hold_audit"));
});

test("an alt-text follow-up failure never replays the committed transition or suppresses later follow-ups", async () => {
  const harness = loadPublishAction({
    approved: true,
    backfillError: new Error("backfill unavailable"),
  });

  const result = await harness.publish();

  assert.deepEqual(result, { status: "ACTIVE" });
  assert.deepEqual(harness.transitions, [ListingStatus.ACTIVE]);
  assert.ok(
    harness.events.indexOf("search-cache") < harness.events.indexOf("alt-text"),
    "committed listing caches must refresh before optional follow-ups",
  );
  assert.ok(harness.events.includes("guild-threshold"));
  assert.ok(harness.events.includes("founding-maker"));
  assert.ok(harness.events.includes("first-listing-email"));
  assert.ok(harness.loggedSources.includes("listing_publish_alt_text_backfill"));
});

test("a review-hold alt-text failure does not suppress its audit trail", async () => {
  const harness = loadPublishAction({
    approved: false,
    backfillError: new Error("backfill unavailable"),
  });

  const result = await harness.publish();

  assert.deepEqual(result, { status: "PENDING_REVIEW" });
  assert.deepEqual(harness.transitions, [ListingStatus.PENDING_REVIEW]);
  assert.ok(harness.events.includes("audit"));
  assert.ok(harness.loggedSources.includes("listing_publish_alt_text_backfill"));
});

test("one committed cache refresh failure does not suppress the other listing surfaces", async () => {
  const harness = loadPublishAction({
    approved: true,
    listingSearchRefreshError: new Error("tag invalidation unavailable"),
  });

  const result = await harness.publish();

  assert.equal(result.status, "ACTIVE");
  assert.deepEqual(harness.transitions, [ListingStatus.ACTIVE]);
  assert.ok(harness.events.includes("featured-cache"));
  assert.ok(harness.events.includes(`path:/listing/${LISTING_ID}`));
  assert.ok(harness.loggedSources.includes("listing_committed_cache_refresh"));
});

async function clickPublish(publish) {
  let pending, message;
  const toasts = [];
  const Button = loadWithStubs("src/components/ResubmitButton.tsx", {
    react: {
      useState: () => [message, next => { message = next; }],
      useTransition: () => [false, work => { pending = work(); }],
    },
    "@/app/seller/[id]/shop/actions": { publishListingAction: publish },
    "@/components/Toast": { useToast: () => ({ toast: (...args) => toasts.push(args) }) },
  }).default;
  const tree = Button({ listingId: LISTING_ID, label: "Publish" });
  tree.props.children[0].props.onClick();
  await pending;
  return { message, toasts };
}

test("a buyer notification warning survives removal of the Publish button on activation", async () => {
  const harness = loadPublishAction({ approved: true, undeliveredCustomOrder: true });
  let result;
  const { message, toasts } = await clickPublish(async () => {
    result = await harness.publish();
    return result;
  });
  assert.deepEqual(harness.transitions, [ListingStatus.ACTIVE]);
  assert.ok(result.warning);
  assert.deepEqual(toasts, [[result.warning, "error"]]);
  assert.equal(message, null);
});

test("a lost Publish reply leaves the result unconfirmed without resubmitting", async () => {
  const harness = loadPublishAction({ approved: true });
  const { message, toasts } = await clickPublish(async () => {
    await harness.publish();
    throw new Error("response lost");
  });
  assert.deepEqual(harness.transitions, [ListingStatus.ACTIVE]);
  assert.match(message, /couldn't confirm.*Reload/);
  assert.deepEqual(toasts, []);
});

test("an ordinary publish result or server refusal keeps its inline feedback", async () => {
  const error = "Add stock before publishing this listing.";
  assert.deepEqual(await clickPublish(async () => ({ error })), { message: error, toasts: [] });
  assert.deepEqual(await clickPublish(async () => ({ status: "ACTIVE" })), { message: "Published.", toasts: [] });
});
