import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const day = 86400000;
const flag = "ADMIN_MARKETPLACE_COHORT_ENABLED";

function fixture(t) {
  const old = process.env[flag];
  t.after(() => {
    if (old === undefined) delete process.env[flag];
    else process.env[flag] = old;
  });
  process.env[flag] = "true";
  const week = Date.UTC(2026, 11, 7);
  const now = week + 2 * day;
  const clock = t.mock.method(Date, "now", () => now);
  const rows = Array.from({ length: 12 }, (_, i) => {
    const start = week - (i + 1) * 7 * day;
    return {
      week_start: new Date(start).toISOString().slice(0, 10),
      accounts_created: 45,
      shops_started: 25,
      setup_now: i === 2 ? { payment: 10 } : null,
      reservation_outcomes: null,
      shipping_bands: null,
      deadline_results: null,
      early_buyers: null,
      commission_interest: null,
      delivery_cases: null,
      shop_opens: null,
      shop_sales: null,
      buyer_purchases: null,
      mature: start + 37 * day <= now,
      paid_in_30_days: i === 4 ? 10 : null,
      paid_in_7_days: null,
      first_paid_days_30_to_60: null,
    };
  });
  const calls = [];
  const lib = loadWithStubs("src/lib/adminMarketplaceSummary.ts", {
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient() {
      calls.push("staff");
      return { $transaction: async (fn, options) => {
        calls.push(options);
        return fn({ $queryRaw: async (parts, ...values) => {
          calls.push([parts.join("?"), ...values]);
          return rows;
        } });
      } };
    } },
  });
  return { calls, read: lib.readShopCohorts, rows, clock };
}

test("staff reporting stays off by default, without consulting the visitor preference", async (t) => {
  const { read, calls } = fixture(t);
  for (const value of ["false", "TRUE", "1", ""]) {
    process.env[flag] = value;
    assert.deepEqual(await read("admin"), { state: "disabled" });
  }
  delete process.env[flag];
  assert.deepEqual(await read("admin"), { state: "disabled" });
  assert.deepEqual(calls, []);
});

test("one isolated read per admin with bound actor, transaction timeout and no shared response", async (t) => {
  const { read, calls, rows } = fixture(t);
  assert.deepEqual(await read("actor_one"), { state: "available", rows });
  assert.equal(calls[0], "staff");
  assert.deepEqual(calls[1], { maxWait: 1000, timeout: 3000 });
  assert.match(calls[2][0], /set_config\('statement_timeout', '2000', true\)/);
  assert.match(calls[3][0], /grainline_staff_marketplace_summary\(\?::text\)/);
  assert.deepEqual(calls[3].slice(1), ["actor_one"]);
  await read("actor_two");
  assert.deepEqual(calls[7].slice(1), ["actor_two"]);
  assert.equal(calls.length, 8);
});

test("reject stale, partial, identifying or insufficiently suppressed data at the app boundary", async (t) => {
  const { read, rows } = fixture(t);
  for (const change of [
    { mature: false }, { week_start: rows[3].week_start }, { shops_started: 9, paid_in_30_days: null },
    { shops_started: null }, { shops_started: 19 }, { paid_in_30_days: 9 },
    { paid_in_30_days: 16 }, { paid_in_30_days: 11.5 }, { paid_in_30_days: "10" },
    { shop_id: "never-visible" },
    { setup_now: {} }, { setup_now: [] }, { setup_now: null, seller: "hidden" },
    { setup_now: { shipping: 9 } }, { setup_now: { shipping: 16 } },
    { setup_now: { shipping: 10, pickup: 10 } },
    { setup_now: { shipping: 10, unknown: 10 }, shops_started: 50 },
    { setup_now: { shipping: 12, pickup: 10 }, shops_started: 31 },
    { setup_now: { shipping: Number.MAX_SAFE_INTEGER, pickup: 10 } },
    { setup_now: { payment: "10" } }, { setup_now: { pickup: 10.5 } },
    { setup_now: { shipping: 10 }, shops_started: null, paid_in_30_days: null },
  ]) {
    const row = rows[4];
    rows[4] = { ...row, ...change };
    assert.deepEqual(await read("actor"), { state: "unavailable" });
    rows[4] = row;
  }
  rows[0].paid_in_30_days = 12;
  assert.deepEqual(await read("actor"), { state: "unavailable" });
  rows[0].paid_in_30_days = null;
  rows.pop();
  assert.deepEqual(await read("actor"), { state: "unavailable" });
});

async function render({ access = true, activity = async () => ({ state: "unavailable" }), searches = async () => ({ state: "disabled" }), stats, read, support, coverage, mapCoverage, workload = async () => ({ state: "disabled" }), connect = async () => null, retries = async () => null, disputes = async () => null, packages = false, checks = async () => null, caseBatches = async () => null, batches = async () => null, search = {}, operations = async () => ({ state: "unavailable" }), quotes = async () => ({ state: "disabled" }) }) {
  const calls = [];
  const Page = loadWithStubs("src/app/admin/metrics/page.tsx", {
    "next/link": { default: ({ children, href }) => React.createElement("a", { href }, children) },
    "@/components/AdminPinGate": { default: () => "PIN required" },
    "@/lib/searchCoverage": { readSearchWeek: searches },
    "@/lib/quoteReliability": { readQuoteWeek: quotes },
    "@/lib/adminRefundWorkload": { readRefundWorkload: workload },
    "@/lib/adminOpsSnapshot": { readOpsSnapshot: operations },
    "@/lib/packageStage.mjs": { packageStage: { PACKAGE_FULFILLMENT: packages } },
    "@/lib/adminScheduledRuns": { readScheduledReports: async () => ({
      batches: await batches(), caseBatches: await caseBatches(), checks: await checks(),
      retries: await retries(), disputes: await disputes(), connect: await connect(),
    }) },
    "@/lib/adminCatalogCoverage": { readCatalogCoverage: coverage },
    "@/lib/adminMapCoverage": { readMapCoverage: mapCoverage },
    "@/lib/adminPageAccess": { requireAdminPageAccess: async (role) => {
      calls.push(role);
      return access ? { id: "admin-private" } : null;
    } },
    "@/lib/adminQueueCounts": {
      reviewNeededForRequest: async (id) => { calls.push(["orders", id]); return { totalCount: 14 }; },
      getStaffActiveCaseCountForRequest: async (id) => { calls.push(["cases", id]); return 3; },
      supportDeadlinesForRequest: async (id) => {
        calls.push(["support", id]);
        if (!support) throw new Error("private");
        return support(id);
      },
    },
    "@/lib/homepageStats": { HOMEPAGE_STATS_REVALIDATE_SECONDS: 300, getCachedHomepageStats: async () => {
      calls.push("public");
      if (!stats) throw new Error("internal details");
      return stats;
    } },
    "@/lib/adminMarketplaceSummary": { readShopCohorts: async (id) => {
      calls.push(id);
      return read(id);
    } },
    "@/lib/adminMarketplaceActivity": { readMarketplaceActivity: async (id) => {
      calls.push(["activity", id]);
      return activity(id);
    } },
  }).default;
  return { html: renderToStaticMarkup(await Page({ searchParams: Promise.resolve(search) })), calls };
}

test("PIN challenge is rendered before any reporting read", async () => {
  const { html, calls } = await render({ access: false,
    searches: () => assert.fail("search read before PIN"),
    workload: () => assert.fail("refund read before PIN"), quotes: () => assert.fail("quote read before PIN"),
    checks: () => assert.fail("checkout checks before PIN"),
    connect: () => assert.fail("Connect read before PIN"),
    disputes: () => assert.fail("dispute read before PIN"),
    retries: () => assert.fail("label read before PIN"),
    caseBatches: () => assert.fail("case summary read before PIN"),
    batches: () => assert.fail("scheduled email read before PIN"),
    operations: () => assert.fail("operations read before PIN"), search: { coverage: "1" },
    coverage: () => assert.fail("category counts read before PIN") });
  assert.deepEqual(calls, ["ADMIN"]);
  assert.equal(html, "PIN required");
});

test("report navigation reaches exactly the rendered sections without loading categories", async t => {
  const { read } = fixture(t);
  for (const state of ["disabled", "unavailable", "available"]) {
    for (const [quote, searchState] of [["disabled", "incomplete"], ["incomplete", "disabled"]]) {
      const { html } = await render({
        read: state === "available" ? read : async () => ({ state }),
        stats: quote === "disabled" ? null : { measuredAt: "2026-12-13T03:04:00Z", members: 30, makers: 17 },
        searches: async () => ({ state: searchState }),
        quotes: async () => ({ state: quote }),
        coverage: () => assert.fail("opening the index must not load category counts"),
      });
      const menu = html.match(/<nav aria-label="Metric sections".*?<\/nav>/)?.[0];
      assert.ok(menu);
      const links = [...menu.matchAll(/href="#([^"]+)"/g)].map(m => m[1]);
      assert.deepEqual(links, [...html.matchAll(/<h2 id="([^"]+)"/g)].map(m => m[1]));
      assert.equal(new Set(links).size, links.length);
      assert.equal(links.includes("search-coverage"), searchState !== "disabled");
      assert.equal(links.includes("quote-health"), quote !== "disabled");
      assert.equal(links.includes("shops"), state !== "disabled");
      assert.equal(links.includes("early-buyers"), state === "available");
      assert.equal(links.includes("buyer-purchases"), state === "available");
      assert.equal(links.includes("shop-sales"), state === "available");
      assert.ok(links.includes("coverage-title"));
      for (const id of links) {
        assert.equal(html.split(`id="${id}"`).length, 2);
        assert.match(html, new RegExp(`<h2 id="${id}"[^>]*data-scroll-anchor`));
      }
    }
  }
});

test("marketplace activity keeps independent windows and current cart state explicit", async t => {
  const { read } = fixture(t);
  const { html } = await render({
    read,
    stats: { measuredAt: "2026-12-13T03:04:00Z", members: 30, makers: 17 },
    activity: async () => ({ state: "available", data: {
      windowStart: new Date("2026-11-14T00:00:00Z"),
      windowEnd: new Date("2026-12-13T12:00:00Z"),
      profileViews: 21,
      listingViews: 80,
      listingClicks: 15,
      currentCarts: 4,
      currentCartLines: 6,
      currentCartUnits: 8,
      currentCartLinesOlder24h: 3,
      checkoutAttempts: 5,
      checkoutOpen: 1,
      checkoutCompleted: 3,
      checkoutRestored: 1,
      paidSellerOrders: 3,
      paidShops: 2,
    } }),
  });
  assert.match(html, /Marketplace activity signals/u);
  assert.match(html, /independent aggregate signals, not one shopper cohort/u);
  assert.match(html, /Times a listing card was clicked across the site/u);
  assert.match(html, /Seller checkout reservations[\s\S]*5[\s\S]*1 open · 3 completed · 1 released/u);
  assert.match(html, /Carts right now[\s\S]*4[\s\S]*6 lines · 8 units · 3 lines older than 24 hours/u);
  assert.doesNotMatch(html, /conversion rate/u);
});

test("checkout warnings show affected checks, last scheduled slot and gaps without implying a payment inventory", async () => {
  const show = async report => (await render({ read: async () => ({ state: "disabled" }), checks: async () => report })).html
    .split("Checkout safeguards")[1].split("Daily case follow-up")[0];
  const start = Date.UTC(2026, 11, 12, 23, 30);
  const empty = { start, end: start + 86400000, completed: 0, failed: 1, unfinished: 1, missing: 93,
    unusable: 1, paid: 0, unpaid: 0, errors: 0, busy: 0, limited: 0, latestPaid: null };
  assert.match(await show(null), /Checkout checks unavailable/);
  const missing = await show(empty);
  assert.match(missing, /0 of 96 checks reported/);
  assert.doesNotMatch(missing, /Paid without|Last flagged|No warnings/);
  const partial = await show({ ...empty, completed: 3, missing: 90, busy: 3, paid: 1, unpaid: 2, errors: 1,
    limited: 1, latestPaid: start + 1800000 });
  assert.match(partial, /Claimed stale reservations/);
  assert.doesNotMatch(partial, /ran out of time/);
  const timedOut = await show({ ...empty, completed: 3, busy: 2, errors: 2, timedOut: 1, paid: 1, latestPaid: start });
  assert.match(timedOut, /ran out of time.*at least 1 check/);
  assert.match(timedOut, /Reconcile payments/);
  assert.match(partial, /1 failed, 1 unfinished, 90 missing, 1 unusable/);
  assert.match(partial, /Paid without a matching order<[^>]+><[^>]+>1</);
  assert.match(partial, /Completed but unpaid<[^>]+><[^>]+>2</);
  assert.match(partial, /Last flagged.*Dec 13.*00:00 UTC/);
  assert.match(partial, /Reconcile payments/);
  assert.match(partial, /One checkout may appear/);
  assert.match(partial, /50-reservation limit/);
  assert.match(partial, /can’t tell whether repair errors involved a paid checkout/);
  const uncertain = await show({ ...empty, completed: 3, errors: 2, busy: 2, missing: 90,
    paidChecks: { covered: 1, unverified: 1, latestUnverified: start + 1800000 } });
  assert.match(uncertain, /Payment observed, order status unknown/);
  assert.match(uncertain, /Last affected window began.*Dec 13.*00:00 UTC/);
  assert.match(uncertain, /Payment breakdown available for 1 of 2 checks with repair errors.*in that group: 1/);
  assert.doesNotMatch(uncertain, /Last flagged window/);
  const idle = await show({ ...empty, completed: 96, failed: 0, unfinished: 0, missing: 0, unusable: 0 });
  assert.match(idle, /96 of 96 checks reported/);
  assert.doesNotMatch(idle, /Last flagged|Reconcile payments|50-reservation limit/);
});

test("daily follow-up separates current review work from automatic transitions and missing runs", async () => {
  const read = async () => ({ state: "disabled" });
  const show = async report => (await render({ read, caseBatches: async () => report })).html
    .split("Daily case follow-up")[1].split("Scheduled email batches")[0];
  const empty = { start: Date.UTC(2026, 11, 1), latest: Date.UTC(2026, 11, 7),
    completed: 0, failed: 1, unfinished: 1, missing: 5, unusable: 0, limited: 0, totals: null };
  assert.match(await show(null), /Case job counts unavailable/);
  const missing = await show(empty);
  assert.match(missing, /0 of 7 runs completed/);
  assert.doesNotMatch(missing, /Automatically resolved|Escalated after/);
  const partial = await show({ ...empty, completed: 1, missing: 3, unusable: 1, limited: 1,
    totals: { resolved: 0, responseDue: 500, inactive: 4 } });
  assert.match(partial, /1 failed, 1 unfinished, 3 missing, 1 unusable/);
  assert.match(partial, /Automatically resolved<[^>]+><[^>]+>0</);
  assert.match(partial, /missed reply deadline<[^>]+><[^>]+>500</);
  assert.match(partial, /30 days of inactivity<[^>]+><[^>]+>4</);
  assert.match(partial, /processing limit was reached/);
  assert.match(partial, /Notice failures were not measured/);
  const issues = await show({ ...empty, completed: 7, missing: 0, failed: 0, unfinished: 0,
    totals: { resolved: 4, responseDue: 0, inactive: 0 }, noticeIssues: 2, noticeRuns: 3 });
  assert.match(issues, /Case changes with a notice error: 2 across 3 of 7 usable runs/);
  assert.match(issues, /Check job alerts/);
  assert.ok(partial.includes("/admin/cases?status=UNDER_REVIEW"));
});

test("map coverage is an explicit PIN-gated read and distinguishes empty, capped and missing data", async () => {
  const search = { coverage: "map" };
  const unexpected = () => assert.fail("unexpected coverage read");
  const defaults = { read: async () => ({ state: "disabled" }), coverage: unexpected, mapCoverage: unexpected };
  assert.equal((await render({ ...defaults, access: false, search })).html, "PIN required");
  for (const query of [{}, { coverage: ["map", "map"] }, { coverage: "other" }]) {
    const { html } = await render({ ...defaults, search: query });
    assert.match(html, /href="\/admin\/metrics\?coverage=map#map-coverage"/);
  }
  const page = async (data) => (await render({ ...defaults, search, mapCoverage: async () => data })).html;
  const missing = await page(null);
  assert.match(missing, /Map counts are temporarily unavailable/);
  assert.match(missing, /Orders needing review/);
  const counts = (shops) => ({ shops, states: shops ? 2 : 0, singleShopStates: shops ? 1 : 0, unmatched: 0 });
  const section = async (total) => (await page({ home: counts(Math.min(200, total)), full: counts(total) }))
    .split('id="map-coverage"')[1].split("</section>")[0];
  assert.match(await section(0), /No shops on either map/);
  assert.doesNotMatch(await section(200), /additional shop|may be missing/);
  assert.match(await section(201), /1 additional shop\b/);
  const capped = await section(500);
  assert.match(capped, /300 additional shops/);
  assert.match(capped, /more shops may be missing/);
  assert.match(capped, /Read .+ at [0-9]{2}:[0-9]{2} UTC/);
});

test("category counts run only on explicit request and isolate failures from other admin work", async () => {
  const read = async () => ({ state: "disabled" });
  const search = { coverage: "1" };
  for (const query of [{}, { coverage: ["1", "1"] }, { coverage: "other" }]) {
    const { html } = await render({ read, search: query, coverage: () => assert.fail("unexpected read") });
    assert.match(html, /href="\/admin\/metrics\?coverage=1#category-coverage"/);
  }
  const failed = await render({ read, search, coverage: async () => null });
  assert.match(failed.html, /Category counts are temporarily unavailable/);
  assert.match(failed.html, /Orders needing review/);
  assert.doesNotMatch(failed.html, /Requests only/);
  const { html } = await render({ read, search, coverage: async () => [
    { key: "TOOLS", label: "Home & Office", listings: 0, requests: 1 },
    { key: "OTHER", label: "Other", listings: 0, requests: 0 },
    { key: "ART", label: "Art", listings: 2, requests: 10 },
  ] });
  assert.match(html, /Read .+ at [0-9]{2}:[0-9]{2} UTC/);
  assert.equal(html.match(/Requests only/g)?.length, 1);
  assert.match(html, /href="\/commission\?category=TOOLS"/);
  assert.doesNotMatch(html, /category=OTHER/);
  assert.match(html, /Home &amp; Office/);
});

test("quote health is independently gated and separates withheld, missing and unavailable", async () => {
  const read = async () => ({ state: "disabled" });
  const detail = async week => (await render({ read, quotes: async () => week })).html;
  assert.doesNotMatch(await detail({ state: "disabled" }), /Delivery options at checkout/);
  for (const [state, message] of [["unavailable", "temporarily unavailable"], ["incomplete", "no observations"],
    ["withheld", "withheld to protect small groups"]]) {
    const html = await detail({ state });
    assert.ok(html.includes(message));
    assert.doesNotMatch(html, /observed requests|0%|Platform fallback/);
  }
  const weekly = { state: "available", start: Date.UTC(2026, 10, 30), noOption: 10, total: 100, counts: null };
  const hidden = await detail(weekly);
  assert.match(hidden, /10 of 100 observed requests returned no option \(10%\)/);
  assert.match(hidden, /Breakdown withheld/);
  assert.doesNotMatch(hidden, /Platform fallback|Pickup only|Shipping offered|Carrier rate|Other unavailable quotes|cannot confirm an outage/);
  const html = await detail({ ...weekly, counts: {
    carrier: 60, seller: 10, fallback: 10, pickup: 10, setup: 0, filtered: 0, invalid: 0, error: 10, packageLimit: 0, noCommonRate: 0, paused: 0, empty: 0,
  } });
  for (const part of ["Nov 30", "Dec 6", "Each retry", "Pickup only", "Carrier rate", "Platform fallback",
    "Other unavailable quotes", "Incomplete shipping setup"]) assert.ok(html.includes(part), part);
  assert.match(html, /cannot confirm an outage/);
  assert.doesNotMatch(html, /Internal error|admin-private|Quote failure rate unavailable|Checkout reservations/);
});

test("delivery report separates shipping from pickup and uses the correct denominator for each breakdown", async () => {
  let reads = 0;
  const counts = { carrier: 650, seller: 100, fallback: 50, pickup: 150, setup: 20, filtered: 10, invalid: 10, error: 10, packageLimit: 0, noCommonRate: 0, paused: 0, empty: 0 };
  const report = async () => {
    const { html } = await render({
      read: async () => ({ state: "disabled" }),
      quotes: async () => {
        reads++;
        return { state: "available", start: Date.UTC(2026, 10, 30), noOption: 50, total: 1000, counts };
      },
    });
    return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  };
  const mixed = await report();
  assert.equal(reads, 1);
  for (const value of [
    "Shipping offered 800 of 1,000 (80%)", "Pickup only 150 of 1,000 (15%)",
    "No option 50 of 1,000 (5%)", "Carrier rate 650 of 800 (81.3%)",
    "Platform fallback 50 of 800 (6.3%)", "Incomplete shipping setup 20 of 50 (40%)",
    "Other unavailable quotes 10 of 50 (20%)",
  ]) assert.ok(mixed.includes(value), value);

  Object.assign(counts, { setup: 0, filtered: 0, invalid: 0, error: 0, packageLimit: 10, noCommonRate: 20, paused: 10, empty: 10 });
  const packages = await report();
  for (const value of ["No usable combined rate 20 of 50 (40%)", "Multi-item shipping paused 10 of 50 (20%)",
    "Package size, weight or lookup limit 10 of 50 (20%)", "Empty carrier rate list 10 of 50 (20%)"]) {
    assert.ok(packages.includes(value), value);
  }
  assert.doesNotMatch(packages, /cannot confirm an outage/);
  Object.assign(counts, { pickup: 950, carrier: 0, seller: 0, fallback: 0 });
  const local = await report();
  assert.match(local, /Shipping offered 0 of 1,000 \(0%\)/);
  assert.match(local, /Pickup only 950 of 1,000 \(95%\)/);
  assert.doesNotMatch(local, /NaN|Infinity|of 0 |Platform fallback/);

  Object.assign(counts, { pickup: 0, carrier: 950 });
  const shipped = await report();
  assert.match(shipped, /Pickup only 0 of 1,000 \(0%\)/);
  assert.match(shipped, /Carrier rate 950 of 950 \(100%\)/);
  assert.match(shipped, /Platform fallback 0 of 950 \(0%\)/);
});

test("admin report keeps zero, unknown, withheld and immature results distinct", async (t) => {
  const { rows, read } = fixture(t);
  rows[6].shops_started = null;
  const { html, calls } = await render({ read, stats: {
    measuredAt: "2026-12-09T00:01:12.000Z", members: 1234, makers: 0, fulfilledOrders: 25, pieces: -1,
  } });
  assert.deepEqual(calls, ["ADMIN", "public", ["activity", "admin-private"], "admin-private",
    ["orders", "admin-private"], ["cases", "admin-private"], ["support", "admin-private"]]);
  assert.match(html, /Orders needing review<[^>]+><[^>]+>14</);
  assert.match(html, /Active cases<[^>]+><[^>]+>3</);
  assert.match(html, /Open support requests<[^>]+><[^>]+>Unavailable</);
  for (const part of ["1,234", ">0<", "Unavailable", "00:01 UTC", "Withheld", "In progress",
    "10 (40%)", "/admin/flagged", "/admin/cases", "/admin/support"]) {
    assert.ok(html.includes(part), part);
  }
  assert.doesNotMatch(html, /admin-private|<script|>-1</);
  assert.match(html, /Payment setup/);
  assert.match(html, /Current setup/);
});

test("show only disclosed setup groups and keep the week and current state distinct", async (t) => {
  const { rows, read } = fixture(t);
  rows[2].setup_now = null;
  rows[0].shops_started = 70;
  rows[0].setup_now = { shipping: 25, pickup: 10, delivery: 15, inventory: 10 };
  const { html } = await render({ read });
  assert.match(html, /Shipping configured/);
  assert.match(html, /Pickup only/);
  assert.match(html, /Delivery setup/);
  assert.match(html, /where shops stand today/);
  assert.match(html, /package within checkout limits/);
  assert.match(html, /25 of 70 \(35\.7%\)/);
  assert.match(html, /15 of 70 \(21\.4%\)/);
  assert.doesNotMatch(html, /25 of 60|15 of 60/);
  assert.match(html, /one unit at a time/);
  assert.match(html, /missing group doesn’t mean zero/);
  assert.match(html, /Stock, options or price/);
  assert.doesNotMatch(html, /Payment setup|No public listing/);
  assert.match(html, /In progress/);
  assert.match(html, /10 \(40%\)/);
  rows[0].setup_now = null;
  const suppressed = await render({ read });
  const shops = suppressed.html.split('aria-labelledby="shops"')[1].split("</section>")[0];
  assert.doesNotMatch(shops, /Shipping configured|Pickup only|<details/);
  assert.match(suppressed.html, /Withheld/);
});

test("shop sales advance once per four completed UTC weeks", async t => {
  const { rows, read, clock } = fixture(t);
  for (let offset = 0; offset <= 4; offset++) {
    const monday = Date.UTC(2026, 10, 23) + offset * 7 * day;
    clock.mock.mockImplementation(() => monday + 2 * day);
    for (const [index, row] of rows.entries()) {
      row.week_start = new Date(monday - (index + 1) * 7 * day).toISOString().slice(0, 10);
      row.shop_sales = null;
    }
    const snapshot = { continued: { sold: 12, quiet: 13 } };
    rows[offset % 4].shop_sales = snapshot;
    assert.equal((await read("admin")).state, "available");
    rows[offset % 4].shop_sales = null;
    rows[(offset + 1) % 4].shop_sales = snapshot;
    assert.deepEqual(await read("admin"), { state: "unavailable" });
  }
});

test("buyer returns count only disclosed outcomes in the latest completed period", async t => {
  const { read, rows } = fixture(t);
  const section = async () => (await render({ read })).html.split('<section aria-labelledby="buyer-purchases">')[1]?.split("</section>")[0];
  const pair = { bought: 12, quiet: 18 };
  const report = { continued: pair, returned: { bought: 10, quiet: 30 } };
  assert.match(await section(), /No groups meet/);
  rows[2].buyer_purchases = report;
  const visible = await section();
  assert.match(visible, /12 of 30 \(40%\)/);
  assert.match(visible, /10 of 40 \(25%\)/);
  assert.match(visible, /Nov 22/);
  assert.doesNotMatch(visible, /shop_sales|buyer_purchases|buyerId/);
  rows[2].buyer_purchases = { continued: pair };
  assert.match(await section(), /Withheld/);
  for (const bad of [undefined, {}, [], { continued: { bought: 9, quiet: 10 } },
    { returned: { bought: 10, quiet: 9 } }, { returned: { sold: 10, quiet: 30 } },
    { continued: { ...pair, buyerId: "private" } }, { unknown: pair },
    { continued: { bought: Number.MAX_SAFE_INTEGER, quiet: 10 } }]) {
    rows[2].buyer_purchases = bad;
    assert.deepEqual(await read("admin"), { state: "unavailable" });
  }
  rows[2].buyer_purchases = null;
  rows[1].buyer_purchases = report;
  assert.deepEqual(await read("admin"), { state: "unavailable" });
});

test("shop sales use three fixed four-week periods with independent disclosure checks", async t => {
  const { read, rows, calls } = fixture(t);
  const results = { continued: { sold: 15, quiet: 10 }, returned: { sold: 10, quiet: 30 } };
  const section = async () => (await render({ read })).html.split('<section aria-labelledby="shop-sales">')[1]?.split("</section>")[0];
  assert.match(await section(), /No groups meet/);
  assert.match(calls[3][0], /shop_sales/);
  // Dec 7 is two weeks after the last fixed block ended on Nov 23 UTC.
  const last = rows[2];
  last.shop_sales = results;
  const visible = await section();
  assert.match(visible, /15 of 25 \(60%\)/);
  assert.match(visible, /10 of 40 \(25%\)/);
  assert.match(visible, /Oct 26/);
  assert.match(visible, /Nov 22/);
  assert.doesNotMatch(visible, /Nov 23|shop_sales|sellerId/);
  last.shop_sales = { returned: results.returned };
  assert.doesNotMatch(await section(), /15 of 25/);
  assert.match(await section(), /Withheld/);
  for (const bad of [undefined, {}, [], 42, { unknown: results.returned }, { returned: null },
    { ...results, buyer: "private" }, { continued: { sold: 10, quiet: 9 } },
    { returned: { sold: 9, quiet: 10 } }, { continued: { sold: "10", quiet: 10 } },
    { returned: { sold: 10, quiet: 10, id: "private" } },
    { continued: { sold: 10, quiet: Number.MAX_SAFE_INTEGER } }]) {
    last.shop_sales = bad;
    assert.deepEqual(await read("admin"), { state: "unavailable" });
  }
  last.shop_sales = null;
  for (const i of [0, 1, 3, 6]) {
    rows[i].shop_sales = results;
    assert.deepEqual(await read("admin"), { state: "unavailable" });
    rows[i].shop_sales = null;
  }
});

test("new shop opens use complete days and protect each published difference", async t => {
  const { read, rows, calls } = fixture(t);
  const row = rows[5];
  row.shops_started = 40;
  const both = { days7: 10, days30: 25 };
  for (const invalid of [undefined, [], {}, { days7: 10 }, { ...both, shop: "private" },
    { days7: null, days30: null }, { ...both, days7: "10" }, { ...both, days7: 9 },
    { ...both, days7: 31 }, { ...both, days30: 19 }, { ...both, days30: 31 },
    { ...both, days30: 22.5 }, { days7: null, days30: 9 }]) {
    row.shop_opens = invalid;
    assert.deepEqual(await read("admin"), { state: "unavailable" });
  }
  assert.match(calls[3][0], /shop_opens/);
  row.shop_opens = both;
  row.shops_started = null;
  assert.deepEqual(await read("admin"), { state: "unavailable" });
  row.shops_started = 40;
  rows[0].shop_opens = { days7: 10, days30: null };
  assert.deepEqual(await read("admin"), { state: "unavailable" });
  rows[1].shop_opens = rows[0].shop_opens;
  rows[0].shop_opens = null;
  assert.equal((await read("admin")).state, "available");
  rows[1].shop_opens.days30 = 20;
  rows[1].shops_started = 30;
  assert.deepEqual(await read("admin"), { state: "unavailable" });
  rows[1].shop_opens.days30 = null;
  const section = async () => (await render({ read })).html.split("Listing opens at new shops")[1].split("<h3")[0];
  const html = await section();
  assert.ok(html.includes("10 of 40 (25%)") && html.includes("25 of 40 (62.5%)"));
  assert.match(html, /full UTC days/);
  assert.match(html, /In progress/);
  assert.doesNotMatch(html, /days30|shop_opens|shopId|Nov 30/);
  assert.match(html, /Nov 23/);
  row.shop_opens = { days7: null, days30: 20 };
  assert.match(await section(), /20 of 40/);
  rows[1].shop_opens = row.shop_opens = null;
  assert.match(await section(), /No start weeks meet/);
});

test("delivery weeks wait for the full case window and require two safe groups", async t => {
  const { read, rows, calls, clock } = fixture(t);
  const week = rows[4];
  const good = { opened: 10, without_opening: 20 };
  for (const invalid of [undefined, [], {}, { opened: 10 }, { ...good, caseId: "private" },
    { ...good, opened: 9 }, { ...good, without_opening: 9 }, { ...good, opened: "10" },
    { ...good, opened: 10.5 }, { ...good, without_opening: Number.MAX_SAFE_INTEGER }]) {
    week.delivery_cases = invalid;
    assert.deepEqual(await read("admin"), { state: "unavailable" });
  }
  assert.match(calls[3][0], /delivery_cases/);
  week.delivery_cases = good;
  const boundary = Date.parse(week.week_start) + 37 * day;
  clock.mock.mockImplementation(() => boundary - 1);
  week.mature = false;
  week.paid_in_30_days = null;
  assert.deepEqual(await read("admin"), { state: "unavailable" });
  week.delivery_cases = null;
  assert.equal((await read("admin")).state, "available");
  clock.mock.mockImplementation(() => boundary);
  week.mature = true;
  week.delivery_cases = good;
  assert.equal((await read("admin")).state, "available");
  const section = async () => (await render({ read })).html.split('aria-labelledby="delivery-cases"')[1].split("</section>")[0];
  const shown = await section();
  assert.ok(shown.includes("10 of 30 (33.3%)"));
  assert.match(shown, /30 days after delivery/);
  assert.match(shown, /automatic payment dispute/);
  assert.doesNotMatch(shown, /delivery_cases|without_opening|details open/);
  week.delivery_cases = null;
  rows[11].delivery_cases = good;
  assert.match(await section(), /details open/);
  rows[11].delivery_cases = null;
  assert.match(await section(), /No delivery weeks/);
  for (const state of ["disabled", "unavailable"]) {
    assert.doesNotMatch((await render({ read: async () => ({ state }) })).html, /aria-labelledby="delivery-cases"/);
  }
});

test("commission interest waits for the whole posting week and protects both outcomes", async t => {
  const { read, rows, calls, clock } = fixture(t);
  const first = rows[0];
  const target = { requests: 30, with_interest: 10 };
  for (const invalid of [undefined, [], {}, { requests: 30 }, { ...target, buyer: 1 },
    { ...target, with_interest: 9 }, { ...target, with_interest: 21 }, { ...target, with_interest: 40 },
    { ...target, requests: 19 }, { ...target, requests: "30" }, { ...target, requests: Number.MAX_SAFE_INTEGER + 1 },
    { ...target, with_interest: 10.5 }]) {
    first.commission_interest = invalid;
    assert.deepEqual(await read("admin"), { state: "unavailable" });
  }
  assert.match(calls[3][0], /commission_interest/);
  first.commission_interest = target;
  const boundary = Date.parse(first.week_start) + 9 * day;
  clock.mock.mockImplementation(() => boundary - 1);
  assert.deepEqual(await read("admin"), { state: "unavailable" });
  clock.mock.mockImplementation(() => boundary);
  assert.equal((await read("admin")).state, "available");
  const section = async () => (await render({ read })).html.split('aria-labelledby="commission-interest"')[1].split("</section>")[0];
  const shown = await section();
  assert.ok(shown.includes("10 of 30 (33.3%)"));
  assert.match(shown, /48 hours/);
  assert.match(shown, /Withheld/);
  assert.doesNotMatch(shown, /commission_interest|with_interest/);
  rows[11].commission_interest = { requests: 20, with_interest: 10 };
  first.commission_interest = null;
  assert.match(await section(), /details open/);
  rows[11].commission_interest = null;
  assert.match(await section(), /No posting weeks/);
  for (const state of ["disabled", "unavailable"]) {
    assert.doesNotMatch((await render({ read: async () => ({ state }) })).html, /aria-labelledby="commission-interest"/);
  }
});

test("preparation results require both sides for each method and no hidden identifiers", async t => {
  const { read, rows, calls } = fixture(t);
  const due = rows[0];
  const good = { met: 20, missed: 10 };
  for (const value of [undefined, [], {}, { shop: good }, { shipping: null }, { pickup: [10, 20] },
    { shipping: { met: 10 } }, { pickup: { met: 9, missed: 11 } },
    { shipping: good, pickup: { met: 200, missed: 9 } }, { shipping: { ...good, buyer: 10 } },
    { shipping: { ...good, missed: "20" } }, { pickup: { ...good, missed: 10.5 } },
    { shipping: { ...good, met: Number.MAX_SAFE_INTEGER } }]) {
    due.deadline_results = value;
    assert.deepEqual(await read("admin"), { state: "unavailable" });
  }
  assert.match(calls[3][0], /deadline_results/);
  due.deadline_results = { shipping: good };
  rows[11].deadline_results = { pickup: { met: 10, missed: 30 } };
  const section = async () => (await render({ read })).html.split('aria-labelledby="deadlines"')[1].split("</section>")[0];
  const shown = await section();
  assert.match(shown, /20 of 30 \(66\.7%\)/);
  assert.match(shown, /10 of 40 \(25%\)/);
  assert.match(shown, /label purchase/i);
  assert.match(shown, /Withheld/);
  assert.doesNotMatch(shown, /deadline_results|journey_|on-time delivery/i);
  due.deadline_results = null;
  assert.match(await section(), /details open/);
  rows[11].deadline_results = null;
  assert.doesNotMatch(await section(), /Earlier deadline weeks|0%|of 30|of 40/);
  for (const state of ["disabled", "unavailable"]) {
    assert.doesNotMatch((await render({ read: async () => ({ state }) })).html, /aria-labelledby="deadlines"/);
  }
});

test("local account counts stay independent of shop starts and never expose a small payment complement", async t => {
  const { rows, read, calls } = fixture(t);
  rows[0].accounts_created = 1234;
  rows[1].accounts_created = null;
  rows[2].accounts_created = 10;
  const { html } = await render({ read });
  assert.match(calls[3][0], /accounts_created/);
  assert.match(html, /New Grainline accounts/);
  assert.match(html, /1,234/);
  assert.match(html, /Workshop/);
  assert.doesNotMatch(html, /accounts_created|signup conversion/i);
  const accountList = html.split('aria-labelledby="new-accounts"')[1].split("</section>")[0];
  assert.equal(accountList.match(/<li>/g).length, 12);
  const [recent, older] = accountList.split("<details");
  assert.equal(recent.match(/<li>/g).length, 4);
  assert.match(older, /Earlier account weeks/);
  assert.equal(older.match(/<li>/g).length, 8);
  assert.equal(accountList.match(/width:/g).length, 11);
  assert.match(accountList, /Nov 30.*1,234.*width:100%/);
  const hidden = accountList.split("<li>")[2].split("</li>")[0];
  assert.match(hidden, /Nov 23.*Withheld/);
  assert.doesNotMatch(hidden, /width:|>0</);
  assert.doesNotMatch(accountList, /previous week/);
  rows[1].accounts_created = 1200;
  assert.match((await render({ read })).html, /34 more than the previous week/);
  rows[1].accounts_created = 1250;
  assert.match((await render({ read })).html, /16 fewer than the previous week/);
  rows[1].accounts_created = 1234;
  assert.match((await render({ read })).html, /same as the previous week/);
  for (const week of rows.slice(0, 4)) week.accounts_created = null;
  const previousOnly = (await render({ read })).html;
  assert.doesNotMatch(previousOnly, /previous week/);
  assert.match(previousOnly, /<details[^>]*open=""/);
  const row = rows[10];
  rows.forEach(week => { week.accounts_created = null; });
  const allHidden = (await render({ read })).html;
  assert.match(allHidden, /All weeks are withheld/);
  assert.doesNotMatch(allHidden, /NaN|Infinity|Earlier account weeks/);
  for (const n of [0, 9, -1, 10.25, "10", Number.MAX_SAFE_INTEGER + 1, undefined]) {
    row.accounts_created = n;
    assert.deepEqual(await read("admin"), { state: "unavailable" });
  }
  row.early_buyers = { paid: 20, again: 10 };
  for (const n of [null, 19, 20, 29]) {
    row.accounts_created = n;
    assert.deepEqual(await read("admin"), { state: "unavailable" });
  }
  row.accounts_created = 30;
  assert.equal((await read("admin")).state, "available");
  const shown = (await render({ read })).html;
  assert.match(shown, /20 of 30 \(66\.7%\)/);
  assert.match(shown, /10 of 20 \(50%\)/);
  row.early_buyers = null;
  assert.doesNotMatch((await render({ read })).html, /20 of 30|10 of 20/);
  for (const state of ["disabled", "unavailable"]) {
    assert.doesNotMatch((await render({ read: async () => ({ state }) })).html, /New Grainline accounts|1,234/);
  }
});

test("first payments mature independently without exposing a withheld repeat count", async (t) => {
  const { rows, read, clock } = fixture(t);
  const row = rows[4]; // Exactly 37 days from the start of the signup week.
  row.accounts_created = 20;
  row.early_buyers = { paid: 10, again: null };
  assert.equal((await read("admin")).state, "available");
  const { html } = await render({ read });
  assert.match(html, /10 of 20 \(50%\)/);
  assert.match(html, /Pending or withheld/);
  assert.doesNotMatch(html, /0 of 10 |NaN|Infinity/);
  for (const paid of [9, 11]) {
    row.early_buyers = { paid, again: null };
    assert.deepEqual(await read("admin"), { state: "unavailable" });
  }
  row.early_buyers = { paid: 10, again: null };
  const before = Date.now() - 1;
  row.mature = false;
  row.paid_in_30_days = null;
  clock.mock.mockImplementation(() => before);
  assert.deepEqual(await read("admin"), { state: "unavailable" });
  row.early_buyers = null;
  assert.equal((await read("admin")).state, "available");
});

test("early buyer counts require a complete follow-up and both groups to meet the privacy floor", async (t) => {
  const { rows, read, clock } = fixture(t);
  for (const invalid of [
    {}, [], { paid: 21 }, { paid: 18, again: 9 }, { paid: 19, again: 10 },
    { paid: 30, again: 10.5 }, { paid: 22, again: "12" }, { paid: 30, again: 12, buyer: "private" },
  ]) {
    rows[9].early_buyers = invalid;
    assert.deepEqual(await read("admin"), { state: "unavailable" });
  }
  rows[9].early_buyers = null;
  rows[8].early_buyers = { paid: 20, again: 10 };
  assert.deepEqual(await read("admin"), { state: "unavailable" });
  // Nine weeks ago is 65 days from this mocked Wednesday. Release
  // exactly two days later without rolling over a Monday or changing the dates.
  const friday = Date.now() + 2 * day;
  clock.mock.mockImplementation(() => friday);
  assert.equal((await read("admin")).state, "available");
  rows[8].early_buyers = null;
  rows[9].early_buyers = { paid: 25, again: 10 };
  const { html } = await render({ read });
  for (const label of ["First and repeat payments", "24 hours", "10 of 25", "40%", "Sep 28",
    "First payment within 30 days", "25 of 45 (55.6%)", "Paid again", "account creation"]) {
    assert.ok(html.includes(label), label);
  }
  assert.doesNotMatch(html, /early_buyers|true retention rate|private/);
  rows[9].early_buyers = null;
  assert.match((await render({ read })).html, /No signup weeks meet/);
  const off = await render({ read: async () => ({ state: "disabled" }) });
  assert.doesNotMatch(off.html, /First and repeat payments/);
});

test("checkout reads reject sparse, unrecognized or out-of-window cells", async (t) => {
  const { read, rows } = fixture(t);
  for (const [index, change] of [
    [0, { shipping_bands: {} }], [0, { shipping_bands: [] }],
    [0, { shipping_bands: { pickup: 9 } }], [0, { shipping_bands: { free: "12" } }],
    [0, { shipping_bands: { low: 10, buyer: 11 } }],
    [0, { shipping_bands: { high: Number.MAX_SAFE_INTEGER + 1 } }],
    [0, { reservation_outcomes: { released: 39 } }], // old combined total
    [0, { reservation_outcomes: { other_release: 9 } }],
    [0, { reservation_outcomes: { expired: 9 } }],
    [0, { reservation_outcomes: { unbound: 9 } }],
    [0, { reservation_outcomes: { delayed_failure: 9 } }],
    [0, { reservation_outcomes: { stripe_async_payment_failed: 12 } }],
    [0, { reservation_outcomes: { recorded: 10.5 } }],
    [1, { reservation_outcomes: { session_id: 11 } }],
    [2, { reservation_outcomes: { recorded: 15 } }],
    [0, { reservation_outcomes: { unknown: 12 }, shipping_bands: { low: 10 } }],
  ]) {
    const previous = rows[index];
    rows[index] = { ...previous, ...change };
    assert.deepEqual(await read("admin"), { state: "unavailable" });
    rows[index] = previous;
  }
});

test("authorized checkout report shows separate reservation and paid-order windows without a false funnel", async (t) => {
  const { rows, read } = fixture(t);
  rows[0].reservation_outcomes = { recorded: 37, other_release: 18, open: 10, expired: 21,
    delayed_failure: 12, unbound: 14 };
  rows[1].reservation_outcomes = { recorded: 14 };
  rows[0].shipping_bands = { pickup: 20, free: 22, low: 11, medium: 18, high: 13 };
  rows[11].shipping_bands = { high: 12 };
  const { html } = await render({ read });
  for (const part of ["Checkout reservations", "Paid order recorded", ">37<", "Other releases", "Still open",
      "Delayed payment failed", ">12<", "Session expired", ">21<", "Released without a linked session",
      "Quote failure rate unavailable",
      "Shipping on paid orders", "Pickup", "No shipping charge", "Under 10%", "10% to under 25%",
      "25% or more", "Nov 30", "Sep 14", "Dec 6", "Nov 23", "item subtotal"]) {
    assert.ok(html.includes(part), part);
  }
  assert.match(html, /Earlier payment weeks/);
  assert.match(html, /<span class="sr-only">Withheld<\/span>/);
  assert.doesNotMatch(html, /abandonment rate|conversion rate|buyerId|session_id|shipping_bands|reservation_outcomes/);
  rows[0].shipping_bands = null;
  rows[11].shipping_bands = null;
  const masked = await render({ read });
  assert.match(masked.html, /Shipping counts withheld/);
  assert.doesNotMatch(masked.html, /No shipping charge|25% or more|Earlier payment weeks/);
  const disabled = await render({ read: async () => ({ state: "disabled" }) });
  assert.doesNotMatch(disabled.html, /Checkout reservations|Shipping on paid orders/);
});

test("a missing staff connection and a failed totals read never fabricate zeros or show private errors", async () => {
  const { html } = await render({ read: async () => ({ state: "unavailable" }) });
  assert.match(html, /totals are temporarily unavailable/);
  assert.match(html, /trends are temporarily unavailable/);
  assert.doesNotMatch(html, /internal details|>0<|<table/);
  const off = await render({ read: async () => ({ state: "disabled" }) });
  assert.doesNotMatch(off.html, /trends|first sales|<table/);
  assert.match(off.html, /Follow up/);
});

test("navigation and metrics share counts by actor within one render and retain no row content", async () => {
  const calls = [];
  const staff = {};
  // One mock per render. Simulate React's per-request cache, with no module-level actor map.
  const renderCounts = () => loadWithStubs("src/lib/adminQueueCounts.ts", {
    react: { cache(fn) {
      const byActor = new Map();
      return (id) => {
        if (!byActor.has(id)) byActor.set(id, fn(id));
        return byActor.get(id);
      };
    } },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => staff },
    "@/lib/orderStaffReadAuthority": {
      readStaffOrderPage: async (...args) => {
        calls.push(args);
        return args[0] === "gone" ? null : { totalCount: 13, orders: [{ name: "private" }] };
      },
    },
    "@/lib/caseReadAuthority": { getStaffActiveCaseCount: async (id) => { calls.push([id]); return 0; } },
    "@/lib/supportRequestAccess": { readSupportRequestStaffState: async (...args) => {
      calls.push(args);
      return { activeCount: 4, active: [{ message: "private" }] };
    } },
  });
  const counts = renderCounts();
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await counts.reviewNeededForRequest("one"), { totalCount: 13 });
    assert.equal(await counts.openSupportForRequest("one"), 4);
    assert.equal(await counts.getStaffActiveCaseCountForRequest("one"), 0);
  }
  assert.deepEqual(calls, [["one", "REVIEW_NEEDED", 1, 1, staff], ["one", 1, 0, 0], ["one"]]);
  assert.equal(await counts.reviewNeededForRequest("gone"), null);
  assert.deepEqual(await renderCounts().reviewNeededForRequest("one"), { totalCount: 13 });
  assert.equal(calls.length, 5);
});

test("first-week payment counts require mature groups on both sides of each cutoff", async (t) => {
  const { rows, read } = fixture(t);
  const row = rows[6];
  Object.assign(row, { shops_started: 32, paid_in_30_days: 21, paid_in_7_days: 11 });
  const { html } = await render({ read });
  assert.match(html, /11 within 7 days/);
  assert.match(html, /10 later/);
  assert.match(html, /21 \(65.6%\)/);
  for (const value of [0, 9, 10.5, "10", 12, 21, 32, undefined]) {
    row.paid_in_7_days = value;
    assert.deepEqual(await read("admin"), { state: "unavailable" });
  }
  row.paid_in_7_days = 10;
  row.paid_in_30_days = null;
  assert.deepEqual(await read("admin"), { state: "unavailable" });
  row.paid_in_7_days = null;
  rows[0].paid_in_7_days = 10;
  assert.deepEqual(await read("admin"), { state: "unavailable" });
  rows[0].paid_in_7_days = null;
  assert.doesNotMatch((await render({ read })).html, /11 within 7 days|10 later/);
  delete row.paid_in_7_days;
  assert.deepEqual(await read("admin"), { state: "unavailable" });
});

test("a second-month first payment rate needs both mature non-overlapping outcomes", async (t) => {
  const { rows, read, clock } = fixture(t);
  // Keep setup fractions distinct so only a disclosed second-month sale can yield 10 of 25.
  rows[2].setup_now = { payment: 12 };
  const data = { shops_started: 45, paid_in_30_days: 20, paid_in_7_days: 10, first_paid_days_30_to_60: 10 };
  const row = rows[8];
  Object.assign(row, data);
  const boundary = Date.parse(row.week_start) + 67 * day;
  clock.mock.mockImplementation(() => boundary - 1);
  assert.deepEqual(await read("admin"), { state: "unavailable" });
  clock.mock.mockImplementation(() => boundary);
  const { html } = await render({ read });
  assert.match(html, /10 of 25 .*40%/);
  assert.match(html, /30 of 45 \(66\.7%\)/);
  assert.match(html, /all shops by day 60/i);
  assert.match(html, /still waiting at day 30/i);
  assert.match(html, /in the next 30 days/);
  assert.match(html, /10 within 7 days/);
  for (const change of [
    ...[0, 9, 10.5, 16, 25, "10", undefined].map(value => ({ first_paid_days_30_to_60: value })),
    { paid_in_30_days: null, paid_in_7_days: null }, { shops_started: 39 },
  ]) {
    Object.assign(row, data, change);
    assert.deepEqual(await read("admin"), { state: "unavailable" });
  }
  Object.assign(row, data, { first_paid_days_30_to_60: null });
  const hidden = await render({ read });
  assert.doesNotMatch(hidden.html, /10 of 25|30 of 45|66\.7%/);
  assert.ok(hidden.html.includes("20 (44.4%)"));
});

test("report never rounds a nonzero group to zero or a partial one to 100 percent", async t => {
  const { rows, read, calls } = fixture(t);
  Object.assign(rows[9], {
    shops_started: 100010, paid_in_30_days: 10, first_paid_days_30_to_60: 99990,
    accounts_created: 100010, early_buyers: { paid: 100000, again: 10 },
  });
  const quotes = async () => ({
    state: "available", start: Date.UTC(2026, 10, 30), total: 100000, noOption: 10, counts: null,
  });
  const { html } = await render({ read, quotes });
  assert.match(html, /10 \(less than 0\.1%\)/);
  assert.match(html, /10 of 100,000 \(less than 0\.1%\)/);
  assert.match(html, /returned no option \(less than 0\.1%\)/);
  assert.match(html, /99,990 of 100,000 \(over 99\.9%\)/);
  assert.match(html, /100,000 of 100,010 \(over 99\.9%\)/);
  assert.equal(calls.filter(value => value === "staff").length, 1);
});

test("an undisclosed later group cannot reveal a cumulative result for that week", async t => {
  const { rows, read } = fixture(t);
  Object.assign(rows[9], { shops_started: 100, paid_in_30_days: 40, first_paid_days_30_to_60: 15 });
  Object.assign(rows[10], { shops_started: 87, paid_in_30_days: 26 });
  const { html } = await render({ read });
  assert.match(html, /15 of 60 \(25%\)/);
  assert.match(html, /55 of 100 \(55%\)/);
  assert.match(html, /26 \(29\.9%\)/);
  assert.doesNotMatch(html, /of 87|of 61/);
});

test("support deadline counts require staff access and degrade independently without reading rows", async () => {
  const calls = [];
  let active = 4;
  let late = 2;
  const counts = loadWithStubs("src/lib/adminQueueCounts.ts", {
    react: { cache: fn => fn },
    "@/lib/supportRequestAccess": {
      readSupportRequestStaffState: async (...args) => {
        calls.push(args);
        if (active === null) throw new Error("unauthorized");
        return { activeCount: active, active: [{ message: "private note" }] };
      },
      overdueSupportRequestCount: async () => {
        calls.push("overdue");
        if (late === null) throw new Error("private failure");
        return late;
      },
    },
  });
  const options = { support: counts.supportDeadlinesForRequest, read: async () => ({ state: "disabled" }) };
  await render({ ...options, access: false });
  assert.deepEqual(calls, []);
  const { html } = await render(options);
  assert.deepEqual(calls, [["admin-private", 1, 0, 0], "overdue"]);
  assert.match(html, /2 overdue/);
  assert.doesNotMatch(html, /private note/);
  for (late of [null, 5]) {
    const result = await render(options);
    assert.match(result.html, /Overdue count unavailable<\/span><\/span><span[^>]*>4</);
    assert.doesNotMatch(result.html, /None overdue|private failure/);
  }
  calls.length = 0;
  active = 0;
  assert.match((await render(options)).html, /None overdue/);
  active = null;
  assert.match((await render(options)).html, /Open support requests<[^>]+><[^>]+>Unavailable/);
  assert.deepEqual(calls, [["admin-private", 1, 0, 0], ["admin-private", 1, 0, 0]]);
});

test("deadline queue distinguishes internal follow-up, preserves customer delivery state and shows UTC", async () => {
  const request = {
    id: "provider", status: "IN_PROGRESS", topic: "provider-deletion", kind: "DATA_REQUEST",
    email: "owner@example.test", message: "Blocked provider deletion", createdAt: new Date("2020-01-01"),
    slaDueAt: new Date("2020-02-15T04:15:00Z"), emailLastError: null, emailSentAt: null,
  };
  const Page = loadWithStubs("src/app/admin/support/page.tsx", {
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => ({ id: "employee", role: "EMPLOYEE" }) },
    "@/lib/queryParams": { parseBoundedPositiveIntParam: () => 1 },
    "@/components/admin/AdminEmailForm": { AdminEmailForm: () => "Reply to customer" },
    "@/lib/supportRequest": loadWithStubs("src/lib/supportRequest.ts"),
    "@/lib/userStaffAccess": { userStaffAdminLabels: async () => [] },
    "@/lib/supportRequestAccess": { readSupportRequestStaffState: async () => ({
      activeCount: 1, active: [request],
      recent: [{ ...request, id: "customer", status: "CLOSED", topic: "delete", message: "My original words" }],
    }) },
  }).default;
  const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
  const [open, closed] = html.split("Recently closed");
  assert.match(open, /Internal follow-up/);
  assert.match(open, /Affected account/);
  assert.match(open, /overdue/);
  assert.match(open, /4:15 AM UTC/);
  assert.doesNotMatch(open, /Pending|Reply to customer/);
  assert.match(open, /original deadline/);
  assert.match(closed, /Reply to customer/);
  assert.match(closed, /Pending/);
  assert.match(closed, /My original words/);
  assert.doesNotMatch(closed, /overdue|Internal follow-up/);
});

test("scheduled email distinguishes missing batches, idle workers and partial outcomes", async () => {
  const start = Date.UTC(2026, 11, 12, 23, 30);
  const show = async result => (await render({
    read: async () => ({ state: "disabled" }), batches: async () => result,
  })).html;
  assert.match(await show(null), /Batch counts unavailable/);
  const absent = { start, end: start + 3600000, completed: 0, failed: 1, unfinished: 1, missing: 10, unusable: 0, runsWithDeferrals: 0, totals: null };
  const noData = await show(absent);
  assert.match(noData, /0 of 12 scheduled runs completed/);
  assert.match(noData, /1 failed, 1 unfinished, 10 missing/);
  assert.doesNotMatch(noData, /No jobs claimed|Provider acceptance recorded/);
  const complete = { ...absent, completed: 12, failed: 0, unfinished: 0, missing: 0 };
  assert.match(await show({ ...complete, totals: { picked: 0 } }), /No jobs claimed in validated runs/);
  const html = await show({ ...absent, completed: 9, missing: 0, unusable: 1, runsWithDeferrals: 3,
    totals: { picked: 24, sent: 13, capped: 3, deferred: 4, failed: 2, skipped: 2 } });
  assert.match(html, /Dec 12.*23:30.*Dec 13.*00:30.*UTC/);
  assert.match(html, /9 of 12 scheduled runs completed with usable counts/);
  assert.match(html, /0 missing, 1 unusable/);
  assert.match(html, /claimed 24 jobs. Retries count again/);
  assert.match(html, /Provider acceptance recorded<\/dt><dd[^>]*>13</);
  assert.match(html, /Failed attempts<\/dt><dd[^>]*>2</);
  assert.match(html, /Held by quota<\/dt><dd[^>]*>3</);
  assert.match(html, /3 runs deferred work/);
  assert.doesNotMatch(noData, /runs deferred/);
  assert.match(html, /Other deferrals<\/dt><dd[^>]*>4</);
  assert.match(html, /Immediate sends are separate/);
  assert.doesNotMatch(html, /delivery rate|24 emails sent/i);
});

test("scheduled email warns against inferring a safe resend from incomplete local results", async () => {
  const start = Date.UTC(2026, 11, 12, 23, 30);
  const idle = { picked: 0, sent: 0, failed: 0, skipped: 0, deferred: 0, capped: 0 };
  const complete = { start, end: start + 3600000, completed: 12, failed: 0, unfinished: 0,
    missing: 0, unusable: 0, runsWithDeferrals: 0, totals: idle };
  const show = async overrides => (await render({
    read: async () => ({ state: "disabled" }), batches: async () => ({ ...complete, ...overrides }),
  })).html.split("Scheduled email batches")[1];
  const warning = /Check the original job and provider records before resending/;
  for (const key of ["failed", "skipped"]) {
    const html = await show({ totals: { ...idle, picked: 1, [key]: 1 } });
    assert.match(html, /Provider acceptance recorded<\/dt><dd[^>]*>0</);
    assert.match(html, warning);
  }
  for (const key of ["failed", "unfinished", "unusable"]) {
    const html = await show({ completed: 11, [key]: 1 });
    assert.match(html, /No jobs claimed in validated runs/);
    assert.match(html, warning);
  }
  assert.match(await show({ completed: 0, failed: 12, totals: null }), warning);
  assert.doesNotMatch(await show({}), warning);
  assert.doesNotMatch(await show({ totals: { ...idle, picked: 3, sent: 1, deferred: 1, capped: 1 } }), warning);
});

test("refund workload has its own switch and rejects inconsistent or identifying rows", async t => {
  const key = "ADMIN_REFUND_WORKLOAD_ENABLED";
  const saved = process.env[key];
  t.after(() => {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  });
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const sample = { measured_at: new Date(now), orders: 4, blocked: 1, cases: 1, makers: 1,
    other: 1, outside_queue: 0, recorded_cases: 1 };
  const calls = [];
  let result = [sample];
  const { readRefundWorkload } = loadWithStubs("src/lib/adminRefundWorkload.ts", {
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient() {
      calls.push("staff");
      return { $transaction: (run, options) => {
        calls.push(options);
        return run({ $queryRaw: (sql, ...params) => {
          calls.push([sql.join("?"), ...params]);
          if (result === null) throw new Error("private");
          return result;
        } });
      } };
    } },
    "@/lib/db": { prisma: { $queryRaw: () => calls.push("wrong client") } },
  });
  const read = () => readRefundWorkload("current");
  delete process.env[key];
  assert.deepEqual(await read(), { state: "disabled" });
  process.env[key] = "TRUE";
  assert.deepEqual(await read(), { state: "disabled" });
  assert.deepEqual(calls, []);
  process.env[key] = "true";
  assert.deepEqual(await read(), { state: "available", measuredAt: now, orders: 4,
    blocked: 1, cases: 1, makers: 1, other: 1, outsideQueue: 0, recordedCases: 1 });
  assert.equal(calls[0], "staff");
  assert.deepEqual(calls[1], { maxWait: 1000, timeout: 2500 });
  assert.match(calls[2][0], /'statement_timeout', '1500', true/);
  assert.match(calls[3][0], /grainline_staff_refund_workload\(\?::text\)/);
  assert.deepEqual(calls[3].slice(1), ["current"]);
  for (const malformed of [null, [], [sample, sample], ...[
    { orders: 3 }, { orders: 5 }, { blocked: "1" }, { makers: -1, orders: 2 }, { other: 0.5 },
    { outside_queue: 5 }, { recorded_cases: 2 }, { recorded_cases: null }, { buyerId: "private" },
    { measured_at: new Date(now - 61_000) }, { measured_at: new Date(now + 61_000) },
    { measured_at: new Date("invalid") }, { measured_at: "now" },
  ].map(changes => [{ ...sample, ...changes }])]) {
    result = malformed;
    assert.deepEqual(await read(), { state: "unavailable" });
  }
  assert.ok(!calls.includes("wrong client"));
});

test("refund work counts orders once, independently of hourly alerts and staff queue size", async () => {
  const show = async report => (await render({
    read: async () => ({ state: "disabled" }),
    workload: async actor => { assert.equal(actor, "admin-private"); return report; },
    operations: async () => ({ started: Date.UTC(2026, 11, 13, 0, 20), state: "complete", issues: [] }),
  })).html;
  const sample = { state: "available", measuredAt: Date.UTC(2026, 11, 13, 0, 32),
    orders: 3, blocked: 1, cases: 1, makers: 1, other: 0, outsideQueue: 2, recordedCases: 1 };
  const html = await show(sample);
  assert.match(html, /Refund work in progress/);
  assert.match(html, /3 paid orders/);
  assert.match(html, /00:32 UTC/);
  assert.match(html, /2 outside the order review queue/);
  assert.match(html, /1 case with a refund record/);
  assert.match(html, /No issues reported by the last check/);
  assert.doesNotMatch(html, /admin-private|3 refunds/);
  const clear = await show({ ...sample, orders: 0, blocked: 0, cases: 0, makers: 0, outsideQueue: 0, recordedCases: 0 });
  assert.match(clear, /No open refund claims or outstanding blocked checkouts/);
  assert.doesNotMatch(await show({ state: "disabled" }), /Refund work in progress/);
  const failed = await show({ state: "unavailable" });
  assert.match(failed, /Refund workload unavailable/);
  assert.doesNotMatch(failed, /No open refund claims/);
});

test("admin metrics distinguish capped alerts, last clean sample and missing or failed checks", async () => {
  const started = Date.UTC(2026, 11, 13, 0, 20);
  const show = async (state, issues = []) => (await render({
    read: async () => ({ state: "disabled" }), operations: async () => ({ started, state, issues }),
  })).html;
  const alert = await show("complete", [{ label: "Failed jobs", count: 25, capped: true }]);
  assert.match(alert, /Failed jobs/);
  assert.match(alert, /At least <\/span>25<span aria-hidden="true">\+/);
  assert.match(alert, /00:20 UTC/);
  assert.match(alert, /Counts may overlap/);
  assert.doesNotMatch(alert, /more flagged/);
  const multiple = Array.from({ length: 6 }, (_, index) => ({
    label: "Flagged category " + index, count: 100, capped: false,
  }));
  const expanded = await show("complete", multiple);
  assert.match(expanded, /2 more flagged checks/);
  assert.match(expanded, /Flagged category 3.*<details>.*Flagged category 4.*Flagged category 5.*<\/details>/);
  assert.match(await show("complete", multiple.slice(1)), /1 more flagged check</);
  assert.match(await show("complete"), /No issues reported by the last check/);
  for (const [state, message] of [["running", "in progress"], ["stale", "scheduled check is missing"],
    ["delayed", "longer than expected"], ["failed", "check failed"], ["unavailable", "check unavailable"]]) {
    const html = await show(state);
    assert.ok(html.includes(message), state);
    assert.doesNotMatch(html, /No issues reported/);
    assert.match(html, /Orders needing review/);
  }
});

test("search coverage shows comparable rates with their own denominators and no misleading zero", async () => {
  const section = async week => (await render({ read: async () => ({ state: "disabled" }),
    searches: async () => week })).html.split('aria-labelledby="search-coverage"')[1].split("</section>")[0];
  const week = { state: "available", start: Date.UTC(2026, 11, 7), total: 120,
    overall: { empty: 20, few: 20, many: 80 },
    split: { plain: { empty: 10, few: 10, many: 70 }, filtered: { empty: 10, few: 10, many: 10 } } };
  const html = await section(week);
  for (const label of ["20 of 120 (16.7%)", "10 of 90 (11.1%)", "10 of 30 (33.3%)", "Featured suggestions"]) {
    assert.ok(html.includes(label), label);
  }
  const partial = await section({ ...week, split: null });
  assert.match(partial, /Filter breakdown withheld/);
  assert.doesNotMatch(partial, /10 of 90|Without filters/);
  for (const state of ["unavailable", "incomplete", "withheld"]) {
    const hidden = await section({ state });
    assert.match(hidden, /role="status"/);
    assert.doesNotMatch(hidden, /0%|No matches|Without filters/);
  }
});

test("postage attempts stay distinct from review inventory and missing reports", async () => {
  const show = async (report, packages = false) => (await render({ read: async () => ({ state: "disabled" }),
    packages, retries: async () => report })).html.split("Shipping label cost retries")[1].split("Dispute recovery")[0];
  const empty = { start: 0, end: day, completed: 0, failed: 1, unfinished: 1, missing: 45, unusable: 1, totals: null };
  assert.match(await show(null), /Retry counts unavailable/);
  assert.doesNotMatch(await show(empty), /No retry attempts|Retry attempts|filter=labels/);
  const partial = { ...empty, completed: 1, missing: 44 };
  assert.match(await show({ ...partial, totals: { attempted: 0 } }), /No retry attempts in validated runs/);
  const html = await show({ ...partial, totals: { attempted: 7, finalized: 3, failed: 3, manualReview: 2, skipped: 1 } }, true);
  assert.match(html, /1 of 48 half-hour checks reported.*1 failed, 1 unfinished, 44 missing, 1 unusable/);
  assert.match(html, /Of those failures, sent for review<[^>]+><[^>]+>2</);
  assert.match(html, /Check unconfirmed deductions/);
  assert.match(html, /orders\?filter=labels/);
});

test("dispute recovery distinguishes actions from payments and the label queue", async () => {
  const show = async report => (await render({ read: async () => ({ state: "disabled" }),
    packages: true, disputes: async () => report })).html.split("Dispute recovery</h3>")[1].split("</section>")[0];
  assert.match(await show(null), /Recovery counts unavailable/);
  const partial = { start: 0, end: day, completed: 1, failed: 1, unfinished: 0, missing: 45, unusable: 1 };
  const html = await show({ ...partial, totals: { attempted: 5, finalized: 3, failed: 1, manualReview: 1, skipped: 1 } });
  assert.match(html, /Finalized actions<[^>]+><[^>]+>3</);
  assert.match(html, /required no transfer/);
  assert.match(html, /Check unconfirmed actions/);
  assert.doesNotMatch(html, /filter=labels|deductions|recovered funds/);
});

test("Stripe status distinguishes failed checks, missing coverage and disabled charges", async () => {
  const show = async report => (await render({ read: async () => ({ state: "disabled" }),
    connect: async () => report })).html.split("Shop payment status check")[1].split("Checkout safeguards")[0];
  assert.match(await show(null), /Payment status counts unavailable/);
  assert.match(await show({ start: 0, failed: 1 }), /The check failed/);
  assert.match(await show({ start: 0, missing: 1 }), /No scheduled check/);
  assert.doesNotMatch(await show({ start: 0, unusable: 1 }), /disabled locally/);
  const html = await show({ start: 0, counts: { scanned: 5, refreshed: 3, disabled: 1, failed: 2, skippedUnsupported: 0, changed: 1 } });
  assert.match(html, /00:17 UTC/);
  assert.match(html, /Charge status verified for 3 of 5 scanned connections/);
  assert.match(html, /charges disabled locally<[^>]+><[^>]+>1</);
  assert.match(html, /Could not verify<[^>]+><[^>]+>2</);
  assert.match(html, /remain unverified/);
  assert.match(html, /Payouts are separate/);
});

test("a completed shop check with no connections differs from a scan that verified none", async () => {
  const show = async counts => {
    const scheduled = loadWithStubs("src/lib/adminScheduledRuns.ts", {
      "@/lib/db": { prisma: { $queryRaw: async (_, _now, requests) => {
        const { group_index } = JSON.parse(requests).find(row => row.job === "stripe-connect-reconcile");
        return [{ group_index, slot: 0, state: "COMPLETED", counts }];
      } } },
    });
    const { html } = await render({ read: async () => ({ state: "disabled" }),
      connect: async () => (await scheduled.readScheduledReports()).connect });
    return html.split("Shop payment status check")[1].split("Checkout safeguards")[0];
  };
  const idle = { scanned: 0, refreshed: 0, disabled: 0, failed: 0, skippedUnsupported: 0, changed: 0 };
  const empty = await show(idle);
  assert.match(empty, /scanned no connections/);
  assert.doesNotMatch(empty, /0 of 0|charges disabled locally|unavailable/);
  const failed = await show({ ...idle, scanned: 2, failed: 1, skippedUnsupported: 1 });
  assert.match(failed, /Charge status verified for 0 of 2 scanned connections/);
  assert.match(failed, /remain unverified/);
  assert.doesNotMatch(failed, /scanned no connections/);
  assert.match(await show({ ...idle, scanned: 2 }), /Payment status counts unavailable/);
});

test("cached marketplace totals keep their measurement time and flag older readings", async t => {
  const now = Date.UTC(2027, 0, 1, 0, 3);
  t.mock.method(Date, "now", () => now);
  const show = async age => {
    const { html, calls } = await render({
      read: async () => ({ state: "disabled" }),
      stats: { measuredAt: new Date(now - age).toISOString(), pieces: 321, makers: 0, members: 99, fulfilledOrders: 1 },
    });
    assert.equal(calls.filter(value => value === "public").length, 1);
    return html.split('aria-labelledby="snapshot"')[1].split("</section>")[0];
  };
  const fresh = await show(299999);
  assert.match(fresh, /Dec 31, 2026.*23:58 UTC.*>321</);
  assert.doesNotMatch(fresh, /Older snapshot/);
  for (const age of [300000, 12 * 3600000]) {
    const old = await show(age);
    assert.match(old, /Older snapshot/);
    assert.match(old, /Reload to check/);
    assert.ok(old.includes(new Date(now - age).toISOString()));
    assert.match(old, />321</);
    assert.match(old, />0</);
    assert.doesNotMatch(old, /refreshed about every five minutes/);
  }
});
