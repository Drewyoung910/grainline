import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as tags from "../src/lib/tags.ts";
import * as paging from "../src/lib/catalogPaging.ts";
import { publicTagPath } from "../src/lib/publicPaths.ts";

import {
  hasInvalidPublicCatalogPriceRange,
  isPublicCatalogTagCandidate,
} from "../src/lib/listingPublicCatalogFilter.ts";

test("catalog price bounds treat minimum above maximum as an empty search", () => {
  assert.equal(hasInvalidPublicCatalogPriceRange(2_000, 1_000), true);
  assert.equal(hasInvalidPublicCatalogPriceRange(1_000, 1_000), false);
  assert.equal(hasInvalidPublicCatalogPriceRange(1_000, 2_000), false);
  assert.equal(hasInvalidPublicCatalogPriceRange(undefined, 2_000), false);
  assert.equal(hasInvalidPublicCatalogPriceRange(1_000, undefined), false);
});

test("catalog tag candidates reject one malformed stored tag without rejecting the page", () => {
  assert.equal(isPublicCatalogTagCandidate("furniture"), true);
  assert.equal(isPublicCatalogTagCandidate("𐐨".repeat(24)), true);
  assert.equal(isPublicCatalogTagCandidate("𐐨".repeat(25)), false);
  assert.equal(isPublicCatalogTagCandidate(""), false);
  assert.equal(isPublicCatalogTagCandidate(null), false);
});

test("catalog tag candidates reject malformed slugs and keep Unicode letters and decimal digits", () => {
  for (const tag of ["oak-table", "oak-1", "ñ", "青", "ᛮ", "١"]) {
    assert.equal(isPublicCatalogTagCandidate(tag), true, tag);
  }
  for (const bad of ["dj_table", "dj table", "dj-table!", "dj-🪵", "🪵".repeat(24), "🪵".repeat(25), "dj-⓿", "dj\n"]) {
    assert.equal(isPublicCatalogTagCandidate(bad), false, bad);
  }
});

test("tag landing rejects an unsupported slug before a read and keeps canonical redirects", async () => {
  const reads = [];
  const page = loadWithStubs("src/app/tag/[slug]/page.tsx", {
    "@/lib/listingPublicCatalogFilter": { isPublicCatalogTagCandidate },
    "@/lib/tags": tags, "@/lib/catalogPaging": paging, "@/lib/publicPaths": { publicTagPath },
    "@/lib/listingPublicCatalogAccess": {
      listingPublicCatalogCount: async (_, filter) => { reads.push(filter); return 0; },
      listingPublicCatalogPage: async (_, filter) => { reads.push(filter); return { total: 0, listings: [] }; },
    },
    "@/lib/popularTags": { getPopularListingTags: async () => [] },
    "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
    "next/navigation": {
      notFound: () => { throw Error("not found"); },
      permanentRedirect: href => { throw Error(href); },
    },
  });
  const request = slug => ({ params: Promise.resolve({ slug }), searchParams: Promise.resolve({}) });
  const invalid = request(encodeURIComponent("dj-⓿"));
  assert.deepEqual(await page.generateMetadata(invalid), {});
  await assert.rejects(page.default(invalid), /not found/);
  await assert.rejects(page.default(request("dj_table")), { message: "/tag/dj-table" });
  assert.deepEqual(reads, []);
  await page.generateMetadata(request("dj-table"));
  await assert.rejects(page.default(request("dj-table")), /not found/);
  assert.deepEqual(reads, [{ tag: "dj-table" }, { tag: "dj-table", sort: "quality" }]);
});
