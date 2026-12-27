import assert from "node:assert/strict";
import test from "node:test";
import { parseSmartSearch } from "../src/lib/smartSearch.ts";

const params = (href) => Object.fromEntries(new URL(href, "https://example.test").searchParams);

for (const [text, q, min, max, category, type] of [
  ["gifts $25-50", "gifts", "25", "50", "STORAGE"],
  ["gifts $25.50–49.95 in stock", "gifts", "25.50", "49.95", "STORAGE", "IN_STOCK"],
  ["table $500-$1,000", "table", "500", "1000", "FURNITURE"],
  ["men's desk $100-$200", "men's desk", "100", "200", "FURNITURE"],
  ["men’s desk $100-$200 made to order", "men’s desk", "100", "200", "FURNITURE", "MADE_TO_ORDER"],
  ["24 inch table $500-$1,000", "24 inch table", "500", "1000", "FURNITURE"],
  ["24-inch table $500-1,000", "24-inch table", "500", "1000", "FURNITURE"],
  ["desk $100-$200 free shipping", "desk free shipping", "100", "200", "FURNITURE"],
  ["desk $100-$200 with free shipping in stock", "desk with free shipping", "100", "200", "FURNITURE", "IN_STOCK"],
]) {
  test("preserve product terms on both price-range paths for " + text, () => {
    const result = parseSmartSearch(text);
    assert.equal(result?.explicitFilter, true);
    const bounds = { q, min, max, ...(type ? { type } : {}) };
    assert.deepEqual(params(result.enterHref), bounds);
    assert.deepEqual(params(result.href), { ...bounds, category });
  });
}

test("dimensions, models and ambiguous prices cannot supply an item range", () => {
  for (const text of [
    "desk under $40–60", "from $50 to 100", "desk $25 to 50", "table $24-36 inches",
    "table $24-$36 inches", "desk 24-36 inches", "D24-50 table", "D24 table $25-50",
    "gifts $25-50 CAD", "gifts $25-50 yen", "gifts $25-50 k", "gifts $25-50 a month",
    "gifts $25-50 or $70", "gifts $25-$50 including shipping", "shipping $25-50",
    "gifts $25-50.999", "gifts $50-25", "gifts $1 200-1,500", "gifts $0-20",
    "gifts $25-100,000.01", "gifts $25-50%", "desk $25-50 free shipping or $70",
    "men's desk not $100-$200", "24 inch table without $100-$200", "desk $1’200-$1,500",
  ]) {
    const result = parseSmartSearch(text);
    if (!result) continue;
    for (const href of [result.enterHref, result.href]) {
      const query = params(href);
      assert.equal(query.min, undefined, text);
      assert.equal(query.max, undefined, text);
      assert.equal(query.q, text, text);
    }
  }
});

test("a currency or payment qualifier before a proposed range stays literal", () => {
  for (const text of [
    "desk in euros $25-50", "desk in pounds $25-50", "Canadian dollars $25-50",
    "desk yen $25-50", "desk in installments $25-50", "desk avoid $25-50",
    "men's desk in euros $100-$200", "desk in pounds $100-$200 free shipping",
  ]) {
    const result = parseSmartSearch(text);
    if (!result) continue;
    for (const href of [result.enterHref, result.href]) {
      const query = params(href);
      assert.equal(query.min, undefined, text);
      assert.equal(query.max, undefined, text);
      assert.equal(query.q, text, text);
    }
  }
});
