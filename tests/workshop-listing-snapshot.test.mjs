import assert from "node:assert/strict";
import test from "node:test";
import * as prisma from "@prisma/client";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as workshopQueue from "../src/lib/workshopQueue.ts";
import * as queryParams from "../src/lib/queryParams.ts";
import * as textLength from "../src/lib/textLength.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function fixture(counts, changeAfterRead = false) {
  const reads = [];
  let status = "ACTIVE";
  const deps = {
    "@prisma/client": prisma,
    "@/lib/textLength": textLength,
    "@/lib/workshopQueue": workshopQueue,
    "@/lib/queryParams": queryParams,
    "@/lib/dbUserContext": {
      async withDbUserContext(actor, callback, options) {
        assert.equal(actor, "owner");
        const snapshot = options?.isolationLevel === "RepeatableRead" ? status : null;
        const queries = [];
        reads.push(queries);
        return callback({
          async $queryRaw(sql, ...params) {
            const current = snapshot ?? status;
            if (sql[0].includes("grainline_listing_owner_workshop_summary")) {
              queries.push("counts");
              if (changeAfterRead) status = "HIDDEN";
              return [{
                listingCount: 1n, liveListingCount: 1n, unpublishedCount: 0n,
                statusCounts: { [current]: 1 }, inStockCount: 1n, lowStock: [], underReviewTitle: null,
              }];
            }
            assert.match(sql[0], /grainline_listing_owner_summary_page/);
            queries.push(params);
            return [{
              id: "piece", title: "Sample", priceCents: 100, currency: "usd", status: current,
              listingType: "IN_STOCK", stockQuantity: 3, isPrivate: false, photos: [],
              viewCount: 0, favoriteCount: 0, clickCount: 0, aiReviewFlags: [], reviewedByAdmin: false,
              updatedAt: new Date(), createdAt: new Date(), archivedAt: null,
            }];
          },
        });
      },
    },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureSeller": { ensureSeller: async () => ({ me: { id: "owner" }, seller: { id: "shop" } }) },
    "@/lib/stockNotificationAccess": { sellerStockNotificationCounts: counts },
    "@/components/ScrollFadeRow": { default: ({ children }) => children },
    "@/components/SegmentedControl": { default: ({ options }) =>
      React.createElement("aside", null, options.map(o => o.label).join("|")) },
    "next/link": { default: ({ children }) => children },
  };
  deps["@/lib/listingOwnerAccess"] = loadWithStubs("src/lib/listingOwnerAccess.ts", deps);
  deps["@/lib/workshopData"] = loadWithStubs("src/lib/workshopData.ts", deps);
  const Page = loadWithStubs("src/app/dashboard/listings/(manage)/page.tsx", deps).default;
  const render = async params => renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) }));
  return { render, reads };
}

test("Workshop counts and clamped rows share one owner snapshot during a listing edit", async () => {
  const { render, reads } = fixture(async () => new Map([["piece", 0]]), true);
  const html = await render({ page: "2" });
  assert.match(html, /Active 1/);
  assert.doesNotMatch(html, />Hidden<\/span>/);
  assert.deepEqual(reads, [["counts", [null, null, false, 0, null, null, 30]]]);
  assert.match(await render({ status: "stock" }), /Hidden 1/);
  assert.deepEqual(reads[1][1], [null, "IN_STOCK", false, 0, null, null, 30]);
  await render({ status: "hidden" });
  assert.deepEqual(reads[2][1], ["HIDDEN", null, false, 0, null, null, 30]);
});

test("Workshop distinguishes missing restock totals from zero and propagates denied reads", async () => {
  const count = async n => fixture(async (actor, ids) => {
    assert.equal(actor, "owner");
    assert.deepEqual(ids, ["piece"]);
    return new Map(n === undefined ? [] : [["piece", n]]);
  }).render({});
  assert.match(await count(0), /0<span[^>]*> waiting for restock/);
  assert.match(await count(4), /4<span[^>]*> waiting for restock/);
  assert.match(await count(), /Restock count unavailable/);
  const denied = fixture(async () => { throw new Error("access denied"); });
  await assert.rejects(denied.render({}), /access denied/);
});
