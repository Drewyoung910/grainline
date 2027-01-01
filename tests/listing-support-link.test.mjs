import assert from "node:assert/strict";
import test from "node:test";
import * as reference from "../src/lib/supportReference.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as paths from "../src/lib/publicPaths.ts";
import * as variants from "../src/lib/listingVariantSelection.ts";

// Link text, including the part only screen readers announce.
const words = child => [child].flat(Infinity).map(n => n?.props ? words(n.props.children) : n || "").join("");

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return tree?.props ? [tree, ...nodes(tree.props.children)] : [];
}

async function render({ viewer = null, preview, piece = {}, blocked = false } = {}) {
  const item = {
    id: "desk", title: "Oak & ash", sellerId: "oak", isPrivate: false, status: "ACTIVE", updatedAt: new Date(0),
    stockQuantity: 1, priceCents: 20000, currency: "usd", listingType: "IN_STOCK", photos: [], tags: [], variantGroups: [], ...piece,
  };
  const seller = {
    userId: "maker", ownerAccountActive: true, stripeAccountSupported: true, chargesEnabled: true, acceptingNewOrders: true,
  };
  const Page = loadWithStubs("src/app/listing/[id]/page.tsx", {
    "@/components/BlockReportButton": { default: "report" },
    "@/lib/supportReference": reference,
    "@clerk/nextjs/server": { auth: () => ({ userId: viewer }) },
    "@/lib/userIdentityAccess": { userClerkGate: () => viewer === "missing" ? null : { id: viewer, role: viewer === "admin" ? "ADMIN" : "USER" } },
    "next/headers": { cookies: () => ({ get: () => undefined }) },
    "@/lib/adminPin": { verifyAdminPinCookieValue: () => true },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => ({}) },
    "next/navigation": { notFound: () => { throw new Error("404"); }, permanentRedirect: () => assert.fail("unexpected redirect") },
    "@/lib/publicPaths": paths,
    "@/lib/listingVisibility": loadWithStubs("src/lib/listingVisibility.ts", {
      "@prisma/client": { ListingStatus: { ACTIVE: "ACTIVE", SOLD_OUT: "SOLD_OUT" } },
    }),
    "@/lib/listingVariantSelection": variants,
    "@/lib/listingDetailAccess": { listingActorDetailSource: () => item, listingStaffDetailSource: () => item },
    "@/lib/sellerProfileListingDetailAccess": { sellerListingDetailProfile: () => seller, sellerStaffListingDetailProfile: () => seller },
    "@/lib/blocks": { getBlockedUserIdsFor: () => new Set(blocked ? ["maker"] : []) },
    "@/lib/favoriteAccess": { ownerFavoriteListingIds: () => new Set() },
    "@/lib/sellerRatingSummary": { getSellerRatingMap: () => new Map() },
    "@/lib/listingPublicCatalogAccess": { listingPublicCatalogPage: async () => ({ listings: [] }) },
    "@/lib/db": { prisma: { review: { aggregate: () => ({ _avg: {}, _count: {} }), findMany: () => [] } } },
  }).default;
  const tree = await Page({
    params: Promise.resolve({ id: "desk--oak-ash" }),
    searchParams: Promise.resolve({ preview, buy_now: "1", variant_options: "option", saved: "1", rpage: "2" }),
  });
  const all = nodes(tree);
  return {
    text: all.flatMap(n => n.props.children).filter(child => typeof child === "string").join(""),
    heading: all.find(n => n.type === "h1"),
    support: all.filter(n => n.props.href?.startsWith("/support")),
    reports: all.filter(n => n.type === "report"),
  };
}

test("signed-out public listing visitors can contact support without forwarding the page or its options", async () => {
  for (const status of ["ACTIVE", "SOLD_OUT"]) {
    const { support, reports } = await render({ piece: { status } });
    assert.equal(reports.length, 0);
    assert.equal(support.length, 1, status);
    const [link] = support;
    assert.equal(link.type, "a");
    assert.equal(link.props.href, "/support#topic=other&listingId=desk");
    assert.equal(link.props.target, undefined);
    assert.equal(link.props.rel, "noopener noreferrer");
    assert.equal(link.props.onClick, undefined);
    assert.equal(words(link.props.children), "Report this listing to Support");
  }
});

test("signed-in reports retain their original target and the guest link stays out of private pages and previews", async () => {
  const { reports, support } = await render({ viewer: "buyer" });
  assert.equal(support.length, 0);
  assert.equal(reports.length, 1);
  const report = reports[0].props;
  assert.equal(report.targetType, "LISTING");
  assert.equal(report.targetId, "desk");
  assert.equal(report.targetUserId, "maker");
  assert.equal(report.viewerId, "buyer");
  for (const input of [
    { viewer: "missing" }, { viewer: "maker" }, { viewer: "maker", preview: "1", piece: { status: "DRAFT" } },
    { viewer: "admin", preview: "admin", piece: { status: "PENDING_REVIEW" } },
    { viewer: "buyer", piece: { isPrivate: true, reservedForUserId: "buyer" } },
  ]) assert.equal((await render(input)).support.length, 0);
  for (const input of [
    { piece: { isPrivate: true } }, { piece: { status: "DRAFT" } }, { piece: { archivedAt: new Date(0) } },
    { viewer: "buyer", blocked: true },
  ]) await assert.rejects(render(input), /404/);
});

test("a listing with unsaved variant options stays open without including those choices", async () => {
  const { support } = await render({ piece: {
    variantGroups: [{ id: "finish", name: "Finish", options: [{ id: "walnut", inStock: true }] }],
  } });
  assert.equal(support[0].props.href, "/support#topic=other&listingId=desk");
  assert.equal(support[0].props.target, "_blank");
  assert.equal(support[0].props.rel, "noopener noreferrer");
  assert.match(words(support[0].props.children), /opens in a new tab/);
});

test("an old maker preview link reflects the current listing after approval", async () => {
  const preview = status => render({
    viewer: "maker", preview: "1", piece: { status, rejectionReason: "Fixture hold reason" },
  });
  const pending = await preview("PENDING_REVIEW");
  assert.match(pending.text, /Under review/);
  assert.match(pending.text, /Why it was held: Fixture hold reason/);
  for (const status of ["ACTIVE", "SOLD_OUT", "SOLD", "DRAFT", "HIDDEN", "REJECTED"]) {
    const { text } = await preview(status);
    assert.match(text, /Preview:/, status);
    assert.doesNotMatch(text, /Under review|Fixture hold reason/, status);
    assert.equal(text.includes("It isn't published yet."), ["DRAFT", "HIDDEN", "REJECTED"].includes(status), status);
  }
});

test("public and reserved piece titles can wrap inside the purchase column", async () => {
  for (const piece of [{}, { isPrivate: true, reservedForUserId: "buyer" }]) {
    const { heading } = await render({ viewer: "buyer", piece });
    assert.equal(heading.props.children, "Oak & ash");
    assert.match(heading.props.className, /\bwrap-anywhere\b/);
  }
});
