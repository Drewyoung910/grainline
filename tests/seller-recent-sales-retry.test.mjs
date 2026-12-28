import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const sale = {
  id: "sale", createdAt: "2026-12-16T00:00:00.000Z", itemsSubtotalCents: 2500,
  shippingAmountCents: 500, giftWrappingPriceCents: null, taxAmountCents: 50,
  buyerLabel: "Alex Smith", currency: "usd", fulfillmentStatus: "PENDING", items: [{ title: "Oak" }],
};

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return tree?.props ? [tree, ...nodes(tree.props.children)] : [];
}

function fixture(t, { rangeReport = false, query = "" } = {}) {
  // Exercise one effect at a time. The child is taken from the page's JSX.
  const react = { useState: initial => [initial], useEffect() {} };
  const location = new URL("/dashboard/analytics?" + query, "https://example.test");
  if (rangeReport) {
    const original = Object.getOwnPropertyDescriptor(globalThis, "window");
    const history = { replaceState: (_data, _title, href) => { location.href = new URL(href, location).href; } };
    Object.defineProperty(globalThis, "window", { configurable: true, value: { location, history } });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, "window", original);
      else delete globalThis.window;
    });
  }
  const Page = loadWithStubs("src/app/dashboard/analytics/page.tsx", {
    "next/navigation": { useSearchParams: () => new URLSearchParams(location.search) },
    react, "next/link": { default: "a" },
    "@/lib/orderTotals": loadWithStubs("src/lib/orderTotals.ts"),
    "@/lib/money": loadWithStubs("src/lib/money.ts"),
    "@/lib/fulfillmentLabels": loadWithStubs("src/lib/fulfillmentLabels.ts"),
    "@/lib/metricsState": loadWithStubs("src/lib/metricsState.ts"),
  }).default;
  const child = nodes(Page()).find(node => node.type.name === "RecentSales");
  const requests = [], state = [];
  let cursor, deps, pendingEffect, cleanup, writes = 0;
  t.mock.method(globalThis, "fetch", (url, options) => {
    const pending = Promise.withResolvers();
    requests.push({ url, ...options, ...pending });
    return pending.promise;
  });
  react.useState = initial => {
    const index = cursor++;
    if (!(index in state)) state[index] = initial;
    return [state[index], value => {
      writes++;
      state[index] = typeof value === "function" ? value(state[index]) : value;
    }];
  };
  react.useEffect = (start, next) => {
    if (deps && next.every((value, index) => Object.is(value, deps[index]))) return;
    pendingEffect = () => {
      cleanup?.();
      deps = next;
      cleanup = start();
    };
  };
  function render(dates = child.props.dates) {
    cursor = 0;
    pendingEffect = undefined;
    const tree = rangeReport ? Page() : child.type({ ...child.props, dates });
    pendingEffect?.();
    return tree;
  }
  function unmount() {
    cleanup?.();
    cleanup = deps = undefined;
  }
  t.after(unmount);
  render();
  return { requests, render, unmount, location, writes: () => writes, html: () => renderToStaticMarkup(render()) };
}

for (const [failure, respond] of [
  ...[401, 429, 500].map(status => [status, request => request.resolve(Response.json({ error: "Unavailable" }, { status }))]),
  [409, request => request.resolve(Response.json({ code: "SETUP_REQUIRED", sales: [] }, { status: 409 }))],
  ["offline", request => request.reject(new TypeError("offline"))],
  ["invalid JSON", request => request.resolve(new Response("not JSON"))],
  ["missing sales", request => request.resolve(Response.json({}))],
  ["error with empty sales", request => request.resolve(Response.json({ error: "Unavailable", sales: [] }))],
  ["non-array sales", request => request.resolve(Response.json({ sales: "invalid" }))],
  ["invalid row", request => request.resolve(Response.json({ sales: [null] }))],
  ["missing buyer", request => request.resolve(Response.json({ sales: [{ ...sale, buyerLabel: null }] }))],
]) {
  test(`Recent Sales offers retry after ${failure} instead of claiming no sales`, async t => {
    const f = fixture(t);
    respond(f.requests[0]);
    await settle();
    assert.doesNotMatch(f.html(), /No completed sales yet|No paid orders/);
    assert.match(f.html(), /role="status"[^>]*>Couldn’t load recent sales/);
    assert.equal(nodes(f.render()).find(node => node.type === "button")?.props.children, "Try again");
    assert.equal(f.requests.length, 1);
  });
}

test("Recent Sales retries only its own request and displays the recovered order", async t => {
  const f = fixture(t);
  f.requests[0].reject(new TypeError("offline"));
  await settle();
  const retry = nodes(f.render()).find(node => node.type === "button");
  assert.ok(retry);
  retry.props.onClick();
  assert.doesNotMatch(f.html(), /Try again|No completed sales yet|No paid orders/);
  assert.equal(f.requests.length, 2);
  for (const request of f.requests) {
    assert.equal(request.url, "/api/seller/analytics/recent-sales");
    assert.equal(request.cache, "no-store");
  }
  f.requests[1].resolve(Response.json({ sales: [sale] }));
  await settle();
  assert.match(f.html(), /href="\/dashboard\/sales\/sale\?analyticsRange=last30"[^>]*>Oak<.*Alex<.*\$30\.50.*To ship/);
  assert.doesNotMatch(f.html(), /Smith|Try again|No completed sales yet|No paid orders/);
  assert.match(f.html(), /<time dateTime="2026-12-16T00:00:00\.000Z">Dec 16, 2026<\/time>/);
});

test("Recent Sales displays the same UTC day used for the selected range", async t => {
  const f = fixture(t);
  const start = Date.parse("2026-12-16");
  const end = Date.parse("2026-12-17") - 1;
  const sales = [end + 1, end, start, start - 1].map(ms =>
    ({ ...sale, id: String(ms), createdAt: new Date(ms).toISOString() }));
  f.requests[0].resolve(Response.json({ sales }));
  await settle();
  const [header, ...rows] = nodes(f.render({ start, end })).filter(node => node.type === "tr");
  const dates = rows.map(row => renderToStaticMarkup(nodes(row).find(node => node.type === "td")));
  assert.deepEqual(dates.map(cell => cell.match(/>([^<]*)<\/time>/)?.[1]),
    ["Dec 17, 2026", "Dec 16, 2026", "Dec 16, 2026", "Dec 15, 2026"]);
  assert.deepEqual(dates.map(cell => cell.includes("Outside range (UTC)")), [true, false, false, true]);
  assert.match(renderToStaticMarkup(header), /Ordered \(UTC\)/);
});

test("Recent Sales limits the empty state to the report and points to all orders", async t => {
  const f = fixture(t);
  f.requests[0].resolve(Response.json({ sales: [] }));
  await settle();
  const html = f.html();
  assert.match(html, /role="status"[^>]*>No paid orders appear in this report\. Check Sales for all orders\./);
  assert.match(html, /href="\/dashboard\/sales"[^>]*>View all sales/);
  assert.doesNotMatch(html, /Try again|No completed sales yet/);
});

test("Recent Sales ignores late results after effect replay and unmount", async t => {
  const f = fixture(t);
  // Replay the mount effect while a response body is still being read.
  const body = Promise.withResolvers();
  f.requests[0].resolve({ ok: true, json: () => body.promise });
  await settle();
  f.unmount();
  f.render();
  body.resolve({ sales: [] });
  await settle();
  assert.equal(f.writes(), 0);
  assert.equal(f.requests[0].signal.aborted, true);
  f.unmount();
  f.requests[1].reject(new TypeError("offline"));
  await settle();
  assert.equal(f.writes(), 0);
  assert.equal(f.requests[1].signal.aborted, true);
});

function report(range, totalRevenueCents) {
  return {
    range, startDate: range === "last30" ? "2026-12-01" : "2026-12-30", endDate: "2026-12-30T15:00:00Z",
    overview: { totalRevenueCents, totalOrders: 1, avgOrderValueCents: totalRevenueCents, activeListings: 1 },
    engagement: { totalViews: 0, totalClicks: 0, profileVisits: 0, cartAbandonment: 0, favoritesCount: 0, stockNotificationSubs: 0 },
    guildMetrics: { reviewCount: 0, onTimeShippingRate: 0, responseRate: 0, totalSalesCents: 0 },
    topListings: [], ratingOverTime: [], chartData: [], guildMasterFailures: [],
  };
}

const selectRange = (f, range) => nodes(f.render()).find(node => node.props.label === "Date range").props.onChange(range);
const text = tree => nodes(tree).flatMap(node => [node.props.children].flat()).filter(part => typeof part === "string").join(" ");

test("Today never shows the 30-day report, even on the first render before the effect", async t => {
  const f = fixture(t, { rangeReport: true });
  f.requests[0].resolve(Response.json(report("last30", 12345)));
  await settle();
  assert.match(text(f.render()), /\$123\.45/);
  selectRange(f, "today");
  assert.doesNotMatch(text(f.render()), /\$123\.45|2026-12-01/);
});

test("a failed Today request clears the previous figures and retries the selected range", async t => {
  const f = fixture(t, { rangeReport: true });
  f.requests[0].resolve(Response.json(report("last30", 12345)));
  await settle();
  selectRange(f, "today");
  f.render();
  f.requests[1].resolve(Response.json({}, { status: 500 }));
  await settle();
  const failed = f.render();
  assert.match(text(failed), /Couldn't load your analytics/);
  assert.doesNotMatch(text(failed), /\$123\.45|2026-12-01/);
  assert.ok(nodes(failed).some(node => node.type.name === "RecentSales"));
  nodes(failed).find(node => node.props.children === "Try again").props.onClick();
  f.render();
  assert.equal(f.requests[2].url, "/api/seller/analytics?range=today");
  f.requests[2].resolve(Response.json(report("today", 2000)));
  await settle();
  assert.match(text(f.render()), /\$20\.00/);
});

test("late responses cannot replace a newer selection, even when returning to the first range", async t => {
  const f = fixture(t, { rangeReport: true });
  selectRange(f, "today");
  f.render();
  selectRange(f, "last30");
  f.render();
  f.requests[2].resolve(Response.json(report("last30", 2000)));
  await settle();
  f.requests[0].resolve(Response.json(report("last30", 12345)));
  f.requests[1].reject(new TypeError("offline"));
  await settle();
  const latest = text(f.render());
  assert.match(latest, /\$20\.00/);
  assert.doesNotMatch(latest, /\$123\.45|Couldn't load your analytics/);
});

for (const [problem, response] of [
  ["a mismatched range", report("today", 12345)],
  ["an invalid date", { ...report("last30", 12345), endDate: "invalid" }],
]) {
  test(`analytics offers a retry after a response with ${problem}`, async t => {
    const f = fixture(t, { rangeReport: true });
    f.requests[0].resolve(Response.json(response));
    await settle();
    const failed = text(f.render());
    assert.match(failed, /Couldn't load your analytics/);
    assert.doesNotMatch(failed, /\$123\.45/);
  });
}

test("Yesterday keeps the exclusive end at midnight UTC", async t => {
  const f = fixture(t, { rangeReport: true });
  selectRange(f, "yesterday");
  f.render();
  f.requests[1].resolve(Response.json({ ...report("yesterday", 2000), endDate: "2026-12-31T00:00:00Z" }));
  await settle();
  assert.match(text(f.render()), /2026-12-30\s+through\s+2026-12-30\s+UTC/);
});

test("the main report's setup gate still hides Recent Sales", async t => {
  const f = fixture(t, { rangeReport: true });
  f.requests[0].resolve(Response.json({ code: "SETUP_REQUIRED", chargesEnabled: false }, { status: 409 }));
  await settle();
  const setup = f.render();
  assert.match(text(setup), /Connect Stripe to start accepting orders/);
  assert.doesNotMatch(text(setup), /Try again/);
  assert.ok(!nodes(setup).some(node => node.type.name === "RecentSales"));
});

test("Full analytics opens the Workshop range and defaults to last30 on missing or ambiguous input", async t => {
  for (const [query, expected] of [
    ["range=today", "today"], ["range=last7", "last7"], ["range=alltime", "alltime"],
    ["", "last30"], ["range=other", "last30"], ["range=week&range=last7", "last30"],
  ]) {
    await t.test(query || "default", inner => {
      const f = fixture(inner, { rangeReport: true, query });
      assert.equal(f.requests[0].url, "/api/seller/analytics?range=" + expected);
      assert.equal(nodes(f.render()).find(node => node.props.label === "Date range").props.value, expected);
      assert.equal(f.requests.length, 1);
    });
  }
});

test("a changed ranking withholds the mismatch and offers a refresh of the current range", async t => {
  const f = fixture(t, { rangeReport: true });
  const response = report("last30", 2000);
  response.topListings = [{ id: "changed", title: "Do not show", totalRevenueCents: 2100, unitsSold: 1 }];
  f.requests[0].resolve(Response.json(response));
  await settle();
  const changed = f.render();
  assert.doesNotMatch(text(changed), /Do not show/);
  nodes(changed).find(node => node.props.children === "Refresh ranking").props.onClick();
  f.render();
  assert.equal(f.requests[1].url, "/api/seller/analytics?range=last30");
  assert.equal(f.requests[1].cache, "no-store");
});

test("Recent sales compare dates in UTC without reloading the all-date report on range changes", async t => {
  const f = fixture(t, { rangeReport: true });
  const child = () => nodes(f.render()).find(node => node.type.name === "RecentSales");
  const key = child().key;
  selectRange(f, "yesterday");
  f.render();
  f.requests[1].resolve(Response.json({ ...report("yesterday", 2000), endDate: "2026-12-31T00:00:00Z" }));
  await settle();
  assert.equal(child().key, key);
  assert.deepEqual(child().props.dates, { start: Date.parse("2026-12-30"), end: Date.parse("2026-12-31") - 1 });
  nodes(f.render()).find(node => node.props.children === "Refresh analytics").props.onClick();
  assert.notEqual(child().key, key);
  assert.equal(f.requests[2].url, "/api/seller/analytics?range=yesterday");
});

test("range changes preserve newer URL filters and follow restored history", t => {
  const f = fixture(t, { rangeReport: true, query: "range=week&q=old" });
  const select = nodes(f.render()).find(node => node.props.label === "Date range");
  f.location.search = "?q=new&filter=paid&filter=open&range=week";
  f.location.hash = "#sales";
  select.props.onChange("yesterday");
  assert.equal(f.location.pathname + f.location.search + f.location.hash,
    "/dashboard/analytics?q=new&filter=paid&filter=open&range=yesterday#sales");
  const recent = () => nodes(f.render()).find(node => node.type.name === "RecentSales");
  assert.equal(recent().props.range, "yesterday");
  f.location.search = "?range=last90";
  assert.equal(recent().props.range, "last90");
  assert.equal(f.requests.at(-1).url, "/api/seller/analytics?range=last90");
});

test("a recent sale carries only the selected range to its order", async t => {
  const f = fixture(t, { query: "range=yesterday&q=other" });
  f.requests[0].resolve(Response.json({ sales: [sale] }));
  await settle();
  const order = nodes(f.render()).find(node => node.props.children === "Oak");
  assert.equal(order.props.href, "/dashboard/sales/sale?analyticsRange=yesterday");
});
