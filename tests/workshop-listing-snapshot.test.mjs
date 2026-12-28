import assert from "node:assert/strict";
import test from "node:test";
import * as prisma from "@prisma/client";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as workshopQueue from "../src/lib/workshopQueue.ts";
import * as editState from "../src/lib/listingEditState.ts";
import * as queryParams from "../src/lib/queryParams.ts";
import * as textLength from "../src/lib/textLength.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function fixture(counts, changeAfterRead = false, listing = {}) {
  const reads = [];
  let status = listing === null ? null : listing.status ?? "ACTIVE";
  const deps = {
    "@prisma/client": prisma,
    "@/lib/textLength": textLength,
    "@/lib/workshopQueue": workshopQueue,
    "@/lib/queryParams": queryParams,
    "@/lib/listingEditState": editState,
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
              if (current === null) return [{
                listingCount: 0n, liveListingCount: 0n, unpublishedCount: 0n,
                statusCounts: {}, inStockCount: 0n, lowStock: [], underReviewTitle: null,
              }];
              return [{
                listingCount: 1n, liveListingCount: current === "ACTIVE" ? 1n : 0n, unpublishedCount: current === "DRAFT" ? 1n : 0n,
                statusCounts: { [current]: 1 }, inStockCount: 1n, lowStock: [], underReviewTitle: null,
              }];
            }
            assert.match(sql[0], /grainline_listing_owner_summary_page/);
            queries.push(params);
            if (current === null || (params[0] && params[0] !== current)) return [];
            return [{
              id: "piece", title: "Sample", priceCents: 100, currency: "usd", status: current,
              listingType: "IN_STOCK", stockQuantity: 3, isPrivate: false, photos: [], ...listing,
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
    "@/components/InventoryQuantityControl": { default: ({ listing, actorScope }) =>
      React.createElement("button", { "data-scope": actorScope }, "Edit stock " + listing.id) },
    "@/components/ScrollFadeRow": { default: ({ children }) => children },
    "@/components/SegmentedControl": { default: ({ options }) =>
      React.createElement("aside", null, options.map(o => o.label).join("|")) },
    "next/link": { default: ({ href, children, prefetch }) => {
      if (children === "Check draft packages" || children === "Check active listings") assert.equal(prefetch, false);
      return React.createElement("a", { href }, children);
    } },
  };
  deps["@/lib/listingActionState"] = loadWithStubs("src/lib/listingActionState.ts", deps);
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

test("package review links use the clamped Workshop page and preserve the all tab", async () => {
  const { render } = fixture(async () => new Map());
  const all = await render({ setup: "packages", page: "999" });
  assert.match(all, /href="\/dashboard\/listings\/piece\/edit\?setup=packages&amp;packagePage=1&amp;from=all#package"/);
  assert.match(all, /Check package/);
  const active = await render({ setup: "packages", status: "active" });
  assert.match(active, /edit\?setup=packages&amp;packagePage=1#package/);
  assert.doesNotMatch(await render({ status: "stock", setup: "packages" }), /#package/);
  assert.doesNotMatch(await render({}), /#package/);
});

for (const [empty, target, label, setup] of [
  ["active", "draft", "Check draft packages", "draft-package"],
  ["draft", "active", "Check active listings", "packages"],
]) {
  test("empty package review links to the available " + target + " tab", async () => {
    const { render, reads } = fixture(async () => new Map(), false, { status: target.toUpperCase() });
    const html = await render({ status: empty, setup: "packages", page: "3" });
    const link = html.match(new RegExp('<a href="([^"]+)">' + label + '</a>'));
    assert.equal(link?.[1], "/dashboard/listings?status=" + target + "&amp;setup=packages");
    assert.match(html, /href="\/dashboard\/listings\?setup=packages">See all listings/);
    assert.doesNotMatch(html, /Nothing here right now|#package/);
    assert.deepEqual(reads, [["counts", [empty.toUpperCase(), null, false, 0, null, null, 30]]]);
    const params = new URL(link[1].replaceAll("&amp;", "&"), "https://example.test").searchParams;
    const next = await render(Object.fromEntries(params));
    assert.ok(next.includes("piece/edit?setup=" + setup + "&amp;packagePage=1#package"));
    assert.match(next, /Blank fields use your shop defaults/);
    assert.doesNotMatch(await render({ status: empty }), /Check draft packages|Check active listings|setup=packages/);
  });
}

test("package review points to defaults when no active listings or drafts exist", async () => {
  const { render } = fixture(async () => new Map(), false, { status: "HIDDEN" });
  const html = await render({ setup: "packages" });
  assert.match(html, /No active listings or drafts to check/);
  assert.match(html, /href="\/dashboard\/seller\?section=shipping">Shop defaults/);
  assert.match(html, /href="\/dashboard\/listings">Finish checking packages/);
  assert.doesNotMatch(html, /#package|on each active listing or draft/);
  assert.doesNotMatch(await render({}), /No active listings or drafts to check/);
  const empty = fixture(async () => new Map(), false, null);
  const none = await empty.render({ setup: "packages" });
  assert.match(none, /No active listings or drafts to check/);
  assert.doesNotMatch(none, /Nothing listed yet|See all listings/);
  assert.match(await empty.render({}), /Nothing listed yet/);
});

const soldOut = { status: "SOLD_OUT", stockQuantity: 0 };
test("a denied count read on a sold-out listing still stops rendering", async () => {
  const denied = new Error("access denied");
  const { render } = fixture(async () => { throw denied; }, false, soldOut);
  await assert.rejects(render({}), error => error === denied);
});

const warning = "Adding stock can put this piece back on sale and notify buyers waiting for it.";
for (const [name, row, count, warn, control] of [
  ["waiting", soldOut, 7, true, true],
  ["unavailable", soldOut, undefined, true, true],
  ["nobody waiting", soldOut, 0, false, true],
  ["legacy empty quantity", { ...soldOut, stockQuantity: null }, 2, true, true],
  ["sold but eligible to add stock", { ...soldOut, status: "SOLD" }, 2, false, true],
  ["private", { ...soldOut, isPrivate: true }, 2, false, true],
  ["active with subscribers", { ...soldOut, status: "ACTIVE" }, 2, false, true],
  ["made to order", { ...soldOut, listingType: "MADE_TO_ORDER" }, 2, false, false],
]) {
  test("Workshop restock notice and existing stock control for " + name, async () => {
    const { render } = fixture(async (actor, ids) => {
      assert.equal(actor, "owner");
      assert.deepEqual(ids, ["piece"]);
      return new Map(count === undefined ? [] : [["piece", count]]);
    }, false, row);
    const html = await render({});
    assert.equal(html.includes("Restock count unavailable"), count === undefined);
    assert.equal(html.includes('data-scope="clerk">Edit stock piece'), control);
    assert.equal(html.includes(warning), warn);
    if (warn) assert.ok(html.indexOf(warning) < html.indexOf("Edit stock piece"));
  });
}
