import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as jsonLd from "../src/lib/json-ld.ts";
import * as choices from "../src/lib/listingVariantSelection.ts";
import * as fulfillment from "../src/lib/listingFulfillmentDays.ts";
import * as shipping from "../src/lib/shippingQuoteState.ts";
import * as variants from "../src/lib/listingVariants.ts";
import * as money from "../src/lib/money.ts";
import * as tagNames from "../src/lib/tags.ts";
import * as tagFilter from "../src/lib/listingPublicCatalogFilter.ts";
import * as suggestions from "../src/lib/searchSuggestionResults.ts";
import * as urls from "../src/lib/publicPaths.ts";
import * as pagination from "../src/lib/queryParams.ts";

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return tree?.props ? [tree, ...nodes(tree.props.children)] : [];
}

async function renderRatings(piece, otherPieces = [], { listing, seller, checkout = false, viewer = null, quote, held = false, options = "" } = {}) {
  const shop = [...piece, ...otherPieces];
  const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const prisma = {
    $queryRaw: quote,
    review: {
      findFirst: () => null,
      aggregate: () => ({
        _avg: { ratingX2: piece.length ? average(piece) * 2 : null },
        _count: { _all: piece.length },
      }),
      groupBy: () => [...new Set(piece)].map((rating) => ({
        ratingX2: rating * 2,
        _count: { _all: piece.filter((value) => value === rating).length },
      })),
      count: () => piece.length,
      findMany: () => [],
    },
    sellerRatingSummary: {
      findMany: () => shop.length
        ? [{ sellerProfileId: "shop", averageRating: average(shop), reviewCount: shop.length }]
        : [],
    },
  };
  const deps = {
    react: { ...React, cache: (fn) => fn },
    "next/link": { default: "a" },
    "next/navigation": { useSearchParams: () => new URLSearchParams({ variant_options: options }) },
    "@clerk/nextjs/server": { auth: () => ({ userId: null }) },
    "@/lib/db": { prisma },
    "@/lib/json-ld": jsonLd,
    "@/lib/listingVariantSelection": choices,
    "@/lib/listingFulfillmentDays": fulfillment,
    "@/lib/money": money,
    "@/lib/publicPaths": urls,
    "@/lib/tags": tagNames,
    "@/lib/listingPublicCatalogFilter": tagFilter,
    "@/lib/searchSuggestionResults": suggestions,
    "@/lib/queryParams": pagination,
    "@/lib/sellerRatingSummary": loadWithStubs("src/lib/sellerRatingSummary.ts", { "@/lib/db": { prisma } }),
    "@/lib/listingVisibility": { canViewListingDetail: () => true, isPublicListingDetail: () => true },
    "@/lib/listingDetailAccess": { listingActorDetailSource: () => ({
      id: "desk", sellerId: "shop", title: "Desk", stockQuantity: 1, status: "ACTIVE",
      listingType: "IN_STOCK", priceCents: 20000, currency: "usd", photos: [], variantGroups: [], tags: [], ...listing,
    }) },
    "@/lib/sellerProfileListingDetailAccess": { sellerListingDetailProfile: () => ({
      id: "shop", displayName: "Fixture shop", userId: "maker", ownerAccountActive: true, ...seller,
    }) },
    "@/lib/blocks": { getBlockedUserIdsFor: () => new Set() },
    "@/lib/marketplaceTransactionGate": {
      marketplaceTransactionsEnabled: () => checkout,
      MARKETPLACE_TRANSACTIONS_DISABLED_MESSAGE: "Checkout off",
    },
    "@/lib/listingPublicCatalogAccess": { listingPublicCatalogPage: async () => ({ listings: [] }) },
    "@/components/ListingPurchasePanel": { default: "panel" },
    "@/components/ReviewsSection": { default: "reviews" },
  };
  if (quote) Object.assign(deps, {
    "@clerk/nextjs/server": { auth: () => ({ userId: viewer && "clerk-id" }) },
    "@/lib/userIdentityAccess": { userClerkGate: async () => ({ id: viewer, role: "USER", banned: false, deletedAt: null }) },
    "@/lib/favoriteAccess": { ownerFavoriteListingIds: async () => new Set() },
    "@/lib/checkoutSessionLock": { getCheckoutLock: async () => held ? { state: "ready" } : null, singleCheckoutLockKey: () => "lock" },
    "@/lib/listingVariants": variants,
    "@/lib/sellerShippingPrivateAccess": loadWithStubs("src/lib/sellerShippingPrivateAccess.ts", {
      "@/lib/db": { prisma }, "./shippingQuoteState.ts": shipping,
    }),
    "@/lib/listingVisibility": {
      canViewListingDetail: () => true,
      isPublicListingDetail: loadWithStubs("src/lib/listingVisibility.ts", {
        "@prisma/client": { ListingStatus: { ACTIVE: "ACTIVE", SOLD_OUT: "SOLD_OUT" } },
      }).isPublicListingDetail,
    },
  });
  const Page = loadWithStubs("src/app/listing/[id]/page.tsx", deps).default;
  const tree = nodes(await Page({
    params: Promise.resolve({ id: urls.routeSegmentWithSlug("desk", "Desk", "listing") }),
    searchParams: Promise.resolve({}),
  }));
  const panel = loadWithStubs("src/components/ListingPurchasePanel.tsx", deps).default;
  const reviews = loadWithStubs("src/components/ReviewsSection.tsx", deps).default;
  const shopRow = tree.find(({ props }) => Array.isArray(props.children) && props.children.some(
    (child) => child?.type === "span" && String(child.props.children).includes("shop review"),
  ));
  const product = tree.filter((node) => node.type === "script" && node.props.type === "application/ld+json")
    .map((node) => JSON.parse(node.props.dangerouslySetInnerHTML.__html)).find((data) => data["@type"] === "Product");
  return {
    panelProps: tree.find(node => node.type === "panel").props,
    product,
    guidance: tree.filter(node => node.type === "p")
      .map(node => React.Children.toArray(node.props.children).join("")).filter(text => text.includes("shipping availability")),
    shop: renderToStaticMarkup(shopRow ?? null),
    purchase: renderToStaticMarkup(React.createElement(panel, tree.find((node) => node.type === "panel").props)),
    reviews: renderToStaticMarkup(await reviews(tree.find((node) => node.type === "reviews").props)),
    aggregate: product.aggregateRating,
    availability: product.offers?.availability,
    details: tree.filter(node => node.type === "dd").map(node => node.props.children),
  };
}

function stars(html) {
  const match = html.match(/aria-label="([\d.]+) out of 5 stars"[\s\S]*?style="width:([\d.]+)%"/);
  return match && { label: match[1], fill: Math.round(Number(match[2]) * 100) / 100 };
}

test("the maker card announces the printed shop average without rounding up to five", async () => {
  const { shop } = await renderRatings([4.5, 5, 5, 5, 5]);
  assert.match(shop, />4\.9 · 5 shop reviews</);
  assert.deepEqual(stars(shop), { label: "4.9", fill: 98 });
});

test("the purchase panel and review summary fill the same fraction for the same piece", async () => {
  const { purchase, reviews } = await renderRatings([4.5, 4.5, 4.5, 4.5, 5]);
  assert.match(purchase, />4\.6<\/span>/);
  assert.match(reviews, />4\.6<\/span>/);
  assert.deepEqual(stars(reviews), { label: "4.6", fill: 92 });
  assert.deepEqual(stars(purchase), stars(reviews));
});

test("shop and piece ratings stay distinct on a listing with other shop reviews", async () => {
  const { shop, purchase, reviews, aggregate } = await renderRatings([4.5, 5, 5, 5, 5], [4, 4, 4.5, 4.5, 4.5]);
  assert.match(shop, />4\.6 · 10 shop reviews</);
  assert.match(purchase, /5 reviews of this piece/);
  assert.deepEqual(aggregate, { "@type": "AggregateRating", ratingValue: "4.9", reviewCount: 5 });
  assert.deepEqual(stars(reviews), { label: "4.9", fill: 98 });
  assert.deepEqual({ purchase: stars(purchase), shop: stars(shop) }, {
    purchase: stars(reviews),
    shop: { label: "4.6", fill: 92 },
  });
});

test("round the average once to tenths even when the raw result is a quarter star", async () => {
  const { shop, purchase, reviews, aggregate } = await renderRatings([4, 4, 4.5, 4.5]);
  assert.equal(aggregate.ratingValue, "4.3");
  for (const html of [shop, purchase, reviews]) {
    assert.deepEqual(stars(html), { label: "4.3", fill: 86 });
  }
});

test("a single review retains the compact one-star presentation", async () => {
  const { purchase, shop } = await renderRatings([4.5]);
  assert.equal(stars(purchase), null);
  assert.match(purchase, />★<\/span>.*>4\.5<span[^>]*> out of 5 stars<\/span>.*1 review of this piece/);
  assert.deepEqual(stars(shop), { label: "4.5", fill: 90 });
});

test("an unrated piece does not inherit the shop's rating", async () => {
  const { shop, purchase, reviews, aggregate } = await renderRatings([], [4.5, 4.5, 4.5]);
  assert.deepEqual(stars(shop), { label: "4.5", fill: 90 });
  assert.doesNotMatch(purchase, /out of 5 stars|reviews? of this piece/);
  assert.equal(stars(reviews), null);
  assert.equal(aggregate, undefined);
});

for (const page of ["home", "browse"]) {
  test(page + " uses the printed tenth for both the maker's stars and their accessible name", async () => {
    const shop = { id: "shop", listingId: "desk", sellerProfileId: "shop", displayName: "Fixture",
      userId: "maker", createdAt: new Date("2025-01-01"), featuredListingIds: [] };
    const listing = { id: "desk", title: "Desk", sellerId: "shop", photos: [], tags: [], status: "ACTIVE",
      listingType: "IN_STOCK", priceCents: 20000, currency: "usd", stockQuantity: 1 };
    // Seven fives and three 4.5s. Direct toFixed(1) disagrees with the printed half-up value.
    const db = { prisma: {
      sellerRatingSummary: { findMany: () => [{ sellerProfileId: "shop", averageRating: 4.85, reviewCount: 10 }] },
      listing: { findMany: async () => [] }, blogPost: { findMany: async () => [] },
    } };
    const deps = {
      "next/cache": { unstable_cache: (fn) => fn }, "next/link": { default: "a" },
      "@clerk/nextjs/server": { auth: () => ({ userId: null }) },
      "@/lib/publicPaths": urls, "@/lib/money": money, "@/lib/queryParams": pagination,
      "@/lib/db": db, "@/lib/sellerRatingSummary": loadWithStubs("src/lib/sellerRatingSummary.ts", { "@/lib/db": db }),
      "@/lib/tags": { normalizeTags: () => [] }, "@/lib/popularTags": { getPopularListingTags: () => [] },
      "@/lib/blocks": { getBlockedIdsFor: () => ({ blockedSellerIds: [], blockedUserIds: new Set() }) },
      "@/lib/sellerProfilePublicAccess": { sellerPublicFeaturedMakers: () => [shop],
        sellerPublicListingCards: () => [shop], sellerPublicMapPoints: () => [] },
      "@/lib/listingAvailabilityFilter": { normalizeListingAvailability: () => ({ listingType: null, shipsWithinDays: null }) },
      "@/lib/listingPublicCatalogAccess": { listingPublicCatalogPage: () => ({ total: 1, listings: [listing], categoryCounts: [] }) },
      "@/lib/homepageStats": { getCachedHomepageStats: () => ({ makers: 1, pieces: 1, fulfilledOrders: 0 }) },
      "@/lib/publicSellerStats": { getCachedPublicSellerStats: async () => ({ soldCount: 1 }) },
      "@/lib/sellerFollowAccess": { sellerPublicFollowStateBatch: () => [] },
      "@/lib/cityCatalog": { citiesWithPieces: async () => [] },
    };
    const Page = loadWithStubs(page === "home" ? "src/app/page.tsx" : "src/app/browse/page.tsx", deps).default;
    let tree = nodes(await Page({ searchParams: Promise.resolve({ view: "list" }) }));
    if (page === "browse") {
      const content = tree.find(n => n.type?.name === "BrowseContent");
      const card = nodes(await content.type(content.props)).find(n => n.type?.name === "ListCard");
      tree = nodes(card.type(card.props));
    }
    const row = tree.find(n => React.Children.toArray(n.props.children).some(child => child?.type?.name === "StarsInline"));
    const html = renderToStaticMarkup(row);
    assert.match(html, />4\.9<\/span>/);
    assert.deepEqual(stars(html), { label: "4.9", fill: 98 });
  });
}

test("listing details and purchase panel keep the maker's upper bound without promising shipping", async () => {
  for (const [listing, label] of [
    [{ shipsWithinDays: 5 }, "Ready within 5 days"],
    [{ listingType: "MADE_TO_ORDER", processingTimeMaxDays: 1 }, "Ready within 1 day"],
    [{ listingType: "MADE_TO_ORDER", processingTimeMinDays: 1, processingTimeMaxDays: 1 }, "Ready in 1 day"],
    [{ listingType: "MADE_TO_ORDER", processingTimeMinDays: 2, processingTimeMaxDays: 6 }, "Ready in 2–6 days"],
  ]) {
    const { purchase, details } = await renderRatings([], [], { listing, seller: { allowLocalPickup: true } });
    assert.ok(purchase.includes(label), purchase);
    assert.ok(details.includes(label));
  }
});

test("listing type stays separate from availability when a required option sells out", async () => {
  const wood = inStock => [{ id: "wood", name: "Wood", options: [
    { id: "oak", label: "Oak", priceAdjustCents: 0, inStock },
    { id: "ash", label: "Ash", priceAdjustCents: 0, inStock: false },
  ] }];
  for (const [listing, available] of [
    [{ variantGroups: wood(false) }, false],
    [{ stockQuantity: 0 }, false],
    [{ status: "SOLD_OUT", stockQuantity: 3 }, false],
    [{ variantGroups: wood(true) }, true],
  ]) {
    const { purchase, details, availability } = await renderRatings([], [], { listing });
    assert.equal(availability, available ? "https://schema.org/InStock" : "https://schema.org/OutOfStock");
    if (available) assert.match(purchase, /In Stock · 1 available/);
    else if (listing.status === "SOLD_OUT") assert.match(purchase, /Out of Stock/);
    else {
      assert.match(purchase, />Unavailable</);
      assert.doesNotMatch(purchase, /Sold out|Out of Stock|Held for you/i);
    }
    assert.ok(!details.includes("In stock"), `${availability} with Details type In stock`);
    assert.ok(details.includes("Ready-made"));
  }
  const made = await renderRatings([], [], { listing: { listingType: "MADE_TO_ORDER" } });
  assert.ok(made.details.includes("Made to order"));
});

test("a paused maker keeps the public product and its own rating without advertising an offer", async () => {
  const view = (acceptingNewOrders, status = "ACTIVE") => renderRatings([4.5], [1], {
    checkout: true,
    listing: { status, priceCents: 7123 },
    seller: { chargesEnabled: true, stripeAccountSupported: true, acceptingNewOrders },
  });
  const open = await view(true);
  const { offers, ...product } = open.product;
  assert.equal(open.panelProps.canBuy, true);
  assert.equal(offers.price, "71.23");
  assert.equal(offers.availability, "https://schema.org/InStock");
  assert.deepEqual(product.aggregateRating, { "@type": "AggregateRating", ratingValue: "4.5", reviewCount: 1 });

  const paused = await view(false);
  assert.equal(paused.panelProps.canBuy, false);
  assert.match(paused.purchase, /In Stock · 1 available/);
  assert.deepEqual(paused.product, product);

  const soldOut = await view(true, "SOLD_OUT");
  assert.equal(soldOut.panelProps.canBuy, false);
  assert.equal(soldOut.availability, "https://schema.org/OutOfStock");
});

test("paused makers and unavailable pieces have no public processing estimate", async () => {
  for (const [listing, acceptingNewOrders] of [
    [{ shipsWithinDays: 7 }, false],
    [{ listingType: "MADE_TO_ORDER", processingTimeMaxDays: 7 }, false],
    [{ status: "SOLD_OUT", stockQuantity: 4, shipsWithinDays: 7 }, true],
    [{ status: "SOLD_OUT", listingType: "MADE_TO_ORDER", processingTimeMaxDays: 7 }, true],
    [{ status: "SOLD", isPrivate: true, listingType: "MADE_TO_ORDER", processingTimeMaxDays: 7 }, true],
    [{ stockQuantity: 0, shipsWithinDays: 7 }, true],
    [{ listingType: "MADE_TO_ORDER", processingTimeMaxDays: 7,
      variantGroups: [{ id: "wood", options: [{ id: "oak", inStock: false }] }] }, true],
  ]) {
    const { purchase, details } = await renderRatings([], [], { listing, seller: { acceptingNewOrders } });
    assert.doesNotMatch(purchase + details.join(" "), /Ready (within|in)|Ships (within|in)/);
  }
});

test("listing tags keep the maker's words and only link to supported tag pages", async () => {
  const tags = ["dj-⓿", "dj-青", "dj-١", "dj_table", "dj-ᛮ"];
  const { details } = await renderRatings([], [], { listing: { tags } });
  const labels = nodes(details).filter(({ props }) => typeof props.children === "string" && props.children.startsWith("dj "));
  assert.deepEqual(labels.map(({ type, props }) => [type, props.children, props.href]), [
    ["span", "dj ⓿", undefined],
    ["a", "dj 青", urls.publicTagPath("dj-青")],
    ["a", "dj ١", urls.publicTagPath("dj-١")],
    ["a", "dj table", urls.publicTagPath("dj_table")],
    ["a", "dj ᛮ", urls.publicTagPath("dj-ᛮ")],
  ]);
});

test("a public listing explains where to check shipping without promising a rate", async () => {
  const guide = async ({ listing, seller, checkout = true } = {}) => (await renderRatings([], [], {
    listing, checkout, seller: { chargesEnabled: true, stripeAccountSupported: true, ...seller },
  })).guidance;
  const copy = ["Check shipping availability and cost at checkout. U.S. addresses only."];
  const wood = { id: "wood", name: "Wood", options: [
    { id: "oak", label: "Oak", inStock: true, priceAdjustCents: 500 },
    { id: "ash", label: "Ash", inStock: false, priceAdjustCents: 0 },
  ] };
  const unavailable = { ...wood, id: "finish", name: "Finish", options: [
    { id: "oil", label: "Oil", inStock: false, priceAdjustCents: 0 },
  ] };
  const pickup = [copy[0] + " Local pickup is free when available."];
  assert.deepEqual(await guide(), copy);
  assert.deepEqual(await guide({ seller: { allowLocalPickup: false } }), copy);
  assert.deepEqual(await guide({ seller: { allowLocalPickup: true } }), pickup);
  assert.deepEqual(await guide({ listing: { variantGroups: [wood] }, seller: { allowLocalPickup: true } }), pickup);
  assert.deepEqual(await guide({ listing: { listingType: "MADE_TO_ORDER" },
    seller: { allowLocalPickup: true, shippingPolicy: "Ask before ordering." } }), pickup);
  for (const changes of [
    { checkout: false }, { seller: { acceptingNewOrders: false } }, { seller: { chargesEnabled: false } },
    { listing: { status: "SOLD_OUT" } }, { listing: { stockQuantity: 0 } }, { listing: { currency: "cad" } },
    { listing: { variantGroups: [wood, unavailable] } },
    { listing: { variantGroups: [wood, unavailable] }, seller: { allowLocalPickup: true } },
  ]) assert.deepEqual(await guide(changes), []);
});

test("listing shows only a signed-in buyer's primary one-piece shipping price", async () => {
  const primary = { useCalculatedShipping: false, shippingFlatRateCents: 1275, freeShippingOverCents: null };
  async function show(rows, { listing, seller, viewer = "buyer", checkout = true, calls = 1, held = false } = {}) {
    const seen = [];
    const quote = async (parts, ...args) => {
      seen.push([parts.join("?").trim().replace(/\s+/g, " "), args]);
      if (rows instanceof Error) throw rows;
      return rows;
    };
    const { purchase, panelProps, guidance, product } = await renderRatings([], [], {
      listing, seller: { chargesEnabled: true, stripeAccountSupported: true, acceptingNewOrders: true, ...seller },
      viewer, checkout, quote, held,
    });
    assert.deepEqual(seen, calls ? [[
      'SELECT "useCalculatedShipping", "shippingFlatRateCents", "freeShippingOverCents" FROM public.grainline_seller_shipping_quote_state( ?::text, ?::text, NULL::text, ?::text )',
      ["buyer", "shop", "desk"],
    ]] : []);
    assert.doesNotMatch(JSON.stringify({ panelProps, product }) + purchase + guidance.join(""), /shipFrom|private-canary|shippingFlatRateCents|freeShippingOverCents|useCalculatedShipping/);
    assert.doesNotMatch(JSON.stringify({ panelProps, product }) + purchase, /shipping for this item alone/);
    return guidance.join("");
  }
  for (const [threshold, label] of [[null, "$12.75"], [20001, "$12.75"], [20000, "Free"], [19999, "Free"]]) {
    const html = await show([{ ...primary, freeShippingOverCents: threshold, shipFromLine1: "private-canary" }]);
    assert.ok(html.includes(label + " shipping for this item alone."));
  }
  assert.match(await show([{ ...primary, shippingFlatRateCents: 0 }]), /Free shipping for this item alone/);
  assert.match(await show([primary], { seller: { allowLocalPickup: true } }), /\$12\.75 shipping for this item alone.*Local pickup is free when available/);
  assert.match(await show([primary], { listing: { listingType: "MADE_TO_ORDER", stockQuantity: null } }), /\$12\.75 shipping/);
  for (const rows of [[], [primary, primary], new Error("unavailable"),
    [{ ...primary, useCalculatedShipping: true, shippingFlatRateCents: 0 }],
    [{ ...primary, useCalculatedShipping: true, freeShippingOverCents: 10 }],
    [{ ...primary, useCalculatedShipping: true }], [{ ...primary, shippingFlatRateCents: 0.5 }],
    [{ ...primary, shippingFlatRateCents: 500001 }], [{ ...primary, freeShippingOverCents: -1 }],
    [{ ...primary, useCalculatedShipping: null }], [{ ...primary, freeShippingOverCents: "1" }],
    [{ ...primary, freeShippingOverCents: undefined }], [{ ...primary, shippingFlatRateCents: -1 }],
    [{ ...primary, shippingFlatRateCents: null, freeShippingOverCents: 1 }],
  ]) assert.equal(await show(rows), "Check shipping availability and cost at checkout. U.S. addresses only.");
  assert.equal(await show([{ ...primary, shippingFlatRateCents: null }], { seller: { allowLocalPickup: true } }),
    "Check shipping availability and cost at checkout. U.S. addresses only. Local pickup is free when available.");
  for (const changes of [{ viewer: null }, { viewer: "maker" }, { checkout: false },
    { seller: { acceptingNewOrders: false } }, { listing: { stockQuantity: 0 } },
    { listing: { stockQuantity: 0 }, held: true }, { seller: { id: "different" } },
    { listing: { isPrivate: true, reservedForUserId: "buyer" } }, { listing: { status: "SOLD_OUT" } },
    { seller: { chargesEnabled: false } }, { seller: { stripeAccountSupported: false } },
    { seller: { vacationMode: true } }, { seller: { ownerAccountActive: false } },
    { listing: { currency: "cad" } }, { listing: { priceCents: 0 } },
    { listing: { variantGroups: [{ id: "v", name: "Size", options: [{ id: "s", label: "Small", priceAdjustCents: 0, inStock: true }] }] } },
  ]) assert.doesNotMatch(await show([primary], { ...changes, calls: 0 }), /shipping for this item alone/);
});

test("before Buy now, the preparation window stays separate from transit and pickup", async () => {
  const seller = { chargesEnabled: true, stripeAccountSupported: true, acceptingNewOrders: true };
  const made = { listingType: "MADE_TO_ORDER", processingTimeMinDays: 4, processingTimeMaxDays: 7 };
  for (const [listing, label, pickup] of [
    [{ shipsWithinDays: 1 }, "Ready within 1 day", false],
    [made, "Made to order · Ready in 4–7 days", true],
    [{ ...made, processingTimeMinDays: null }, "Made to order · Ready within 7 days", false],
  ]) {
    const { purchase, guidance } = await renderRatings([], [], {
      listing, seller: { ...seller, allowLocalPickup: pickup }, checkout: true,
    });
    assert.ok(purchase.includes(label));
    assert.equal(purchase.split("Preparation time only.").length, 2);
    assert.match(purchase, /transit estimate at checkout.*Buy now/);
    assert.equal(purchase.includes("For pickup"), pickup);
    assert.equal(guidance.join("").includes("Local pickup is free when available"), pickup);
    assert.doesNotMatch(purchase, /business days|arrives|guaranteed|shipping availability/i);
  }
  for (const [listing, changes] of [
    [{}, {}], [{ ...made, processingTimeMaxDays: null }, {}], [{ ...made, processingTimeMinDays: 9 }, {}],
    [{ shipsWithinDays: 366 }, {}], [{ shipsWithinDays: 1, stockQuantity: 0 }, {}],
    [made, { seller: { ...seller, acceptingNewOrders: false } }],
  ]) {
    const { purchase } = await renderRatings([], [], { checkout: true, seller, listing, ...changes });
    assert.doesNotMatch(purchase, /Ready (within|in)|transit estimate|ready notice/);
  }
  const disabled = await renderRatings([], [], { seller, listing: made, checkout: false });
  assert.doesNotMatch(disabled.purchase, /transit estimate/);
});

test("long option group names wrap in both the heading and the missing-choice reminder", () => {
  const Select = loadWithStubs("src/components/VariantSelector.tsx", { "@/lib/money": money }).default;
  const name = "W".repeat(50);
  const html = renderToStaticMarkup(React.createElement(Select, {
    groups: [{ id: "wood", name, options: [{ id: "oak", label: "Oak", inStock: true, priceAdjustCents: 0 }] }],
    selected: {}, onSelectionChange() {}, blockedAttemptCount: 1,
  }));
  assert.match(html, /^<div class="[^"]*\[overflow-wrap:anywhere\]/);
  assert.ok(html.includes(name));
  assert.ok(html.includes(`Choose a ${name.toLowerCase()} to continue`));
});

test("a reserved buyer sees preparation and pickup guidance without a public shipping quote", async () => {
  const listing = { isPrivate: true, reservedForUserId: "buyer", listingType: "MADE_TO_ORDER",
    processingTimeMinDays: 4, processingTimeMaxDays: 7 };
  const seller = { chargesEnabled: true, stripeAccountSupported: true, allowLocalPickup: true };
  let reads = 0;
  const show = (changes = {}) => renderRatings([], [], {
    listing, seller, checkout: true, viewer: "buyer", quote: async () => { reads++; return []; }, ...changes,
  });
  const { purchase, guidance } = await show();
  assert.match(purchase, /Ready in 4–7 days.*Preparation time only.*transit estimate.*For pickup, wait for the maker’s ready notice.*Buy now/);
  assert.deepEqual(guidance, []);
  assert.doesNotMatch(purchase, /arrives|guaranteed|business days/i);
  const shipped = await show({ seller: { ...seller, allowLocalPickup: false } });
  assert.match(shipped.purchase, /Preparation time only/);
  assert.doesNotMatch(shipped.purchase, /For pickup/);
  for (const changes of [
    { checkout: false }, { viewer: "maker" }, { viewer: "other" },
    { listing: { ...listing, currency: "cad" } }, { listing: { ...listing, processingTimeMaxDays: null } },
  ]) {
    assert.doesNotMatch((await show(changes)).purchase, /Preparation time only|transit estimate|ready notice/);
  }
  assert.equal(reads, 0);
});

test("only complete, still available selections show timing in the purchase panel", async () => {
  const group = (id, inStock = true) => ({ id, name: id, options: [
    { id: id + "1", label: "First", inStock, priceAdjustCents: 50 },
    { id: id + "2", label: "Other", inStock: true, priceAdjustCents: 0 },
  ] });
  for (const [options, available, visible] of [
    ["", true, false], ["size1", true, false], ["size1,wood1", true, true],
    ["size1,wood1", false, false], ["size1,wood2", false, true],
  ]) {
    const { purchase, details } = await renderRatings([], [], {
      listing: { shipsWithinDays: 3, variantGroups: [group("size"), group("wood", available)] },
      seller: { chargesEnabled: true, stripeAccountSupported: true }, checkout: true, options,
    });
    assert.equal(purchase.includes("Ready within 3 days"), visible);
    assert.equal(purchase.includes("transit estimate"), visible);
    assert.ok(!details.includes("Ready within 3 days"));
  }
});

test("a primary shipping price cannot supply a destination or transit days", async () => {
  for (const useCalculatedShipping of [true, false]) {
    const { purchase, guidance } = await renderRatings([], [], {
      viewer: "buyer", checkout: true, listing: { shipsWithinDays: 2 },
      seller: { chargesEnabled: true, stripeAccountSupported: true, acceptingNewOrders: true },
      quote: async () => [{
        useCalculatedShipping, shippingFlatRateCents: 675, freeShippingOverCents: null,
        estDays: 11, city: "private-destination",
      }],
    });
    assert.match(purchase, /Ready within 2 days.*transit estimate/);
    assert.equal(guidance.join("").includes("$6.75 shipping"), !useCalculatedShipping);
    assert.doesNotMatch(purchase + guidance.join(""), /11 days|13 days|private-destination|arrives/i);
  }
});
