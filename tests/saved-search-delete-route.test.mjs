import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

test("deleting a saved search with a NUL id is a 400, not a database error", async () => {
  const deleted = [];
  const route = loadWithStubs("src/app/api/search/saved/route.ts", {
    zod: { z },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk_1" }) },
    "@/lib/ensureUser": { ensureUser: async () => ({ id: "user_1" }) },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/privateResponse": { privateJson: (body, init) => Response.json(body, init) },
    "@/lib/savedSearchOwnerAccess": {
      deleteOwnerSavedSearch: async (_userId, id) => {
        if (id.includes("\u0000")) throw new Error("invalid byte sequence for encoding UTF8: 0x00");
        deleted.push(id);
      },
    },
  });
  const call = (id) => {
    const request = new Request(`https://example.test/api/search/saved?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    request.nextUrl = new URL(request.url);
    return route.DELETE(request);
  };

  assert.equal((await call("search\u0000x")).status, 400);
  assert.equal((await call("search_1")).status, 200);
  assert.deepEqual(deleted, ["search_1"]);
});

test("location is rounded before owner deduplication, storage, API reads and generated links", async () => {
  const captured = [];
  const legacy = { id: "s", listingType: null, shipsWithinDays: null, lat: 32.786541, lng: -96.80109, radiusMiles: 10, tags: [] };
  const availability = loadWithStubs("src/lib/listingAvailabilityFilter.ts");
  const route = loadWithStubs("src/app/api/search/saved/route.ts", {
    zod: { z },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk_1" }) },
    "@/lib/ensureUser": { ensureUser: async () => ({ id: "user_1" }) },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/privateResponse": { privateJson: (body, init) => Response.json(body, init) },
    "@/lib/requestBody": { readBoundedJson: req => req.json(), isInvalidJsonBodyError: () => false, isRequestBodyTooLargeError: () => false },
    "@/lib/categories": { CATEGORY_VALUES: [] },
    "@/lib/tags": { normalizeTags: tags => tags },
    "@/lib/listingAvailabilityFilter": availability,
    "@/lib/dbUserContext": { withSerializableDbUserContext: async (id, fn) => fn({ id }) },
    "@/lib/savedSearchOwnerAccess": {
      findDuplicateOwnerSavedSearch: async (id, criteria, tx) => { captured.push([id, criteria.lat, criteria.lng, tx.id]); return null; },
      createOwnerSavedSearch: async (id, criteria, tx) => { captured.push([id, criteria.lat, criteria.lng, tx.id]); return { id: "s" }; },
      countOwnerSavedSearches: async () => 0,
      listOwnerSavedSearches: async () => [legacy],
    },
  });
  const request = new Request("https://example.test/api/search/saved", { method: "POST", body: JSON.stringify(legacy) });
  assert.equal((await route.POST(request)).status, 200);
  const expected = ["user_1", 32.79, -96.8, "user_1"];
  assert.deepEqual(captured, [expected, expected]);
  const [result] = (await (await route.GET()).json()).searches;
  assert.deepEqual([result.lat, result.lng], [32.79, -96.8]);
  const { savedSearchHref } = loadWithStubs("src/lib/savedSearchPresentation.ts", {
    "@/lib/listingAvailabilityFilter": availability,
  });
  assert.equal(savedSearchHref(legacy), "/browse?lat=32.79&lng=-96.8&radius=10");
  assert.equal(legacy.lat, 32.786541);
});
