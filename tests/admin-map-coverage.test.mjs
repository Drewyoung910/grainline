import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const states = loadWithStubs("src/lib/usStates.ts");
async function report(rows, queries = []) {
  const prisma = {
    $transaction(fn, limits) {
      assert.deepEqual(limits, { maxWait: 1000, timeout: 3000 });
      return fn({
        $queryRaw(strings, ...values) {
          queries.push([strings.join("?"), ...values]);
          if (rows instanceof Error) throw rows;
          return rows;
        },
      });
    },
  };
  return loadWithStubs("src/lib/adminMapCoverage.ts", {
    "@/lib/db": { prisma }, "@/lib/usStates": states,
  }).readMapCoverage();
}

test("map snapshot stays aligned with both public feeds and exposes national totals only", async () => {
  const queries = [];
  const data = await report([{ groups: [
    { code: "TX", home: 1, full: 2 },
    { code: "WI", home: 198, full: 198 },
    { code: "OR", home: 0, full: 1 },
    { code: null, home: 1, full: 4 },
  ] }], queries);
  assert.deepEqual(data, {
    moreShopsOnFullMap: 1,
    home: { shops: 200, states: 2, singleShopStates: 1, unmatched: 1 },
    full: { shops: 205, states: 3, singleShopStates: 1, unmatched: 4 },
  });
  assert.equal(queries.length, 2);
  assert.match(queries[0][0], /statement_timeout', '2000', true/);
  const [sql, lookup, home, full] = queries[1];
  assert.match(sql, /grainline_seller_public_map_points\(\?::int\) WITH ORDINALITY/);
  assert.match(sql, /current_setting\('app.user_id', true\)/);
  assert.doesNotMatch(sql, /SellerProfile|publicLat|publicLng|city|displayName/);
  assert.equal(Object.keys(JSON.parse(lookup)).length, 100);
  assert.ok(readFileSync("src/app/page.tsx", "utf8").includes(`sellerPublicMapPoints(meDbId, ${home})`));
  assert.ok(readFileSync("src/app/map/page.tsx", "utf8").includes(`MAP_SELLER_POINT_LIMIT = ${full};`));
});

test("map report separates zero eligible shops from unavailable or inconsistent results", async () => {
  const zero = { shops: 0, states: 0, singleShopStates: 0, unmatched: 0 };
  assert.deepEqual(await report([{ groups: [] }]), { home: zero, full: zero, moreShopsOnFullMap: 0 });
  const row = { code: "TX", home: 1, full: 1 };
  for (const rows of [new Error("timeout"), [], [{ groups: [] }, { groups: [] }], [{}]]) {
    assert.equal(await report(rows), null);
  }
  for (const groups of [null, [null], [row, row], [{ ...row, code: "private" }],
    [{ ...row, home: -1 }], [{ ...row, full: 1.5 }], [{ ...row, full: 0 }],
    [{ ...row, home: 0 }], [{ ...row, home: 2 }], [{ ...row, home: 200, full: 501 }],
    [{ ...row, home: 201, full: 201 }], [{ ...row, home: 199, full: 201 }]]) {
    assert.equal(await report([{ groups }]), null);
  }
});
