import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { publicShopLayoutFixture } from "./helpers/public-shop-layout-fixture.mjs";

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  return node?.props ? [node, ...nodes(node.props.children)] : [];
}

async function display(surface, picks, soldOut, probe) {
  const visibility = loadWithStubs("src/lib/listingVisibility.ts", {
    "@prisma/client": { ListingStatus: { ACTIVE: "ACTIVE" } },
  });
  const maker = {
    id: "artificial-shop", displayName: "Workshop", createdAt: new Date("2025-01-01Z"),
    viewerIsOwner: false, galleryImageUrls: [], galleryAltTexts: [], faqs: [],
    featuredListingIds: Object.freeze(picks),
  };
  const rows = ["spare", "other", "next", "restock", "private", "archived"].map(id => ({
    id, title: id, photos: [{ url: id }], sellerId: maker.id, priceCents: 2000,
    status: id === "restock" && soldOut ? "SOLD_OUT" : "ACTIVE",
    archivedAt: id === "archived" ? new Date(0) : null, isPrivate: id === "private",
    sellerPubliclyOrderable: true,
  }));
  const deps = {
    "@/lib/listingVisibility": visibility,
    "@/lib/sellerProfilePublicAccess": {
      sellerPublicProfile: async () => maker,
      sellerPublicViewTarget: async () => ({ ownerUserId: "owner" }),
      sellerPublicFeaturedMakers: async () => [maker],
      sellerPublicListingCards: async () => probe ? [{ listingId: "restock", sellerProfileId: maker.id }] : [],
      sellerPublicMapPoints: async () => [],
    },
    "@/lib/db": { prisma: {
      blogPost: { findMany: async () => [] }, sellerBroadcast: { findFirst: async () => null },
      listing: { findMany: async ({ where: { AND: [publicFields, filter] }, take, select }) => {
        if (probe && select.stockQuantity) {
          const card = { ...rows[3], listingType: "IN_STOCK", stockQuantity: 2 };
          if (select.variantGroups) {
            assert.deepEqual(select.variantGroups, {
              where: { options: { none: { inStock: true } } }, select: { id: true }, take: 1,
            });
            card.variantGroups = probe.soldOutOption ? [{ id: "finish" }] : [];
          }
          return [card];
        }
        if (take === 18) return [];
        assert.deepEqual(publicFields, { status: "ACTIVE", isPrivate: false, archivedAt: null, sellerPubliclyOrderable: true });
        assert.equal(filter.sellerId, maker.id);
        if (surface === "home") assert.deepEqual(filter.photos, { some: {} });
        return rows.filter(row => Object.entries(publicFields).every(([k,v]) => row[k] === v)
          && (!filter.id?.in || filter.id.in.includes(row.id))
          && !filter.id?.notIn?.includes(row.id)).slice(0, take);
      } },
    } },
  };
  if (surface === "shop") {
    const page = await publicShopLayoutFixture(process.cwd(), {
      ...deps, "@/components/ListingCard": { default: "fixture-card" },
    });
    if (probe) return nodes(page).filter(n => n.type === "fixture-card").map(n => n.props.listing);
    const section = nodes(page).find(n => n.type === "section"
      && n.props.children[0]?.props?.children === "Featured Work");
    return nodes(section).filter(n => n.type === "fixture-card").map(n => n.props.listing.id);
  }
  const Home = loadWithStubs("src/app/page.tsx", {
    ...deps,
    "@/components/ListingCard": { default: "fixture-card" },
    "next/cache": { unstable_cache: fn => fn },
    "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
    "@/lib/blocks": { getBlockedIdsFor: async () => ({ blockedUserIds: new Set(), blockedSellerIds: [] }) },
    "@/lib/homepageStats": { getCachedHomepageStats: async () => ({ makers: 1, pieces: 4, fulfilledOrders: 2 }) },
    "@/lib/sellerRatingSummary": { getSellerRatingMap: async () => new Map() },
    "@/lib/sellerFollowAccess": { sellerPublicFollowStateBatch: async () => [] },
    "@/lib/publicSellerStats": { getCachedPublicSellerStats: async () => null },
    "@/lib/publicPaths": { publicSellerPath: () => "/maker", publicListingPath: id => "/piece/" + id },
    "next/link": { default: "a" },
  }).default;
  if (probe) return nodes(await Home()).filter(n => n.type === "fixture-card").map(n => n.props.listing);
  return nodes(await Home()).filter(n => n.type === "a" && n.props.href?.startsWith("/piece/"))
    .map(n => n.props.href.slice(7));
}

for (const surface of ["shop", "home"]) {
  test(surface + " flags unavailable variants without removing the active listing", async () => {
    for (const soldOutOption of [true, false]) {
      const cards = await display(surface, ["restock"], false, { soldOutOption });
      assert.ok(cards.length >= 2, surface + " should render both card rows");
      for (const card of cards) {
        assert.equal(card.id, "restock");
        assert.equal(card.status, "ACTIVE");
        assert.equal(card.stockQuantity, soldOutOption ? 0 : 2);
        assert.ok(!("variantGroups" in card));
      }
    }
  });
  test(surface + " restores a saved piece once, in order, after a sellout", async () => {
    const picks = ["restock", "next", "restock", "other", "private", "archived"];
    assert.deepEqual(await display(surface, picks, true),
      surface === "shop" ? ["next", "other"] : ["next", "other", "spare"]);
    assert.deepEqual(await display(surface, picks, false), ["restock", "next", "other"]);
  });
  test(surface + " keeps automatic picks while all selected pieces are hidden", async () => {
    const picks = ["restock", "private", "archived"];
    assert.deepEqual(await display(surface, picks, true), ["spare", "other", "next"]);
    assert.deepEqual(await display(surface, picks, false),
      surface === "shop" ? ["restock"] : ["restock", "spare", "other"]);
  });
}
