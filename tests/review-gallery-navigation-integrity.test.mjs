import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as params from "../src/lib/queryParams.ts";
import * as paths from "../src/lib/publicPaths.ts";

const common = {
  "@/lib/queryParams": params,
  "@/lib/publicPaths": paths,
  "next/link": {
    default: ({ scroll: _scroll, ...props }) => createElement("a", props),
  },
};

const review = {
  id: "review-1",
  createdAt: new Date(),
  reviewerId: "buyer-1",
  reviewerAccountActive: true,
  ratingX2: 10,
  comment: "Lovely finish",
  photos: [],
  helpfulCount: 0,
};

async function renderReviews(props, { count = 301, rows = [review] } = {}) {
  let read;
  const { default: Reviews } = loadWithStubs("src/components/ReviewsSection.tsx", {
    ...common,
    "@/lib/db": {
      prisma: {
        review: {
          groupBy: async () => [{ ratingX2: 10, _count: { _all: count } }],
          findFirst: async () => null,
          count: async () => count,
          findMany: async (options) => {
            read = options;
            return rows;
          },
        },
      },
    },
    "@/lib/reviewVoteAccess": {
      ownerReviewVoteIds: async () => new Set(),
    },
    "@/lib/orderEligibilityAuthority": {
      lockReviewEligibleOrderItem: async () => null,
    },
  });
  const page = await Reviews({
    listingId: "desk",
    listingTitle: "Oak",
    sellerName: "Oak",
    sellerAvatarUrl: null,
    viewerIsSeller: false,
    ...props,
  });
  return { html: renderToStaticMarkup(page), read };
}

test("review paging keeps authorized seller preview context", async () => {
  const { html, read } = await renderReviews({
    viewerIsSeller: true,
    sellerPreview: true,
    initialPage: 2,
    initialSort: "photos",
  });

  assert.equal(read.skip, 100);
  assert.ok(
    html.includes(
      'href="/listing/desk--oak?rsort=photos&amp;rpage=3&amp;preview=1#reviews"',
    ),
  );
  assert.ok(
    html.includes(
      'href="/listing/desk--oak?rsort=new&amp;preview=1#reviews"',
    ),
  );

  const staff = await renderReviews({
    staffPreview: true,
    initialPage: 2,
    initialSort: "photos",
  });
  assert.match(staff.html, /rpage=3&amp;preview=admin#reviews/);

  const untrusted = await renderReviews({
    sellerPreview: true,
    initialPage: 2,
    initialSort: "photos",
  });
  assert.doesNotMatch(untrusted.html, /preview=1/);
});

test("review navigation never emits a page above the route parser maximum", async () => {
  const { html, read } = await renderReviews(
    { initialPage: 1000 },
    { count: 100_002 },
  );

  assert.equal(read.skip, 99_900);
  assert.match(html, /Page 1000 of 1000/);
  assert.doesNotMatch(html, /rpage=1001/);
});

async function renderGallery(page, totals, { remainsVisible = true } = {}) {
  const offsets = [];
  let headerReads = 0;
  const { default: CustomerPhotosPage } = loadWithStubs(
    "src/app/seller/[id]/customer-photos/page.tsx",
    {
      ...common,
      react: { cache: (fn) => fn },
      "next/navigation": {
        notFound: () => {
          throw new Error("404");
        },
        permanentRedirect: () => {
          throw new Error("unexpected redirect");
        },
      },
      "@clerk/nextjs/server": {
        auth: async () => ({ userId: null }),
      },
      "@/components/CustomerPhotosGallery": {
        default: ({ photos }) =>
          createElement("div", { "data-photo-count": photos.length }),
      },
      "@/lib/sellerProfilePublicAccess": {
        sellerPublicCustomerPhotoHeader: async () => {
          headerReads += 1;
          return {
            id: "oak",
            displayName: "Oak",
            publicPhotosEligible: headerReads === 1 || remainsVisible,
          };
        },
      },
      "@/lib/listingReviewHistoryAccess": {
        listingPublicCustomerPhotoPage: async (_viewer, _seller, offset) => {
          const total = totals[offsets.length];
          offsets.push(offset);
          return {
            total,
            photos: total > offset ? [{ id: "photo-1" }] : [],
          };
        },
      },
    },
  );

  const pageElement = await CustomerPhotosPage({
    params: Promise.resolve({ id: "oak--oak" }),
    searchParams: Promise.resolve({ page }),
  });
  return { html: renderToStaticMarkup(pageElement), offsets };
}

test("customer photos use the bounded retry result when the gallery shrinks", async () => {
  const { html, offsets } = await renderGallery("5", [49, 23]);

  assert.deepEqual(offsets, [96, 48]);
  assert.match(html, /gallery changed/i);
  assert.doesNotMatch(html, /Page 3 of/);

  const maximum = await renderGallery("501", [12_001]);
  assert.deepEqual(maximum.offsets, [11_976]);
  assert.match(maximum.html, /Page 500 of 500/);
  assert.doesNotMatch(maximum.html, /rel="next"/);

  await assert.rejects(
    renderGallery("5", [49, 49], { remainsVisible: false }),
    /404/,
  );
});
