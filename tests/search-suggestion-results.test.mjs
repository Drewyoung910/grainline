import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const { normalizeSearchSuggestionQuery } = await import("../src/lib/searchSuggestionState.ts");
const { normalizeDisplayNameForLookup } = await import("../src/lib/sanitize.ts");
const {
  SEARCH_SUGGESTION_ITEM_LIMIT,
  buildSearchSuggestionItems,
  humanizeSearchTag,
  sellerNameSuggestionInputSupported,
} = await import("../src/lib/searchSuggestionResults.ts");

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

// Audit #1264 crashed on an emoji plus `&`, repeated, because `&` used to be
// stored as `&amp;`. Ampersands now stay one character, so the remaining way
// to fit the code-point cap but not the UTF-16 one is a run of emoji.
const crashInput = "🪵".repeat(80);

describe("search suggestion seller-name input bounds (#1264)", () => {
  it("reproduces the normalized query that the seller-name lookup rejects", () => {
    const q = normalizeSearchSuggestionQuery(crashInput);
    const normalized = normalizeDisplayNameForLookup(q);

    // The cap counts code points, so the normalized key fits the code-point
    // limit but not 100 UTF-16 units, which is what
    // sellerPublicNameSuggestions() measures.
    assert.equal(Array.from(normalized).length, 80);
    assert.ok(normalized.length > 100, `expected > 100 UTF-16 units, got ${normalized.length}`);
    assert.equal(sellerNameSuggestionInputSupported(q, normalized), false);
  });

  it("accepts ordinary queries, including short emoji ones", () => {
    for (const raw of ["walnut", "Oak & Iron", "🪵 boards", "(🪵&)".repeat(4), "(🪵&)".repeat(16)]) {
      const q = normalizeSearchSuggestionQuery(raw);
      assert.equal(sellerNameSuggestionInputSupported(q, normalizeDisplayNameForLookup(q)), true, raw);
    }
    assert.equal(sellerNameSuggestionInputSupported("", ""), false);
  });

  it("mirrors the bounds the seller-name lookup enforces", () => {
    const access = source("src/lib/sellerProfilePublicAccess.ts");
    const lookup = access.slice(access.indexOf("export async function sellerPublicNameSuggestions"));
    assert.match(lookup, /query\.length < 1\s*\|\| query\.length > 200\s*\|\| normalizedQuery\.length > 100/);
  });

  it("gates both suggestion routes' seller-name lookups on the supported range", () => {
    const globalSuggestions = source("src/app/api/search/suggestions/route.ts");
    const blogSuggestions = source("src/app/api/blog/search/suggestions/route.ts");
    assert.match(
      globalSuggestions,
      /sellerNameSuggestionInputSupported\(q, normalizedDisplayNameQuery\)\s*\?\s*sellerPublicNameSuggestions\(meDbId, q, normalizedDisplayNameQuery, true, 2\)\s*:\s*Promise\.resolve\(\[\]\)/,
    );
    assert.match(
      blogSuggestions,
      /sellerNameSuggestionInputSupported\(q, normalizedDisplayNameQuery\)\s*\?\s*sellerPublicNameSuggestions\(meDbId, q, normalizedDisplayNameQuery, false, 3\)\s*:\s*Promise\.resolve\(\[\]\)/,
    );
  });
});

describe("typed header search suggestions (UI-19)", () => {
  it("links pieces, makers, and tags directly to their pages", () => {
    const items = buildSearchSuggestionItems({
      listingTitles: [{ id: "cmlisting000000000000002", title: "Custom DJ Table with large base" }],
      tags: ["custom-dj-table", "dj-table"],
      makers: [{ id: "cmoxk16o4000004jp08936xtp", displayName: "Custom-DJ" }],
      fuzzyListingTitles: [],
    });

    assert.deepEqual(items, [
      {
        type: "listing",
        label: "Custom DJ Table with large base",
        href: "/listing/cmlisting000000000000002--custom-dj-table-with-large-base",
      },
      { type: "tag", label: "custom dj table", href: "/tag/custom-dj-table" },
      { type: "tag", label: "dj table", href: "/tag/dj-table" },
      { type: "maker", label: "Custom-DJ", href: "/seller/cmoxk16o4000004jp08936xtp--custom-dj" },
    ]);
  });

  it("links a listing title straight to the piece when its id is known", () => {
    const [item] = buildSearchSuggestionItems({
      listingTitles: [{ id: "cmlisting000000000000001", title: "Walnut Bowl" }],
      tags: [],
      makers: [],
      fuzzyListingTitles: [],
    });
    assert.deepEqual(item, {
      type: "listing",
      label: "Walnut Bowl",
      href: "/listing/cmlisting000000000000001--walnut-bowl",
    });
  });

  it("keeps distinct piece destinations and a maker that share a name", () => {
    const items = buildSearchSuggestionItems({
      listingTitles: [
        { id: "cmlisting000000000000003", title: "Walnut Works" },
        { id: "cmlisting000000000000004", title: "walnut works " },
      ],
      tags: [],
      makers: [{ id: "cmseller00000000000001", displayName: "Walnut Works" }],
      fuzzyListingTitles: [{ id: "cmlisting000000000000003", title: "WALNUT WORKS" }],
    });
    assert.deepEqual(items.map((item) => item.type), ["listing", "listing", "maker"]);
  });

  it("caps the list at the item limit", () => {
    const items = buildSearchSuggestionItems({
      listingTitles: Array.from({ length: 6 }, (_, i) => ({
        id: `cmlisting0000000000001${i}`,
        title: `Furniture piece ${i}`,
      })),
      tags: ["furniture", "furniture-set"],
      makers: [{ id: "cmseller00000000000002", displayName: "Furniture Co" }],
      fuzzyListingTitles: [{ id: "cmlisting000000000000020", title: "Furnture bench" }],
    });
    assert.equal(items.length, SEARCH_SUGGESTION_ITEM_LIMIT);
    assert.ok(items.every((item) => ["listing", "search", "maker", "tag"].includes(item.type)));
  });

  it("humanizes hyphenated tags for display", () => {
    assert.equal(humanizeSearchTag("custom-dj-table"), "custom dj table");
    assert.equal(humanizeSearchTag("hand_carved"), "hand carved");
  });

  it("returns typed items alongside the backward-compatible flat list", () => {
    const route = source("src/app/api/search/suggestions/route.ts");
    assert.match(route, /listingPublicTitleSuggestions\(meDbId, q\)/);
    assert.match(route, /Promise\.allSettled/);
    assert.match(route, /partial: partialSections\.length > 0/);
    assert.match(route, /const \{ exact: listings, fuzzy: fuzzyRows \} = listingTitles/);
    assert.match(route, /listingSuggestionDetails\(meDbId/);
    assert.match(route, /suggestions: suggestions\.slice\(0, 8\),\s*items,\s*blogs,/);
    assert.match(route, /categories: matchingCategoryValues\.map/);
  });

  it("renders typed items in the dropdown instead of the flat list", () => {
    const searchBar = source("src/components/SearchBar.tsx");
    assert.match(searchBar, /value\.filter\(isSuggestionItem\)/);
    assert.doesNotMatch(searchBar, /data\.suggestions/);
    assert.match(searchBar, /router\.push\(safeInternalPath\(option\.item\.href, browseSearchUrl\(option\.item\.label\)\)\)/);
    // Header-scoped suggestions never establish whether any pieces match.
    assert.doesNotMatch(searchBar, /"No matches"|recent=1|Recently added/);
    assert.match(searchBar, /popular-tags\?scope=header/);
    assert.match(searchBar, /suggestions\?q=.*&scope=header/);
    assert.match(searchBar, /readSuggestionJson<SuggestionsResponse>/);
    assert.match(searchBar, /phraseCompletions\(/);
  });
});
