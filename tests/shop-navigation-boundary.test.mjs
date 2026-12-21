import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";

import * as sorts from "../src/lib/browseSortOptions.ts";
import * as categories from "../src/lib/categories.ts";
import * as queryParams from "../src/lib/queryParams.ts";
import * as tags from "../src/lib/tags.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

async function renderShop(query, {
  owner = false,
  routeId = "oak",
  total = 0,
  categoryCounts = [],
  listings = [],
} = {}) {
  const offsets = [];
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
    "@/lib/publicPaths": {
      extractRouteId: () => "oak",
      routeSegmentWithSlug: () => "oak",
      publicListingPath: id => `/listing/${id}`,
      publicSellerPath: id => `/seller/${id}`,
      publicSellerShopPath: id => `/seller/${id}/shop`,
    },
    "@/lib/sellerProfilePublicAccess": {
      sellerPublicProfile: async () => ({
        id: "oak",
        displayName: "Oak",
        viewerIsOwner: owner,
        vacationMode: false,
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
      listingPublicCatalogCount: async () => total,
      listingPublicCatalogPage: async () => ({ categoryCounts }),
    },
    "@/lib/listingVisibility": { publicListingWhere: value => value },
    "@/lib/db": { prisma: { listing: { findMany: async ({ skip }) => {
      offsets.push(skip);
      return listings;
    } } } },
    "@/lib/favoriteAccess": { ownerFavoriteListingIds: async () => new Set() },
    "@/lib/sellerFollowAccess": { sellerPublicFollowState: async () => null },
    "@/components/ClickTracker": { default: ({ children }) => children },
    "@/components/ListingCard": { default: () => null },
    "@/components/GuildBadge": { default: () => null },
    "@/components/FoundingMakerBadge": { default: () => null },
    "@/components/FollowButton": { default: () => null },
    "@/components/LocalDate": { default: () => null },
    "@/components/ScrollFadeRow": { default: ({ children }) => children },
    "@/components/icons": { ChevronRight: () => null },
    "@/lib/avatarInitials": { avatarInitials: () => "O" },
    "./ShopListingActions": { default: () => null },
    "./SortSelect": { default: SortSelect },
  });

  const tree = await Page({ params: { id: routeId }, searchParams: query });
  return { html: renderToStaticMarkup(tree), offsets, sortLinks };
}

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
