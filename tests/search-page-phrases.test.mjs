import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Guard the selection boundary. Only the hydrated rows actually rendered
// on these pages should contribute vocabulary to the shared search field.
for (const [page, rows] of [
  ["page", "[...topPicks, ...newArrivals]"],
  ["browse/page", "listings"],
]) {
  test(`${page} exposes phrases only for the displayed product rows`, () => {
    const source = readFileSync(new URL(`../src/app/${page}.tsx`, import.meta.url), "utf8");
    const markers = [...source.matchAll(/data-search-phrases=\{([^}]+)\}/g)];
    assert.deepEqual(markers.map(([, expression]) => expression), [`pageSearchPhrases(${rows})`]);
    if (page === "browse/page") {
      // The empty-results screen can show unrelated featured pieces.
      assert.ok(markers[0].index > source.lastIndexOf("<main "));
    }
  });
}
