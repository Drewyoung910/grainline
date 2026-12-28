import assert from "node:assert/strict";
import test from "node:test";
import { codePointLength } from "../src/lib/textLength.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as params from "../src/lib/queryParams.ts";
import * as paths from "../src/lib/publicPaths.ts";

const common = {
  "@/components/ImageLightbox": loadWithStubs("src/components/ImageLightbox.tsx", {
    "@/lib/usePhotoViewerMotion": { usePhotoViewerMotion: () => ({}) },
  }),
  "@/lib/queryParams": params,
  "@/lib/publicPaths": paths,
  "next/link": {
    default: ({ scroll: _scroll, prefetch: _prefetch, ...props }) => createElement("a", props),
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

async function renderReviews(props, { count = 301, rows = [review], mine = null, eligible = false } = {}) {
  let read;
  const { default: Reviews } = loadWithStubs("src/components/ReviewsSection.tsx", {
    ...common,
    "@/components/ReviewComposer": loadWithStubs("src/components/ReviewComposer.tsx", {
      "@/lib/textLength": { codePointLength },
      "next/navigation": { useRouter: () => ({}) },
      "@/components/Toast": { useToast: () => ({ toast() {} }) },
    }),
    "@/lib/db": {
      prisma: {
        review: {
          groupBy: async () => [{ ratingX2: 10, _count: { _all: count + (mine ? 1 : 0) } }],
          findFirst: async () => mine,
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
      lockReviewEligibleOrderItem: async () => eligible ? { id: "purchase" } : null,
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
  function composer(node) {
    if (Array.isArray(node)) return node.map(composer).find(Boolean);
    if (!node?.props) return null;
    if (typeof node.props.canReview === "boolean") return node;
    return composer(node.props.children);
  }
  return { html: renderToStaticMarkup(page), read, editor: composer(page) };
}

const mine = { ...review, id: "mine", reviewerId: "me", updatedAt: new Date() };
const old = new Date(Date.now() - 91 * 86_400_000);

test("a new review draft survives sort changes but stays with the buyer and piece", async () => {
  const render = async props => {
    const { editor } = await renderReviews({ meId: "first", ...props }, { eligible: true });
    assert.equal(editor.props.canReview, true);
    return editor.key;
  };
  const initial = await render({});
  assert.equal(await render({ initialSort: "new", initialPage: 2 }), initial);
  assert.notEqual(await render({ meId: "second" }), initial);
  assert.notEqual(await render({ listingId: "other" }), initial);
});

test("an edit keeps its draft through a refresh of the same review but resets for a replacement", async () => {
  const render = async review => (await renderReviews({ meId: review.reviewerId, edit: true }, { mine: review })).editor.key;
  const initial = await render(mine);
  assert.equal(await render({ ...mine, updatedAt: new Date(mine.updatedAt.getTime() + 1) }), initial);
  assert.notEqual(await render({ ...mine, id: "replacement" }), initial);
});

test("an unanswered review ages out without claiming the maker replied", async () => {
  for (const edit of [false, true]) {
    const { html } = await renderReviews(
      { meId: "me", edit, initialPage: 2 },
      { mine: { ...mine, createdAt: old } },
    );
    assert.match(html, /90-day editing window has closed/);
    assert.doesNotMatch(html, /maker replied|redit=1|>Cancel<|>Edit<|Edit your review/);
  }
});

test("a reply locks even a stale edit link and stays readable after 90 days", async () => {
  for (const createdAt of [mine.createdAt, old]) {
    const { html } = await renderReviews(
      { meId: "me", edit: true, initialPage: 2 },
      { mine: { ...mine, createdAt, sellerReply: "Thanks for the feedback", sellerReplyAt: new Date() } },
    );
    assert.match(html, /Locked after the maker replied/);
    assert.match(html, /Thanks for the feedback/);
    assert.doesNotMatch(html, /90-day editing window|redit=1|>Cancel<|Edit your review/);
  }
});

test("a current review keeps its editor, sort and page until canceled", async () => {
  const props = { meId: "me", initialPage: 2, initialSort: "new" };
  const current = await renderReviews(props, { mine });
  assert.match(current.html, /rsort=new&amp;rpage=2&amp;redit=1#reviews[^>]*>Edit</);
  const editing = await renderReviews({ ...props, edit: true }, { mine });
  assert.match(editing.html, /Edit your review/);
  assert.match(editing.html, /rsort=new&amp;rpage=2#reviews[^>]*>Cancel</);
  assert.match(editing.html, /rsort=new&amp;rpage=3&amp;redit=1#reviews/);
});

test("a maker preview with no own review cannot inherit an old edit flag", async () => {
  const { html } = await renderReviews({
    meId: "maker", viewerIsSeller: true, sellerPreview: true, edit: true, initialPage: 2,
  });
  assert.match(html, /rpage=3&amp;preview=1#reviews/);
  assert.doesNotMatch(html, /redit=1|>Cancel<|Edit your review|maker replied|90-day editing window/);
});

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

test("account history opens only the requested editable review and keeps locked replies readable", async t => {
  const now = Date.parse("2026-12-27T12:00:00.000Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const cutoff = now - 90 * 86_400_000;
  const comment = "My table\n" + "walnut".repeat(80) + " (end of review)";
  const reply = "Thank you!\n" + "woodwork".repeat(80) + " (end of reply)";
  const rows = [
    { ...mine, createdAt: new Date(cutoff), updatedAt: new Date(cutoff + 1) },
    { ...mine, id: "reply", comment, sellerReplyAt: new Date(), sellerReply: reply },
    { ...mine, id: "time-only", sellerReplyAt: new Date() },
    { ...mine, id: "text-only", sellerReply: "Earlier reply" },
    { ...mine, id: "expired", createdAt: new Date(cutoff - 1) },
    { ...mine, id: "inactive", reviewerAccountActive: false },
  ];
  const expandable = new Map();
  const { default: ExpandableText } = loadWithStubs("src/components/ExpandableText.tsx");
  const { default: History } = loadWithStubs("src/app/account/reviews/page.tsx", {
    ...common,
    "@/components/ExpandableText": { default: props => {
      expandable.set(props.text, props);
      return createElement(ExpandableText, props);
    } },
    "@/lib/pageAuth": { ensureUserForPage: async () => ({ id: "me" }) },
    "@/lib/db": { prisma: { review: {
      count: () => 20 + rows.length,
      findMany: ({ where, skip, take }) => {
        assert.deepEqual(where, { reviewerId: "me" });
        assert.deepEqual([skip, take], [20, 20]);
        return rows;
      },
    } } },
    "@/lib/listingReviewHistoryAccess": { listingActorReviewContexts: (actor, ids) => {
      assert.equal(actor, "me");
      return ids.map(reviewId => ({ reviewId, listingId: "listing-" + reviewId, listingTitle: "Oak" })).reverse();
    } },
    "@/components/ReviewComposer": { default: ({ existing, listingId, isEditing, canReview, hasReview }) => {
      assert.ok(isEditing && hasReview && !canReview);
      assert.equal(existing.ratingX2, mine.ratingX2);
      assert.equal(existing.comment, mine.comment);
      assert.equal(listingId, "listing-mine");
      assert.equal(existing.updatedAt, rows[0].updatedAt.toISOString());
      return createElement("form", { id: existing.id });
    } },
    "@/components/DeleteOwnReviewButton": { DeleteOwnReviewButton: ({ reviewId }) => "Delete " + reviewId },
  });
  const render = async redit => renderToStaticMarkup(await History({ searchParams: { page: "2", redit } }));
  const locked = await render("reply");
  // Both bodies must remain readable here after a reply locks edits.
  for (const text of [comment, reply]) {
    assert.ok(locked.includes(text));
    assert.match(expandable.get(text)?.className ?? "", /wrap-anywhere/);
  }
  assert.match(locked, /Thank you!/);
  assert.match(locked, /Editing closed after the maker replied/);
  assert.match(locked, /90-day edit window closed/);
  assert.match(locked, /page=2&amp;redit=mine#review-mine/);
  assert.doesNotMatch(locked, /<form|redit=(?:reply|expired|time-only|text-only|inactive)/);
  const editing = await render("mine");
  assert.match(editing, /<form id="mine"/);
  assert.match(editing, /page=2#review-mine/);
  assert.doesNotMatch(editing, /Delete mine/);
  assert.match(editing, /Delete reply/);
  for (const id of ["time-only", "text-only", "expired", "inactive", "other-account", ["mine", "mine"]]) {
    assert.doesNotMatch(await render(id), /<form/);
  }
  assert.match(await render("other-account"), /no longer on this page/);
});

test("the listing and My Reviews retain the buyer's saved photo description", async () => {
  const photo = (altText) => ({ url: "https://fixture.invalid/chair.jpg", altText });
  const own = { ...mine, photos: [photo("Oak backrest")] };
  const { html } = await renderReviews({ meId: "me" }, {
    mine: own,
    rows: [{ ...review, photos: [photo("Walnut legs")] }],
  });
  assert.match(html, /aria-label="Open review photo 1, Oak backrest"/);
  assert.match(html, /aria-label="Open review photo 1, Walnut legs"/);
  const { default: MyReviewsPage } = loadWithStubs("src/app/account/reviews/page.tsx", {
    ...common,
    "@/lib/pageAuth": { ensureUserForPage: async () => ({ id: "me" }) },
    "@/lib/db": { prisma: { review: { count: async () => 1, findMany: async () => [own] } } },
    "@/lib/listingReviewHistoryAccess": {
      listingActorReviewContexts: async () => [{ reviewId: own.id, listingId: "chair", listingTitle: "Chair" }],
    },
  });
  const history = await MyReviewsPage({ searchParams: Promise.resolve({}) });
  assert.match(renderToStaticMarkup(history), /aria-label="Open review photo 1, Oak backrest"/);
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

test("a valid review expanded during saving reopens at exactly the edit limit", async () => {
  const comment = "1⁄2" + "a".repeat(1996) + "🪵";
  const { html } = await renderReviews({ meId: "me", edit: true }, { mine: { ...mine, comment } });
  assert.match(html, /2,000 \/ 2,000/);
  assert.doesNotMatch(html, /2,001 \/ 2,000/);
});

test("a review link stays with one buyer review as history grows and editing preserves the destination", async () => {
  const calls = [];
  const auth = [];
  const row = { ...mine, id: "mine:2", sellerReplyAt: new Date(), sellerReply: "Made from maple" };
  const { default: History } = loadWithStubs("src/app/account/reviews/page.tsx", {
    ...common,
    "@/components/WorkspacePageHeader": loadWithStubs("src/components/WorkspacePageHeader.tsx"),
    "@/components/ExpandableText": loadWithStubs("src/components/ExpandableText.tsx"),
    "@/lib/pageAuth": { ensureUserForPage: async path => { auth.push(path); return { id: "me" }; } },
    "@/lib/db": { prisma: { review: {
      count: () => 42,
      findMany: ({ where, skip, take }) => {
        calls.push(where);
        assert.equal(where.reviewerId, "me");
        assert.equal(skip, 0);
        assert.ok(take <= 20);
        return where.id === row.id ? [row] : [];
      },
    } } },
    "@/lib/listingReviewHistoryAccess": { listingActorReviewContexts: (actor, ids) => {
      assert.equal(actor, "me");
      return ids.map(reviewId => ({ reviewId, listingId: "desk", listingTitle: "Writing desk" }));
    } },
    "@/components/ReviewComposer": { default: () => createElement("form", { id: "edit-current" }) },
  });
  const render = async (review, redit) => renderToStaticMarkup(
    await History({ searchParams: Promise.resolve({ review, page: "3", redit }) }),
  );
  const reply = await render(row.id, row.id);
  assert.equal(auth.at(-1), "/account/reviews?review=mine%3A2");
  assert.deepEqual(calls, [{ reviewerId: "me", id: row.id }]);
  assert.match(reply, /Made from maple/);
  assert.match(reply, /href="\/account\/reviews"/);
  assert.doesNotMatch(reply, /Page \d|edit-current|Cancel edit/);
  row.sellerReply = null;
  row.sellerReplyAt = null;
  assert.match(await render(row.id, "other"), /href="\/account\/reviews\?review=mine%3A2&amp;redit=mine%3A2#review-mine:2"/);
  const editor = await render(row.id, row.id);
  assert.match(editor, /id="edit-current"/);
  assert.match(editor, /href="\/account\/reviews\?review=mine%3A2#review-mine:2"/);
  for (const target of ["removed", "other", "", ["mine:2", "other"], "x".repeat(192), "x/2"]) {
    const unavailable = await render(target, row.id);
    assert.match(unavailable, /This review is unavailable/);
    assert.match(unavailable, /href="\/account\/reviews"/);
    assert.doesNotMatch(unavailable, /Writing desk|edit-current|Page \d|haven.*written/);
  }
  assert.deepEqual(calls.map(query => query.id), [row.id, row.id, row.id, "removed", "other"]);
});
