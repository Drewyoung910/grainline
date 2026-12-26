import test from "node:test";
import assert from "node:assert/strict";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const categories = loadWithStubs("src/lib/categories.ts");
const requests = Object.fromEntries(categories.CATEGORY_VALUES.map(key => [key, key === "ART" ? 2 : 0]));
const listing = { category: "FURNITURE", count: 201 };
const counts = { totalCount: 202n, categoryCounts: [listing], requests };

function report(rows, statements = [], listingType) {
  const prisma = {
    $transaction: (fn, limits) => {
      statements.push(limits);
      return fn({
        $queryRaw: async (strings, ...values) => {
          statements.push([strings.join("?"), ...values]);
          if (rows instanceof Error) throw rows;
          return rows;
        },
      });
    },
  };
  return loadWithStubs("src/lib/adminCatalogCoverage.ts", {
    "@/lib/categories": categories, "@/lib/db": { prisma },
  }).readCatalogCoverage(listingType);
}

test("category coverage uses one anonymous public count statement and keeps unassigned listings separate", async () => {
  const statements = [];
  const { categories: rows, total, unassigned, namedRequests, requestsWithoutListings } = await report([counts], statements);
  assert.equal(total, 202);
  assert.equal(unassigned, 1);
  assert.equal(namedRequests, 2);
  assert.equal(requestsWithoutListings, 2);
  const mixed = await report([{ ...counts, requests: { ...requests, FURNITURE: 5 } }]);
  assert.equal(mixed.namedRequests, 7);
  assert.equal(mixed.requestsWithoutListings, 2);
  assert.equal(statements.length, 3);
  assert.deepEqual(statements[0], { maxWait: 1000, timeout: 3000 });
  assert.match(statements[1][0], /set_config\('statement_timeout', '2000', true\)/);
  const [query, ...values] = statements[2];
  assert.deepEqual(values, [JSON.stringify({ sort: "newest", includeCategoryCounts: true })]);
  assert.match(query, /grainline_listing_public_catalog_page\(\s*\?::jsonb, 0, 0/);
  assert.match(query, /grainline_commission_request_public_count/);
  assert.match(query, /NULLIF\(pg_catalog.current_setting\('app.user_id', true\), ''\) IS NULL/);
  assert.doesNotMatch(query, /public\."(?:Listing|CommissionRequest|User)"|catalog\.listings/);
  assert.equal(rows.length, categories.CATEGORY_VALUES.length);
  assert.deepEqual(rows.filter(row => row.requests || row.listings), [
    { key: "FURNITURE", label: "Furniture", listings: 201, requests: 0 },
    { key: "ART", label: "Art", listings: 0, requests: 2 },
  ]);
});

test("category reporting distinguishes zero from timeout, wrong actor and invalid results", async () => {
  const empty = await report([{ ...counts, totalCount: 0n, categoryCounts: [] }]);
  assert.equal(empty.total, 0);
  assert.equal(empty.unassigned, 0);
  assert.ok(empty.categories.every(row => row.listings === 0));
  for (const rows of [
    new Error("timeout"), [], [counts, counts],
    [{ ...counts, categoryCounts: null }],
    [{ ...counts, totalCount: 200n }],
    [{ ...counts, totalCount: 9007199254740993n }],
    [{ ...counts, totalCount: 900n, categoryCounts: [listing, listing] }],
    [{ ...counts, categoryCounts: [{ ...listing, category: "UNKNOWN" }] }],
    [{ ...counts, categoryCounts: [{ ...listing, count: -1 }] }],
    [{ ...counts, requests: {} }],
    [{ ...counts, requests: { ...requests, ART: null } }],
    [{ ...counts, requests: { ...requests, FURNITURE: Number.MAX_SAFE_INTEGER } }],
    [{ ...counts, requests: { ...requests, FURNITURE: 0.5 } }],
    [{ ...counts, requests: { ...requests, UNKNOWN: 1 } }],
  ]) assert.equal(await report(rows), null);
});

test("one selected type limits the catalog alone and cannot introduce arbitrary filters", async () => {
  for (const type of ["IN_STOCK","MADE_TO_ORDER"]) {
    const statements = [];
    const result = await report([counts], statements, type);
    assert.equal(result.namedRequests, 2);
    assert.equal(statements.length, 3);
    const [query, filter] = statements[2];
    assert.equal(query.match(/grainline_listing_public_catalog_page/g).length, 1);
    assert.match(query, /grainline_commission_request_public_count\(\s*category::text, NULL, NULL, NULL, NULL, NULL/);
    assert.deepEqual(JSON.parse(filter), {sort:"newest",includeCategoryCounts:true,listingType:type});
  }
  for (const invalid of ["stock", "made", null, ["IN_STOCK"], {sellerId:"not-supported"}]) {
    const statements = [];
    assert.equal(await report([counts], statements, invalid), null);
    assert.deepEqual(statements, []);
  }
});
