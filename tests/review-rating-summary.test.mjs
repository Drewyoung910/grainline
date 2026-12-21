import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

async function renderSummary(groups) {
  const total = groups.reduce((sum, group) => sum + group._count._all, 0);
  const { default: ReviewsSection } = loadWithStubs("src/components/ReviewsSection.tsx", {
    "next/link": { default: (props) => createElement("a", props) },
    "@/lib/db": {
      prisma: {
        review: {
          groupBy: async () => groups,
          findFirst: async () => null,
          count: async () => total,
          findMany: async () => [],
        },
      },
    },
    "@/lib/orderEligibilityAuthority": { lockReviewEligibleOrderItem: async () => null },
    "@/lib/reviewVoteAccess": { ownerReviewVoteIds: async () => new Set() },
    "@/lib/publicPaths": { publicListingPath: () => "/listing/desk" },
    "@/components/ReviewComposer": { default: () => null },
    "@/components/ReviewItemClient": {
      HelpfulButton: () => null,
      ReviewsAnchorScroll: () => null,
      SellerReplyForm: () => null,
    },
    "@/components/ImageLightbox": { ImageLightbox: () => null },
    "@/components/BlockReportButton": { default: () => null },
  });
  return renderToStaticMarkup(await ReviewsSection({
    listingId: "desk",
    sellerName: "Oak Studio",
    sellerAvatarUrl: null,
    meId: null,
    viewerIsSeller: false,
  }));
}

test("the printed and spoken average use the same one-decimal value", async () => {
  const html = await renderSummary([
    { ratingX2: 9, _count: { _all: 4 } },
    { ratingX2: 10, _count: { _all: 1 } },
  ]);
  assert.match(html, />4\.6<\/span>/);
  assert.match(html, /aria-label="4\.6 out of 5 stars"/);
  assert.match(html, /4–4\.5 stars<\/dt>[\s\S]*?80%/);
});

test("one five-star review fills the five-star bar", async () => {
  const html = await renderSummary([
    { ratingX2: 10, _count: { _all: 1 } },
  ]);
  assert.match(html, /5 stars<\/dt>[\s\S]*?width:100%[\s\S]*?100%/);
});
