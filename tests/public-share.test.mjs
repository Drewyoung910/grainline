import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { publicShopLayoutFixture } from "./helpers/public-shop-layout-fixture.mjs";
import * as paths from "../src/lib/publicPaths.ts";
import * as variants from "../src/lib/listingVariantSelection.ts";

function links(tree) {
  if (Array.isArray(tree)) return tree.flatMap(links);
  if (!tree?.props) return [];
  return tree.type === "share" ? [tree.props.url] : links(tree.props.children);
}

const share = { "@/components/PublicShareButton": { default: "share" } };

async function listing({ piece = {}, maker = {}, viewer = null, preview } = {}) {
  const item = { id: "desk", title: "Oak & ash", sellerId: "oak", isPrivate: false, status: "ACTIVE", updatedAt: new Date(0),
    stockQuantity: 1, priceCents: 20000, currency: "usd", listingType: "IN_STOCK", photos: [], tags: [], variantGroups: [], ...piece };
  const seller = { userId: "maker", ownerAccountActive: true, stripeAccountSupported: true,
    chargesEnabled: true, acceptingNewOrders: true, ...maker };
  const Page = loadWithStubs("src/app/listing/[id]/page.tsx", {
    ...share,
    "@clerk/nextjs/server": { auth: () => ({ userId: viewer }) },
    "@/lib/userIdentityAccess": { userClerkGate: () => ({ id: viewer, role: viewer === "admin" ? "ADMIN" : "USER" }) },
    "next/headers": { cookies: () => ({ get: () => undefined }) },
    "@/lib/adminPin": { verifyAdminPinCookieValue: () => true },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => ({}) },
    "next/navigation": { notFound: () => assert.fail("unexpected 404"), permanentRedirect: () => assert.fail("unexpected redirect") },
    "@/lib/publicPaths": paths,
    "@/lib/listingVisibility": loadWithStubs("src/lib/listingVisibility.ts", { "@prisma/client": { ListingStatus: { ACTIVE: "ACTIVE", SOLD_OUT: "SOLD_OUT" } } }),
    "@/lib/listingVariantSelection": variants,
    "@/lib/listingDetailAccess": { listingActorDetailSource: () => item, listingStaffDetailSource: () => item },
    "@/lib/sellerProfileListingDetailAccess": { sellerListingDetailProfile: () => seller, sellerStaffListingDetailProfile: () => seller },
    "@/lib/blocks": { getBlockedUserIdsFor: () => new Set() },
    "@/lib/favoriteAccess": { ownerFavoriteListingIds: () => new Set() },
    "@/lib/sellerRatingSummary": { getSellerRatingMap: () => new Map() },
    "@/lib/listingPublicCatalogAccess": { listingPublicCatalogPage: async () => ({ listings: [] }) },
    "@/lib/checkoutSessionLock": { singleCheckoutLockKey: () => "pending", getCheckoutLock: async () => ({ state: "ready" }) },
    "@/lib/db": { prisma: { review: { aggregate: () => ({ _avg: {}, _count: {} }), findMany: () => [] } } },
  }).default;
  return links(await Page({
    params: { id: "desk--oak-ash" },
    searchParams: { preview, buy_now: "1", variant_options: "option", saved: "1", rpage: "2" },
  }));
}

test("canonical listing excludes purchase options, private pieces, sold stock and previews", async () => {
  const expected = ["https://thegrainline.com/listing/desk--oak-ash"];
  assert.deepEqual(await listing(), expected);
  assert.deepEqual(await listing({ viewer: "maker" }), expected);
  for (const input of [
    { viewer: "buyer", piece: { isPrivate: true, reservedForUserId: "buyer" } },
    { viewer: "admin", preview: "admin" },
    { viewer: "maker", preview: "1" },
    { viewer: "maker", piece: { status: "DRAFT" } },
    { viewer: "maker", maker: { chargesEnabled: false } },
    { maker: { acceptingNewOrders: false } },
    { piece: { status: "SOLD_OUT" } },
    { viewer: "buyer", piece: { stockQuantity: 0 } },
    { piece: { variantGroups: [{ options: [{ inStock: false }] }] } },
  ]) assert.deepEqual(await listing(input), [], JSON.stringify(input));
});

test("canonical profile uses the public name and requires visitor access even for the owner", async () => {
  async function render(owner, visible) {
    const seller = { id: "artificial-shop", displayName: "Oak & Ash", createdAt: new Date(0),
      galleryImageUrls: [], galleryAltTexts: [], featuredListingIds: [], faqs: [], acceptingNewOrders: true };
    return links(await publicShopLayoutFixture(process.cwd(), {
      ...share,
      "@clerk/nextjs/server": { auth: () => ({ userId: owner ? "owner" : null }) },
      "@/lib/userIdentityAccess": { userIdByClerkId: () => ({ id: "owner" }) },
      "@/lib/publicPaths": { ...paths, routeSegmentWithSlug: () => seller.id },
      "@/lib/sellerProfilePublicAccess": {
        sellerPublicProfile: viewer => viewer || visible ? { ...seller, viewerIsOwner: !!viewer } : null,
        sellerPublicViewTarget: () => ({ ownerUserId: "owner" }),
      },
    }));
  }
  const expected = ["https://thegrainline.com/seller/artificial-shop--oak-ash"];
  assert.deepEqual(await render(false, true), expected);
  assert.deepEqual(await render(true, true), expected);
  assert.deepEqual(await render(true, false), []);
});

const url = "https://thegrainline.com/listing/desk--oak-ash";
function actions(t, browser, blog = false) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: browser });
  t.after(() => original ? Object.defineProperty(globalThis, "navigator", original) : delete globalThis.navigator);
  const feedback = [], state = [];
  let index;
  const Button = loadWithStubs(blog ? "src/components/BlogCopyLinkButton.tsx" : "src/components/PublicShareButton.tsx", {
    react: { useState(initial) {
      const n = index++;
      if (!(n in state)) state[n] = initial;
      return [state[n], value => { state[n] = value; }];
    } },
    "@/components/Toast": { useToast: () => ({ toast: (...args) => feedback.push(args) }) },
  }).default;
  const render = () => { index = 0; return Button({ url, label: "Share listing" }); };
  const button = () => blog ? render() : render().props.children[0];
  return { render, button, feedback };
}

test("Share opens only the canonical URL and keeps cancellation silent", async t => {
  const sent = [], copied = [];
  const browser = {
    share: async payload => { sent.push(payload); },
    clipboard: { writeText: async value => copied.push(value) },
  };
  const { button, feedback, render } = actions(t, browser);
  assert.equal(button().props.type, "button");
  assert.equal(button().props["aria-label"], "Share listing");
  await button().props.onClick();
  assert.deepEqual(sent, [{ url }]);
  browser.share = async () => { throw new DOMException("cancel", "AbortError"); };
  await button().props.onClick();
  assert.deepEqual(copied, []);
  assert.deepEqual(feedback, []);
  assert.equal(render().props.children[1], false);
  assert.equal(button().props.disabled, false);
});

test("Share falls back to copying, then a selectable clean link if both fail", async t => {
  const copied = [];
  const browser = { clipboard: { writeText: async value => copied.push(value) } };
  const { button, feedback, render } = actions(t, browser);
  await button().props.onClick();
  browser.share = async () => { throw new DOMException("unsupported", "NotAllowedError"); };
  await button().props.onClick();
  assert.deepEqual(copied, [url, url]);
  assert.equal(feedback.length, 2);
  browser.clipboard.writeText = async () => { throw new Error("blocked"); };
  await button().props.onClick();
  const [alert, input] = render().props.children[1].props.children;
  assert.equal(alert.props.role, "alert");
  assert.equal(input.props.readOnly, true);
  assert.equal(input.props.value, url);
  assert.equal(feedback.length, 2);
});

test("when neither API exists the clean public link can be selected by keyboard", async t => {
  const { button, feedback, render } = actions(t, {});
  await button().props.onClick();
  const [alert, input] = render().props.children[1].props.children;
  assert.equal(alert.props.role, "alert");
  assert.equal(input.props.value, url);
  const select = t.mock.fn();
  input.props.onFocus({ currentTarget: { select } });
  assert.equal(select.mock.callCount(), 1);
  assert.deepEqual(feedback, []);
});

test("the blog Copy link action still prefers copying", async t => {
  t.mock.method(globalThis, "setTimeout", () => {});
  const calls = [];
  const { button } = actions(t, {
    share: async () => calls.push("share"),
    clipboard: { writeText: async value => calls.push(value) },
  }, true);
  await button().props.onClick();
  assert.deepEqual(calls, [url]);
});
