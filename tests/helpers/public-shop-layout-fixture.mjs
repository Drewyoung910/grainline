import { resolve } from "node:path";
import { loadWithStubs } from "./load-with-stubs.mjs";

// Render the actual server page through its exported Suspense entry point.
// All reads are artificial and explicit: no Clerk, DB, map or account writes.
export async function publicShopLayoutFixture(root = process.cwd(), components = {}) {
  const seller = {
    id: "artificial-shop", displayName: "Artificial Workshop", viewerIsOwner: false,
    createdAt: new Date("2025-01-01Z"), bannerImageUrl: null,
    galleryImageUrls: [], galleryAltTexts: [], featuredListingIds: [], faqs: [],
    storyBody: "A local layout fixture, not a live shop.", returnPolicy: "Artificial policy.",
  };
  const Page = loadWithStubs(resolve(root, "src/app/seller/[id]/page.tsx"), {
    "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
    "@/lib/json-ld": { safeJsonLd: (value) => JSON.stringify(value) },
    "@/lib/db": { prisma: {
      listing: { findMany: async () => [] },
      blogPost: { findMany: async () => [] },
      sellerBroadcast: { findFirst: async () => null },
    } },
    "@/lib/sellerProfilePublicAccess": {
      sellerPublicProfile: async () => seller,
      sellerPublicViewTarget: async () => ({ ownerUserId: "artificial-owner" }),
    },
    "@/lib/blocks": { getBlockedUserIdsFor: async () => new Set() },
    "@/lib/publicPaths": {
      extractRouteId: () => seller.id,
      routeSegmentWithSlug: () => seller.id,
      publicSellerPath: () => `/seller/${seller.id}`,
    },
    "@/lib/sellerFollowAccess": { sellerPublicFollowState: async () => null },
    "@/lib/listingPublicCatalogAccess": { listingPublicCatalogCount: async () => 0 },
    "@/lib/sellerRatingSummary": { getSellerRatingMap: async () => new Map() },
    "@/lib/publicSellerStats": { getCachedPublicSellerStats: async () => ({ soldCount: 0, avgShipDays: null }) },
    "@/lib/popularTags": { getCachedPublicSellerTopTags: async () => [] },
    "@/lib/listingReviewHistoryAccess": { listingPublicCustomerPhotoPage: async () => ({ total: 0, photos: [] }) },
    "next/navigation": {
      notFound: () => { throw new Error("Unexpected fixture 404"); },
      permanentRedirect: () => { throw new Error("Unexpected fixture redirect"); },
    },
    ...components,
  }).default;
  const shell = await Page({ params: Promise.resolve({ id: seller.id }) });
  return shell.props.children.type(shell.props.children.props);
}
