import assert from "node:assert/strict";
import test from "node:test";
import * as prisma from "@prisma/client";
import * as listingActions from "../src/lib/listingActionState.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function fixture(options = {}) {
  const effects = [];
  const row = {
    id: "piece", sellerId: "shop", status: "DRAFT", listingType: "MADE_TO_ORDER",
    updatedAt: new Date(123), title: "Walnut desk", priceCents: 50000, currency: "usd",
    tags: [], materials: [], photos: [], variantGroups: [], isPrivate: false, ...options.row,
  };
  const actions = loadWithStubs("src/app/seller/[id]/shop/actions.ts", {
    "@prisma/client": prisma,
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/userIdentityAccess": { userClerkGate: async () => ({ id: "maker" }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/listingActionState": listingActions,
    "@/lib/listingOwnerAccess": {
      listingOwnerEditor: async () => row,
      canReopenCustomSale: async (actor, id) => {
        effects.push([actor, id]);
        return options.allowReopen;
      },
      listingOwnerAiReviewContext: async () => ({
        sellerProfileId: "shop", listingUpdatedAt: row.updatedAt, photoUrls: [], recentTitles: [],
      }),
    },
    "@/lib/sellerProfileOwnerAccess": {
      sellerOwnerCore: async () => ({ sellerProfileId: "shop" }),
      sellerOwnerListingPublishReview: async () => ({ chargesEnabled: true, publishReviewListingCount: 1 }),
    },
    "@/lib/audit": { logAdminAction: async () => "logged" },
    "@/lib/ai-review": { reviewListingWithAI: async () => {
      effects.push("review");
      return { approved: !options.hold, confidence: 1, flags: [], altTexts: [] };
    } },
    "@/lib/listingAiReviewTransition": { applyVersionBoundListingAiReviewTransition: async (_, input) => {
      effects.push(input.status);
      return !options.stale;
    } },
    "@/lib/customOrderReadyLink": { sendCustomOrderReadyLink: async () => {
      effects.push("buyer");
      return { messageDelivered: !options.uncertain };
    } },
    "@/lib/guildListingThreshold": { syncGuildMemberListingThreshold: async () => {
      effects.push("guild");
      if (options.guildFailure) throw Error("guild");
    } },
    "@/lib/firstListingEmail": { sendFirstListingCongratsIfFirst: async () => effects.push("first") },
    "next/server": { after: () => effects.push("scheduled") },
    "next/cache": { revalidatePath: () => { if (options.refreshFailure) throw Error("cache"); } },
    "@/lib/serverErrorLogger": { logServerError: (_, info) => effects.push(info.source) },
  });
  return { actions, effects };
}

test("publishing from the editor stops before review if another tab changed this draft", async () => {
  const { actions, effects } = fixture();
  assert.match((await actions.publishListingAction("piece", 122)).error, /changed/);
  assert.deepEqual(effects, []);
});

test("a stale review cannot trigger publication effects", async () => {
  const { actions, effects } = fixture({ stale: true });
  assert.match((await actions.publishListingAction("piece", 123)).error, /changed/);
  assert.deepEqual(effects, ["review", "ACTIVE"]);
});

test("failures after a successful transition never submit a second verdict", async () => {
  for (const hold of [false, true]) {
    const { actions, effects } = fixture({ refreshFailure: true, guildFailure: true, hold });
    const result = await actions.publishListingAction("piece", 123);
    const status = hold ? "PENDING_REVIEW" : "ACTIVE";
    assert.deepEqual(result, { status });
    assert.deepEqual(effects.filter(value => ["ACTIVE", "PENDING_REVIEW"].includes(value)), [status]);
    assert.equal(effects.includes("first"), !hold);
    assert.equal(effects.at(-1), "listing_shop_cache_refresh");
  }
});

test("sold reservations require clear order and checkout evidence through both seller actions", async () => {
  const row = { isPrivate: true, status: "SOLD", reservedForUserId: "buyer", customOrderConversationId: "thread" };
  for (const name of ["markAvailableAction", "publishListingAction"]) {
    const { actions, effects } = fixture({ row, allowReopen: false });
    assert.match((await actions[name]("piece", 123)).error, /order or an open checkout/);
    assert.deepEqual(effects, [["maker", "piece"]]);
  }
  const correction = fixture({ row, allowReopen: true, uncertain: true, refreshFailure: true });
  const result = await correction.actions.markAvailableAction("piece");
  assert.equal(result.status, "ACTIVE");
  assert.match(result.warning, /unconfirmed/);
  assert.deepEqual(correction.effects, [["maker", "piece"], "review", "ACTIVE", "buyer", "guild", "listing_shop_cache_refresh"]);
  const ordinary = fixture({ row: { status: "SOLD" } });
  assert.equal((await ordinary.actions.markAvailableAction("piece")).status, "ACTIVE");
  assert.equal(ordinary.effects[0], "review");
});

test("a reserved draft sends the buyer link without scheduling public announcements", async () => {
  const { actions, effects } = fixture({ row: {
    isPrivate: true, reservedForUserId: "buyer", customOrderConversationId: "thread",
  } });
  assert.deepEqual(await actions.publishListingAction("piece", 123), { status: "ACTIVE" });
  assert.deepEqual(effects, ["review", "ACTIVE", "buyer", "guild"]);
});

test("shop actions do not publish a piece moved to another status in a second tab", async () => {
  for (const [status, expected] of [
    ["DRAFT", "REJECTED"], ["SOLD", "DRAFT"], ["HIDDEN", "DRAFT"], ["SOLD", "SOLD"], ["DRAFT", undefined],
  ]) {
    const { actions, effects } = fixture({ row: { status } });
    assert.match((await actions.publishListingAction("piece", expected)).error, /listing changed/i);
    assert.deepEqual(effects, []);
  }
  for (const status of ["DRAFT", "REJECTED"]) {
    const { actions } = fixture({ row: { status } });
    assert.equal((await actions.publishListingAction("piece", status)).status, "ACTIVE");
  }
});
