import { packageSwitches } from "../src/lib/packageStage.mjs";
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
  assert.deepEqual(await read("actor_one"), { state: "available", rows, asOf: Date.now() });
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

async function render({ access = true, activity = async () => ({ state: "unavailable" }), searches = async () => ({ state: "disabled" }), stats, read, support, coverage, mapCoverage, workload = async () => ({ state: "disabled" }), connect = async () => null, retries = async () => null, disputes = async () => null, packages = false, stage = packages ? "prepared" : "legacy", checks = async () => null, caseBatches = async () => null, batches = async () => null, search = {}, operations = async () => ({ state: "unavailable" }), quotes = async () => ({ state: "disabled" }) }) {
  const calls = [];
  const modules = {
    "next/link": { default: ({ children, href }) => React.createElement("a", { href }, children) },
    "@/lib/packageStage.mjs": { packageStage: packageSwitches(stage) },
    "./format": loadWithStubs("src/app/admin/metrics/format.ts", { "@/lib/homepageStats": { HOMEPAGE_STATS_REVALIDATE_SECONDS: 300 } }),
  };
  const Page = loadWithStubs("src/app/admin/metrics/page.tsx", {
    "./Operations": loadWithStubs("src/app/admin/metrics/Operations.tsx", modules),
    "./Coverage": loadWithStubs("src/app/admin/metrics/Coverage.tsx", modules),
    "./WeeklyReports": loadWithStubs("src/app/admin/metrics/WeeklyReports.tsx", modules),
    "./format": modules["./format"],
    "next/link": { default: ({ children, href }) => React.createElement("a", { href }, children) },
    "@/components/AdminPinGate": { default: () => "PIN required" },
    "@/lib/searchCoverage": { readSearchWeek: searches },
    "@/lib/quoteReliability": { readQuoteWeek: quotes },
    "@/lib/adminRefundWorkload": { readRefundWorkload: workload },
    "@/lib/adminOpsSnapshot": { readOpsSnapshot: operations },
    "@/lib/packageStage.mjs": { packageStage: packageSwitches(stage) },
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
    "@/lib/adminMarketplaceActivity": { readMarketplaceActivity: async (id) => {
      calls.push(["activity", id]);
      return activity(id);
    } },
    "@/lib/adminMarketplaceSummary": { readShopCohorts: async (id) => {
      calls.push(id);
      return read(id);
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
        searches: async () => ({ state: searchState, start: Date.UTC(2026, 11, 7) }),
        quotes: async () => ({ state: quote, start: Date.UTC(2026, 11, 7) }),
        coverage: () => assert.fail("opening the index must not load category counts"),
      });
      const menu = html.match(/<nav aria-label="Metric sections".*?<\/nav>/)?.[0];
      assert.ok(menu);
      const links = [...menu.matchAll(/href="#([^"]+)"/g)].map(m => m[1]);
      assert.deepEqual(links, [...html.matchAll(/<h[23] id="([^"]+)"/g)].map(m => m[1]));
      assert.ok(links.includes("checkout-safeguards"));
      assert.ok(links.includes("dispute-recovery"));
      assert.ok(!links.includes("refund-work"));
      assert.equal(new Set(links).size, links.length);
      assert.equal(links.includes("search-coverage"), searchState !== "disabled");
      assert.equal(links.includes("quote-health"), quote !== "disabled");
      assert.equal(links.includes("shops"), state !== "disabled");
      assert.equal(links.includes("shop-setup"), state === "available");
      assert.equal(links.includes("early-buyers"), state === "available");
      assert.equal(links.includes("buyer-purchases"), state === "available");
      assert.equal(links.includes("shop-sales"), state === "available");
      assert.ok(links.includes("activity-signals"));
      assert.ok(links.includes("coverage-title"));
      for (const id of links) {
        assert.equal(html.split(`id="${id}"`).length, 2);
        assert.match(html, new RegExp(`<h[23] id="${id}"[^>]*data-scroll-anchor`));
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
  assert.match(html, /Listing card clicks[\s\S]*15[\s\S]*Repeat clicks are filtered and daily limits apply/u);
  assert.match(html, /Orders marked paid[\s\S]*3[\s\S]*Across 2 shops[\s\S]*test orders[\s\S]*blocked[\s\S]*refunded/u);
  assert.match(html, /made-to-order pieces even when no stock is held/u);
  assert.match(html, /Checkout attempts by shop[\s\S]*5[\s\S]*1 open · 3 completed · 1 released/u);
  assert.match(html, /Carts right now[\s\S]*4[\s\S]*6 lines · 8 units · 3 lines older than 24 hours/u);
  assert.doesNotMatch(html, /conversion rate/u);
});

test("checkout warnings show affected checks, last scheduled slot and gaps without implying a payment inventory", async () => {
  const show = async report => (await render({ read: async () => ({ state: "disabled" }), checks: async () => report })).html
    .split("Checkout safeguards")[1].split("Daily case follow-up")[0];
  const start = Date.UTC(2026, 11, 12, 23, 30);
  const empty = { start, end: start + 86400000, completed: 0, failed: 1, unfinished: 1, freshness: { latest: "missing", trailingGaps: 96 }, missing: 93,
    unusable: 1, paid: 0, unpaid: 0, errors: 0, busy: 0, limited: 0, latestPaid: null };
  assert.match(await show(null), /Checkout checks unavailable/);
  const missing = await show(empty);
  assert.match(missing, /0 of 96 checks reported/);
  assert.match(missing, /96 consecutive checks lack usable counts/);
  assert.doesNotMatch(missing, /Paid without|Last flagged|No warnings/);
  const partial = await show({ ...empty, completed: 3, missing: 90, busy: 3, paid: 1, unpaid: 2, errors: 1,
    limited: 1, latestPaid: start + 1800000 });
  assert.match(partial, /Claimed stale reservations/);
  const repaired = await show({ ...empty, completed: 3, busy: 1, errors: 1, latestRepairError: start });
  assert.match(repaired, /Latest check with repair errors.*2026-12-12T23:30:00.000Z/);
  assert.doesNotMatch(missing, /Latest check with repair errors/);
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
  assert.match(partial, /Detailed repair causes unavailable/);
  const breakdown = await show({ ...empty, completed: 3, errors: 3, busy: 3, missing: 90,
    causes: { covered: 2, retrieveFailed: 2, expireFailed: 1, unknownState: 0, repairFailed: 1, budgetSkipped: 0 } });
  assert.match(breakdown, /Repair causes available for 2 of 3 checks with errors/);
  assert.match(breakdown, /Couldn’t retrieve checkout<[^>]+><[^>]+>2</);
  assert.match(breakdown, /One check can appear in several rows/);
  const uncertain = await show({ ...empty, completed: 3, errors: 2, busy: 2, missing: 90,
    paidChecks: { covered: 1, unverified: 1, latestUnverified: start + 1800000 } });
  assert.match(uncertain, /Payment observed, order status unknown/);
  assert.match(uncertain, /Last affected window began.*Dec 13.*00:00 UTC/);
  assert.match(uncertain, /Payment breakdown available for 1 of 2 checks with repair errors.*in that group: 1/);
  assert.doesNotMatch(uncertain, /Last flagged window/);
  const gap = await show({ ...empty, completed: 2, errors: 2, busy: 2,
    latestRepairError: start + 1800000, latestMissingPaymentDetail: start,
    paidChecks: { covered: 1, unverified: 0, latestUnverified: null } });
  assert.match(gap, /Payment detail missing or inconsistent for 1 of 2 checks with errors/);
  assert.match(gap, /starting with <time dateTime="2026-12-12T23:30:00.000Z"/);
  assert.doesNotMatch(gap, /Payment observed, order status unknown|Reconcile payments/);
  assert.doesNotMatch(repaired, /Payment detail missing or inconsistent/);
  const idle = await show({ ...empty, completed: 96, failed: 0, unfinished: 0, missing: 0, unusable: 0 });
  assert.match(idle, /96 of 96 checks reported/);
  assert.doesNotMatch(idle, /Last flagged|Reconcile payments|50-reservation limit/);
});

test("daily follow-up separates current review work from automatic transitions and missing runs", async () => {
  const read = async () => ({ state: "disabled" });
  const show = async report => (await render({ read, caseBatches: async () => report })).html
    .split("Daily case follow-up")[1].split("Scheduled email batches")[0];
  const empty = { start: Date.UTC(2026, 11, 1), latest: Date.UTC(2026, 11, 7),
    completed: 0, failed: 1, unfinished: 1, freshness: { latest: "missing", trailingGaps: 7 }, missing: 5, unusable: 0, limited: 0, totals: null };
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
    assert.match(html, /Requested <time dateTime="[^"]+">.* UTC<\/time>.*Reload for updates/);
  }
  const page = async (data) => (await render({ ...defaults, search, mapCoverage: async () => data })).html;
  const missing = await page(null);
  assert.match(missing, /Map counts are temporarily unavailable.*Reload to retry the map report/);
  assert.match(missing, /Orders needing review/);
  const counts = (shops) => ({ shops, states: shops ? 2 : 0, singleShopStates: shops ? 1 : 0, unmatched: 0 });
  const section = async (total) => (await page({ home: counts(Math.min(200, total)), full: counts(total) }))
    .split('id="map-coverage"')[1].split("</section>")[0];
  assert.match(await section(0), /No shops on either map/);
  assert.doesNotMatch(await section(200), /additional shop|may be missing/);
  assert.match(await section(201), /1 additional shop\b/);
  const capped = await section(500);
  assert.match(capped, /href="\/#shop-map".*href="\/map".*signed-in view may show different shops/);
  assert.doesNotMatch(await section(0), /href="\/#shop-map"/);
  const hidden = await page({ home: counts(200), full: { ...counts(202), states: 3 }, moreShopsOnFullMap: 1 });
  assert.match(hidden, /single shop on the full map:.*1 of 3/);
  assert.match(hidden, /1 of 1 .*have more shops on the full map/);
  const unmatched = { shops: 2, states: 0, singleShopStates: 0, unmatched: 2 };
  assert.doesNotMatch(await page({ home: unmatched, full: unmatched, moreShopsOnFullMap: 0 }),
    /single shop on the full map:|more shops on the full map|0 of 0/);
  const wider = await page({ home: counts(200), full: { ...counts(300), states: 3, unmatched: 2 } });
  assert.match(wider, /homepage limit leaves out 1 state represented/);
  assert.match(wider, /unmatched labels count toward shops only/);
  assert.doesNotMatch(capped, /limit leaves out/);
  assert.match(capped, /300 additional shops/);
  assert.doesNotMatch(await section(499), /understate|500-shop limit/);
  assert.match(capped, /500-shop limit.*more shops may be missing.*understate.*single shop on the full map/);
  assert.match(capped, /Requested .+ at [0-9]{2}:[0-9]{2} UTC/);
});

test("category counts run only on explicit request and isolate failures from other admin work", async () => {
  const read = async () => ({ state: "disabled" });
  const search = { coverage: "1" };
  for (const query of [{}, { coverage: ["1", "1"] }, { coverage: "other" }]) {
    const { html } = await render({ read, search: query, coverage: () => assert.fail("unexpected read") });
    assert.match(html, /href="\/admin\/metrics\?coverage=1#category-coverage"/);
  }
  const failed = await render({ read, search, coverage: async () => null });
  assert.match(failed.html, /Category counts are temporarily unavailable.*Reload to retry the category report/);
  assert.match(failed.html, /Orders needing review/);
  assert.doesNotMatch(failed.html, /Requests only/);
  const categories = [
    { key: "TOOLS", label: "Home & Office", listings: 0, requests: 1 },
    { key: "OTHER", label: "Other", listings: 0, requests: 0 },
    { key: "ART", label: "Art", listings: 2, requests: 10 },
  ];
  const { html } = await render({ read, search, coverage: async () => ({ total: 4, unassigned: 2, namedRequests: 11, requestsWithoutListings: 1, categories }) });
  assert.match(html, /2 of 4 \(50%\) public listings have a category/);
  assert.match(html, /Listings without a category: 2/);
  assert.match(html, /Counts can exceed the cards you see because of page limits/);
  const zero = await render({ read, search, coverage: async () => ({
    total: 0, unassigned: 0, namedRequests: 11, requestsWithoutListings: 11, categories: categories.map(row => ({ ...row, listings: 0 })),
  }) });
  assert.match(html, /1 of 11 \(9.1%\).*Uncategorized listings may cover/);
  assert.match(html, /Categories with requests but no public listings:.*1 of 2 .*50%/);
  assert.match(zero.html, /No public listings in Browse/);
  assert.match(zero.html, /11 of 11 \(100%\)/);
  assert.doesNotMatch(zero.html, /Uncategorized listings may cover/);
  const noRequests = await render({ read, search, coverage: async () => ({
    total: 2, unassigned: 0, namedRequests: 0, requestsWithoutListings: 0,
    categories: categories.map(row => ({ ...row, requests: 0 })),
  }) });
  assert.match(noRequests.html, /No open public requests with a category/);
  assert.doesNotMatch(noRequests.html, /0 of 0|Open the request counts|Categories with requests but no public listings/);
  const covered = await render({ read, search, coverage: async () => ({
    total: 2, unassigned: 0, namedRequests: 10, requestsWithoutListings: 0,
    categories: categories.map(row => ({ ...row, requests: row.listings ? row.requests : 0 })),
  }) });
  assert.match(covered.html, /0 of 10 \(0%\)/);
  assert.doesNotMatch(covered.html, /No open public requests|Open the request counts|Requests only/);
  assert.doesNotMatch(zero.html, /NaN|0 of 0|Infinity/);
  assert.match(html, /Requested .+ at [0-9]{2}:[0-9]{2} UTC/);
  assert.equal(html.match(/Requests only/g)?.length, 1);
  assert.match(html, /href="\/commission\?category=TOOLS"/);
  assert.match(html, /href="\/browse\?category=ART"/);
  assert.doesNotMatch(html, /category=OTHER|browse\?category=TOOLS/);
  assert.match(html, /Home &amp; Office/);
});

test("quote health is independently gated and separates withheld, missing and unavailable", async () => {
  const read = async () => ({ state: "disabled" });
  const detail = async week => (await render({ read, quotes: async () => week })).html;
  assert.doesNotMatch(await detail({ state: "disabled" }), /Delivery options at checkout/);
  for (const [state, message] of [["unavailable", "temporarily unavailable"], ["incomplete", "no observations"],
    ["withheld", "withheld to protect small groups"]]) {
    const html = await detail({ state, start: Date.UTC(2026, 10, 30) });
    assert.match(html, /Nov 30.*Dec 6.*UTC/);
    if (state === "incomplete") assert.doesNotMatch(html, /of 7 days/);
    assert.ok(html.includes(message));
    assert.doesNotMatch(html, /observed requests|0%|Platform fallback/);
  }
  const weekly = { state: "available", start: Date.UTC(2026, 10, 30), noOption: 10, total: 100, counts: null };
  const hidden = await detail(weekly);
  const review = hidden.split("Weekly review")[1].split("</details>")[0];
  assert.match(review, /Quote requests without an option.*10 of 100/);
  assert.match(review, /Requests without shipping.*Withheld for privacy/);
  assert.match(hidden, /10 of 100 observed requests returned no option \(10%\)/);
  assert.match(hidden, /90 of 100 \(90%\) returned at least one option, including pickup/);
  assert.match(hidden, /Breakdown withheld/);
  assert.doesNotMatch(hidden, /had no shipping offer|shipping rollout status|preferred carriers against|rate currency and prices|empty rate list can affect/);
  assert.doesNotMatch(hidden, /Platform fallback|Pickup only|Shipping offered|Carrier rate|Other unavailable quotes|cannot confirm an outage/);
  const html = await detail({ ...weekly, counts: {
    carrier: 60, seller: 10, fallback: 10, pickup: 10, setup: 0, filtered: 0, invalid: 0, error: 10, packageLimit: 0, noCommonRate: 0, paused: 0, empty: 0,
  } });
  for (const part of ["Nov 30", "Dec 6", "Each retry", "Pickup only", "Carrier rate", "Platform fallback",
    "Other unavailable quotes", "Incomplete shipping setup"]) assert.ok(html.includes(part), part);
  assert.match(html, /cannot confirm an outage/);
  assert.doesNotMatch(html, /Internal error|admin-private|Delivery option counts unavailable|Checkout reservations/);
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
  assert.match(mixed, /Quote requests without an option 50 of 1,000 .*Requests without shipping \(no option or pickup only\) 200 of 1,000 /);
  assert.equal(reads, 1);
  assert.match(mixed, /don’t identify changed prices or rejected selections/);
  assert.match(mixed, /preferred carriers against the services/);
  assert.match(mixed, /rate currency and prices/);
  assert.doesNotMatch(mixed, /empty rate list can affect/);
  assert.match(mixed, /200 of 1,000 \(20%\) had no shipping offer/);
  assert.doesNotMatch(mixed, /shipping rollout status|Check each packed item/);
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
  assert.match(packages, /shipping rollout status/);
  assert.match(packages, /empty rate list can affect just one box/);
  assert.doesNotMatch(packages, /preferred carriers against|rate currency and prices/);
  assert.match(packages, /If one item exceeds label limits/);
  Object.assign(counts, { pickup: 950, carrier: 0, seller: 0, fallback: 0 });
  const local = await report();
  assert.match(local, /Requests without shipping \(no option or pickup only\) 1,000 of 1,000 /);
  assert.match(local, /Shipping offered 0 of 1,000 \(0%\)/);
  assert.match(local, /1,000 of 1,000 \(100%\) had no shipping offer/);
  assert.match(local, /Pickup only 950 of 1,000 \(95%\)/);
  assert.doesNotMatch(local, /NaN|Infinity|of 0 |Platform fallback/);

  Object.assign(counts, { pickup: 0, carrier: 950 });
  const shipped = await report();
  assert.match(shipped, /Requests without shipping \(no option or pickup only\) 50 of 1,000 /);
  assert.match(shipped, /Pickup only 0 of 1,000 \(0%\)/);
  assert.match(shipped, /Carrier rate 950 of 950 \(100%\)/);
  assert.match(shipped, /Platform fallback 0 of 950 \(0%\)/);
});

test("admin report keeps zero, unknown, withheld and immature results distinct", async (t) => {
  const { rows, read } = fixture(t);
  rows[6].shops_started = null;
  const { html, calls } = await render({ read, stats: {
    measuredAt: "2026-12-08T00:01:12.000Z", members: 1234, makers: 0, fulfilledOrders: 25, pieces: -1,
  } });
  assert.deepEqual(calls, ["ADMIN", "public", "admin-private",
    ["activity", "admin-private"], ["orders", "admin-private"], ["cases", "admin-private"], ["support", "admin-private"]]);
  assert.match(html, /Orders needing review<[^>]+><[^>]+>14</);
  assert.match(html, /Active cases<span[^>]*>Opens all cases, including resolved and closed<\/span><\/span><span[^>]*>3</);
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
  assert.match(html, /Start weeks cover Sep 14.*Dec 6, 2026 UTC/);
  assert.match(html, /<details[^>]* open=""[^>]*>.*70 shops started/);
  assert.match(html, /Local sales may be intentional/);
  assert.doesNotMatch(html, /Check the connection|Drafts, archived pieces/);
  assert.match(html, /package within checkout limits/);
  assert.match(html, /Shipping or pickup configured today · 35 of 70 \(50%\)/);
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
  const shops = suppressed.html.split('aria-labelledby="shop-setup"')[1].split("</section>")[0];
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

test("repeat activity calendar advances at UTC close even without any disclosed outcomes", async t => {
  const { read, rows, clock } = fixture(t);
  const close = Date.UTC(2026, 11, 21);
  for (const [now, range, next] of [
    [close - 1, /Oct 26.*Nov 22, 2026 UTC/, "Dec 21, 2026"],
    [close, /Nov 23.*Dec 20, 2026 UTC/, "Jan 18, 2027"],
  ]) {
    clock.mock.mockImplementation(() => now);
    const monday = now < close ? close - 7 * day : close;
    for (const [index, row] of rows.entries()) {
      const start = monday - (index + 1) * 7 * day;
      row.week_start = new Date(start).toISOString().slice(0, 10);
      row.mature = start + 37 * day <= now;
      if (!row.mature) row.paid_in_30_days = null;
    }
    const { html } = await render({ read });
    for (const id of ["buyer-purchases", "shop-sales"]) {
      const section = html.split('<section aria-labelledby="' + id + '">')[1].split("</section>")[0];
      assert.ok(section.includes("next period closes " + next + " UTC"));
      assert.match(section, range);
      assert.match(section, /No groups meet/);
      assert.doesNotMatch(section, /Which (buyers|shops) count in each comparison/);
      assert.doesNotMatch(section, /<dd|0 of 0|\d+ without a qualifying|NaN|1970/);
    }
  }
  rows.length = 0;
  assert.deepEqual(await read("admin"), { state: "unavailable" });
  const { html } = await render({ read });
  assert.doesNotMatch(html, /id="buyer-purchases"|id="shop-sales"|next period closes/);
});

test("buyer returns count only disclosed outcomes in the latest completed period", async t => {
  const { read, rows } = fixture(t);
  const section = async () => (await render({ read })).html.split('<section aria-labelledby="buyer-purchases">')[1]?.split("</section>")[0];
  const pair = { bought: 12, quiet: 18 };
  const report = { continued: pair, returned: { bought: 10, quiet: 30 } };
  assert.match(await section(), /No groups meet.*Oct 26.*Nov 22, 2026 UTC/);
  rows[2].buyer_purchases = report;
  const visible = await section();
  assert.match(visible, /next period closes Dec 21, 2026 UTC/);
  assert.match(visible, /<strong>Continued<\/strong>.*Sep 28.*Oct 25, 2026/);
  assert.match(visible, /<strong>After a gap<\/strong>.*Aug 31.*Sep 27, 2026.*no qualifying order in Sep 28.*Oct 25, 2026/);
  assert.match(visible, /12 of 30 \(40%\)/);
  assert.match(visible, /<summary[^>]*>Which buyers count in each comparison.*includes those without a qualifying order.*Only USD orders.*different shop.*one split cart.*separate visits/);
  assert.match(visible, /10 of 40 \(25%\)/);
  assert.match(visible, /Nov 22/);
  assert.doesNotMatch(visible, /shop_sales|buyer_purchases|buyerId/);
  assert.match(visible, /18 without a qualifying purchase in the latest period \(28 days\)/);
  assert.match(visible, /30 without a qualifying purchase for both of the last two periods \(56 days\)/);
  rows[2].buyer_purchases = { continued: pair };
  assert.doesNotMatch(await section(), /30 without a qualifying purchase/);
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
  assert.match(await section(), /No groups meet.*Oct 26.*Nov 22, 2026 UTC/);
  assert.match(calls[3][0], /shop_sales/);
  // Dec 7 is two weeks after the last fixed block ended on Nov 23 UTC.
  const last = rows[2];
  last.shop_sales = results;
  const visible = await section();
  assert.match(visible, /next period closes Dec 21, 2026 UTC/);
  assert.match(visible, /<strong>Continued<\/strong>.*Sep 28.*Oct 25, 2026/);
  assert.match(visible, /<strong>After a gap<\/strong>.*Aug 31.*Sep 27, 2026.*no qualifying order in Sep 28.*Oct 25, 2026/);
  assert.match(visible, /15 of 25 \(60%\)/);
  assert.match(visible, /<summary[^>]*>Which shops count in each comparison.*includes those without a qualifying order.*Only USD orders.*different buyers.*seasonal demand/);
  assert.match(visible, /10 of 40 \(25%\)/);
  assert.match(visible, /Oct 26/);
  assert.match(visible, /Nov 22/);
  assert.doesNotMatch(visible, /Nov 23|shop_sales|sellerId/);
  assert.match(visible, /10 without a qualifying sale in the latest period \(28 days\)/);
  assert.match(visible, /30 without a qualifying sale for both of the last two periods \(56 days\)/);
  last.shop_sales = { returned: results.returned };
  assert.doesNotMatch(await section(), /10 without a qualifying sale/);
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
  const section = async () => (await render({ read })).html.split("Listing opens at new shops")[1].split("</section>")[0];
  const html = await section();
  assert.ok(html.includes("10 of 40 (25%)") && html.includes("25 of 40 (62.5%)"));
  assert.match(html, /full UTC days/);
  assert.match(html, /10 of 40 .*30 without a counted open/);
  assert.match(html, /25 of 40 .*15 without a counted open/);
  assert.match(html, /In progress/);
  assert.doesNotMatch(html, /days30|shop_opens|shopId|Nov 30/);
  assert.match(html, /Nov 23/);
  row.shop_opens = { days7: null, days30: 20 };
  const monthOnly = await section();
  assert.match(monthOnly, /20 of 40 .*20 without a counted open/);
  assert.doesNotMatch(monthOnly, /40 without a counted open|30 without a counted open/);
  rows[1].shop_opens = null;
  // A withheld first week does not make the unfinished 30-day window withheld.
  const recent = (await section()).split("Nov 23")[1].split("</dl>")[0];
  assert.match(recent, /Within 7 days.*Withheld.*Within 30 days.*In progress until Dec 30, 2026 UTC/);
  row.shop_opens = null;
  const empty = await section();
  assert.match(empty, /Sep 14.*Nov 29, 2026 UTC<\/span>No start weeks meet/);
  assert.match(empty, /next 30-day window closes Dec 16, 2026 UTC for shops started the week of Nov 9, 2026/);
  assert.doesNotMatch(empty, /weekRange|asOf|Date\.parse|without a counted open/);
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
  assert.match(shown, /Without recorded interest in time.*20 of 30 \(66\.7%\)/);
  assert.match(shown, /48 hours/);
  assert.match(shown, /Withheld/);
  assert.doesNotMatch(shown, /commission_interest|with_interest/);
  rows[11].commission_interest = { requests: 20, with_interest: 10 };
  first.commission_interest = null;
  assert.match(await section(), /details open/);
  rows[11].commission_interest = null;
  assert.match(await section(), /No posting weeks/);
  assert.doesNotMatch(await section(), /Without recorded interest in time|20 of 30/);
  assert.doesNotMatch(await section(), /In progress/);
  rows[4].mature = false;
  rows[4].paid_in_30_days = null;
  clock.mock.mockImplementation(() => boundary - 1);
  assert.match(await section(), /In progress until Dec 9, 2026 UTC/);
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

test("withheld account weeks still show the completed UTC period at Monday rollover", async t => {
  const { read, rows, clock } = fixture(t);
  const close = Date.UTC(2027, 0, 4);
  const accounts = async () => (await render({ read })).html
    .split('<section aria-labelledby="new-accounts">')[1]?.split("</section>")[0];

  for (const [now, range] of [
    [close - 1, /Oct 5.*Dec 27, 2026 UTC/],
    [close, /Oct 12, 2026.*Jan 3, 2027 UTC/],
  ]) {
    clock.mock.mockImplementation(() => now);
    if (now === close) assert.equal(await accounts(), undefined, "last week's report is stale");
    const monday = now < close ? close - 7 * day : close;
    for (const [index, row] of rows.entries()) {
      const start = monday - (index + 1) * 7 * day;
      row.week_start = new Date(start).toISOString().slice(0, 10);
      row.mature = start + 37 * day <= now;
      row.accounts_created = null;
      row.paid_in_30_days = null;
    }
    const section = await accounts();
    assert.match(section, /All weeks are withheld/);
    assert.match(section, range);
    assert.doesNotMatch(section, /<ol|previous week|>0<|%/);
  }

  rows[0].accounts_created = 10;
  const visible = await accounts();
  assert.match(visible, /Dec 28.*<strong>10<\/strong>.*Withheld/);
  assert.doesNotMatch(visible, /All weeks are withheld|previous week/);
  rows.pop();
  assert.equal(await accounts(), undefined, "incomplete weeks have no reporting period");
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
  assert.match(html, /Repeat windows have closed for Sep 14.*Oct 4, 2026 UTC/);
  assert.match(html.split('aria-labelledby="early-buyers"')[1].split("</section>")[0], /In progress until Jan 8, 2027 UTC/);
  assert.doesNotMatch(html, /0 of 10 |NaN|Infinity|of eligible accounts created that week/);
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
  assert.match(html, /10 of 25 \(40%\).*of early payers.*10 of 45 \(22\.2%\) of eligible accounts created that week/);
  assert.match(html, /only non-staff accounts still on file/);
  assert.match(html, /Buyer payments require a checkout session reference/);
  assert.doesNotMatch(html, /early_buyers|true retention rate|private|of all accounts created that week/);
  rows[9].early_buyers.again = null;
  const mature = (await render({ read })).html.split('aria-labelledby="early-buyers"')[1].split("</section>")[0];
  assert.match(mature, /Withheld/);
  assert.match(mature, /Nov 2, 2026.*Withheld.*Sep 28, 2026.*25 of 45/);
  assert.doesNotMatch(mature, /Nov 9, 2026/);
  assert.doesNotMatch(mature, /In progress|of early payers|of eligible accounts created that week/);
  rows[9].early_buyers = null;
  assert.match((await render({ read })).html, /No account creation weeks meet/);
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
      "Delivery option counts unavailable",
      "Shipping on paid orders", "Pickup", "No shipping charge", "Under 10%", "10% to under 25%",
      "25% or more", "Nov 30", "Sep 14", "Dec 6", "Nov 23", "item subtotal"]) {
    assert.ok(html.includes(part), part);
  }
  const checkout = html.split('aria-labelledby="checkout"')[1].split("</section>")[0];
  assert.match(checkout, /Started Nov 23.*Dec 6, 2026 UTC/);
  assert.match(checkout, /Paid Sep 14.*Dec 6, 2026 UTC/);
  assert.match(checkout, /Each shop order counts once, even if it ships in several boxes/);
  assert.match(checkout, /href="#checkout-safeguards"/);
  assert.match(html, /id="checkout-safeguards"/);
  assert.match(html, /Earlier payment weeks/);
  assert.match(html, /<span class="sr-only">Withheld<\/span>/);
  assert.doesNotMatch(html, /abandonment rate|conversion rate|buyerId|session_id|shipping_bands|reservation_outcomes/);
  rows[0].shipping_bands = null;
  rows[11].shipping_bands = null;
  const masked = await render({ read });
  assert.match(masked.html, /Sep 14.*Dec 6, 2026 UTC<\/span>Shipping counts withheld/);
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
  // The independent 30-day summary can legitimately show the same fraction.
  const later = html => html.split("First sales within 60 days")[1].split("Listing opens at new shops")[0];
  rows[2].setup_now = { payment: 12 };
  const data = { shops_started: 45, paid_in_30_days: 20, paid_in_7_days: 10, first_paid_days_30_to_60: 10 };
  const row = rows[8];
  Object.assign(row, data);
  const boundary = Date.parse(row.week_start) + 67 * day;
  clock.mock.mockImplementation(() => boundary - 1);
  assert.deepEqual(await read("admin"), { state: "unavailable" });
  clock.mock.mockImplementation(() => boundary);
  const { html } = await render({ read });
  assert.match(later(html), /10 of 25 .*40%/);
  assert.match(later(html), /30 of 45 \(66\.7%\)/);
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
  assert.match(hidden.html.split("First sales within 60 days")[0], /10 of 25/);
  assert.doesNotMatch(later(hidden.html), /10 of 25|30 of 45|66\.7%/);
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

test("first sales follow the same shops through day 60 and mark when half had a sale", async t => {
  const { rows, read } = fixture(t);
  Object.assign(rows[9], { shops_started: 32, paid_in_30_days: 12, first_paid_days_30_to_60: 10 });
  Object.assign(rows[10], { shops_started: 40, paid_in_30_days: 20, first_paid_days_30_to_60: 10 });
  Object.assign(rows[11], { shops_started: 43, paid_in_30_days: 11, first_paid_days_30_to_60: 10 });
  const { html } = await render({ read });
  const [second, first, below] = html.split("First sales within 60 days")[1].split("</dl>")[0].split("</div>");
  assert.match(second, /Reached 50% during days 30–59/);
  assert.match(second, /All shops by day 30.*12 of 32 \(37\.5%\)/);
  assert.match(second, /All shops by day 60.*22 of 32 \(68\.8%\).*10 still waiting at day 60/);
  assert.match(second, /Of those still waiting at day 30.*10 of 20 \(50%\)/);
  assert.match(first, /Reached 50% before day 30.*20 of 40 \(50%\)/);
  assert.match(below, /Below 50% at day 60.*21 of 43 .*22 still waiting at day 60/);
});

test("first sales never round a near-half cohort to exactly half", async t => {
  const { rows, read } = fixture(t);
  for (const [i, paid] of [990, 1000, 1001].entries()) {
    Object.assign(rows[9 + i], { shops_started: 2001, paid_in_30_days: paid, first_paid_days_30_to_60: 10 });
  }
  const { html } = await render({ read });
  const [month, later] = html.split("First sales within 60 days");
  const [below, second, first] = later.split("</dl>")[0].split("</div>");
  assert.match(below, /Below 50% at day 60.*1,000 of 2,001 \(just under 50%\)/);
  assert.match(second, /Reached 50% during days 30–59.*1,000 of 2,001 \(just under 50%\)/);
  assert.match(first, /Reached 50% before day 30.*1,001 of 2,001 \(just over 50%\)/);
  assert.match(month, /1,000 \(just under 50%\)/);
  assert.match(month, /1,001 \(just over 50%\)/);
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
  const later = html.split("First sales within 60 days")[1].split("</dl>")[0];
  assert.equal(later.match(/still waiting at day 60/g)?.length, 1);
  assert.equal(later.match(/Reached 50%|Below 50%/g)?.length, 1);
  assert.doesNotMatch(later, /29\.9%/);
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
  const absent = { start, end: start + 3600000, completed: 0, failed: 1, unfinished: 1, freshness: { latest: "missing", trailingGaps: 12 }, missing: 10, unusable: 0, runsWithDeferrals: 0, totals: null };
  const noData = await show(absent);
  assert.match(noData, /Check the original job and provider records before resending/);
  assert.match(noData, /0 of 12 scheduled runs completed/);
  assert.match(noData, /1 failed, 1 unfinished, 10 missing/);
  for (const [latest, text] of [["failed", "failed"], ["unfinished", "hasn’t finished"],
    ["unusable", "has no usable counts"], ["reported", "has usable counts"]]) {
    const html = await show({ ...absent, completed: 9, freshness: { latest, trailingGaps: latest === "reported" ? 0 : 2 } });
    assert.ok(html.includes("The latest scheduled check " + text));
    assert.equal(html.includes("2 consecutive checks"), latest !== "reported");
  }
  assert.doesNotMatch(noData, /No jobs claimed|Provider acceptance recorded/);
  const complete = { ...absent, completed: 12, failed: 0, unfinished: 0, missing: 0 };
  assert.match(await show({ ...complete, totals: { picked: 0 } }), /No jobs claimed in validated runs/);
  const html = await show({ ...absent, completed: 9, missing: 0, unusable: 1, runsWithDeferrals: 3,
    totals: { picked: 24, sent: 13, capped: 3, deferred: 4, failed: 2, skipped: 2 } });
  assert.match(html, /Dec 12.*23:30.*Dec 13.*00:30.*UTC/);
  assert.match(html, /9 of 12 scheduled runs completed with usable counts/);
  assert.match(html, /0 missing, 1 unusable/);
  assert.match(html, /failure can happen before sending or after the provider accepted an email/);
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
    missing: 0, unusable: 0, freshness: { latest: "reported", trailingGaps: 0 }, runsWithDeferrals: 0, totals: idle };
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
  const show = async (report, packages = false) => (await render({
    packages,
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
  assert.match(html, /1 of 3 with a saved review flag/);
  assert.match(html, /2 without a saved review flag/);
  assert.match(html, /ask payments support to check the refund records/);
  const unflagged = await show({ ...sample, outsideQueue: 3 });
  assert.match(unflagged, /0 of 3 with a saved review flag/);
  assert.doesNotMatch(unflagged, /The flagged list omits|outside the order review queue/);
  assert.match(unflagged, /Refund evidence can still put these orders in the review queue/);
  assert.match(html, /href="\/admin\/orders\?filter=review".*View orders needing review/);
  assert.match(html, /all review reasons/);
  for (const hidden of [unflagged, await show({ state: "disabled" }), await show({ state: "unavailable" })]) {
    assert.doesNotMatch(hidden, /filter=review/);
  }
  const nav = (page, label) => page.split('aria-label="' + label + '"')[1]?.split("</nav>")[0] ?? "";
  assert.match(nav(html, "Work to review"), /href="#refund-work".*paid orders without a saved review flag/);
  assert.equal(html.split('id="refund-work"').length, 2);
  const routine = await show({ ...sample, outsideQueue: 0 });
  assert.match(routine, /3 of 3 with a saved review flag/);
  assert.doesNotMatch(routine, /Refund evidence can still put these orders in the review queue/);
  assert.doesNotMatch(nav(routine, "Work to review"), /href="#refund-work"/);
  assert.match(nav(routine, "Metric sections"), /href="#refund-work"/);
  assert.match(html, /1 case with a refund record/);
  assert.doesNotMatch(html, /filter=refunds/);
  const enabled = await show(sample, true);
  assert.doesNotMatch(enabled, /filter=refunds/);
  assert.doesNotMatch(await show({ ...sample, cases: 0, makers: 2, recordedCases: 0 }, true), /filter=refunds/);
  assert.match(html, /No issues reported by the last check/);
  assert.doesNotMatch(html, /admin-private|3 refunds/);
  const clear = await show({ ...sample, orders: 0, blocked: 0, cases: 0, makers: 0, outsideQueue: 0, recordedCases: 0 });
  assert.match(clear, /No open refund claims or outstanding blocked checkouts/);
  for (const page of [clear, html]) {
    assert.match(page, /excludes payments without a local order/);
    assert.match(page, /still need attention in Stripe after its local claim closes/);
    const panel = page.split('id="refund-work"')[1].split("Don’t retry a refund based on this count")[0];
    assert.match(panel, /href="\/admin\/flagged"[^>]*>Review flagged orders/);
    assert.match(page, /Don’t retry a refund based on this count/);
  }
  assert.doesNotMatch(await show({ state: "disabled" }), /Refund work in progress/);
  const failed = await show({ state: "unavailable" });
  assert.match(failed, /Refund workload unavailable/);
  assert.match(failed, /They can miss open refunds/);
  assert.doesNotMatch(failed, /of [0-9]+ with a saved review flag/);
  assert.match(nav(failed, "Metric sections"), /href="#refund-work"/);
  assert.match(nav(failed, "Work to review"), /href="#refund-work"/);
  assert.equal(failed.split('id="refund-work"').length, 2);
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
  const page = async week => (await render({ read: async () => ({ state: "disabled" }),
    searches: async () => week })).html;
  const summary = async week => (await page(week)).split("Weekly review")[1].split("</details>")[0];
  const section = async week => (await page(week)).split('aria-labelledby="search-coverage"')[1].split("</section>")[0];
  const week = { state: "available", start: Date.UTC(2026, 11, 7), total: 120,
    overall: { empty: 20, few: 20, many: 80 },
    split: { plain: { empty: 10, few: 10, many: 70 }, filtered: { empty: 10, few: 10, many: 10 } } };
  const review = await summary(week);
  assert.match(review, /Search requests without matches.*20 of 120/);
  assert.match(review, /No matches without filters.*10 of 90/);
  assert.match(review, /No matches with filters.*10 of 30/);
  assert.match(review, /search terms may differ/);
  const hiddenSplit = await summary({ ...week, split: null });
  assert.match(hiddenSplit, /Search filter breakdown.*Withheld for privacy/);
  assert.doesNotMatch(hiddenSplit, /10 of 30|10 of 90|search terms may differ/);
  const none = await summary({ ...week, split: {
    plain: week.overall, filtered: { empty: 0, few: 0, many: 0 },
  } });
  assert.match(none, /No matches with filters.*No requests observed/);
  assert.doesNotMatch(none, /of 0 |search terms may differ/);
  const html = await section(week);
  for (const label of ["20 of 120 (16.7%)", "10 of 90 (11.1%)", "10 of 30 (33.3%)", "Featured suggestions"]) {
    assert.ok(html.includes(label), label);
  }
  assert.match(html, /Filters were applied to 30 of 120 \(25%\).*shift in their mix/);
  assert.match(html, /href="#coverage-title"/);
  const oneGroup = await section({ ...week, split: {
    plain: week.overall, filtered: { empty: 0, few: 0, many: 0 },
  } });
  assert.match(oneGroup, /With filters.*No requests observed in this group/);
  assert.doesNotMatch(oneGroup, /NaN|Infinity|of 0 |shift in their mix/);
  assert.match(oneGroup, /Filters were applied to 0 of 120/);
  const partial = await section({ ...week, split: null });
  assert.doesNotMatch(partial, /No requests observed in this group/);
  assert.match(partial, /Filter breakdown withheld/);
  assert.doesNotMatch(partial, /10 of 90|Without filters|Filters were applied|shift in their mix/);
  for (const state of ["unavailable", "incomplete", "withheld"]) {
    const hidden = await section({ state, start: Date.UTC(2026, 11, 28) });
    assert.match(hidden, /Dec 28.*2026.*Jan 3.*2027 UTC/);
    if (state === "incomplete") assert.match(hidden, /collection gap/);
    assert.match(hidden, /role="status"/);
    assert.doesNotMatch(hidden, /0%|No matches|Without filters/);
  }
});

test("postage attempts stay distinct from review inventory and missing reports", async () => {
  const show = async (report, packages = false) => (await render({ read: async () => ({ state: "disabled" }),
    packages, retries: async () => report })).html.split("Shipping label cost retries")[1].split("Dispute recovery")[0];
  const empty = { start: 0, end: day, completed: 0, failed: 1, unfinished: 1, freshness: { latest: "missing", trailingGaps: 48 }, missing: 45, unusable: 1, totals: null };
  assert.match(await show(null), /Retry counts unavailable/);
  assert.doesNotMatch(await show(empty), /No retry attempts|Retry attempts|filter=labels|filter=review/);
  const partial = { ...empty, completed: 1, missing: 44 };
  assert.match(await show({ ...partial, totals: { attempted: 0 } }), /No retry attempts in validated runs/);
  const html = await show({ ...partial, latestOtherFailure: Date.UTC(2026, 11, 31, 23, 30), totals: { attempted: 7, finalized: 3, failed: 3, manualReview: 2, skipped: 1 } }, true);
  assert.match(html, /1 of 48 half-hour checks reported.*1 failed, 1 unfinished, 44 missing, 1 unusable/);
  assert.match(html, /Of those failures, sent for review<[^>]+><[^>]+>2</);
  assert.match(html, /Check unconfirmed deductions/);
  assert.match(html, /Latest failure without a referral.*2026-12-31T23:30:00.000Z/);
  assert.match(html, /href="\/admin\/orders\?filter=review".*View all orders needing review/);
  assert.doesNotMatch(html, /filter=labels/);
});

test("dispute recovery distinguishes actions from payments and the label queue", async () => {
  const show = async report => (await render({ read: async () => ({ state: "disabled" }),
    packages: true, disputes: async () => report })).html.split("Dispute recovery</h3>")[1].split("</section>")[0];
  assert.match(await show(null), /Recovery counts unavailable/);
  const partial = { start: 0, end: day, completed: 1, failed: 1, unfinished: 0, freshness: { latest: "missing", trailingGaps: 48 }, missing: 45, unusable: 1 };
  const html = await show({ ...partial, latestReview: Date.UTC(2026, 11, 31, 23, 5), latestUnconfirmed: Date.UTC(2026, 11, 31, 23, 35), totals: { attempted: 5, finalized: 3, failed: 1, manualReview: 1, skipped: 1 } });
  assert.match(html, /Finalized actions<[^>]+><[^>]+>3</);
  assert.match(html, /required no transfer/);
  assert.match(html, /Check unconfirmed actions/);
  assert.match(html, /referral for manual review.*23:05 UTC/);
  assert.match(html, /2026-12-31T23:35:00.000Z.*23:35 UTC/);
  assert.doesNotMatch(html, /filter=labels|filter=review|deductions|recovered funds/);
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
  assert.match(html, /verified for 3 of 5 scanned connections \(60%\)/);
  assert.match(html, /charges enabled locally<[^>]+><[^>]+>2</);
  assert.match(html, /changed in either direction for 1/);
  const idle = await show({ start: 0, counts: { scanned: 0, refreshed: 0, disabled: 0, failed: 0, skippedUnsupported: 0, changed: 0 } });
  assert.match(idle, /scanned no connections/);
  assert.doesNotMatch(idle, /0 of 0|charges enabled locally/);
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
  assert.doesNotMatch(empty, /0 of 0|charges disabled locally|unavailable|%/);
  const failed = await show({ ...idle, scanned: 2, failed: 1, skippedUnsupported: 1 });
  assert.match(failed, /Charge status verified for 0 of 2 scanned connections \(0%\)/);
  assert.match(failed, /remain unverified/);
  assert.doesNotMatch(failed, /scanned no connections/);
  const partial = await show({ ...idle, scanned: 7, refreshed: 4, disabled: 2, changed: 2, failed: 1, skippedUnsupported: 2 });
  assert.match(partial, /Charge status verified for 4 of 7 scanned connections \(57\.1%\)/);
  assert.match(partial, /Changed and disabled counts can overlap/);
  const almost = await show({ ...idle, scanned: 10000, refreshed: 9999, failed: 1 });
  assert.match(almost, /9,999 of 10,000 scanned connections \(over 99\.9%\)/);
  const invalid = await show({ ...idle, scanned: 2 });
  assert.match(invalid, /Payment status counts unavailable/);
  assert.doesNotMatch(invalid, /verified for|%/);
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

test("category coverage prioritizes open briefs without listings and keeps interest separate", async t => {
  const { read, rows } = fixture(t);
  const categories = [
    { key: "ART", label: "Art", listings: 12, requests: 20 },
    { key: "TOOLS", label: "Home & Office", listings: 0, requests: 2 },
    { key: "STORAGE", label: "Gifts", listings: 0, requests: 8 },
    { key: "OTHER", label: "Other", listings: 0, requests: 0 },
  ];
  const coverage = async () => ({ total: 12, unassigned: 0, namedRequests: 30, requestsWithoutListings: 10, categories });
  const show = async reader => (await render({ read: reader, search: { coverage: "1" }, coverage })).html
    .split('aria-labelledby="coverage-title"')[1].split("</section>")[0];
  rows[0].commission_interest = { requests: 45, with_interest: 30 };
  const loaded = await show(read);
  assert.match(loaded, /category=STORAGE.*category=TOOLS.*category=ART/);
  assert.match(loaded, /10 of 30 \(33.3%\)/);
  assert.match(loaded, /href="#commission-interest"/);
  assert.doesNotMatch(loaded, /15 of 45|30 of 45/);
  assert.equal(categories[0].key, "ART");
  for (const state of ["disabled", "unavailable"]) {
    assert.doesNotMatch(await show(async () => ({ state })), /href="#commission-interest"/);
  }
});

test("weekly review uses the latest complete 48-hour window even when its counts are withheld", async t => {
  const { read, rows, clock } = fixture(t);
  const boundary = Date.parse(rows[0].week_start) + 9 * day;
  const review = async () => (await render({ read })).html.split("Weekly review")[1].split("</details>")[0];
  rows[1].commission_interest = { requests: 45, with_interest: 30 };
  // The 30-day shop window closes on the same UTC boundary.
  Object.assign(rows[4], { mature: false, paid_in_30_days: null });
  clock.mock.mockImplementation(() => boundary - 1);
  assert.match(await review(), /href="#commission-interest".*Nov 23.*29, 2026 UTC.*15 of 45 \(33.3%\)/);
  rows[4].mature = true;
  clock.mock.mockImplementation(() => boundary);
  const hidden = await review();
  assert.match(hidden, /href="#commission-interest".*Nov 30.*Dec 6, 2026 UTC.*Withheld for privacy/);
  assert.doesNotMatch(hidden, /15 of 45/);
  rows[0].commission_interest = { requests: 40, with_interest: 10 };
  assert.match(await review(), /href="#commission-interest".*30 of 40 \(75%\)/);
});

test("multi-item shipping identifies the current build even without report data", async () => {
  for (const [stage, message] of [
    ["legacy", "combine item weights"], ["prepared", "combine item weights"],
    ["active", "one box per item"], ["paused", "Local pickup may still be available"],
  ]) {
    const { html } = await render({ stage, read: async () => ({ state: "disabled" }) });
    assert.match(html, /Multi-item shipping in this build/);
    assert.ok(html.includes(message), stage);
  }
});

test("setup comparisons keep each start week’s denominator and leave gaps withheld", async t => {
  const { rows, read } = fixture(t);
  const single = (await render({ read })).html;
  assert.match(single, /href="#shop-setup"/);
  assert.match(single, /latest available breakdown starts Nov 16, 2026/);
  const setup = single.split('aria-labelledby="shop-setup"')[1].split("</section>")[0];
  assert.equal(setup.match(/<time /g).length, 12);
  assert.equal(setup.match(/>Withheld</g).length, 11);
  assert.doesNotMatch(single, /Compare setup across/);
  Object.assign(rows[0], { shops_started: 40, setup_now: { payment: 12, pickup: 10 } });
  const { html } = await render({ read });
  const comparison = html.split("Compare setup across start weeks")[1].split("</details>")[0];
  assert.match(comparison, /Payment setup.*Nov 30, 2026.*12 of 40 \(30%\).*Nov 23, 2026.*Withheld.*Nov 16, 2026.*10 of 25 \(40%\)/);
  assert.equal(comparison.match(/Withheld/g).length, 10);
  assert.doesNotMatch(comparison, /Pickup only|10 of 40|12 of 25/);
  assert.doesNotMatch(html, /Newer weeks are withheld/);
  assert.match(html, /Pickup only/);
});

test("latest complete shop week never falls back to an older disclosed rate", async t => {
  const { rows, read, clock } = fixture(t);
  const section = async () => (await render({ read })).html
    .split('aria-labelledby="shops"')[1].split("</section>")[0].replace(/<[^>]*>/g, "").replace(/\s+/g, " ");
  const closes = Date.parse(rows[4].week_start) + 37 * day;
  Object.assign(rows[5], { shops_started: 50, paid_in_30_days: 30 });
  Object.assign(rows[4], { mature: false, paid_in_30_days: null });
  clock.mock.mockImplementation(() => closes - 1);
  const before = await section();
  assert.match(before, /Latest complete 30-day window · Week of Oct 26, 2026. 30 of 50/);
  assert.match(before, /In progress until Dec 9, 2026 UTC/);
  clock.mock.mockImplementation(() => closes);
  rows[4].mature = true;
  const hidden = await section();
  assert.match(hidden, /Latest complete 30-day window · Week of Nov 2, 2026. Result withheld/);
  assert.doesNotMatch(hidden, /In progress until Dec 9, 2026 UTC|30 of 50/);
  rows[4].paid_in_30_days = 10;
  const available = await section();
  assert.match(available, /Nov 2, 2026. 10 of 25 \(40%\) recorded a first payment/);
  assert.match(available, /unpaid cancellation doesn’t count.*later cancellation or refund/);
  assert.match(available, /next window closes Dec 11, 2026 UTC/);
  assert.match(available, /7 full days on Dec 14, 2026 UTC/);
  assert.match((await render({ read })).html.split('aria-labelledby="shop-setup"')[1], /whether its maker abandoned setup/);
});

test("scheduled follow-up keeps payment warnings beside newer gaps even after a clean hourly check", async () => {
  const current = { start: 0, end: 86400000, failed: 0, missing: 0, unusable: 0, unfinished: 0,
    freshness: { latest: "reported", trailingGaps: 0 } };
  const inputs = {
    read: async () => ({ state: "disabled" }),
    operations: async () => ({ state: "complete", started: 0, issues: [] }),
    checks: async () => ({ ...current, completed: 96, latestPaid: null, paid: 0, busy: 0, unpaid: 0, errors: 0 }),
    retries: async () => ({ ...current, completed: 48, totals: { attempted: 0 } }),
    disputes: async () => ({ ...current, completed: 48, totals: { attempted: 0 } }),
    batches: async () => ({ ...current, completed: 11, missing: 1, totals: { picked: 0 } }),
    caseBatches: async () => ({ ...current, completed: 7, latest: 86400000,
      totals: { resolved: 0, responseDue: 0, inactive: 0 } }),
    connect: async () => ({ ...current, counts: { scanned: 2, refreshed: 2, disabled: 0, failed: 0, changed: 0, skippedUnsupported: 0 } }),
  };
  const baseline = (await render(inputs)).html;
  assert.doesNotMatch(baseline, /Work to review/);
  assert.match(baseline, /11 of 12 scheduled runs/);
  const summaryOf = async overrides => (await render({ ...inputs, ...overrides })).html
    .split('aria-label="Work to review"')[1]?.split("</nav>")[0];
  assert.equal(await summaryOf({ operations: async () => ({ state: "running", started: 0 }) }), undefined);
  const interrupted = await render({
    ...inputs,
    checks: async () => ({ ...await inputs.checks(), completed: 95, failed: 1, latestFailedRun: Date.UTC(2026,11,10,16,15) }),
    caseBatches: async () => ({ ...await inputs.caseBatches(), completed: 6, failed: 1, latestFailedRun: Date.UTC(2026,11,9,8,10) }),
  });
  const alerts = interrupted.html.split('aria-label="Work to review"')[1].split("</nav>")[0];
  assert.match(alerts, /href="#checkout-safeguards".*failed runs/);
  assert.match(alerts, /href="#case-follow-up".*failed runs/);
  assert.doesNotMatch(alerts, /repair errors|failed attempts|notice errors/);
  assert.match(interrupted.html, /Latest failed run · Dec 10.*16:15 UTC slot/);
  assert.match(interrupted.html, /Latest failed run · Dec 9.*08:10 UTC slot/);
  const flagged = await summaryOf({
    operations: async () => ({ state: "complete", started: 0, issues: [{ label: "Delayed checks", count: 2 }] }),
    disputes: async () => ({ ...await inputs.disputes(), totals: { attempted: 1, failed: 1, manualReview: 1, skipped: 0, finalized: 0 } }),
  });
  assert.match(flagged, /href="#dispute-recovery".*failures sent for manual review/);
  assert.match(flagged, /href="#hourly-operations".*flagged issues/);
  assert.doesNotMatch(flagged, /unconfirmed outcomes|failed attempts/);
  const mixed = await summaryOf({
    retries: async () => ({ ...await inputs.retries(), totals: { attempted: 2, failed: 2, manualReview: 1, skipped: 0, finalized: 0 } }),
  });
  assert.match(mixed, /href="#postage-retries".*failures sent for manual review, failed attempts without referral/);
  assert.match(await summaryOf({ operations: async () => ({ state: "stale", started: 0 }) }), /latest check missing/);
  const pressure = async (runsWithQuotaHolds, consecutiveFull) => (await render({
    ...inputs,
    batches: async () => ({ ...await inputs.batches(), runsWithQuotaHolds, consecutiveFull, batchLimit: 50,
      totals: { picked: 100, sent: 98, capped: 2, failed: 0, deferred: 0, skipped: 0 } }),
  })).html;
  assert.doesNotMatch(await pressure(1, 1), /Work to review/);
  const busy = await pressure(2, 2);
  assert.match(busy, /repeated quota holds, consecutive full batches/);
  assert.match(busy, /last 2 scheduled runs each claimed the maximum of 50 jobs/);
  assert.match(busy, /Quota limits held work in 2 runs/);
  assert.match(busy, /href="#hourly-operations"/);
  assert.equal(busy.split('id="hourly-operations"').length, 2);
  assert.doesNotMatch(busy, /repeated deferrals/);
  const { html } = await render({
    ...inputs,
    checks: async () => ({ ...await inputs.checks(), completed: 94, missing: 2, paid: 1, latestPaid: 0,
      busy: 2, errors: 1, paidChecks: { covered: 1, unverified: 1, latestUnverified: 900000 },
      freshness: { latest: "missing", trailingGaps: 2 } }),
    retries: async () => ({ ...await inputs.retries(), totals: { attempted: 1, failed: 0, skipped: 1, manualReview: 0, finalized: 0 } }),
    disputes: async () => null,
    batches: async () => ({ ...await inputs.batches(), runsWithDeferrals: 2,
      totals: { picked: 2, deferred: 2, sent: 0, failed: 0, skipped: 0, capped: 0 } }),
    caseBatches: async () => ({ ...await inputs.caseBatches(), limited: 1 }),
    connect: async () => ({ ...current, counts: { scanned: 2, refreshed: 1, disabled: 0, failed: 1, changed: 0, skippedUnsupported: 0 } }),
  });
  const summary = html.split('aria-label="Work to review"')[1].split("</nav>")[0];
  assert.match(summary, /payment without a matching order.*payment with unknown order status.*last 2 checks lack counts/);
  assert.match(summary, /unconfirmed outcomes/);
  assert.match(summary, /report unavailable/);
  assert.match(summary, /unverified connections/);
  assert.match(summary, /repeated deferrals/);
  assert.match(html, /No issues reported by the last check/);
  const ids = [...summary.matchAll(/href="#([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids[0], "checkout-safeguards");
  assert.equal(new Set(ids).size, 6);
  for (const id of ids) assert.equal(html.split('id="' + id + '"').length, 2);
});

test("optional report status uses each independent result without revealing suppressed counts", async () => {
  const start = Date.UTC(2026, 11, 7);
  const { html } = await render({
    read: async () => ({ state: "disabled" }),
    workload: async () => ({ state: "unavailable" }),
    searches: async () => ({ state: "withheld", start, total: 123456 }),
    quotes: async () => ({ state: "incomplete", start, total: 654321 }),
  });
  const summary = html.split("Optional report status")[1].split("</details>")[0];
  assert.match(summary, /Weekly marketplace activity.*Off here/);
  assert.match(summary, /Open refund work.*Couldn’t load/);
  assert.match(summary, /Catalog searches.*Withheld for privacy/);
  assert.match(summary, /Delivery quotes.*Incomplete week/);
  assert.match(summary, /Off here.*href="#snapshot"/);
  assert.match(summary, /Check orders and cases.*href="#follow-up".*queues may omit/);
  assert.match(summary, /Leave the result unreported/);
  assert.match(summary, /At least one day has no observations/);
  assert.doesNotMatch(html, /123,?456|654,?321/);
  assert.doesNotMatch(html, /href="#shops"/);
});

test("disabled reports link only to existing alternatives without loading coverage", async () => {
  const unexpected = () => assert.fail("on-demand report loaded");
  const { html } = await render({
    read: async () => ({ state: "disabled" }), coverage: unexpected, mapCoverage: unexpected,
  });
  const summary = html.split("Optional report status")[1].split("</details>")[0];
  assert.equal(summary.match(/>Off here</g)?.length, 4);
  assert.match(summary, /Requires production search counters.*href="#coverage-title"/);
  assert.match(summary, /Requires production quote counters.*href="#follow-up"/);
  for (const [, target] of summary.matchAll(/href="#([^"]+)"/g)) {
    assert.equal(html.split('id="' + target + '"').length, 2);
  }
  assert.doesNotMatch(summary, /_ENABLED|REDIS|VERCEL|\?coverage=/);
});

test("weekly review keeps request denominators and separates the latest closed shop window", async t => {
  const { read, rows, calls } = fixture(t);
  rows[0].reservation_outcomes = { open: 10 };
  rows[0].deadline_results = { shipping: { met: 40, missed: 10 } };
  const start = Date.UTC(2026, 10, 30);
  const { html } = await render({
    read,
    searches: async () => ({ state: "available", start, total: 120, overall: { empty: 20, few: 20, many: 80 }, split: null }),
    quotes: async () => ({ state: "available", start, noOption: 10, total: 100, counts: null }),
  });
  const review = html.split("Weekly review")[1].split("</details>")[0];
  assert.match(review, /Nov 30.*Dec 6, 2026 UTC/);
  for (const result of ["20 of 120", "10 of 100", "40 of 50", "10 of 25"]) assert.ok(review.includes(result), result);
  assert.match(review, /Ready for pickup by the due date.*?Withheld for privacy/);
  assert.match(review, /Shops started Nov 2.*8, 2026 UTC/);
  for (const [, target] of review.matchAll(/href="#([^"]+)"/g)) assert.ok(html.includes('id="' + target + '"'), target);
  assert.equal(calls.filter(call => call === "staff").length, 1);
  rows[4].paid_in_30_days = null;
  rows[5].paid_in_30_days = 11;
  const hidden = (await render({ read })).html.split("Weekly review")[1].split("</details>")[0];
  assert.match(hidden, /Shops started Nov 2.*?Withheld for privacy/);
  assert.doesNotMatch(hidden, /11 of 25/);
});

test("weekly shipping cost compares only two disclosed consecutive payment weeks", async t => {
  const { read, rows } = fixture(t);
  const latest = async () => (await render({ read })).html.split("Weekly review")[1].split("</details>")[0]
    .split("Paid orders with shipping at least 25% of item subtotal")[1].split("</div>")[0];
  rows[0].shipping_bands = { high: 43 };
  rows[1].shipping_bands = { high: 39 };
  rows[2].shipping_bands = { high: 61 };
  assert.match(await latest(), />43<.*Previous week · 39/);
  rows[1].shipping_bands = { free: 18 };
  const gap = await latest();
  assert.match(gap, />43</);
  assert.doesNotMatch(gap, /Previous week|61/);
  rows[0].shipping_bands = null;
  rows[1].shipping_bands = { high: 39 };
  const hidden = await latest();
  assert.match(hidden, /Withheld for privacy/);
  assert.doesNotMatch(hidden, /Previous week|39|61/);
});

test("weekly buyer payments keep separate signup windows and never backfill withheld results", async t => {
  const { read, rows, clock } = fixture(t);
  const review = async () => (await render({ read })).html.split("Weekly review")[1].split("</details>")[0];
  rows[4].early_buyers = { paid: 15, again: null };
  rows[9].early_buyers = { paid: 25, again: 10 };
  rows[8].early_buyers = { paid: 30, again: null };
  const friday = Date.parse(rows[8].week_start) + 67 * day;
  clock.mock.mockImplementation(() => friday - 1);
  const before = await review();
  assert.match(before, /First buyer payment.*Nov 2.*8, 2026 UTC.*15 of 45 \(33.3%\)/);
  assert.match(before, /Paid again.*Sep 28.*Oct 4, 2026 UTC.*10 of 25 \(40%\)/);
  assert.match(before, /split cart/);
  clock.mock.mockImplementation(() => friday);
  const withheld = await review();
  assert.match(withheld, /Paid again.*Oct 5.*11, 2026 UTC.*Withheld/);
  assert.doesNotMatch(withheld, /Sep 28|0 of 30/);
  assert.doesNotMatch(withheld.split("Paid again")[1].split("</dd>")[0], /Withheld for privacy/);
  rows[8].early_buyers.again = 12;
  const released = await review();
  assert.match(released, /Paid again.*12 of 30 \(40%\)/);
  assert.doesNotMatch(released, /12 of 45|12 of 15/);
  rows[4].early_buyers = null;
  const partial = await review();
  assert.match(partial, /First buyer payment.*Nov 2.*Withheld.*Paid again.*12 of 30/);
  assert.equal(partial.match(/href="#early-buyers"/g)?.length, 2);
});

test("weekly setup uses only released channels for the latest start week", async t => {
  const { read, rows } = fixture(t);
  const setup = async () => (await render({ read })).html.split("Today’s setup for shops started ")[1].split("</details>")[0];
  Object.assign(rows[1], { shops_started: 80, setup_now: { pickup: 40, shipping: 25 } });
  const hidden = await setup();
  assert.match(hidden, /Nov 30.*Dec 6.*withheld for privacy.*#shop-setup/);
  assert.doesNotMatch(hidden, /of 80/);
  Object.assign(rows[0], { shops_started: 60, setup_now: { shipping: 18, inventory: 20 } });
  const partial = await setup();
  assert.match(partial, /Shipping configured.*18 of 60.*Pickup only.*Withheld for privacy/);
  assert.doesNotMatch(partial, /Shipping or pickup configured|22 of 60|of 80/);
  rows[0].setup_now = { pickup: 10 };
  const pickupOnly = await setup();
  assert.match(pickupOnly, /Shipping configured.*Withheld for privacy.*Pickup only.*10 of 60/);
  assert.doesNotMatch(pickupOnly, /Shipping or pickup configured/);
  rows[0].setup_now = { shipping: 18, pickup: 10 };
  assert.match(await setup(), /Shipping or pickup configured.*28 of 60 \(46\.7%\).*18 of 60.*10 of 60/);
  const detail = (await render({ read })).html.split('aria-labelledby="shop-setup"')[1].split("</section>")[0];
  assert.match(detail, /28 of 60 \(46\.7%\).*65 of 80 \(81\.3%\)/);
  assert.doesNotMatch(detail, /65 of 60|28 of 80/);
});

test("weekly setup highlights only the largest disclosed help topics for this start week", async t => {
  const { read, rows } = fixture(t);
  const review = async () => (await render({ read })).html.split("Weekly review")[1].split("</details>")[0];
  Object.assign(rows[1], { shops_started: 100, setup_now: { delivery: 80 } });
  Object.assign(rows[0], { shops_started: 120, setup_now: {
    inactive: 40, inventory: 18, payment: 18, listing: 11,
  } });
  const tied = await review();
  assert.match(tied, /Shipping and pickup counts withheld.*Largest visible setup gaps/);
  assert.match(tied, /Payment setup.*18 of 120 \(15%\).*Stock, options or price.*18 of 120 \(15%\)/);
  assert.doesNotMatch(tied, /No public listing|Delivery setup|40 of 120|80 of 100|33 of 120/);
  rows[0].setup_now = { shipping: 50, pickup: 20, delivery: 12 };
  assert.match(await review(), /70 of 120.*Largest visible setup gap.*Delivery setup.*12 of 120/);
  for (const setup of [null, { inactive: 40 }, { pickup: 20, shipping: 50 }]) {
    rows[0].setup_now = setup;
    assert.doesNotMatch(await review(), /Largest visible setup gap|Delivery setup/);
  }
});

test("cached marketplace figures show their age consistently and never present an invalid reading as zero", async t => {
  const now = Date.UTC(2027, 0, 1, 0, 3);
  t.mock.method(Date, "now", () => now);
  const show = async measuredAt => {
    const { html, calls } = await render({
      read: async () => ({ state: "disabled" }),
      searches: async () => ({ state: "incomplete", start: Date.UTC(2026, 11, 21) }),
      stats: { measuredAt, makers: 0, pieces: 321, members: 99, fulfilledOrders: 1 },
    });
    assert.equal(calls.filter(value => value === "public").length, 1);
    return [html.split('aria-labelledby="snapshot"')[1].split("</section>")[0],
      html.split("Weekly review")[1].split("</details>")[0]];
  };
  const [fresh, review] = await show(new Date(now - 299999).toISOString());
  assert.match(fresh, /Dec 31, 2026.*23:58 UTC.*>321</);
  assert.match(review, /Active shops.*23:58 UTC.*>0</);
  assert.doesNotMatch(fresh + review, /Older snapshot/);
  const [old, weekly] = await show(new Date(now - 300000).toISOString());
  assert.match(old, /Older snapshot.*>321</);
  assert.match(weekly, /Older snapshot.*Dec 31, 2026.*23:58 UTC.*>0</);
  for (const invalid of [undefined, "not-a-date", "2026-02-30T00:00:00Z", new Date(now + 1).toISOString()]) {
    const [totals, summary] = await show(invalid);
    assert.match(totals, /temporarily unavailable/);
    assert.match(summary, /Active shops.*Couldn’t load/);
    assert.doesNotMatch(totals + summary, />321<|>0<|Invalid Date/);
  }
});

test("weekly review separates cached supply and open refund orders from weekly populations", async t => {
  t.mock.method(Date, "now", () => Date.UTC(2026, 11, 13, 3, 8));
  const show = async (stats, report) => {
    const { html, calls } = await render({
      read: async () => ({ state: "disabled" }),
      searches: async () => ({ state: "incomplete", start: Date.UTC(2026, 10, 30) }),
      stats, workload: async () => report,
    });
    assert.equal(calls.filter(value => value === "public").length, 1);
    return html.split("Latest readings")[1].split("</details>")[0];
  };
  const stats = { measuredAt: "2026-12-13T03:04:00Z", makers: 0 };
  const current = await show(stats, { state: "available", measuredAt: Date.UTC(2026, 11, 13, 3, 8),
    orders: 3, blocked: 1, cases: 1, makers: 1, other: 0, outsideQueue: 2, recordedCases: 1 });
  assert.match(current, /#snapshot.*Active shops.*03:04 UTC.*>0</);
  assert.match(current, /#refund-work.*Paid orders with open local refund work.*03:08 UTC.*>3</);
  const missing = await show({ ...stats, makers: -1 }, { state: "unavailable" });
  assert.equal(missing.match(/Couldn’t load/g)?.length, 2);
  assert.doesNotMatch(await show(null, { state: "disabled" }), /refund-work|>0</);
});

test("weekly review keeps missing reports distinct and refuses to pool different weeks", async () => {
  const read = async () => ({ state: "disabled" });
  assert.doesNotMatch((await render({ read })).html, /Weekly review/);
  const start = Date.UTC(2026, 11, 28);
  const show = async delta => (await render({
    read,
    searches: async () => ({ state: "incomplete", start }),
    quotes: async () => ({ state: "unavailable", start: start + delta }),
  })).html.split("Weekly review")[1].split("</details>")[0];
  const missing = await show(0);
  assert.match(missing, /Dec 28, 2026.*Jan 3, 2027 UTC/);
  assert.match(missing, /Incomplete week/);
  assert.match(missing, /Couldn’t load/);
  assert.doesNotMatch(missing, /#shops|0 of /);
  const mismatch = await show(7 * day);
  assert.match(mismatch, /different weeks/);
  assert.doesNotMatch(mismatch, /<dl/);
});

test("hourly mail alerts stay actionable with idle, missing and recovered batches", async () => {
  const start = Date.UTC(2026, 11, 12, 23, 30);
  const sample = { start, end: start + 3600000, completed: 12, failed: 0, unfinished: 0,
    missing: 0, unusable: 0, freshness: { latest: "reported", trailingGaps: 0 },
    totals: { picked: 0 } };
  const alerts = [
    { label: "Stopped jobs", emailSignal: "stopped", count: 2 },
    { label: "Delayed mail", emailSignal: "overdue", count: 3 },
    { label: "Webhook events", emailSignal: "webhook", count: 4 },
  ];
  const show = async (batches, issues = alerts, state = "complete") => (await render({
    read: async () => ({ state: "disabled" }), operations: async () => ({ state, started: start, issues }),
    batches: async () => batches,
  })).html;
  for (const batches of [sample, null]) {
    const html = await show(batches);
    assert.match(html.split('aria-label="Work to review"')[1].split("</nav>")[0], /href="#email-batches".*retries stopped, overdue jobs, webhook alerts/);
    const card = html.split('id="email-batches"')[1].split("</section>")[0];
    assert.match(card, /Stopped jobs: 2.*Verify the original job and provider record/);
    assert.match(card, /Delayed mail: 3.*oldest due jobs.*can miss delayed retries or stalled jobs/);
    assert.match(card, /Webhook events: 4.*not a bounce count/);
    assert.doesNotMatch(card, /No current hourly queue check/);
  }
  const stale = await show(sample, alerts, "stale");
  assert.match(stale, /No current hourly queue check/);
  assert.doesNotMatch(stale, /Stopped jobs: 2|Hourly email alerts/);
  assert.doesNotMatch(stale.split('aria-label="Work to review"')[1].split("</nav>")[0], /retries stopped/);
  const recovered = await show({ ...sample, failed: 1, completed: 11, latestFailedRun: start,
    latestFailedAttempt: start + 2400000, totals: { picked: 1, sent: 0, failed: 1, capped: 0, deferred: 0, skipped: 0 } }, []);
  assert.match(recovered, /href="#email-batches".*failed runs, failed attempts/);
  assert.match(recovered, /Latest failed run · Dec 12.*23:30 UTC slot/);
  assert.match(recovered, /Latest batch reporting failed attempts · Dec 13.*00:10 UTC slot/);
  assert.doesNotMatch(recovered, /Hourly email alerts/);
  assert.match(recovered, /A clean check can miss delayed retries or stalled jobs/);
  assert.doesNotMatch(stale, /flagged no email issues/);
});

test("category listing types preserve request scope, Browse links and PIN gating", async () => {
  const read = async () => ({state:"disabled"});
  const categories = [
    {key:"ART", label:"Art", listings:1, requests:3},
    {key:"TOOLS", label:"Home & Office", listings:0, requests:2},
  ];
  const calls = [];
  const coverage = async type => {
    calls.push(type);
    return {total:1,unassigned:0,namedRequests:5,requestsWithoutListings:2,categories};
  };
  const section = async (key, options = {}) => (await render({
    read, coverage, search:{coverage:key}, ...options,
  })).html.split('aria-labelledby="coverage-title"')[1].split("</section>")[0];
  for (const [key,type,label] of [["stock","IN_STOCK","In stock"],["made","MADE_TO_ORDER","Made to order"]]) {
    assert.equal((await render({access:false,read,coverage,search:{coverage:key}})).html,"PIN required");
    assert.deepEqual(calls,[]);
    const html = await section(key);
    assert.deepEqual(calls.splice(0),[type]);
    assert.ok(html.includes("Only listings marked “"+label+"” are counted"));
    assert.ok(html.includes('/browse?category=ART&amp;type='+type));
    assert.match(html,/href="\/commission\?category=TOOLS"/);
    assert.match(html,/No match in this view/);
    assert.match(html,/2 of 5 \(40%\)/);
    assert.doesNotMatch(html,/Requests only|no public listings:/);
    assert.doesNotMatch(html, /zero units/);
    assert.equal(html.includes("at least one unit in stock"), key === "stock");
    assert.equal(html.includes("every group needs an in-stock option"), key === "stock");
    const empty = await section(key,{coverage:async()=>({total:0,unassigned:0,namedRequests:0,requestsWithoutListings:0,categories:[]})});
    assert.ok(empty.includes("No public listings marked “"+label+"” in Browse."));
    assert.doesNotMatch(empty,/No public listings in Browse\.|NaN|Infinity/);
    const failed = await section(key,{coverage:async()=>null});
    assert.match(failed,/temporarily unavailable/);
    assert.match(failed,/coverage=1#category-coverage/);
  }
  const all = await section("1");
  assert.deepEqual(calls.splice(0), [undefined]);
  assert.doesNotMatch(all, /at least one unit in stock|in-stock option/);
  for(const bad of [["made","stock"],"MADE_TO_ORDER","toString"]) {
    assert.match(await section(bad),/Check categories now/);
  }
  assert.deepEqual(calls,[]);
});
