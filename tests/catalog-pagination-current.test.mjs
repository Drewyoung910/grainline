import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  CATALOG_MAX_PAGE,
  CATALOG_PAGE_SIZE,
  catalogPageCount,
  catalogPageHref,
  catalogPageNeedsRedirect,
  catalogPageNumber,
  readCatalogSlice,
} from "../src/lib/catalogPaging.ts";

function source(path) {
  return readFileSync(path, "utf8");
}

function pageResult(total, listingIds = []) {
  return {
    total,
    listings: listingIds.map((id) => ({ id })),
    categoryCounts: [],
  };
}

describe("bounded catalog pagination", () => {
  it("keeps pages bounded and canonicalizes query strings", () => {
    assert.equal(CATALOG_PAGE_SIZE, 24);
    assert.equal(CATALOG_MAX_PAGE, 500);
    assert.equal(catalogPageCount(0), 1);
    assert.equal(catalogPageCount(24), 1);
    assert.equal(catalogPageCount(25), 2);
    assert.equal(catalogPageCount(Number.MAX_SAFE_INTEGER), 500);

    assert.equal(catalogPageNumber("999"), 500);
    assert.equal(catalogPageNumber("999", 25), 2);
    assert.equal(catalogPageNumber(["2", "3"], 100), 2);
    assert.equal(catalogPageNumber("not-a-page", 100), 1);

    assert.equal(catalogPageHref("/tag/oak", 1), "/tag/oak");
    assert.equal(catalogPageHref("/tag/oak", 2), "/tag/oak?page=2");
    assert.equal(
      catalogPageHref("/browse/austin", 2, "price_desc"),
      "/browse/austin?sort=price_desc&page=2",
    );
    assert.equal(catalogPageNeedsRedirect(undefined, 1), false);
    assert.equal(catalogPageNeedsRedirect("2", 2), false);
    assert.equal(catalogPageNeedsRedirect("1", 1), true);
    assert.equal(catalogPageNeedsRedirect("002", 2), true);
    assert.equal(catalogPageNeedsRedirect("bogus", 1), true);
    assert.equal(catalogPageNeedsRedirect(["2", "3"], 2), true);
  });

  it("reads one requested slice and retries at most once when inventory shrinks", async () => {
    const stableCalls = [];
    const stable = await readCatalogSlice("2", async (offset, limit) => {
      stableCalls.push([offset, limit]);
      return pageResult(30, ["stable"]);
    });
    assert.deepEqual(stableCalls, [[24, 24]]);
    assert.equal(stable.page, 2);
    assert.equal(stable.requestedPage, 2);

    const shrinkingCalls = [];
    const shrinking = await readCatalogSlice("3", async (offset, limit) => {
      shrinkingCalls.push([offset, limit]);
      return shrinkingCalls.length === 1
        ? pageResult(25)
        : pageResult(25, ["last-page"]);
    });
    assert.deepEqual(shrinkingCalls, [[48, 24], [24, 24]]);
    assert.equal(shrinking.page, 2);
    assert.equal(shrinking.requestedPage, 3);
    assert.deepEqual(shrinking.listings, [{ id: "last-page" }]);

    const changingAgainCalls = [];
    const changingAgain = await readCatalogSlice("3", async (offset, limit) => {
      changingAgainCalls.push([offset, limit]);
      return changingAgainCalls.length === 1
        ? pageResult(25)
        : pageResult(20);
    });
    assert.deepEqual(changingAgainCalls, [[48, 24], [24, 24]]);
    assert.equal(changingAgain.page, 1);

    const emptyCalls = [];
    const empty = await readCatalogSlice("3", async (offset, limit) => {
      emptyCalls.push([offset, limit]);
      return pageResult(0);
    });
    assert.deepEqual(emptyCalls, [[48, 24]]);
    assert.equal(empty.page, 1);
    assert.equal(empty.total, 0);
  });

  it("wires city, category, and tag pages without the rejected pricing experiment", () => {
    const metro = source("src/app/browse/[metroSlug]/page.tsx");
    const category = source("src/app/browse/[metroSlug]/[category]/page.tsx");
    const tag = source("src/app/tag/[slug]/page.tsx");

    for (const route of [metro, category, tag]) {
      assert.match(route, /readCatalogSlice\(/);
      assert.match(route, /catalogPageNeedsRedirect\(/);
      assert.match(route, /<CatalogPager/);
      assert.doesNotMatch(route, /browsePricingFilter|startingPriceCents|hasOptions/);
    }

    for (const route of [metro, category]) {
      assert.match(route, /"position": \(catalogPage\.page - 1\) \* CATALOG_PAGE_SIZE \+ i \+ 1/);
      assert.match(route, /"url": `\$\{BASE_URL\}\$\{catalogPageHref\(basePath, catalogPage\.page\)\}`/);
    }

    assert.match(tag, /getPopularListingTags\(12\)\.catch\(\(error\) => \{/);
    assert.match(tag, /logServerError\(error, \{ source: "tag_popular_tags" \}\)/);
    assert.match(tag, /normalizeTags\(popularTags, 12\)/);
    assert.match(tag, /listingRows\.length > 0[\s\S]*sellerPublicListingCards/);
  });
});
