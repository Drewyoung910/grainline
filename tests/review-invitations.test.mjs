import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as identity from "../src/lib/userIdentityAccess.ts";
import * as paths from "../src/lib/publicPaths.ts";
import * as query from "../src/lib/queryParams.ts";
import * as money from "../src/lib/money.ts";
import * as payment from "../src/lib/orderPaymentPresentation.ts";
import * as totals from "../src/lib/orderTotals.ts";
import * as snapshot from "../src/lib/orderItemSnapshot.ts";
import * as choices from "../src/lib/listingVariantSelection.ts";
import * as fulfillment from "../src/lib/listingFulfillmentDays.ts";
import * as text from "../src/lib/textLength.ts";
import * as photos from "../src/lib/reviewPhotoState.ts";

function findSection(node) {
  if (Array.isArray(node)) return node.map(findSection).find(Boolean);
  if (node?.type === "reviews") return node.props;
  if (node?.props) return findSection(node.props.children);
}

const composer = loadWithStubs("src/components/ReviewComposer.tsx", {
  "@/lib/textLength": text, "@/lib/reviewPhotoState": photos,
  "next/navigation": { useRouter: () => ({}) },
  "@/components/Toast": { useToast: () => ({ toast() {} }) },
});

// A qualifying purchase alone says nothing about staff membership or shop ownership.
async function render(surface, { role = "USER", owner = false, mine = false, eligible = true, status = "DELIVERED" } = {}) {
  let checks = 0, gates = 0;
  const id = owner ? "maker" : "buyer";
  const now = new Date();
  const prisma = {
    $queryRaw(parts, clerkId) {
      gates++;
      assert.equal(clerkId, "clerk");
      assert.match(parts.join(""), /grainline_user_clerk_gate/);
      return [/SELECT id\b/.test(parts[0]) ? { id } : {
        id, role, banned: false, deletedAt: null, termsAcceptedAt: null, termsVersion: null, ageAttestedAt: null,
      }];
    },
    review: {
      groupBy: () => [], count: () => 0, findMany: () => [],
      aggregate: () => ({ _avg: { ratingX2: null }, _count: { _all: 0 } }),
      findFirst: () => mine ? {
        id: "past", reviewerId: id, photos: [], ratingX2: 8, comment: "Already written", createdAt: now, updatedAt: now,
      } : null,
    },
  };
  const deps = {
    react: { ...React, cache: fn => fn },
    "@/lib/db": { prisma },
    "@clerk/nextjs/server": { auth: () => ({ userId: "clerk" }) },
    "@/lib/userIdentityAccess": identity,
    "@/lib/money": money, "@/lib/publicPaths": paths, "@/lib/queryParams": query,
    "@/lib/orderEligibilityAuthority": { lockReviewEligibleOrderItem({ actorUserId, listingId }) {
      assert.equal(actorUserId, id);
      assert.equal(listingId, "desk");
      checks++;
      return eligible ? { orderItemId: "item", sellerProfileId: "shop" } : null;
    } },
    "@/components/ReviewComposer": composer,
  };
  const searchParams = Promise.resolve(mine ? { redit: "1" } : {});
  let content;
  if (surface === "listing") {
    const page = loadWithStubs("src/app/listing/[id]/page.tsx", {
      ...deps,
      "@/lib/listingVariantSelection": choices, "@/lib/listingFulfillmentDays": fulfillment,
      "@/lib/blocks": { getBlockedUserIdsFor: () => new Set() },
      "@/lib/favoriteAccess": { ownerFavoriteListingIds: () => new Set() },
      "@/lib/sellerRatingSummary": { getSellerRatingMap: () => new Map() },
      "@/lib/listingVisibility": { canViewListingDetail: () => true, isPublicListingDetail: () => true },
      "@/lib/listingDetailAccess": { listingActorDetailSource: () => ({
        id: "desk", sellerId: "shop", title: "Desk", stockQuantity: 1, status: "ACTIVE",
        listingType: "IN_STOCK", priceCents: 5000, currency: "usd", photos: [], variantGroups: [], tags: [],
      }) },
      "@/lib/sellerProfileListingDetailAccess": { sellerListingDetailProfile: () => ({
        id: "shop", displayName: "Fixture shop", userId: "maker", ownerAccountActive: true,
      }) },
      "@/lib/listingPublicCatalogAccess": { listingPublicCatalogPage: async () => ({ listings: [] }) },
      "@/components/ReviewsSection": { default: "reviews" },
    }).default;
    const params = Promise.resolve({ id: paths.routeSegmentWithSlug("desk", "Desk", "listing") });
    const props = findSection(await page({ params, searchParams }));
    assert.equal(props.viewerIsSeller, owner);
    assert.equal(props.staffPreview, false);
    content = await loadWithStubs("src/components/ReviewsSection.tsx", deps).default(props);
  } else {
    const page = loadWithStubs("src/app/dashboard/orders/[id]/page.tsx", {
      ...deps,
      "@/lib/orderItemSnapshot": snapshot, "@/lib/orderPaymentPresentation": payment, "@/lib/orderTotals": totals,
      "@/lib/orderPaymentEventReadAuthority": { buyerRefundOutcomes: () => new Map() },
      "@/lib/orderParticipantDetailAuthority": { readBuyerOrderDetail: () => ({
        id: "order", buyerId: id, sellerUserId: "maker", currency: "usd", paidAt: now, createdAt: now,
        fulfillmentStatus: status, fulfillmentMethod: status === "PICKED_UP" ? "PICKUP" : "SHIPPING",
        itemsSubtotalCents: 5000, sellerRefundState: "NONE",
        items: [{ id: "item", listingId: "desk", listingLinkAvailable: false, priceCents: 5000,
          quantity: 1, snapshot: { title: "Desk", sellerName: "Maker", imageUrls: [] } }],
      }) },
    }).default;
    content = await page({ params: Promise.resolve({ id: "order" }), searchParams });
  }
  assert.equal(gates, 1);
  const html = renderToStaticMarkup(content);
  assert.doesNotMatch(html, /EMPLOYEE|ADMIN/);
  assert.match(html, surface === "listing" ? />Reviews</ : /Desk/);
  return { html, checks };
}

for (const surface of ["listing", "order"]) {
  for (const role of ["EMPLOYEE", "ADMIN"]) {
    test(surface + " skips a new review invitation for " + role, async () => {
      const { html, checks } = await render(surface, { role });
      assert.equal(/Write a review|Review your purchase|Buyers can review this piece/.test(html), false);
      assert.equal(checks, 0);
    });
  }

  test(surface + " still offers a review to an eligible buyer only", async () => {
    for (const eligible of [true, false]) {
      const { html, checks } = await render(surface, { eligible, status: "PICKED_UP" });
      assert.equal(/Write a review/.test(html), eligible);
      assert.equal(checks, 1);
    }
  });

  test(surface + " keeps existing reviews editable after a role change", async () => {
    const { html, checks } = await render(surface, { role: "EMPLOYEE", mine: true });
    assert.match(html, /Edit your review/);
    assert.doesNotMatch(html, /Write a review|You can still review it here/);
    assert.equal(checks, 0);
  });
}

test("the maker sees reviews but no invitation on their own listing", async () => {
  const { html, checks } = await render("listing", { owner: true });
  assert.equal(/Write a review|Buyers can review this piece/.test(html), false);
  assert.equal(checks, 0);
});
