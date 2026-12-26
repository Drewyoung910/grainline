import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as textLength from "../src/lib/textLength.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

// Exercise both real readers, including the 30-ID guard, with local query results.
function history(count) {
  const rows = Array.from({ length: count }, (_, index) => ({
    id: "request-" + (index + 1), title: "Table " + (index + 1), description: "Build an oak table.",
    category: null, status: "CLOSED", timeline: null, expiresAt: null,
    budgetMinCents: null, budgetMaxCents: null, referenceImageUrls: [],
    createdAt: new Date(1767120000000 - index * 1000), updatedAt: new Date(1767120000000),
    isNational: true, metroId: null, cityMetroId: null,
  }));
  const batches = [];
  const stubs = {
    "@/lib/categories": { CATEGORY_VALUES: ["FURNITURE"] },
    "@/lib/textLength": textLength,
    "@/lib/dbUserContext": {
      async withDbUserContext(actor, run) {
        assert.equal(actor, "buyer");
        return run({
          async $queryRaw([query], value, limit) {
            if (query.includes("grainline_commission_request_owner_page")) {
              assert.ok(value <= 101);
              return rows.slice(0, value);
            }
            assert.match(query, /grainline_seller_owner_commission_interest_summaries/);
            assert.equal(limit, 3);
            batches.push(value);
            return value.map(commissionRequestId => ({
              commissionRequestId, interestedCount: 0n, interestId: null,
              sellerProfileId: null, displayName: null, avatarImageUrl: null, ownerImageUrl: null,
            }));
          },
        });
      },
    },
  };
  const page = loadWithStubs("src/app/account/commissions/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "session" }) },
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: "buyer" }) },
    "@/lib/sanitize": sanitize,
    "@/lib/commissionRequestAccess": loadWithStubs("src/lib/commissionRequestAccess.ts", stubs),
    "@/lib/commissionInterestResidualAccess": loadWithStubs("src/lib/commissionInterestResidualAccess.ts", stubs),
    "next/navigation": { redirect: href => { throw new Error("redirect " + href); } },
    "next/link": { __esModule: true, default: ({ href, children }) => createElement("a", { href }, children) },
  }).default;
  return {
    batches,
    render: async number => renderToStaticMarkup(await page({ searchParams: Promise.resolve({ page: number }) })),
  };
}

test("a buyer with 31 requests can reach every request and a stale page redirects", async () => {
  const { render, batches } = history(31);
  assert.match(await render(), /href="\/account\/commissions\?page=2"/);
  const second = await render("2");
  assert.match(second, /Table 31</);
  assert.doesNotMatch(second, />Older</);
  await assert.rejects(render("4"), /redirect \/account\/commissions\?page=2$/);
  assert.deepEqual(batches.map(batch => batch.length), [25, 6]);
});

test("the 101st request only signals truncation, and summaries match the displayed pages", async () => {
  const { render, batches } = history(101);
  for (const page of [1, 2, 3, 4]) {
    const html = await render(String(page));
    assert.equal(html.includes(">Newer<"), page > 1);
    assert.equal(html.includes(">Older<"), page < 4);
    assert.equal(html.includes("100 most recent"), page === 4);
    assert.doesNotMatch(html, /Table 101</);
    assert.match(html, new RegExp("Table " + (page * 25) + "<"));
  }
  assert.deepEqual(batches.flat(), Array.from({ length: 100 }, (_, i) => "request-" + (i + 1)));
});

test("empty and malformed page requests stay in bounds", async () => {
  const empty = history(0);
  await empty.render();
  assert.deepEqual(empty.batches, []);
  await assert.rejects(empty.render("3"), /redirect \/account\/commissions\?page=1$/);
  const full = history(100);
  for (const input of ["0", "1.5", ["2", "3"], "99999"]) assert.match(await full.render(input), /Table 1</);
  const last = await full.render("99");
  assert.match(last, /Table 100</);
  assert.doesNotMatch(last, /100 most recent/);
});
