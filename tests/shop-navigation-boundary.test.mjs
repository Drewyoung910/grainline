import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";

import * as sorts from "../src/lib/browseSortOptions.ts";
import * as catalogFilter from "../src/lib/listingPublicCatalogFilter.ts";
import * as categories from "../src/lib/categories.ts";
import * as queryParams from "../src/lib/queryParams.ts";
import * as tags from "../src/lib/tags.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

async function renderShop(query, {
  owner = false,
  visible = true,
  vacationMode = false,
  routeId = "oak",
  total = 0,
  categoryCounts = [],
  listings = [],
  ownerActions = [],
  cards = [],
} = {}) {
  const offsets = [];
  const publicReads = [];
  const sortLinks = {};
  const { default: SortSelect } = loadWithStubs("src/app/seller/[id]/shop/SortSelect.tsx", {
    "@/lib/browseSortOptions": sorts,
    "@/components/PillSelect": { default: ({ options, hrefFor }) => {
      for (const { value } of options) sortLinks[value] = hrefFor(value);
      return null;
    } },
  });
  const { default: Page } = loadWithStubs("src/app/seller/[id]/shop/page.tsx", {
    react: { cache: fn => fn },
    "next/navigation": {
      notFound: () => { throw new Error("not found"); },
      redirect: href => { throw new Error(`temporary ${href}`); },
      permanentRedirect: href => { throw new Error(`permanent ${href}`); },
    },
    "next/link": { default: ({ scroll: _scroll, ...props }) => createElement("a", props) },
    "@clerk/nextjs/server": { auth: async () => ({ userId: owner ? "clerk-owner" : null }) },
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: "owner" }) },
    "@/lib/queryParams": queryParams,
    "@/lib/browseSortOptions": sorts,
    "@/lib/categories": categories,
    "@/lib/tags": tags,
    "@/lib/listingPublicCatalogFilter": catalogFilter,
    "@/lib/publicPaths": {
      extractRouteId: () => "oak",
      routeSegmentWithSlug: () => "oak",
      publicListingPath: id => `/listing/${id}`,
      publicSellerPath: id => `/seller/${id}`,
      publicSellerShopPath: id => `/seller/${id}/shop`,
    },
    "@/lib/sellerProfilePublicAccess": {
      sellerPublicProfile: async viewer => !viewer && !visible ? null : ({
        id: "oak",
        displayName: "Oak",
        viewerIsOwner: !!viewer,
        acceptingNewOrders: true,
        vacationMode,
        guildLevel: "NONE",
        isFoundingMaker: false,
      }),
    },
    "@/lib/listingOwnerCatalogAccess": {
      listingOwnerCatalogPage: async (_actor, _seller, _filter, offset, limit) => {
        if (limit) offsets.push(offset);
        return { total, categoryCounts, listings };
      },
    },
    "@/lib/listingPublicCatalogAccess": {
      listingPublicCatalogCount: async (_, filter) => { publicReads.push(filter); return total; },
      listingPublicCatalogPage: async (_, filter) => { publicReads.push(filter); return { categoryCounts }; },
    },
    "@/lib/listingVisibility": loadWithStubs("src/lib/listingVisibility.ts", {
      "@prisma/client": { ListingStatus: { ACTIVE: "ACTIVE" } },
    }),
    "@/lib/db": { prisma: { listing: { findMany: async ({ skip, select }) => {
      offsets.push(skip);
      return listings.map(row => select.variantGroups ? row : { ...row, variantGroups: undefined });
    } } } },
    "@/lib/favoriteAccess": { ownerFavoriteListingIds: async () => new Set() },
    "@/lib/sellerFollowAccess": { sellerPublicFollowState: async () => null },
    "@/components/ClickTracker": { default: ({ children }) => children },
    "@/components/ListingCard": { default: props => { cards.push(props); return null; } },
    "@/components/GuildBadge": { default: () => null },
    "@/components/FoundingMakerBadge": { default: () => null },
    "@/components/PublicShareButton": { default: ({ url }) => createElement("span", { "data-share": url }) },
    "@/components/FollowButton": { default: () => null },
    "@/components/LocalDate": { default: () => null },
    "@/components/ScrollFadeRow": { default: ({ children }) => children },
    "@/components/icons": { ChevronRight: () => null },
    "@/lib/avatarInitials": { avatarInitials: () => "O" },
    "./ShopListingActions": { default: props => { ownerActions.push(props); return null; } },
    "./SortSelect": { default: SortSelect },
  });

  const tree = await Page({ params: { id: routeId }, searchParams: query });
  return { html: renderToStaticMarkup(tree), offsets, sortLinks, publicReads };
}

test("owner Shop cards use Workshop previews only for unpublished listings", async () => {
  const preview = ["DRAFT", "HIDDEN", "PENDING_REVIEW", "REJECTED"];
  const rows = [...preview, "ACTIVE", "SOLD", "SOLD_OUT"].map(status => ({
    id: status.toLowerCase(), title: "Oak desk", status, photos: [],
  }));
  const cards = [];
  const owner = await renderShop({}, { owner: true, listings: rows, total: rows.length, cards });
  assert.deepEqual(owner.publicReads, []);
  assert.deepEqual(cards.map(card => card.href), [
    ...preview.map(status => "/listing/" + status.toLowerCase() + "?preview=1"),
    undefined, undefined, undefined,
  ]);
  const visitor = [];
  await renderShop({ status: "PENDING_REVIEW" }, {
    listings: rows.filter(row => row.status === "ACTIVE"), total: 1, cards: visitor,
  });
  assert.deepEqual(visitor.map(card => [card.href, card.hideFavorite]), [[undefined, false]]);
});

const listings = [
  { id: "a", title: "Maple desk", status: "DRAFT", photos: [] },
  { id: "b", title: "Oak & ash lamp", status: "ACTIVE", photos: [] },
  { id: "c", title: "Cherry box", status: "PENDING_REVIEW", photos: [] },
];
function nodes(tree) {
  return Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
}

test("shop owner can verify each listing before cancelling Delete or Back to draft", async t => {
  const ownerActions = [], prompts = [];
  await renderShop({}, { listings, total: listings.length, ownerActions });
  assert.deepEqual(ownerActions, []);
  await renderShop({}, { owner: true, listings, total: listings.length, ownerActions });
  const original = globalThis.window;
  t.after(() => { if (original) globalThis.window = original; else delete globalThis.window; });
  globalThis.window = { confirm: message => { prompts.push(message); return false; } };
  const Actions = loadWithStubs("src/app/seller/[id]/shop/ShopListingActions.tsx", {
    "@/components/Toast": { useToast: () => ({ toast: () => assert.fail("unexpected notice") }) },
    react: { useTransition: () => [false, () => assert.fail("cancelled action started")], useState: () => [null] },
  }).default;
  assert.equal(ownerActions.length, listings.length);
  for (const props of ownerActions) {
    const tree = Actions(props);
    const listing = listings.find(l => l.id === props.listingId);
    const withdraw = listing.status === "PENDING_REVIEW";
    nodes(tree).find(n => n.type === "button" && n.props.children === (withdraw ? "Back to draft" : "Delete")).props.onClick();
    assert.ok(prompts.at(-1).includes(listing.title));
    assert.match(prompts.at(-1), withdraw ? /back to drafts/ : /permanent.*back-in-stock.*archived/);
    assert.equal(tree.props.role, "group");
    assert.ok(tree.props["aria-label"].includes(listing.title));
  }
});

test("Workshop groups each row's actions by listing and identifies it in the confirmation", async () => {
  const Page = loadWithStubs("src/app/dashboard/listings/(manage)/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "owner" }) },
    "@/lib/ensureSeller": { ensureSeller: async () => ({ me: { id: "owner" }, seller: { id: "maker" } }) },
    "@/lib/workshopData": {
      readWorkshopListingsPage: async () => ({ summary: {}, rows: listings, page: 1, totalPages: 1 }),
    },
    "@/lib/workshopQueue": {
      parseWorkshopListingFilter: () => "all", WORKSHOP_LISTING_FILTERS: [],
      workshopListingFilterCounts: () => ({ all: listings.length }),
    },
    "@/lib/queryParams": queryParams, "@/lib/stockNotificationAccess": { sellerStockNotificationCounts: async () => new Map() },
    "@prisma/client": { ListingStatus: { SOLD: "SOLD", HIDDEN: "HIDDEN" } },
    "@/components/InlineActionButton": { default: "inline" },
  }).default;
  const rows = nodes(await Page({})).filter(n => n.type === "li");
  assert.equal(rows.length, listings.length);
  rows.forEach((row, index) => {
    const { title, status } = listings[index];
    const action = nodes(row).find(n => n.type === "inline" && n.props.confirm);
    assert.ok(action.props.confirm.includes(title));
    assert.match(action.props.confirm, status === "PENDING_REVIEW" ? /back to drafts/ : /permanent.*back-in-stock.*archived/);
    const group = nodes(row).find(n => n.props.role === "group" && n.props["aria-label"]?.includes(title));
    assert.ok(nodes(group).includes(action));
  });
});

test("shop pagination cannot emit a page beyond its accepted limit or preserve an invalid category", async () => {
  const { html, offsets } = await renderShop({
    page: "501",
    category: "not-a-category",
    tag: "White Oak",
  }, { total: 10_050 });
  assert.deepEqual(offsets, [9_980]);
  assert.match(html, /Page 500 of 500/);
  assert.match(html, /Showing the first 10,000 pieces/);
  assert.match(html, /href="\/seller\/oak\/shop\?tag=white-oak&amp;page=499"/);
  assert.doesNotMatch(html, /page=501|category=not-a-category/);
});

test("sort and filter links use normalized values and retain status only for the owner", async () => {
  for (const owner of [false, true]) {
    const { html, sortLinks } = await renderShop({
      page: "2",
      category: "decor",
      sort: "price_desc",
      tag: "White Oak",
      status: "DRAFT",
    }, { owner });
    const path = "/seller/oak/shop?category=DECOR&tag=white-oak";
    const status = owner ? "&status=DRAFT" : "";
    assert.deepEqual(sortLinks, {
      newest: path + status,
      price_asc: path + "&sort=price_asc" + status,
      price_desc: path + "&sort=price_desc" + status,
      popular: path + "&sort=popular" + status,
    });
    assert.match(html, /aria-current="true"[^>]*>Decor<\/a>/);
    assert.match(html, /href="\/seller\/oak\/shop\?tag=white-oak&amp;sort=price_desc[^\"]*"[^>]*>All<\/a>/);
    if (!owner) assert.doesNotMatch(html, /status=DRAFT|Listing status/);
  }
});

test("a canonical-slug redirect with status remains viewer-specific and temporary", async () => {
  const query = { category: "decor", tag: "Oak", sort: "newest", page: "4" };
  const path = "/seller/oak/shop?category=DECOR&tag=oak&page=4";
  await assert.rejects(renderShop(query, { routeId: "oak--old-name" }), {
    message: `permanent ${path}`,
  });
  for (const owner of [false, true]) {
    await assert.rejects(renderShop({ ...query, status: "DRAFT" }, {
      owner,
      routeId: "oak--old-name",
    }), {
      message: `temporary ${path}${owner ? "&status=DRAFT" : ""}`,
    });
  }
});

test("empty shop filters clear together while preserving the selected sort", async () => {
  for (const owner of [false, true]) {
    for (const filters of [{ tag: "oak" }, { category: "DECOR", tag: "oak", status: "DRAFT" }]) {
      const { html } = await renderShop({ ...filters, sort: "popular", page: "3" }, { owner });
      assert.match(html, /No pieces match these filters/);
      assert.match(html, /href="\/seller\/oak\/shop\?sort=popular"[^>]*>View all listings/);
      assert.doesNotMatch(html, /Create a listing|No pieces listed yet/);
    }
  }
});

test("the first-listing prompt is reserved for a genuinely empty owner shop", async () => {
  assert.match((await renderShop({}, { owner: true })).html, /Create a listing/);
  assert.match((await renderShop({})).html, /No pieces listed yet/);
  for (const owner of [false, true]) {
    const { html } = await renderShop({}, { total: 1, owner });
    assert.match(html, /results changed/);
    assert.doesNotMatch(html, /Create a listing|No pieces listed yet/);
  }
});

test("a public-only tag restriction keeps the clear link and the owner's separate catalog", async () => {
  const query = { category: "decor", tag: "dj-⓿", sort: "price_asc", page: "3" };
  const visitor = await renderShop(query);
  assert.deepEqual(visitor.publicReads, []);
  assert.deepEqual(visitor.offsets, []);
  assert.doesNotMatch(visitor.html, /No pieces|0 pieces|results changed|Create a listing/);
  assert.match(visitor.html, /role="alert"[^>]*>This tag isn’t supported.*Clear tag/);
  assert.match(visitor.html, /href="\/seller\/oak\/shop\?sort=price_asc"[^>]*>View all listings/);
  assert.match(visitor.html, /href="\/seller\/oak\/shop\?category=DECOR&amp;sort=price_asc"[^>]*>Clear tag/);

  const owner = await renderShop(query, { owner: true });
  assert.deepEqual(owner.offsets, [0]);
  assert.deepEqual(owner.publicReads, []);
  assert.doesNotMatch(owner.html, /This tag isn’t supported/);
  assert.match(owner.html, /No pieces match these filters/);

  for (const tag of ["dj-table", "dj-青"]) {
    const valid = await renderShop({ ...query, tag });
    assert.deepEqual(valid.offsets, [0]);
    assert.match(valid.html, /No pieces match these filters/);
    assert.deepEqual(valid.publicReads.map(r => r.tag), [tag, tag]);
  }
});

test("canonical shop shares the whole public shop without filters or owner inventory state", async () => {
  const query = { tag: "oak", sort: "price_desc", page: "2" };
  const expected = /data-share="https:\/\/thegrainline\.com\/seller\/oak\/shop"/;
  assert.match((await renderShop(query)).html, expected);
  assert.match((await renderShop(query, { owner: true })).html, expected);
  assert.doesNotMatch((await renderShop(query, { owner: true, visible: false })).html, /data-share/);
  assert.doesNotMatch((await renderShop({ status: "DRAFT" }, { owner: true })).html, /data-share/);
  assert.doesNotMatch((await renderShop(query, { vacationMode: true })).html, /data-share/);
});

test("only public Shop cards project blocked variants as unavailable", async () => {
  const base = { status: "ACTIVE", listingType: "IN_STOCK", title: "Bench", photos: [], stockQuantity: 2 };
  const rows = [
    { ...base, id: "blocked", variantGroups: [{ id: "finish" }] },
    { ...base, id: "back", variantGroups: [] },
    { ...base, id: "zero", stockQuantity: 0, variantGroups: [] },
    { ...base, id: "unknown", stockQuantity: null, variantGroups: [] },
    { ...base, id: "custom", listingType: "MADE_TO_ORDER", stockQuantity: null, variantGroups: [{ id: "finish" }] },
  ];
  for (const owner of [true, false]) {
    const cards = [];
    await renderShop({}, { owner, listings: rows, total: rows.length, cards });
    assert.deepEqual(cards.map(c => c.listing.stockQuantity), owner ? [2, 2, 0, null, null] : [0, 2, 0, 0, null]);
    assert.ok(cards.every(c => !("variantGroups" in c.listing)));
  }
});

test("shop actions send successes and persistent warnings through the accessible provider", async () => {
  let pending;
  const feedback = [];
  const Actions = loadWithStubs("src/app/seller/[id]/shop/ShopListingActions.tsx", {
    react: { useTransition: () => [false, run => { pending = run(); }], useState: () => [null, () => {}] },
    "@/components/Toast": { useToast: () => ({ toast: (...args) => feedback.push(args) }) },
    "./actions": {
      hideListingAction: async () => ({ ok: true }),
      markSoldAction: async () => ({ ok: false, error: "Refresh first." }),
      publishListingAction: async id => {
        if (id === "stale") throw new Error("internal request details");
        return { status: "ACTIVE", warning: "Published. Check the photos." };
      },
    },
  }).default;
  async function click(status, button, listingId = "piece") {
    const tree = Actions({ listingTitle: "Maple box", listingId, status });
    nodes(tree).find(n => n.type === "button" && n.props.children === button).props.onClick();
    await pending;
  }
  await click("ACTIVE", "Hide");
  await click("ACTIVE", "Mark sold");
  await click("DRAFT", "Publish");
  await click("REJECTED", "Resubmit for Review", "stale");
  assert.deepEqual(feedback.map(([, type]) => type), ["success", "error", "error", "error"]);
  assert.match(feedback[0][0], /Hidden/);
  assert.match(feedback[1][0], /Refresh first/);
  assert.match(feedback[2][0], /Published. Check the photos/);
  assert.match(feedback[3][0], /couldn't confirm/);
  assert.doesNotMatch(feedback[3][0], /internal request details/);
});
