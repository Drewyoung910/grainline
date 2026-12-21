import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { formatCommissionBudgetRange } from "../src/lib/commissionBudget.ts";
import * as money from "../src/lib/money.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as locationPrivacy from "../src/lib/locationPrivacy.ts";

function loadRoute(
  sellerProfile = null,
  geocode = async () => null,
  verifyImages = async ({ urls }) => urls,
) {
  const limiterCalls = [];
  const created = [];
  const route = loadWithStubs("src/app/api/commission/route.ts", {
    zod: { z },
    "@/lib/money": money,
    "@/lib/sanitize": sanitize,
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-1" }) },
    "@/lib/db": { prisma: {} },
    "@/lib/commissionRequestAccess": {
      createOwnerCommissionRequest: async (_userId, input) => {
        created.push(input);
        return { id: "new-request" };
      },
      assignOwnerCommissionRequestMetros: async () => undefined,
      publicCommissionRequestCount: async () => 0,
      publicCommissionRequestPage: async () => ({ rows: [] }),
    },
    "@/lib/ratelimit": {
      commissionAttemptRatelimit: "attempt",
      commissionCreateRatelimit: "daily-quota",
      commissionReferenceImageIpRatelimit: "image-ip",
      searchRatelimit: "search",
      getIP: () => "127.0.0.1",
      rateLimitResponse: () => new Response(null, { status: 429 }),
      safeRateLimit: async (limiter) => { limiterCalls.push(limiter); return { success: true, reset: 0 }; },
    },
    "@/lib/userIdentityAccess": {
      userClerkCommissionContext: async () => ({ id: "user-1", banned: false, deletedAt: null, sellerProfile }),
    },
    "@/lib/requestBody": {
      readBoundedJson: async (request) => request.body,
      isInvalidJsonBodyError: () => false,
      isRequestBodyTooLargeError: () => false,
    },
    "@/lib/privateResponse": {
      privateJson: (body, init) => ({ status: init?.status ?? 200, body }),
      privateResponse: (response) => response,
    },
    "@/lib/uploadPersistenceVerification": {
      filterVerifiedFirstPartyMediaUrlsForUser: verifyImages,
    },
    "@/lib/profanity": { containsProfanity: () => ({ flagged: false, matches: [] }), containsSlur: () => false },
    "@/lib/httpStatus": { HTTP_STATUS: { BAD_REQUEST: 400, UNAUTHORIZED: 401, FORBIDDEN: 403, PAYLOAD_TOO_LARGE: 413 } },
    "@/lib/categories": { CATEGORY_VALUES: [] },
    "@/lib/urlValidation": { isFirstPartyMediaUrl: () => true },
    "@/lib/reverse-geocode": { geocodePublicLocality: geocode },
    "@/lib/locationPrivacy": locationPrivacy,
    "@/lib/geo-metro": { findOrCreateMetro: async () => ({ metroId: null, cityMetroId: null }) },
  });
  return { route, limiterCalls, created };
}



const valid = { title: "Walnut desk", description: "A desk" };

test("a rejected commission post does not spend the daily quota", async () => {
  const rejected = [
    { ...valid, budgetMin: 500, budgetMax: 100 },
    { ...valid, budgetMin: "not a number" },
    { ...valid, isNational: false },
    { title: "" },
  ];
  for (const body of rejected) {
    const { route, limiterCalls } = loadRoute();
    const response = await route.POST({ body });
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.deepEqual(limiterCalls, ["attempt"], JSON.stringify(body));
  }
});

test("every refused commission post still passes the short attempt limiter", async () => {
  const { route, limiterCalls } = loadRoute();
  for (let i = 0; i < 200; i += 1) {
    await route.POST({ body: { ...valid, budgetMin: 500, budgetMax: 100 } });
  }
  assert.equal(limiterCalls.filter((limiter) => limiter === "attempt").length, 200);
  assert.equal(limiterCalls.includes("daily-quota"), false);
});

test("reference-photo work is bounded before the daily creation quota is spent", async () => {
  const { route, limiterCalls } = loadRoute();
  await route.POST({ body: { ...valid, referenceImageUrls: ["https://cdn.thegrainline.com/a.jpg"] } });
  assert.deepEqual(limiterCalls, ["attempt", "image-ip", "daily-quota"]);
});

test("an unverified reference photo is refused before spending the daily creation quota", async () => {
  const { route, limiterCalls, created } = loadRoute(
    null,
    async () => null,
    async () => [],
  );
  const response = await route.POST({
    body: { ...valid, referenceImageUrls: ["https://cdn.thegrainline.com/a.jpg"] },
  });

  assert.equal(response.status, 400);
  assert.match(response.body.error, /verify every reference photo/u);
  assert.deepEqual(limiterCalls, ["attempt", "image-ip"]);
  assert.equal(created.length, 0);
});

test("a valid commission post spends one quota token", async () => {
  const { route, limiterCalls, created } = loadRoute();
  const response = await route.POST({ body: valid });
  assert.equal(response.status, 200);
  assert.deepEqual(limiterCalls, ["attempt", "daily-quota"]);
  assert.equal(created.length, 1);
});

test("sanitizing cannot push commission text past its column", async () => {
  const { route, created } = loadRoute();
  const response = await route.POST({
    body: { title: "&".repeat(100), description: "&".repeat(1000), timeline: "&".repeat(200) },
  });
  assert.equal(response.status, 200);
  assert.ok(Array.from(created[0].timeline).length <= 200);
  assert.ok(Array.from(created[0].title).length <= 150);
  assert.ok(Array.from(created[0].description).length <= 5000);
});

test("a zero budget is stored as no budget", async () => {
  const { route, created } = loadRoute();
  await route.POST({ body: { ...valid, budgetMin: 0, budgetMax: "0.00" } });
  assert.equal(created[0].budgetMinCents, null);
  assert.equal(created[0].budgetMaxCents, null);
});

test("a zero budget already saved shows as no budget", () => {
  assert.equal(formatCommissionBudgetRange(0, 0), null);
  assert.equal(formatCommissionBudgetRange(0, 50_000), "Up to $500");
  assert.equal(formatCommissionBudgetRange(10_000, 0), "From $100");
  assert.equal(formatCommissionBudgetRange(10_000, 50_000), "$100\u2013$500");
});

test("a buyer without a seller location can post a local request by city", async () => {
  const lookups = [];
  const { route, limiterCalls, created } = loadRoute(null, async (city, state) => {
    lookups.push([city, state]);
    return { city, state: "Texas", stateCode: "tx", latitude: 30.2672, longitude: -97.7431 };
  });
  const response = await route.POST({ body: { ...valid, isNational: false, localCity: " Austin ", localState: "TX" } });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(lookups, [["Austin", "TX"]]);
  assert.equal(created[0].isNational, false);
  assert.equal(typeof created[0].lat, "number");
  // Stored point is blurred, never the geocoded centre itself.
  assert.ok(created[0].radiusMeters > 0);
  assert.deepEqual(limiterCalls, ["attempt", "daily-quota"]);
});

test("an unknown or missing city refuses before the daily quota", async () => {
  for (const body of [
    { ...valid, isNational: false, localCity: "Nowhereville", localState: "TX" },
    { ...valid, isNational: false, localCity: "", localState: "TX" },
  ]) {
    const { route, limiterCalls, created } = loadRoute(null, async () => null);
    const response = await route.POST({ body });
    assert.equal(response.status, 400);
    assert.deepEqual(limiterCalls, ["attempt"]);
    assert.equal(created.length, 0);
  }
});
