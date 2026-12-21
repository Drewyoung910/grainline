import assert from "node:assert/strict";
import { describe, it } from "node:test";

const {
  BLOG_FUZZY_SUGGESTION_MIN_SIMILARITY,
  LISTING_FUZZY_SUGGESTION_MIN_SIMILARITY,
  SEARCH_SUGGESTION_QUERY_MAX_CHARS,
  normalizeSearchSuggestionQuery,
} = await import("../src/lib/searchSuggestionState.ts");

describe("search suggestion state", () => {
  it("normalizes whitespace and compatibility characters before querying", () => {
    assert.equal(normalizeSearchSuggestionQuery("  walnut\u3000table  "), "walnut table");
  });

  it("caps query length before raw SQL similarity comparisons", () => {
    assert.equal(
      normalizeSearchSuggestionQuery("x".repeat(SEARCH_SUGGESTION_QUERY_MAX_CHARS + 20)).length,
      SEARCH_SUGGESTION_QUERY_MAX_CHARS,
    );
  });

  it("removes NUL bytes before database-backed suggestions", () => {
    assert.equal(normalizeSearchSuggestionQuery("wal\u0000nut"), "walnut");
  });

  it("keeps fuzzy thresholds conservative enough to avoid very weak matches", () => {
    assert.equal(LISTING_FUZZY_SUGGESTION_MIN_SIMILARITY >= 0.35, true);
    assert.equal(BLOG_FUZZY_SUGGESTION_MIN_SIMILARITY >= 0.25, true);
  });
});

it("bounds suggestion delivery through response parsing and rejects late JSON", async (t) => {
  const { readSuggestionJson, SUGGESTION_TIMEOUT_MS } = await import("../src/lib/searchSuggestionState.ts");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish;
  const body = new Promise((resolve) => { finish = resolve; });
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    assert.equal(init.cache, "no-store");
    return { ok: true, json: () => body };
  });
  const controller = new AbortController();
  const pending = readSuggestionJson("/local-fixture", controller);
  await Promise.resolve();
  t.mock.timers.tick(SUGGESTION_TIMEOUT_MS);
  assert.equal(controller.signal.aborted, true);
  finish({ items: ["stale"] });
  await assert.rejects(pending, /expired/);
});
