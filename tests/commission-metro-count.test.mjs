import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

test("metro commission pages publish the viewer-visible total, not the 20-row page length", async () => {
  const countCalls = [];
  const pageCalls = [];
  const route = loadWithStubs("src/app/commission/[param]/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
    "@/lib/db": {
      prisma: {
        metro: {
          findUnique: async () => ({
            id: "metro-denver",
            name: "Denver",
            state: "CO",
            parentMetroId: null,
            parentMetro: null,
            childMetros: [],
          }),
        },
      },
    },
    "@/lib/geo-metro": { isMetroSlug: () => true },
    "@/lib/commissionRequestAccess": {
      publicCommissionRequestCount: async (viewerId, filter) => {
        countCalls.push({ viewerId, filter });
        return 23;
      },
      publicCommissionRequestPage: async (viewerId, filter) => {
        pageCalls.push({ viewerId, filter });
        return {
          rows: Array.from({ length: 20 }, (_, index) => ({
            id: `request-${index + 1}`,
            title: `Request ${index + 1}`,
            description: "A custom woodworking request",
            category: null,
            budgetMinCents: null,
            budgetMaxCents: null,
            timeline: null,
            referenceImageUrls: [],
            buyerName: "Buyer",
            createdAt: new Date("2026-12-20T00:00:00.000Z"),
          })),
        };
      },
    },
    "@/lib/commissionInterestCount": {
      publicCommissionInterestCounts: async () => new Map(),
      publicCommissionInterestCards: async () => [],
    },
    "@/lib/locationDisplay": {
      displayUsState: (state) => state,
      formatCityState: (city, state) => `${city}, ${state}`,
    },
    "@/lib/json-ld": { safeJsonLd: JSON.stringify },
    "@/lib/categories": { CATEGORY_LABELS: {} },
    "@/lib/commissionBudget": { formatCommissionBudgetRange: () => null },
    "@/lib/siteMetadata": { defaultOpenGraphImages: () => [] },
    "next/link": {
      default: ({ children, ...props }) => React.createElement("a", props, children),
    },
    "next/navigation": {
      notFound: () => {
        throw new Error("not found");
      },
    },
  });

  const outer = await route.default({ params: Promise.resolve({ param: "denver-co" }) });
  const metroElement = outer.props.children;
  const html = renderToStaticMarkup(await metroElement.type(metroElement.props));

  assert.deepEqual(countCalls, [{ viewerId: null, filter: { metroId: "metro-denver" } }]);
  assert.deepEqual(pageCalls, [{
    viewerId: null,
    filter: { metroId: "metro-denver", offset: 0, limit: 20 },
  }]);
  assert.match(html, /Browse 23 active requests/u);
  assert.match(html, /"numberOfItems":23/u);
});
