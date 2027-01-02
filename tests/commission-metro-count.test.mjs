import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import * as query from "../src/lib/queryParams.ts";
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
    "@/lib/queryParams": query,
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
  assert.match(html, /href="\/commission\/denver-co\?page=2"/);
  for (const page of ["1", "2", "3"]) {
    const metadata = await route.generateMetadata({
      params: Promise.resolve({ param: "denver-co" }), searchParams: Promise.resolve({ page }),
    });
    const suffix = page === "1" ? "" : "?page=" + page;
    assert.equal(metadata.alternates.canonical, "https://thegrainline.com/commission/denver-co" + suffix);
    assert.equal(metadata.openGraph.url, metadata.alternates.canonical);
    assert.deepEqual(metadata.robots, page === "3" ? { index: false, follow: true } : undefined);
  }
});

test("local request pages keep the viewer and city filter for every page and interest count", async () => {
  const calls = [];
  let total = 45;
  const route = loadWithStubs("src/app/commission/[param]/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "login" }) },
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: "viewer" }) },
    "@/lib/geo-metro": { isMetroSlug: () => true },
    "@/lib/queryParams": query,
    "@/lib/db": { prisma: { metro: { findUnique: async () => ({
      id: "child", name: "Round Rock", state: "TX", parentMetroId: "major",
      parentMetro: { id: "major", name: "Austin", slug: "austin-tx" }, childMetros: [],
    }) } } },
    "@/lib/commissionRequestAccess": {
      publicCommissionRequestCount: async (id, filter) => {
        assert.equal(id, "viewer");
        assert.deepEqual(filter, { cityMetroId: "child" });
        return total;
      },
      publicCommissionRequestPage: async (id, filter) => {
        calls.push([id,filter]);
        return { rows: Array.from({ length: Math.min(filter.limit, total - filter.offset) }, (_, i) => ({
          id: "req" + (i + 1 + filter.offset), title: "Woodwork", referenceImageUrls: [], createdAt: new Date(),
        })) };
      },
    },
    "@/lib/commissionInterestCount": {
      publicCommissionInterestCounts: async (ids, id) => {
        assert.equal(id, "viewer");
        calls.push(ids);
        return new Map();
      },
    },
    "@/lib/json-ld": { safeJsonLd: JSON.stringify },
    "@/lib/locationDisplay": { displayUsState: v => v, formatCityState: v => v },
    "next/link": { default: ({ children, href }) => React.createElement("a", { href }, children) },
  });
  const render = async page => {
    calls.length = 0;
    const outer = await route.default({
      params: Promise.resolve({ param: "round-rock-tx" }), searchParams: Promise.resolve({ page }),
    });
    const element = outer.props.children;
    return renderToStaticMarkup(await element.type(element.props));
  };
  const mid = await render(["2","1"]);
  assert.deepEqual(calls[0], ["viewer", { cityMetroId: "child", limit: 20, offset: 20 }]);
  assert.equal(calls[1][0], "req21");
  assert.equal(calls[1].at(-1), "req40");
  assert.match(mid, /href="\/commission\/round-rock-tx"/);
  assert.match(mid, /href="\/commission\/round-rock-tx\?page=3"/);
  assert.match(mid, /"position":21,/);
  assert.match(mid, /Page 2 of 3/);
  const last = await render("99999999");
  assert.deepEqual(calls[1], ["req41","req42","req43","req44","req45"]);
  assert.match(last, /href="\/commission\/round-rock-tx\?page=2"/);
  assert.doesNotMatch(last, /\?page=4|req40\b/);
  for (const value of ["2abc", "-1", "0"]) {
    assert.match(await render(value), /Page 1 of 3/);
    assert.equal(calls[0][1].offset, 0);
  }
  total = 20;
  assert.doesNotMatch(await render("2"), /\?page=2|Page 1 of 1/);
  total = 0;
  const empty = await render("2");
  assert.match(empty, /No open commission requests/);
  assert.equal((empty.match(/Post a request/g) ?? []).length, 1);
  assert.doesNotMatch(empty, /\?page=|Page 1|req1\b/);
});
