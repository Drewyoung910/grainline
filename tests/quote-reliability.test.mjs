import { test } from "node:test";
import assert from "node:assert/strict";
import { Redis } from "@upstash/redis";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const monday = Date.UTC(2026, 0, 5);
const day = 86400000;
const fields = ["carrier", "seller", "fallback", "pickup", "setup", "filtered", "invalid", "error", "packageLimit", "noCommonRate", "paused", "empty"];
const flag = "QUOTE_RELIABILITY_ENABLED";

function fixture(t) {
  const env = {
    [flag]: "true", SEARCH_COVERAGE_ENABLED: "false", VERCEL_ENV: "production",
    UPSTASH_REDIS_REST_URL: "https://checkout.upstash.io", UPSTASH_REDIS_REST_TOKEN: "locks-only",
    QUOTE_REDIS_REST_URL: "https://quote.upstash.io", QUOTE_REDIS_REST_TOKEN: "counts-only",
  };
  for (const [name, value] of Object.entries(env)) {
    const old = process.env[name];
    t.after(() => {
      if (old === undefined) delete process.env[name];
      else process.env[name] = old;
    });
    process.env[name] = value;
  }
  const clock = t.mock.method(Date, "now", () => monday);
  const tasks = [];
  const requests = [];
  const days = Array.from({ length: 7 }, () => [90, null, null, null, null, null, null, 10, null, null, null, null]);
  // Use the installed transport with only its network replaced. Redis hash
  // values arrive as strings in the encoding requested by the SDK.
  const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, auth: new Headers(init.headers).get("authorization"), commands: JSON.parse(init.body), cache: init.cache, signal: init.signal });
    if (url.endsWith("/multi-exec")) return Response.json([{ result: 1 }, { result: 1 }]);
    return Response.json(days.map(values => ({
      result: values.map(n => n === null ? null : Buffer.from(String(n)).toString("base64")),
    })));
  });
  const counters = loadWithStubs("src/lib/weeklyCounters.ts", {
    "@upstash/redis": { Redis },
    "next/server": { after: task => tasks.push(task) },
  });
  const lib = loadWithStubs("src/lib/quoteReliability.ts", { "@/lib/weeklyCounters": counters });
  const request = new Headers({ "user-agent": "Mozilla/5.0", referer: "https://example.test/?q=private" });
  const headerReads = [];
  const search = loadWithStubs("src/lib/searchCoverage.ts", {
    "@/lib/weeklyCounters": counters,
    "@/lib/botUserAgent": loadWithStubs("src/lib/botUserAgent.ts"),
    "next/headers": { headers: async () => { headerReads.push(true); return request; } },
  });
  return { ...lib, ...search, counters, request, headerReads, clock, tasks, requests, days, fetch };
}

test("requires exact enablement in Production and refuses unlisted fields", async t => {
  const { countQuoteOutcome, readQuoteWeek, tasks, requests } = fixture(t);
  for (const flagValue of ["1", "TRUE", "false", "true", undefined]) {
    if (flagValue === undefined) delete process.env[flag];
    else process.env[flag] = flagValue;
    process.env.VERCEL_ENV = flagValue === "true" ? "preview" : "production";
    countQuoteOutcome("pickup");
    assert.deepEqual(await readQuoteWeek(), { state: "disabled" });
  }
  process.env[flag] = "true";
  for (const value of ["buyer@example.test", "unknown", "__proto__", ["carrier"], {}, null]) countQuoteOutcome(value);
  assert.equal(tasks.length, 0);
  assert.equal(requests.length, 0);
});

test("a missing, shared or malformed counter configuration cannot use checkout Redis", async t => {
  const { countQuoteOutcome, readQuoteWeek, tasks, requests } = fixture(t);
  for (const [url, token] of [
    ["", ""], ["", "counts-only"], ["https://quote.upstash.io", ""],
    ["https://checkout.upstash.io", "different"],
    ["https://CHECKOUT.upstash.io:443/", "different"],
    ["https://checkout.upstash.io.", "different"],
    ["https://quote.upstash.io", "locks-only"],
    ["https://quote.upstash.io", " locks-only "],
    ["not a url", "test"], ["http://quote.upstash.io", "test"],
    ["https://quote.upstash.io/private", "test"], ["https://quote.upstash.io?private", "test"],
    ["https://user@quote.upstash.io", "test"], ["https://quote.invalid", "test"],
  ]) {
    process.env.QUOTE_REDIS_REST_URL = url;
    process.env.QUOTE_REDIS_REST_TOKEN = token;
    countQuoteOutcome("pickup");
    assert.deepEqual(await readQuoteWeek(), { state: "unavailable", start: monday - 7 * day });
    assert.equal(tasks.length, 0);
    assert.equal(requests.length, 0);
  }
});

test("no counter tasks or reads if the checkout store cannot be identified", async t => {
  const { countQuoteOutcome, readQuoteWeek, tasks, requests } = fixture(t);
  for (const [url, token] of [
    ["", "locks-only"], ["invalid", "locks-only"], ["https://checkout.upstash.io", ""],
    ["https://QUOTE.UPSTASH.IO.:443", "locks-only"],
  ]) {
    process.env.UPSTASH_REDIS_REST_URL = url;
    process.env.UPSTASH_REDIS_REST_TOKEN = token;
    countQuoteOutcome("carrier");
    assert.deepEqual(await readQuoteWeek(), { state: "unavailable", start: monday - 7 * day });
  }
  assert.equal(tasks.length, 0);
  assert.equal(requests.length, 0);
});

test("one deferred atomic increment with an absolute expiry, even across UTC midnight", async t => {
  const { countQuoteOutcome, tasks, requests, clock } = fixture(t);
  clock.mock.mockImplementation(() => monday - 1);
  for (const field of fields) countQuoteOutcome(field);
  assert.equal(requests.length, 0);
  assert.equal(tasks.length, fields.length);
  clock.mock.mockImplementation(() => monday + 1000);
  for (const task of tasks) await task();
  assert.equal(requests.length, fields.length);
  for (const [i, { url, commands, cache, signal }] of requests.entries()) {
    assert.equal(url, "https://quote.upstash.io/multi-exec");
    assert.equal(requests[i].auth, "Bearer counts-only");
    assert.equal(cache, "no-store");
    assert.ok(signal instanceof AbortSignal);
    assert.deepEqual(commands, [
      ["hincrby", "quote-health:v2:2026-01-04", fields[i], 1],
      ["expireat", "quote-health:v2:2026-01-04", (monday + 13 * day) / 1000],
    ]);
  }
});

test("scheduling and storage failures stay isolated and ambiguous writes are never retried", async t => {
  const { countQuoteOutcome, tasks, fetch, readQuoteWeek } = fixture(t);
  fetch.mock.mockImplementation(async () => { throw new Error("lost reply"); });
  countQuoteOutcome("error");
  await tasks[0]();
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(await readQuoteWeek(), { state: "unavailable", start: monday - 7 * day });
  assert.equal(fetch.mock.callCount(), 2);
  tasks.push = () => { throw new Error("shutdown"); };
  assert.doesNotThrow(() => countQuoteOutcome("seller"));
  assert.equal(fetch.mock.callCount(), 2);
});

test("one bounded read across the year boundary, with no current week or unlisted fields", async t => {
  const { readQuoteWeek, requests, clock } = fixture(t);
  clock.mock.mockImplementation(() => monday + 7 * day - 1);
  assert.deepEqual(await readQuoteWeek(), {
    state: "available", start: monday - 7 * day, total: 700, noOption: 70,
    counts: { carrier: 630, seller: 0, fallback: 0, pickup: 0, setup: 0, filtered: 0, invalid: 0, error: 70, packageLimit: 0, noCommonRate: 0, paused: 0, empty: 0 },
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://quote.upstash.io/pipeline");
  assert.equal(requests[0].auth, "Bearer counts-only");
  assert.deepEqual(requests[0].commands, [
    "2025-12-29", "2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04",
  ].map(date => ["hmget", "quote-health:v2:" + date, ...fields]));
});

test("one week of mixed offers counts each response once and hides the whole split for a rare pickup", async t => {
  const { readQuoteWeek, requests, days } = fixture(t);
  days.fill([90, null, null, 20, null, null, null, null, null, null, null, null]);
  days[0] = [110, 100, 50, 30, 20, 10, 10, 10, null, null, null, null];
  const totals = { state: "available", start: monday - 7 * day, total: 1000, noOption: 50 };
  assert.deepEqual(await readQuoteWeek(), {
    ...totals,
    counts: { carrier: 650, seller: 100, fallback: 50, pickup: 150, setup: 20, filtered: 10, invalid: 10, error: 10, packageLimit: 0, noCommonRate: 0, paused: 0, empty: 0 },
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].commands.length, 7);
  days.fill([110, null, null, null, null, null, null, null, null, null, null, null]);
  days[0] = [131, 100, 50, 9, 20, 10, 10, 10, null, null, null, null];
  assert.deepEqual(await readQuoteWeek(), { ...totals, counts: null });
});

test("withholds sparse complements, entire small weeks, and ambiguous or corrupt coverage", async t => {
  const { readQuoteWeek, days } = fixture(t);
  for (const row of days) row.splice(0, 8, null, null, null, null, null, null, null, 13);
  days[0][0] = 9;
  assert.deepEqual(await readQuoteWeek(), { state: "withheld", start: monday - 7 * day });
  for (const row of days) row.splice(0, 8, 10, null, null, null, null, null, null, null);
  for (const [yes, no] of [[89, 10], [91, 9], [100, 0]]) {
    days[0][0] = yes - 60;
    days[0][7] = no || null;
    assert.deepEqual(await readQuoteWeek(), { state: "withheld", start: monday - 7 * day });
  }
  days[0][0] = 30;
  days[0][7] = 10;
  assert.equal((await readQuoteWeek()).counts.error, 10);
  days[0][4] = 1;
  assert.deepEqual(await readQuoteWeek(), {
    state: "available", start: monday - 7 * day, total: 101, noOption: 11, counts: null,
  });
  for (const bad of [0, -1, 1.2, "other", Number.MAX_SAFE_INTEGER]) {
    days[0][4] = bad;
    assert.deepEqual(await readQuoteWeek(), { state: "unavailable", start: monday - 7 * day });
  }
  days[0].fill(null);
  assert.deepEqual(await readQuoteWeek(), { state: "incomplete", start: monday - 7 * day });
  days.pop();
  assert.deepEqual(await readQuoteWeek(), { state: "unavailable", start: monday - 7 * day });
});

test("search has a separate switch, excludes privacy signals and never writes to checkout Redis", async t => {
  const { countSearchResults, readSearchWeek, tasks, requests, request, headerReads, counters } = fixture(t);
  for (const value of ["false", "1", "TRUE", "true"]) {
    process.env.SEARCH_COVERAGE_ENABLED = value;
    process.env.VERCEL_ENV = value === "true" ? "preview" : "production";
    await countSearchResults(2, true);
    assert.deepEqual(await readSearchWeek(), { state: "disabled" });
  }
  assert.equal(headerReads.length, 0);
  process.env.VERCEL_ENV = "production";
  for (const [key, value] of [["sec-gpc", ""], ["sec-gpc", "1"], ["next-action", "post"],
    ["sec-purpose", "prefetch;prerender"], ["purpose", "Prefetch"], ["x-middleware-prefetch", "1"]]) {
    request.set(key, value);
    await countSearchResults(1, false);
    request.delete(key);
  }
  for (const agent of ["Googlebot", ""]) {
    request.set("user-agent", agent);
    await countSearchResults(1, false);
  }
  request.set("user-agent", "Mozilla/5.0");
  for (const n of [-1, 0.5, "1", NaN, Number.MAX_SAFE_INTEGER + 1]) await countSearchResults(n, false);
  await countSearchResults(1, "private");
  counters.incrementCounter("search-coverage", "private");
  counters.incrementCounter("search-coverage", "pickup");
  counters.incrementCounter("quote-health", "many");
  process.env.QUOTE_REDIS_REST_URL = process.env.UPSTASH_REDIS_REST_URL;
  await countSearchResults(1, false);
  assert.deepEqual(await readSearchWeek(), { state: "unavailable", start: monday - 7 * day });
  assert.equal(tasks.length, 0);
  assert.equal(requests.length, 0);
});

test("only six fixed search fields reach the isolated store after render", async t => {
  const { countQuoteOutcome, countSearchResults, tasks, requests, fetch, clock } = fixture(t);
  process.env[flag] = "false";
  process.env.SEARCH_COVERAGE_ENABLED = "true";
  countQuoteOutcome("carrier");
  const outcomes = ["empty", "few", "few", "many", "filteredEmpty", "filteredFew", "filteredFew", "filteredMany"];
  for (const filtered of [false, true]) {
    for (const n of [0, 1, 3, 4]) await countSearchResults(n, filtered);
  }
  assert.equal(requests.length, 0);
  assert.equal(tasks.length, outcomes.length);
  clock.mock.mockImplementation(() => monday + day);
  for (const task of tasks) await task();
  for (const [i, field] of outcomes.entries()) {
    assert.equal(requests[i].url, "https://quote.upstash.io/multi-exec");
    assert.deepEqual(requests[i].commands, [
      ["hincrby", "search-coverage:v1:2026-01-05", field, 1],
      ["expireat", "search-coverage:v1:2026-01-05", (monday + 14 * day) / 1000],
    ]);
  }
  fetch.mock.mockImplementation(async () => { throw new Error("counter offline"); });
  await countSearchResults(4000, true);
  await tasks.at(-1)();
  assert.equal(fetch.mock.callCount(), outcomes.length + 1);
  tasks.push = () => { throw new Error("shutdown"); };
  await countSearchResults(1, false);
});

test("weekly search reports suppress small differences, incomplete days and malformed counts", async t => {
  const { readSearchWeek, days, requests } = fixture(t);
  process.env.SEARCH_COVERAGE_ENABLED = "true";
  const start = monday - 7 * day;
  days.fill([null, null, 10, null, null, null]);
  days[0] = [10, 10, 10, 10, 10, 10];
  const overall = { empty: 20, few: 20, many: 80 };
  assert.deepEqual(await readSearchWeek(), { state: "available", start, total: 120, overall,
    split: { plain: { empty: 10, few: 10, many: 70 }, filtered: { empty: 10, few: 10, many: 10 } } });
  assert.deepEqual(requests[0].commands, [
    "2025-12-29", "2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04",
  ].map(date => ["hmget", "search-coverage:v1:" + date, "empty", "few", "many", "filteredEmpty", "filteredFew", "filteredMany"]));
  days[0] = [19, 10, 10, 1, 10, 10];
  assert.deepEqual(await readSearchWeek(), { state: "available", start, total: 120, overall, split: null });
  days[0] = [9, 10, 10, null, 10, 10];
  assert.deepEqual(await readSearchWeek(), { state: "withheld", start: monday - 7 * day });
  days[0] = [null, null, 39, null, null, null];
  assert.deepEqual(await readSearchWeek(), { state: "withheld", start: monday - 7 * day });
  days[0][2] = 40;
  assert.equal((await readSearchWeek()).overall.empty, 0);
  days[0] = [null, null, null, null, null, null];
  assert.deepEqual(await readSearchWeek(), { state: "incomplete", start: monday - 7 * day });
  days[0][0] = -1;
  assert.deepEqual(await readSearchWeek(), { state: "unavailable", start: monday - 7 * day });
});

test("package reasons count once toward no option and never disclose a rare group", async t => {
  const { readQuoteWeek, days } = fixture(t);
  days[0].splice(8, 4, 10, 11, 12, 13);
  const week = await readQuoteWeek();
  assert.equal(week.total, 746);
  assert.equal(week.noOption, 116);
  assert.equal(week.counts.noCommonRate, 11);
  for (let column = 8; column < 12; column++) {
    const before = days[0][column];
    days[0][column] = 9;
    assert.equal((await readQuoteWeek()).counts, null);
    days[0][column] = before;
  }
});

test("a missing day never masks a malformed later day or exposes partial counts", async t => {
  const { days, readQuoteWeek, readSearchWeek } = fixture(t);
  process.env.SEARCH_COVERAGE_ENABLED = "true";
  const start = monday - 7 * day;
  for (const [read, width] of [[readQuoteWeek, fields.length], [readSearchWeek, 6]]) {
    days.fill(Array(width).fill(null));
    assert.deepEqual(await read(), { state: "incomplete", start });
    days[2] = [1, ...Array(width - 1).fill(null)];
    assert.deepEqual(await read(), { state: "incomplete", start });
    days[6] = [-1, ...Array(width - 1).fill(null)];
    assert.deepEqual(await read(), { state: "unavailable", start });
  }
});
