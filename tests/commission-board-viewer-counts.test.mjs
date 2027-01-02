import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

test("the commission board counts interest for the signed-in viewer, so blocked makers do not count", async () => {
  const viewers = [];
  const page = loadWithStubs("src/app/commission/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-1" }) },
    "@/lib/db": { prisma: {} },
    "@/lib/userIdentityAccess": {
      userClerkCommissionContext: async () => ({ id: "viewer-1", sellerProfile: null }),
    },
    "@/lib/commissionRequestAccess": {
      publicCommissionRequestCount: async () => 1,
      publicCommissionRequestPage: async () => ({
        rows: [{
          id: "request-1",
          referenceImageUrls: [],
          buyerName: "Ann",
          buyerImageUrl: null,
          isNational: true,
        }],
      }),
      actorCommissionInterestRequestIds: async () => new Set(),
    },
    "@/lib/commissionInterestCount": {
      publicCommissionInterestCounts: async (_ids, viewerId) => {
        viewers.push(viewerId);
        return new Map();
      },
    },
    "@/lib/categories": { CATEGORY_VALUES: [], CATEGORY_LABELS: {} },
    "@/lib/queryParams": {
      firstSearchParams: (params) => params ?? {},
      parseBoundedPositiveIntParam: (_value, fallback) => fallback,
    },
  });
  const content = page.default({ searchParams: Promise.resolve({}) }).props.children;
  await content.type(content.props);
  assert.deepEqual(viewers, ["viewer-1"]);
});

test("the commission board distinguishes posting years on open requests without expiry", async () => {
  const rows = [2024, 2023].map(year => ({
    id: "request-" + year, title: "Dining table", buyerName: "Ann", referenceImageUrls: [],
    status: "OPEN", expiresAt: null, createdAt: new Date(year, 0, 2, 12),
  }));
  const page = loadWithStubs("src/app/commission/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
    "@/lib/commissionRequestAccess": {
      publicCommissionRequestCount: () => rows.length,
      publicCommissionRequestPage: () => ({ rows }),
    },
    "@/lib/commissionInterestCount": { publicCommissionInterestCounts: () => new Map() },
    "@/lib/categories": { CATEGORY_VALUES: [] },
    "@/lib/queryParams": { firstSearchParams: params => params, parseBoundedPositiveIntParam: () => 1 },
  });
  const content = page.default({ searchParams: Promise.resolve({}) }).props.children;
  const tree = await content.type(content.props);
  const text = node => Array.isArray(node) ? node.flatMap(text)
    : node?.props ? text(node.props.children) : typeof node === "string" ? [node] : [];
  assert.deepEqual(text(tree).filter(value => value.startsWith("Jan ")), ["Jan 2, 2024", "Jan 2, 2023"]);
});

test("empty results reflect only the Commission Room filters that were applied", async () => {
  for (const [params, hasLocation, filtered] of [
    [{ category: "FURNITURE", page: "3" }, false, true],
    [{ tab: "near" }, true, true],
    [{ tab: "near", category: "FURNITURE" }, true, true],
    [{ tab: "near" }, false, false],
    [{ category: "unknown" }, false, false],
    [{}, true, false],
  ]) {
    const page = loadWithStubs("src/app/commission/page.tsx", {
      "@clerk/nextjs/server": { auth: async () => ({ userId: hasLocation ? "local" : null }) },
      "@/lib/db": { prisma: {} },
      "@/lib/userIdentityAccess": {
        userClerkCommissionContext: () => ({
          id: "viewer", sellerProfile: { id: "maker", lat: 30, lng: -97 }, banned: false, deletedAt: null,
        }),
      },
      "@/lib/commissionRequestAccess": {
        publicCommissionRequestCount: () => 0,
        publicCommissionRequestPage: () => ({ rows: [] }),
      },
      "@/lib/commissionInterestCount": { publicCommissionInterestCounts: () => new Map() },
      "@/lib/categories": { CATEGORY_VALUES: ["FURNITURE"], CATEGORY_LABELS: { FURNITURE: "Furniture" } },
      "@/lib/queryParams": { firstSearchParams: p => p, parseBoundedPositiveIntParam: v => Number(v) || 1 },
    });
    const content = page.default({ searchParams: Promise.resolve(params) }).props.children;
    const tree = await content.type(content.props);
    const all = node => Array.isArray(node) ? node.flatMap(all)
      : node?.props ? [node.props, ...all(node.props.children)] : [];
    const props = all(tree);
    const reset = props.find(p => p.children === "View all requests");
    assert.equal(props.some(p => p.children === "No requests match your filters"), filtered);
    assert.equal(reset?.href, filtered ? "/commission" : undefined);
    assert.equal(props.some(p => p.children === "No commission requests yet"), !filtered);
    assert.ok(props.some(p => p.canPostLocal === hasLocation));
  }
});
