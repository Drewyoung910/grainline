import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const accountPage = readFileSync(
  new URL("../src/app/account/page.tsx", import.meta.url),
  "utf8",
);
const routeSkeletons = readFileSync(
  new URL("../src/components/RouteSkeletons.tsx", import.meta.url),
  "utf8",
);

describe("account saved items surface", () => {
  for (const [tab, destination] of [["listings", "/browse"], ["posts", "/blog"], ["following", "/map"]]) {
    it(`the empty ${tab} view describes current visibility and offers a way back`, async () => {
      const kind = tab === "following" ? "following" : "saved";
      const provider = ({ children }) => children;
      const section = kind === "saved" ? "SavedManagementSection" : "FollowingManagementSection";
      const path = `src/app/account/${kind}/${section}`;
      const management = loadWithStubs(path + ".tsx", {
        "next/navigation": { useRouter: () => ({}) },
        "@/components/FavoriteButton": { FavoriteManagementProvider: provider },
        "@/components/SaveBlogButton": { BlogSaveManagementProvider: provider },
        "@/components/FollowButton": { FollowManagementProvider: provider },
        "@/app/account/_components/managementCollectionState": loadWithStubs("src/app/account/_components/managementCollectionState.ts"),
      });
      const Page = loadWithStubs(`src/app/account/${kind}/page.tsx`, {
        "next/link": { default: props => createElement("a", props) },
        "@clerk/nextjs/server": { auth: async () => ({ userId: "buyer" }) },
        "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "buyer" }) },
        "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: "buyer" }) },
        "@/lib/queryParams": { parseBoundedPositiveIntParam: () => 1 },
        "@/lib/sellerSavedListingAccess": { sellerOwnerSavedListingCount: () => 0, sellerOwnerSavedListingPage: () => [] },
        "@/lib/savedBlogPostOwnerAccess": { countVisibleOwnerSavedBlogPosts: () => 0, ownerSavedBlogPostPageRows: () => [] },
        "@/lib/sellerFollowAccess": { sellerOwnerFollowingCount: () => 0, sellerOwnerFollowingPage: () => [] },
        [`@/app/account/${kind}/${section}`]: management,
      }).default;
      const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ tab }) }));
      assert.match(html, /to show right now/);
      assert.doesNotMatch(html, /yet|Updating/);
      assert.ok(html.includes(`href="${destination}"`));
    });
  }

  it("uses the shared scroll fade with compact floating listing details", () => {
    assert.match(accountPage, /import ScrollFadeRow from "@\/components\/ScrollFadeRow"/);
    assert.match(accountPage, /<ScrollFadeRow className="-mx-1 overflow-x-auto px-1">/);
    assert.match(accountPage, /<ClickTracker[^>]*className="w-40 shrink-0 snap-start">/);
    assert.match(accountPage, /className="group\/photo aspect-\[4\/3\]/);
    assert.match(accountPage, /aspect-\[4\/3\].*overflow-hidden rounded-lg bg-\[#EFEAE0\]/);
    assert.match(accountPage, /<div className="mt-2 space-y-0\.5 px-0\.5">/);
    assert.doesNotMatch(accountPage, /className="card-listing shrink-0 w-40/);
    assert.doesNotMatch(accountPage, /p-2 bg-white border-t border-neutral-100/);
    assert.doesNotMatch(accountPage, /seller: \{\s*select: \{ displayName: true \}/);
  });

  it("keeps the account fallback on the same borderless image-and-text treatment", () => {
    const accountStart = routeSkeletons.indexOf("export function AccountOverviewSkeleton");
    const workshopStart = routeSkeletons.indexOf("export function WorkshopSkeleton");
    const accountSkeleton = routeSkeletons.slice(accountStart, workshopStart);

    assert.match(accountSkeleton, /className="w-40 shrink-0"/);
    assert.match(accountSkeleton, /aspect-\[4\/3\] w-full rounded-lg/);
    assert.match(accountSkeleton, /className="mt-2 space-y-1 px-0\.5"/);
    assert.doesNotMatch(accountSkeleton, /card-listing w-40/);
    assert.doesNotMatch(accountSkeleton, /border-t border-neutral-100 bg-white p-2/);
  });
});

describe("saved search action names", () => {
  for (const overview of [true, false]) {
    const path = overview ? "src/app/account/page.tsx" : "src/app/account/saved-searches/page.tsx";
    it(`${path} identifies same-word searches by their filters on each action`, async () => {
      const reads = [];
      let pending = false;
      const Page = loadWithStubs(path, {
        "next/link": { default: ({ href, className, children }) => createElement("a", { href, className }, children) },
        "@/lib/pageAuth": { ensureUserForPage: async () => ({ id: "buyer" }) },
        "@/lib/orderParticipantReadAuthority": { readBuyerOrderSummaryPage: async () => ({ rows: [] }) },
        "@/lib/sellerSavedListingAccess": { sellerOwnerSavedListingPage: async () => [] },
        "@/lib/savedSearchOwnerAccess": {
          listOwnerSavedSearches: async (viewer, _client, options) => {
            reads.push([viewer, options]);
            return [25, 50].map(max => ({
              id: "search-" + max, query: "lamp", maxPrice: max * 100,
              listingType: null, shipsWithinDays: null, tags: [], createdAt: new Date(0),
            }));
          },
        },
        "@/lib/savedSearchPresentation": loadWithStubs("src/lib/savedSearchPresentation.ts", {
          "@/lib/money": loadWithStubs("src/lib/money.ts"),
          "@/lib/listingAvailabilityFilter": loadWithStubs("src/lib/listingAvailabilityFilter.ts"),
          "@/lib/browseSortOptions": loadWithStubs("src/lib/browseSortOptions.ts"),
        }),
        "@/components/InlineActionButton": loadWithStubs("src/components/InlineActionButton.tsx", {
          "react-dom": { useFormStatus: () => ({ pending }) },
        }),
      }).default;
      // The overview wraps its async content in Suspense.
      const view = overview ? await Page().props.children.type() : await Page();
      const html = renderToStaticMarkup(view);
      for (const max of [25, 50]) {
        const href = `href="/browse?q=lamp&amp;max=${max}.00"`;
        const name = `&quot;lamp&quot; · up to $${max}`;
        const row = html.match(/<li\b[^>]*>[\s\S]*?<\/li>/g)?.find(item => item.includes(href));
        assert.ok(row?.includes(`>${name}</a>`));
        assert.equal(row.split(href).length - 1, 2);
        assert.ok(row.includes(`>Browse<span class="sr-only"> ${name}</span></a>`));
        if (!overview) assert.ok(row.includes(`>Delete<span class="sr-only"> ${name}</span></button>`));
      }
      if (!overview) {
        pending = true;
        const busy = renderToStaticMarkup(view);
        assert.equal(busy.match(/<button[^>]*disabled[^>]*>Deleting…<\/button>/g)?.length, 2);
      }
      assert.deepEqual(reads, [["buyer", overview ? { take: 3 } : undefined]]);
    });
  }
});
