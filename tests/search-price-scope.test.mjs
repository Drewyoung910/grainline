import test from "node:test";
import assert from "node:assert/strict";
import { parseSmartSearch } from "../src/lib/smartSearch.ts";

for (const [text, words] of [
  ["walnut or oak desk under $99.25", "walnut or oak desk"],
  ["desk with no drawers under $99.25", "desk with no drawers"],
  ["desk under $99.25 with free shipping", "desk with free shipping"],
  ["desk no more than $99.25", "desk"],
  ["desk $99.25 or less", "desk"],
  ["desk under $99.25 or less", "desk"],
]) {
  test("only the explicit product ceiling becomes a filter: " + text, () => {
    const parsed = parseSmartSearch(text);
    assert.ok(parsed?.explicitFilter);
    for (const target of [parsed.href, parsed.enterHref]) {
      const params = new URL(target, "https://example.test").searchParams;
      assert.equal(params.get("q"), words);
      assert.equal(params.get("max"), "99.25");
      assert.equal(params.has("type"), false);
    }
    assert.equal(parsed.enterHref.includes("category="), false);
  });
}
for (const text of [
  "oak desk under $50 or $100", "oak desk under $50 or 100",
  "oak desk not under $50", "oak desk no less than $50", "oak desk no more than $50 or $80",
  "oak desk not in stock", "oak desk no longer in stock", "oak desk in stock or made to order",
  "oak desk shipping under $50", "oak desk under $50 including shipping",
  "oak desk under $50 or free shipping", "oak desk under $50 or more",
  "oak desk in stock or under $50", "oak desk under $50 with no shipping fees",
  "oak desk under $1 200", "oak desk not $50 or less",
]) {
  test("do not silently apply conflicting terms: " + text, () => {
    const parsed = parseSmartSearch(text);
    if (!parsed) return;
    for (const target of [parsed.href, parsed.enterHref]) {
      const params = new URL(target, "https://example.test").searchParams;
      assert.equal(params.has("max"), false);
      assert.equal(params.has("type"), false);
      assert.equal(params.get("q"), text);
    }
  });
}

for (const [term, q] of [
  ["tray under $50 USD or less", "tray"],
  ["desk under $50 with no drawers", "desk with no drawers"],
  ["desk with free shipping under $50", "desk with free shipping"],
  ["walnut or oak desk under $50", "walnut or oak desk"],
  ["desk with no oak under $50", "desk with no oak"],
]) {
  test("keep the requested product text without inventing a qualifier: " + term, () => {
    const smart = parseSmartSearch(term);
    assert.deepEqual(Object.fromEntries(new URL(smart.enterHref, "https://example.test").searchParams), { q, max: "50" });
    if (/\b(?:or oak|no oak)\b/.test(term)) assert.deepEqual(smart.chips, ["Under $50"]);
  });
}

for (const term of [
  "oak desk under $50 or less than 100", "oak desk in stock or less than $100",
  "oak desk no price under $100", "oak desk no items under $100",
  "oak desk not priced under $100", "oak desk over $50 or less",
  "oak desk under $50 or less desirable", "oak desk under $50 or less or $75",
  "oak desk no lower than $50", "oak desk with no budget under $50",
]) {
  test("a distinct alternative or negated budget stays literal: " + term, () => {
    const smart = parseSmartSearch(term);
    if (smart) assert.deepEqual(Object.fromEntries(new URL(smart.enterHref, "https://example.test").searchParams), { q: term });
  });
}

for (const [term, q, max] of [
  ["No knots walnut table under $400", "No knots walnut table", "400"],
  ["table or desk under $500", "table or desk", "500"],
  ["under $900 free shipping", "free shipping", "900"],
]) {
  test("explicit dollar cap keeps product wording on both routes: " + term, () => {
    const smart = parseSmartSearch(term);
    assert.equal(smart?.explicitFilter, true);
    for (const href of [smart.href, smart.enterHref]) {
      assert.deepEqual(Object.fromEntries(new URL(href, "https://example.test").searchParams), { q, max });
    }
  });
}

for (const term of [
  "No tables under $400", "No budget limit under $400", "No price caps under $400",
  "No items priced under $400", "No listings selling for under $400",
  "No knots walnut table not under $400", "No knots walnut table under $400 or $600",
]) {
  test("negated or competing bounds still stay literal: " + term, () => {
    assert.equal(parseSmartSearch(term), null);
  });
}

test("both explicit dollar endpoints survive with their cents on both routes", () => {
  for (const text of [
    "oak desk between $500 and $1,250.50 in stock",
    "in stock oak desk from $500 to $1250.50",
    "oak desk $500–$1,250.50, ready to ship",
    "$500-$1250.50 oak desk in stock",
  ]) {
    const smart = parseSmartSearch(text);
    assert.equal(smart?.explicitFilter, true, text);
    assert.ok(smart.chips.includes("$500–$1,250.50"));
    const bounds = { min: "500", max: "1250.50", type: "IN_STOCK", q: "oak desk" };
    const params = href => Object.fromEntries(new URL(href, "https://example.test").searchParams);
    assert.deepEqual(params(smart.enterHref), bounds);
    assert.deepEqual(params(smart.href), { ...bounds, category: "FURNITURE" });
  }
});

test("a price range alone can include the exact endpoints and nothing else", () => {
  for (const [text, min, max] of [
    ["$25-$50", "25", "50"],
    ["$0.01 to $100,000", "0.01", "100000"],
    ["between $49.90 and $49.9", "49.90", "49.90"],
    ["$50.01 — $50.02", "50.01", "50.02"],
  ]) {
    const smart = parseSmartSearch(text);
    assert.equal(smart?.explicitFilter, true, text);
    assert.equal(smart.href, smart.enterHref);
    assert.deepEqual(Object.fromEntries(new URL(smart.href, "https://example.test").searchParams), { min, max });
  }
});

test("never take either endpoint of an ambiguous or malformed range", () => {
  for (const phrase of [
    "between 24 and 36 inches", "from 5 to 8 feet", "24-36", "$24-$36 inches", "$24 x $36",
    "between $80 and $50", "$25-$100,000.01", "$0-$1", "$10-$40.999", "$10-$40k", "$50-$1,25",
    "$50..-$75", "$50--$75", "$5,0-$75", "1 $10-$40", "$10-$4 000", "$10-$40.", "$10-$40%",
    "not between $5 and $10", "without $10-$45", "no more than $20 to $30", "or $50-$100",
    "between $10 and $20 or $50", "under $50-$100", "from $50 to 100", "$50 or less or $70",
    "between $50 to $100", "between $50 and $100 or more", "$50 to $100 and under $200",
    "$500-$550 per month", "$50-$100 CAD", "shipping $50-$100", "$50-$100 including tax",
  ]) {
    const text = "oak desk " + phrase;
    const parsed = parseSmartSearch(text);
    if (!parsed) continue;
    for (const href of [parsed.href, parsed.enterHref]) {
      const params = new URL(href, "https://example.test").searchParams;
      assert.equal(params.get("q"), text, text);
      assert.equal(params.has("min") || params.has("max"), false, text);
    }
  }
});
