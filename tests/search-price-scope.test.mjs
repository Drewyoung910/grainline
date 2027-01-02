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
  ["lamp under 50 dollars", "lamp"],
  ["cutting board under $50 each", "cutting board"],
  ["Each sign under $50", "Each sign"],
  ["USD coin holder under $50", "USD coin holder"],
  ["lamp under $50 USD", "lamp"],
  ["lamp under $50 bucks", "lamp"],
  ["lamp under 50 bucks", "lamp"],
  ["lamp under $50 apiece", "lamp"],
  ["under 50 dollars walnut tray", "walnut tray"],
  ["Bucks County sign under $50", "Bucks County sign"],
  ["under $50 Bucks County sign", "Bucks County sign"],
  ["under $50 USD coin holder", "USD coin holder"],
  ["under $50 dollar sign", "dollar sign"],
  ["under $50 buck carving", "buck carving"],
  ["lamp under $50 with brass fittings", "lamp with brass fittings"],
  ["shelf under $50 each with brackets", "shelf each with brackets"],
  ["shelf under $50 24 inches wide", "shelf 24 inches wide"],
  ["tray under $50 USD or less", "tray"],
  ["desk under $50 with no drawers", "desk with no drawers"],
  ["desk with free shipping under $50", "desk with free shipping"],
  ["walnut or oak desk under $50", "walnut or oak desk"],
  ["desk with no oak under $50", "desk with no oak"],
]) {
  test("keep the requested product text without inventing a qualifier: " + term, () => {
    const smart = parseSmartSearch(term);
    assert.deepEqual(Object.fromEntries(new URL(smart.enterHref, "https://example.test").searchParams), { q, max: "50" });
    if (/\b(?:or oak|no oak)\b/.test(term)) assert.deepEqual(smart.chips, ["Up to $50"]);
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

for (const suffix of [
  "a week", "a month", "a year", "per month", "a day", "an hour", "a fortnight",
  "each week", "every month", "each year", "every two weeks", "every 2 months",
  "every quarter", "hourly", "daily", "fortnightly", "quarterly", "annually",
  "daily in Austin", "annually near Austin",
  "USD each month", "usd per month", "USD/day", "USD annually near Austin",
  "dollars a month", "bucks every two weeks",
]) {
  test("a recurring amount is not the listing price: " + suffix, () => {
    for (const amount of ["$50-$100", "between $50 and $100", "under $100"]) {
      const text = "oak desk " + amount + " " + suffix;
      const smart = parseSmartSearch(text);
      if (!smart) continue;
      for (const href of [smart.enterHref, smart.href]) {
        const params = new URL(href, "https://example.test").searchParams;
        assert.equal(params.has("min") || params.has("max"), false, text);
        assert.equal(params.get("q"), text);
      }
    }
  });
}

test("an item count or product word after a dollar ceiling keeps the ceiling", () => {
  for (const text of [
    "knobs under $100 each", "under $100 a daybed", "oak desk under $100 every bit handmade",
    "daily planner under $100", "under $100 daily planner",
    "USD coin holder under $100", "desk under $100 USD each", "under $100 USD daily planner",
  ]) {
    const parsed = parseSmartSearch(text);
    assert.equal(new URL(parsed.enterHref, "https://example.test").searchParams.get("max"), "100", text);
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

test("an independent availability choice after a dollar cap preserves the cap and the product text", () => {
  for (const [q, suffix, type] of [
    ["No knots walnut table", "in stock", "IN_STOCK"],
    ["table or desk", "made to order", "MADE_TO_ORDER"],
    ["desk with no drawers", "ready-to-ship", "IN_STOCK"],
  ]) {
    const smart = parseSmartSearch(q + " under $399.95 " + suffix);
    assert.ok(smart?.explicitFilter);
    for (const href of [smart.href, smart.enterHref]) {
      const params = new URL(href, "https://example.test").searchParams;
      assert.deepEqual(Object.fromEntries(params), { max: "399.95", type, q });
    }
  }
});

test("a final availability phrase must not turn conflicting text into a filter", () => {
  for (const term of [
    "No tables under $400 in stock", "No knots walnut table under $400 not in stock",
    "No knots walnut table not under $400 in stock", "No knots walnut table under $400 or in stock",
    "No knots walnut table under $400 in stock or made to order", "not in stock under $400 in stock",
    "No knots walnut table shipping under $400 in stock", "No knots walnut table under $400k in stock",
    "No knots walnut table under $400 or $500 in stock", "No knots walnut table under $400 in stock only",
    "No knots walnut table under $400 in stock in stock", "No knots walnut table in stock under $400 in stock",
    "No knots walnut table under 400 in stock", "No knots walnut table under $400 CAD in stock",
  ]) {
    assert.equal(parseSmartSearch(term), null, term);
  }
});

test("product alternatives retain a single explicit or-less budget", () => {
  for (const [text, q, type] of [
    ["table or desk $500 or less", "table or desk", null],
    ["table or desk $500 or less in stock", "table or desk", "IN_STOCK"],
    ["desk with no drawers $500 USD or less", "desk with no drawers", null],
    ["no knots walnut table $500 or less", "no knots walnut table", null],
  ]) {
    const smart = parseSmartSearch(text);
    assert.ok(smart?.explicitFilter, text);
    for (const href of [smart.href, smart.enterHref]) {
      const params = new URL(href, "https://example.test").searchParams;
      assert.deepEqual(Object.fromEntries(params), { max: "500", q, ...(type ? { type } : {}) });
    }
  }
});

test("an or-less suffix does not resolve conflicting prices or stock", () => {
  for (const text of [
    "table or desk $500 or $700", "table or desk $500 or less than 100",
    "table or desk $500 or less in stock or made to order", "table or desk not $500 or less",
    "table or desk above $500 or less", "table or desk shipping $500 or less",
    "table or desk 500 or less", "table or desk $500 or less, delivery",
    "table or desk $500 or less not in stock", "table or desk $500 to $700 or less",
    "table or desk $500 or less in stock and another", "table or desk $500 or less or more",
    "No tables $500 or less", "No knots walnut table not $500 or less",
  ]) {
    assert.equal(parseSmartSearch(text), null, text);
  }
});

test("a product alternative keeps one explicit dollar range without a guessed category", () => {
  for (const [term, expected] of [
    ["table or desk $50 to $500", { q: "table or desk", min: "50", max: "500" }],
    ["walnut or oak lamp between $50 and $125 in stock", { q: "walnut or oak lamp", min: "50", max: "125", type: "IN_STOCK" }],
    ["table or desk from $49.95 to $1,200.50", { q: "table or desk", min: "49.95", max: "1200.50" }],
    ["tray or board $50–$100, made to order", { q: "tray or board", min: "50", max: "100", type: "MADE_TO_ORDER" }],
  ]) {
    const smart = parseSmartSearch(term);
    assert.ok(smart?.explicitFilter, term);
    assert.equal(smart.chips.length, expected.type ? 2 : 1);
    for (const href of [smart.enterHref, smart.href]) {
      assert.deepEqual(Object.fromEntries(new URL(href, "https://example.test").searchParams), expected);
    }
  }
});

test("a product alternative cannot turn conflicting prices or availability into a range", () => {
  for (const tail of [
    "$50 or $500", "between $50 or $125", "$50 to $125 or $500", "$50-$100 or more",
    "$50 to $125 or less", "$50-$100 or lamp", "$50 to $100 in stock or made to order",
    "not between $50 and $125", "between $50 and $125 not in stock", "without $50-$125",
    "$50 CAD to $125 CAD", "$50-$125 EUR", "AUD $50-$125", "€50 to €125", "$50-$125 in euros",
    "in euros $50 to $125", "euros $50-$125", "Canadian dollars $50-$125",
    "in installments $50-$125", "in pounds $50-$125", "using yen $50-$125",
    "in stock in stock $50-$125", "avoid $50-$125",
    "shipping $50 to $125", "from $500 to $50", "$1 200-$1,500", "$50-$125.999",
    "or $50-$125", "$50-$125 inches", "between $50 and $125 and $200", "$50-$125 near Austin",
  ]) {
    const term = "table or desk " + tail;
    assert.equal(parseSmartSearch(term), null, term);
  }
});

for (const query of [
  "stool $20 to $30 JPY", "stool $20 to $30 k in Austin", "stool between $20 and $30 M",
  "stool $20 to $30 yen in stock", "stool $20 to $30 k USD",
  "stool JPY $20 to $30", "stool $20 to $30 Japanese yen", "stool under $1’ 250.50",
  "stool under $1'250.50", "stool under $1’250.50", "stool under $1.75 K", "stool under $2.5 M",
  "stool under 5400¥", "stool under 5400 ￥", "stool under 5400 yen", "stool under $50 JPY",
  "Oak stool under 39” tall under $1’250.50 in stock in Austin",
]) {
  test("an ambiguous or foreign amount stays literal: " + query, () => {
    const result = parseSmartSearch(query);
    if (!result) return;
    for (const href of [result.href, result.enterHref]) {
      const params = new URL(href, "https://example.test").searchParams;
      assert.equal(params.has("min") || params.has("max"), false);
      assert.equal(params.get("q"), query.replace(" in stock", ""));
    }
  });
}

test("an initial in a product phrase after a dollar amount is still searchable", () => {
  for (const suffix of ["K style", "M design"]) {
    const result = parseSmartSearch("stool under $499.95 " + suffix);
    assert.ok(result);
    for (const href of [result.href, result.enterHref]) {
      const params = new URL(href, "https://example.test").searchParams;
      assert.equal(params.get("max"), "499.95");
      assert.equal(params.get("q"), "stool " + suffix);
    }
  }
});

test("a design word before a separate price does not name its currency", () => {
  const result = parseSmartSearch("stool with a yen design under $500");
  assert.ok(result);
  for (const href of [result.href, result.enterHref]) {
    const params = new URL(href, "https://example.test").searchParams;
    assert.equal(params.get("max"), "500");
    assert.equal(params.get("q"), "stool with a yen design");
  }
});

test("a currency label cannot hide a recurring price or discard product text", () => {
  for (const words of [
    "stool under $35 USD per month", "tray $15 to $45 USD each month",
    "oak desk under 200 dollars a month", "desk under 200 bucks per month",
  ]) {
    const parsed = parseSmartSearch(words + " in stock");
    assert.ok(parsed?.explicitFilter, words);
    for (const href of [parsed.enterHref, parsed.href]) {
      const params = new URL(href, "https://example.test").searchParams;
      assert.equal(params.get("type"), "IN_STOCK", words);
      assert.equal(params.get("q"), words, words);
      assert.equal(params.has("min") || params.has("max"), false, words);
    }
  }
});

test("budget-only searches need an explicit currency and keep recurring payments literal", () => {
  for (const text of ["Under 200 bucks", "under $200 USD", "below 200 dollars"]) {
    const smart = parseSmartSearch(text);
    assert.equal(smart?.explicitFilter, true, text);
    for (const href of [smart.enterHref, smart.href]) {
      assert.deepEqual(Object.fromEntries(new URL(href, "https://example.test").searchParams), { max: "200" });
    }
  }
  assert.equal(parseSmartSearch("under 200"), null);
  for (const text of ["200 bucks", "desk under 200 bucks per month", "desk under 200 dollars a day"]) {
    const smart = parseSmartSearch(text);
    assert.ok(!smart || !new URL(smart.enterHref, "https://example.test").searchParams.has("max"));
  }
});

for (const [text, expected] of [
  ["ring under 50 dollars each", { q: "ring", max: "50" }],
  ["Each ring under $50 USD EACH", { q: "Each ring", max: "50" }],
  ["Bucks County ring under 50 bucks apiece", { q: "Bucks County ring", max: "50" }],
  ["ring under 49.95 dollars each, in stock", { q: "ring", max: "49.95", type: "IN_STOCK" }],
  ["ring under $50 each, in stock", { q: "ring", max: "50", type: "IN_STOCK" }],
  ["ring under 50 USD, made to order", { q: "ring", max: "50", type: "MADE_TO_ORDER" }],
  ["ring under $50 each, with a stone", { q: "ring each, with a stone", max: "50" }],
  ["rail under 24 inches wide under 50 dollars each", { q: "rail under 24 inches wide", max: "50" }],
  ["ring under 50 dollars each month in stock", { q: "ring under 50 dollars each month", type: "IN_STOCK" }],
  ["under $50 USD coin holder", { q: "USD coin holder", max: "50" }],
  ["ring under $50 each with a stone", { q: "ring each with a stone", max: "50" }],
]) {
  test("separate terminal units from product words on both search paths: " + text, () => {
    const smart = parseSmartSearch(text);
    assert.ok(smart?.explicitFilter);
    for (const href of [smart.enterHref, smart.href]) {
      assert.deepEqual(Object.fromEntries(new URL(href, "https://example.test").searchParams), expected);
    }
  });
}

test("an explicit minimum item price uses the requested cent boundary", () => {
  for (const [text, min, label, type] of [
    ["walnut desk over $500", "500.01", "Over $500"],
    ["walnut desk at least $500", "500", "At least $500"],
    ["walnut desk above $1,249.99 in stock", "1250", "Over $1,249.99", "IN_STOCK"],
    ["walnut desk made to order more than $0.99", "1", "Over $0.99", "MADE_TO_ORDER"],
    ["walnut desk at least $100,000", "100000", "At least $100,000"],
  ]) {
    const choice = parseSmartSearch(text);
    assert.equal(choice?.explicitFilter, true, text);
    assert.ok(choice.chips.includes(label), text);
    for (const href of [choice.enterHref, choice.href]) {
      const params = new URL(href, "https://example.test").searchParams;
      assert.equal(params.get("q"), "walnut desk", text);
      assert.equal(params.get("min"), min, text);
      assert.equal(params.has("max"), false, text);
      assert.equal(params.get("type"), type ?? null, text);
      if (href === choice.enterHref) assert.equal(params.has("category"), false);
    }
  }
});

test("do not add a lower bound for a ceiling, conflicting request, or other cost", () => {
  for (const text of [
    "desk no more than $500", "desk not over $500", "desk over $500 or less",
    "desk shipping over $500", "desk total above $500", "desk tax over $500",
    "desk over 20 inches", "desk over $500 USD per month", "desk above $500 CAD",
    "desk over $50-$500", "desk between $40 and over $500", "desk under 800 over $500",
    "desk over $0", "desk over $100000", "desk over $1 000", "desk over $100.001",
    "desk over $500k", "desk over $1,00", "desk save over $500", "desk for orders over $500",
  ]) {
    const choice = parseSmartSearch(text);
    if (!choice) continue;
    for (const href of [choice.enterHref, choice.href]) {
      assert.equal(new URL(href, "https://example.test").searchParams.has("min"), false, text);
    }
  }
  assert.equal(parseSmartSearch("desk no more than $500")?.enterHref, "/browse?max=500&q=desk");
});
