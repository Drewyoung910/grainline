import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as responses from "../src/lib/privateResponse.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import * as profanity from "../src/lib/profanity.ts";
import * as requestBody from "../src/lib/requestBody.ts";
import * as reviewText from "../src/lib/reviewText.ts";

async function submitReview({ targetFails = false, comment } = {}) {
  const events = [];
  const writes = [];
  let targetReads = 0;
  const { POST } = loadWithStubs("src/app/api/reviews/route.ts", {
    zod: { z },
    "@/lib/sanitize": sanitize,
    "@/lib/reviewText": reviewText,
    "@/lib/profanity": profanity,
    "@/lib/privateResponse": responses,
    "@clerk/nextjs/server": {
      auth: async () => ({ userId: "clerk-buyer" }),
    },
    "@/lib/requestBody": requestBody,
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
              create: async ({ data }) => {
                events.push("created");
                writes.push(data);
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
      body: JSON.stringify({ listingId: "desk", ratingX2: 8, comment }),
    }),
  );

  return { response, events, writes };
}

test("a review that expands past the limit is refused without silently losing the end", async () => {
  const { response, events, writes } = await submitReview({ comment: "½" + "a".repeat(1997) + "!" });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /2,001.*2,000/);
  assert.deepEqual(writes, []);
  assert.deepEqual(events, []);
});

test("an exact 2,000-character normalized review keeps the final character", async () => {
  const { response, writes } = await submitReview({ comment: "½" + "a".repeat(1996) + "🪵" });
  assert.equal(response.status, 200);
  assert.equal(writes[0].comment, "1⁄2" + "a".repeat(1996) + "🪵");
});

test("the raw review limit still applies even when trimming would shorten it", async () => {
  const { response, writes } = await submitReview({ comment: " " + "a".repeat(2000) });
  assert.equal(response.status, 400);
  assert.deepEqual(writes, []);
});

test("a rating alone still saves without a comment", async () => {
  const { response, writes } = await submitReview({ comment: null });
  assert.equal(response.status, 200);
  assert.equal(writes[0].comment, "");
});

test("a post-commit notification-target failure cannot turn a saved review into a failed request", async () => {
  const { response, events } = await submitReview({ targetFails: true });

  assert.deepEqual(await response.json(), { ok: true, id: "review-1" });
  assert.deepEqual(events, ["created", "cache", "review_notification_target"]);
});
