import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { z } from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { CATEGORY_VALUES } from "../src/lib/categories.ts";
import { normalizeTags } from "../src/lib/tags.ts";
import { sanitizeText, truncateText } from "../src/lib/sanitize.ts";
import { codePointLength } from "../src/lib/textLength.ts";

const source = (path) => resolve(process.cwd(), path);

function savedSearchRouteFixture() {
  const captured = [];
  const route = loadWithStubs(source("src/app/api/search/saved/route.ts"), {
    "next/server": { NextRequest: Request },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-user" }) },
    "@prisma/client": {},
    "@/lib/categories": { CATEGORY_VALUES },
    zod: { z },
    "@/lib/ensureUser": { ensureUser: async () => ({ id: "db-user" }) },
    "@/lib/db": { prisma: {} },
    "@/lib/apiAccountAccess": { accountAccessErrorResponse: () => null },
    "@/lib/ratelimit": {
      savedSearchRatelimit: {},
      safeRateLimit: async () => ({ success: true, reset: 0 }),
      rateLimitResponse: () => Response.json({}, { status: 429 }),
    },
    "@/lib/tags": { DEFAULT_MAX_TAGS: 10, normalizeTags },
    "@/lib/sanitize": { sanitizeText, truncateText },
    "@/lib/textLength": { codePointLength },
    "@/lib/requestBody": {
      readBoundedJson: (request) => request.json(),
      isInvalidJsonBodyError: () => false,
      isRequestBodyTooLargeError: () => false,
    },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/dbUserContext": {
      withSerializableDbUserContext: async (_userId, action) => action({}),
    },
    "@/lib/savedSearchOwnerAccess": {
      findDuplicateOwnerSavedSearch: async (_userId, criteria) => {
        captured.push(criteria);
        return { id: "saved-search" };
      },
      countOwnerSavedSearches: async () => 0,
      createOwnerSavedSearch: async () => ({ id: "created-search" }),
      deleteOwnerSavedSearch: async () => ({ count: 0 }),
      listOwnerSavedSearches: async () => [],
    },
    "@/lib/listingAvailabilityFilter": {
      normalizeListingAvailability: (listingType, shipsWithinDays) => ({
        listingType,
        shipsWithinDays: listingType === "MADE_TO_ORDER" ? null : shipsWithinDays,
      }),
    },
  });

  return {
    captured,
    post: (body) => route.POST(new Request("https://grainline.test/api/search/saved", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })),
  };
}

test("saved search accepts 200 Unicode code points but rejects 201", async () => {
  const fixture = savedSearchRouteFixture();
  const accepted = await fixture.post({ q: "😀".repeat(200) });
  assert.equal(accepted.status, 200);
  assert.equal(fixture.captured[0].query, "😀".repeat(200));

  const rejected = await fixture.post({ q: "😀".repeat(201) });
  assert.equal(rejected.status, 400);
  assert.equal(fixture.captured.length, 1);
});

test("saved search rejects fractional cents and an eleventh distinct visible tag", async () => {
  const fixture = savedSearchRouteFixture();
  assert.equal((await fixture.post({ q: "desk", minPrice: 100.5 })).status, 400);
  assert.equal((await fixture.post({
    q: "desk",
    tags: Array.from({ length: 11 }, (_, index) => `tag-${index}`),
  })).status, 400);
  assert.equal(fixture.captured.length, 0);

  const duplicateTags = await fixture.post({
    q: "desk",
    tags: ["Oak", "oak", ...Array.from({ length: 9 }, (_, index) => `tag-${index}`)],
  });
  assert.equal(duplicateTags.status, 200);
  assert.equal(fixture.captured[0].tags.length, 10);
});

test("saved search rejects an unknown category instead of silently dropping it", async () => {
  const fixture = savedSearchRouteFixture();
  const rejected = await fixture.post({ q: "desk", category: "not-a-category" });
  assert.equal(rejected.status, 400);
  assert.equal(fixture.captured.length, 0);

  const accepted = await fixture.post({ category: "furniture" });
  assert.equal(accepted.status, 200);
  assert.equal(fixture.captured[0].category, "FURNITURE");
});

test("saved search requires latitude, longitude, and radius as one complete trio", async () => {
  for (const body of [
    { q: "desk", radiusMiles: 25 },
    { q: "desk", lat: 30, lng: -97 },
    { q: "desk", lat: 30, radiusMiles: 25 },
  ]) {
    const fixture = savedSearchRouteFixture();
    const response = await fixture.post(body);
    assert.equal(response.status, 400);
    assert.equal(fixture.captured.length, 0);
  }

  const fixture = savedSearchRouteFixture();
  const response = await fixture.post({ q: "desk", lat: 30.123, lng: -97.456, radiusMiles: 25 });
  assert.equal(response.status, 200);
  assert.deepEqual(
    [fixture.captured[0].lat, fixture.captured[0].lng, fixture.captured[0].radiusMiles],
    [30.12, -97.46, 25],
  );
});

test("queryless relevance canonicalizes to the actual newest default", async () => {
  const queryless = savedSearchRouteFixture();
  assert.equal((await queryless.post({ category: "FURNITURE", sort: "relevant" })).status, 200);
  assert.equal(queryless.captured[0].sort, null);

  const queried = savedSearchRouteFixture();
  assert.equal((await queried.post({ q: "desk", sort: "relevant" })).status, 200);
  assert.equal(queried.captured[0].sort, "relevant");
});

test("duplicate lookup treats omitted and explicit default sorts as equivalent", () => {
  const { ownerSavedSearchWhere } = loadWithStubs(source("src/lib/savedSearchOwnerAccess.ts"), {
    "@/lib/categories": { CATEGORY_VALUES },
    "@/lib/dbUserContextState": { normalizeDbUserContextUserId: (value) => value },
  });
  const criteria = {
    query: "desk",
    category: null,
    listingType: null,
    shipsWithinDays: null,
    minRating: null,
    lat: null,
    lng: null,
    radiusMiles: null,
    sort: null,
    minPrice: null,
    maxPrice: null,
    tags: [],
  };
  assert.deepEqual(ownerSavedSearchWhere("user", criteria).OR, [
    { sort: null },
    { sort: "relevant" },
  ]);
  assert.deepEqual(ownerSavedSearchWhere("user", { ...criteria, query: null }).OR, [
    { sort: null },
    { sort: "newest" },
  ]);
  assert.equal(ownerSavedSearchWhere("user", { ...criteria, sort: "popular" }).sort, "popular");
});
