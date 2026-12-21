import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as http from "../src/lib/httpStatus.ts";
import * as responses from "../src/lib/privateResponse.ts";

async function submitReview({ cacheFails = false, targetFails = false } = {}) {
  const events = [];
  let targetReads = 0;
  const { POST } = loadWithStubs("src/app/api/reviews/route.ts", {
    zod: { z },
    "@/lib/privateResponse": responses,
    "@clerk/nextjs/server": {
      auth: async () => ({ userId: "clerk-buyer" }),
    },
    "@/lib/requestBody": {
      readBoundedJson: (request) => request.json(),
    },
    "@/lib/ratelimit": {
      safeRateLimit: async () => ({ success: true }),
    },
    "@/lib/ensureUser": {
      ensureUserByClerkId: async () => ({
        id: "buyer",
        role: "USER",
        name: "Buyer",
      }),
    },
    "@/lib/sellerProfilePublicAccess": {
      sellerActorReviewListingTarget: async () => {
        targetReads += 1;
        if (targetFails && targetReads > 1) throw new Error("recipient lookup unavailable");
        return {
          title: "Desk",
          seller: { userId: "maker", ownerAccountActive: true },
        };
      },
    },
    "@/lib/db": {
      prisma: {
        review: { findFirst: async () => null },
        $transaction: async (run) =>
          run({
            review: {
              create: async () => {
                events.push("created");
                return { id: "review-1" };
              },
            },
          }),
      },
    },
    "@/lib/orderEligibilityAuthority": {
      lockReviewEligibleOrderItem: async () => ({ sellerProfileId: "shop" }),
    },
    "@/lib/uploadPersistenceVerification": {
      filterVerifiedFirstPartyMediaUrlsForUser: async () => [],
    },
    "@/lib/reviewPhotoState": {
      reviewPhotoSelectionIsComplete: () => true,
    },
    "@/lib/searchCache": {
      revalidateFeaturedMakerCaches: () => {
        events.push("cache");
        if (cacheFails) throw new Error("cache unavailable");
      },
    },
    "@/lib/notifications": {
      createNotification: async () => events.push("notified"),
    },
    "@/lib/userEmailDeliveryAccess": {
      userEmailDeliveryRecipient: async () => {
        events.push("email");
        return null;
      },
    },
    "@sentry/nextjs": {
      captureException: (_error, context) =>
        events.push(context.tags.source),
    },
  });

  const response = await POST(
    new Request("https://thegrainline.com/api/reviews", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ listingId: "desk", ratingX2: 8 }),
    }),
  );

  return { response, events };
}

test("a post-commit notification-target failure cannot turn a saved review into a failed request", async () => {
  const { response, events } = await submitReview({ targetFails: true });

  assert.deepEqual(await response.json(), { ok: true, id: "review-1" });
  assert.deepEqual(events, ["created", "cache", "review_notification_target"]);
});

test("a post-commit cache failure cannot turn a saved review into a failed request", async () => {
  const { response, events } = await submitReview({ cacheFails: true });

  assert.deepEqual(await response.json(), { ok: true, id: "review-1" });
  assert.deepEqual(events, [
    "created",
    "cache",
    "review_cache_refresh",
    "notified",
    "email",
  ]);
});

test("a post-commit cache failure cannot turn a staff review deletion into a failed request", async () => {
  const events = [];
  const { DELETE } = loadWithStubs("src/app/api/admin/reviews/[id]/route.ts", {
    "@clerk/nextjs/server": {
      auth: async () => ({ userId: "clerk-admin", sessionId: "session" }),
    },
    "@/lib/httpStatus": http,
    "@/lib/privateResponse": responses,
    "@/lib/db": {
      prisma: {
        review: {
          findUnique: async () => ({
            id: "review-1",
            listingId: "listing-1",
            reviewerId: "buyer-1",
          }),
        },
      },
    },
    "@/lib/userIdentityAccess": {
      userClerkGate: async () => ({ id: "admin-1", role: "ADMIN" }),
    },
    "@/lib/adminPinApi": { requireStaffAdminPinForApi: async () => null },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => ({}) },
    "@/lib/listingStaffAccess": {
      listingStaffReferenceTargets: async () => [{ sellerProfileId: "seller-1" }],
    },
    "@/lib/dbUserContext": {
      withDbUserContext: async (_actorId, run) => run({
        review: { delete: async () => events.push("deleted") },
      }),
    },
    "@/lib/sellerRatingSummary": {
      refreshSellerRatingSummary: async () => events.push("summary"),
    },
    "@/lib/audit": {
      logAdminActionOrThrow: async () => events.push("audit"),
    },
    "@/lib/searchCache": {
      revalidateFeaturedMakerCaches: () => {
        events.push("featured-cache");
        throw new Error("cache unavailable");
      },
    },
    "next/cache": {
      revalidatePath: (path) => events.push(`path:${path}`),
    },
    "@sentry/nextjs": {
      captureException: (_error, context) => events.push(context.tags.source),
    },
  });

  const response = await DELETE(
    new Request("https://thegrainline.com/api/admin/reviews/review-1", { method: "DELETE" }),
    { params: Promise.resolve({ id: "review-1" }) },
  );

  assert.deepEqual(await response.json(), { ok: true });
  assert.deepEqual(events, [
    "deleted",
    "summary",
    "audit",
    "featured-cache",
    "admin_review_cache_refresh",
    "path:/listing/listing-1",
  ]);
});
