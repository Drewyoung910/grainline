import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import * as customOrderRequestInput from "../src/lib/customOrderRequestInput.ts";
import * as money from "../src/lib/money.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import * as textLength from "../src/lib/textLength.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const common = (limiterCalls) => ({
  zod: { z },
  "@/lib/customOrderRequestInput": customOrderRequestInput,
  "@/lib/money": money,
  "@/lib/sanitize": sanitize,
  "@/lib/textLength": textLength,
  "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-1" }) },
  "@/lib/ratelimit": {
    commissionAttemptRatelimit: "attempt",
    commissionInterestRatelimit: "interest-quota",
    customOrderRequestRatelimit: "custom-order-quota",
    rateLimitResponse: () => ({ status: 429 }),
    safeRateLimit: async (limiter) => { limiterCalls.push(limiter); return { success: true, reset: 0 }; },
  },
  "@/lib/privateResponse": {
    privateJson: (body, init) => ({ status: init?.status ?? 200, body }),
    privateResponse: (response) => response,
  },
  "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
  "@/lib/requestBody": {
    readBoundedJson: async (request) => request.body,
    isInvalidJsonBodyError: () => false,
    isRequestBodyTooLargeError: () => false,
  },
});

function loadInterestRoute({ buyerId = "buyer-1", blocked = false } = {}) {
  const limiterCalls = [];
  const route = loadWithStubs("src/app/api/commission/[id]/interest/route.ts", {
    ...common(limiterCalls),
    "@/lib/db": { prisma: {} },
    "@/lib/commissionRequestAccess": {
      publicCommissionRequestDetail: async () => blocked ? null : ({
        id: "request-1",
        status: "OPEN",
        isOwner: buyerId === "maker-1",
      }),
    },
    "@/lib/userIdentityAccess": {
      userClerkCommissionContext: async () => ({
        id: "maker-1",
        banned: false,
        deletedAt: null,
        sellerProfile: { chargesEnabled: true, vacationMode: false },
      }),
    },
    "@/lib/commissionInterestMessageAccess": {
      createCommissionInterestMessage: async () => ({ ok: true, alreadyInterested: true, conversationId: "convo-1" }),
    },
  });
  return { limiterCalls, post: () => route.POST({}, { params: Promise.resolve({ id: "request-1" }) }) };
}

test("a refused commission interest does not spend the daily quota", async () => {
  for (const options of [{ buyerId: "maker-1" }, { blocked: true }]) {
    const { limiterCalls, post } = loadInterestRoute(options);
    const response = await post();
    assert.ok(response.status >= 400, JSON.stringify(options));
    assert.deepEqual(limiterCalls, ["attempt"], JSON.stringify(options));
  }
});

test("200 refused interest attempts on your own request each pass the attempt limiter", async () => {
  const { limiterCalls, post } = loadInterestRoute({ buyerId: "maker-1" });
  for (let i = 0; i < 200; i += 1) await post();
  assert.equal(limiterCalls.length, 200);
  assert.ok(limiterCalls.every((limiter) => limiter === "attempt"));
});

test("an accepted commission interest spends one quota token", async () => {
  const { limiterCalls, post } = loadInterestRoute();
  assert.equal((await post()).status, 200);
  assert.deepEqual(limiterCalls, ["attempt", "interest-quota"]);
});

function loadCustomOrderRoute({ acceptsCustomOrders = true } = {}) {
  const limiterCalls = [];
  const messages = [];
  const route = loadWithStubs("src/app/api/messages/custom-order-request/route.ts", {
    ...common(limiterCalls),
    "@/lib/db": { prisma: { block: { findFirst: async () => null } } },
    "@/lib/userIdentityAccess": {
      userClerkActor: async () => ({ id: "buyer-1", name: "Buyer", banned: false, deletedAt: null }),
    },
    "@/lib/userRelationshipAccess": {
      userCustomOrderSellerState: async () => ({
        sellerProfileId: "seller-1",
        banned: false,
        deletedAt: null,
        acceptsCustomOrders,
        chargesEnabled: true,
        stripeAccountId: "acct_1",
      }),
    },
    "@/lib/sellerOrderState": { sellerOrderBlockReason: () => null, sellerOrderBlockMessage: () => "" },
    "@/lib/customOrderRequestAccess": {
      createCustomOrderRequestMessage: async input => {
        messages.push(input);
        return { ok: true, conversationId: "convo-1", messageId: "message-1" };
      },
    },
  });
  return { limiterCalls, messages, route };
}

const validRequest = {
  sellerUserId: "maker-1",
  description: "A walnut desk with drawers",
};

function customRequest(body) {
  return {
    body,
    headers: new Headers({
      [customOrderRequestInput.CUSTOM_ORDER_REQUEST_VIEWER_HEADER]: "clerk-1",
    }),
  };
}

test("a refused custom-order request does not spend the daily quota", async () => {
  const cases = [
    [{}, { description: "" }],
    [{}, { ...validRequest, budget: "not a number" }],
    [{}, { ...validRequest, budget: "999999999999999" }],
    [{}, { ...validRequest, sellerUserId: "buyer-1" }],
    [{ acceptsCustomOrders: false }, validRequest],
  ];
  for (const [options, body] of cases) {
    const { limiterCalls, route } = loadCustomOrderRoute(options);
    const response = await route.POST(customRequest(body));
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.deepEqual(limiterCalls, ["attempt"], JSON.stringify(body));
  }
});

test("200 refused custom-order requests each pass the attempt limiter", async () => {
  const { limiterCalls, route } = loadCustomOrderRoute({ acceptsCustomOrders: false });
  for (let i = 0; i < 200; i += 1) await route.POST(customRequest(validRequest));
  assert.equal(limiterCalls.length, 200);
  assert.ok(limiterCalls.every((limiter) => limiter === "attempt"));
});

test("an over-limit attempt is refused before any account or seller lookup", async () => {
  let lookups = 0;
  const route = loadWithStubs("src/app/api/messages/custom-order-request/route.ts", {
    ...common([]),
    "@/lib/ratelimit": {
      commissionAttemptRatelimit: "attempt",
      customOrderRequestRatelimit: "custom-order-quota",
      rateLimitResponse: () => ({ status: 429 }),
      safeRateLimit: async () => ({ success: false, reset: 0 }),
    },
    "@/lib/userIdentityAccess": { userClerkActor: async () => { lookups += 1; return null; } },
  });
  assert.equal((await route.POST(customRequest(validRequest))).status, 429);
  assert.equal(lookups, 0);
});

test("an accepted custom-order request spends one quota token", async () => {
  const { limiterCalls, route } = loadCustomOrderRoute();
  const response = await route.POST(customRequest(validRequest));
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(limiterCalls, ["attempt", "custom-order-quota"]);
});

for (const [label, fields, hint] of [
  ["19 characters after normalization", { description: "Cafe\u0301 table in maple" }, /at least 20/i],
  ["an empty description after cleanup", { description: "\u200b".repeat(20) }, /at least 20/i],
  ["501 characters after expanding a fraction", { description: "a".repeat(497) + '½"' }, /description.*500/i],
  ["201 size characters after expanding a fraction", { dimensions: "b".repeat(197) + '½"' }, /dimensions.*200/i],
]) {
  test(`custom requests refuse ${label} before the daily quota and keep the corrected details intact`, async () => {
    const { limiterCalls, messages, route } = loadCustomOrderRoute();
    const refused = await route.POST(customRequest({ ...validRequest, ...fields }));
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, hint);
    assert.deepEqual(limiterCalls, ["attempt"]);
    assert.deepEqual(messages, []);

    const corrected = {
      ...validRequest, description: "a".repeat(496) + '½"', dimensions: "b".repeat(196) + '½"',
    };
    assert.equal((await route.POST(customRequest(corrected))).status, 200);
    assert.deepEqual(limiterCalls, ["attempt", "attempt", "custom-order-quota"]);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].description, "a".repeat(496) + '1⁄2"');
    assert.equal(messages[0].dimensions, "b".repeat(196) + '1⁄2"');
  });
}

test("a normalized twenty-character request is long enough and full size details count code points", async () => {
  const { messages, route } = loadCustomOrderRoute();
  const description = "Cafe\u0301 table in maple.";
  const dimensions = "🪵" + "b".repeat(195) + '½"';
  assert.equal((await route.POST(customRequest({ ...validRequest, description, dimensions }))).status, 200);
  assert.equal(messages[0].description, "Café table in maple.");
  assert.equal(messages[0].dimensions, "🪵" + "b".repeat(195) + '1⁄2"');
});
