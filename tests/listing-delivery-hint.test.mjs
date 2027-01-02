import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ListingStatus } from "@prisma/client";
import * as listingEdit from "../src/lib/listingEditState.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import * as delivery from "../src/lib/sellerDeliveryReadiness.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { modules, quote } from "./helpers/shipping-quote-route.mjs";

process.env.SHIPPING_RATE_SECRET = "local-delivery-hint-test";
const address = {
  shipFromLine1: "1 Private Street", shipFromCity: "Sample", shipFromState: "TX",
  shipFromPostal: "77777", shipFromCountry: "US", useCalculatedShipping: true,
};
const item = {
  id: "chair", title: "Chair", priceCents: 5000, priceVersion: 1, currency: "usd", description: "",
  sellerId: "shop", seller: { userId: "owner", chargesEnabled: true, stripeAccountSupported: true, ownerAccountActive: true },
  listingType: "MADE_TO_ORDER", stockQuantity: null, variantGroups: [], status: "ACTIVE", isPrivate: false,
  photos: [], materials: [], tags: [], packagedLengthCm: 40, packagedWidthCm: 25,
  packagedHeightCm: 10, packagedWeightGrams: 500,
};
const Marker = () => null;
function findHint(node, type = Marker) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findHint(child, type);
      if (found) return found;
    }
    return null;
  }
  return node.type === type ? node : findHint(node.props?.children, type);
}

async function formHint(listing, params = {}) {
  const page = loadWithStubs(`src/app/dashboard/listings/${listing ? "[id]/edit" : "new"}/page.tsx`, {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@prisma/client": { ListingStatus },
    "node:crypto": crypto,
    "@/lib/sanitize": sanitize,
    "@/lib/ensureSeller": {
      ensureSeller: async () => ({ seller: { id: "shop", userId: "owner", chargesEnabled: true } }),
      existingSellerForEdit: async () => ({ id: "shop", userId: "owner", chargesEnabled: true }),
    },
    "@/lib/listingEditState": listingEdit,
    "@/lib/userIdentityAccess": { userClerkGate: async () => ({ id: "owner" }) },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async () => ({ sellerProfileId: "shop", chargesEnabled: true }) },
    "@/lib/listingOwnerAccess": { listingOwnerEditor: async () => listing ?? {
      ...item, archivedAt: null, reservedForUserId: null, customOrderConversationId: null,
    } },
    "@/components/ListingDeliveryHint": { __esModule: true, default: Marker },
  }).default;
  return findHint(await page({ params: Promise.resolve({ id: "chair" }), searchParams: Promise.resolve(params) }));
}

async function hintFor(seller, listing, params, inspect) {
  const node = await formHint(listing, params);
  assert.ok(node, "ordinary listing form should check delivery");
  const reads = [];
  const hint = loadWithStubs("src/components/ListingDeliveryHint.tsx", {
    ...modules,
    "@/lib/sellerDeliveryReadiness": delivery,
    "@/lib/sellerOwnerPrivateAccess": { sellerOwnerShopSettingsState: async (...ids) => {
      reads.push(ids);
      if (seller instanceof Error) throw seller;
      return seller;
    } },
  }).default;
  const result = await hint(node.props);
  assert.deepEqual(reads, [["shop", "owner"]]);
  if (!result) return "";
  const link = result.props.children.find(child => child?.props?.href);
  inspect?.(link.props);
  const url = new URL(link.props.href, "https://example.test");
  assert.equal(url.origin + url.pathname, "https://example.test/dashboard/seller");
  assert.equal(url.search, listing ? "?section=shipping&from=listing" : "?section=shipping");
  assert.equal(link.props.rel, "noopener noreferrer");
  assert.equal(link.props.prefetch, false);
  assert.equal(link.props.target, "_blank");
  const html = renderToStaticMarkup(result);
  assert.doesNotMatch(html, /Private Street|77777|Sample|read error/);
  return html;
}

async function rates(seller, listing) {
  const response = await quote([{ listing }], { mode: "single", listingId: listing.id, quantity: 1 }, { seller });
  assert.equal(response.status, 200);
  return response.rates;
}

test("new listings advise a maker with no usable delivery method before the buyer gets an empty quote", async () => {
  const seller = { ...address, shipFromCity: null, shippingFlatRateCents: 500001, freeShippingOverCents: 1 };
  assert.deepEqual(await rates(seller, item), []);
  assert.match(await hintFor(seller), /flat rate.*pickup.*ship-from/i);
  assert.match(await hintFor(address), /weight, length, width, and height/);
  assert.equal(await hintFor({ ...address, defaultPkgWeightGrams: 100,
    defaultPkgLengthCm: 20, defaultPkgWidthCm: 12, defaultPkgHeightCm: 7 }), "");
});

test("new and copied pieces with usable defaults need only the missing shipping origin for live rates", async () => {
  const shop = { ...address, shipFromCity: null, freeShippingOverCents: 1,
    defaultPkgLengthCm: 40, defaultPkgWidthCm: 25, defaultPkgHeightCm: 10, defaultPkgWeightGrams: 500 };
  const blank = { ...item, packagedLengthCm: null, packagedWidthCm: null, packagedHeightCm: null, packagedWeightGrams: null };
  const fixed = { ...shop, shipFromCity: "Sample" };
  assert.deepEqual(await rates(shop, blank), []);
  assert.ok((await rates(fixed, blank)).length);
  for (const params of [{}, { copyText: item.id, fromShop: item.sellerId }]) {
    let href;
    const message = await hintFor(shop, undefined, params, link => { href = link.href; });
    assert.match(message, /shop defaults.*all four measurements/i);
    assert.match(message, /complete your ship-from address/i);
    assert.doesNotMatch(message, /saved package|enter the packed|and packed measurements/i);
    assert.equal(href, "/dashboard/seller?section=shipping#ship-from");
    assert.equal(await hintFor(fixed, undefined, params), "");
    for (const fallback of [{ allowLocalPickup: true }, { shippingFlatRateCents: 0 }, { shippingFlatRateCents: 900 }]) {
      assert.equal(await hintFor({ ...shop, ...fallback }, undefined, params), "");
    }
    for (const defaultPkgHeightCm of [null, 1001]) {
      const hint = await hintFor({ ...shop, defaultPkgHeightCm }, undefined, params);
      assert.match(hint, /packed height/);
      assert.doesNotMatch(hint, /all four measurements|width|length|weight/);
    }
  }
});

test("calculate each missing measurement from this piece and the corresponding shop default", async () => {
  const seller = { ...address, defaultPkgWeightGrams: 900, useCalculatedShipping: false };
  const listing = { ...item, packagedWeightGrams: null, packagedHeightCm: null };
  assert.deepEqual(await rates(seller, listing), []);
  const hint = await hintFor(seller, listing);
  assert.match(hint, /height/);
  assert.doesNotMatch(hint, /weight|length|width/);
  const complete = { ...seller, defaultPkgHeightCm: 15 };
  assert.ok((await rates(complete, listing)).length);
  assert.equal(await hintFor(complete, listing), "");
});

test("pickup, flat rates including zero and eligible made-to-order packages need no extra warning", async () => {
  for (const seller of [
    { ...address, shipFromState: null, allowLocalPickup: true },
    { ...address, shipFromLine1: null, shippingFlatRateCents: 0 },
    { ...address, shipFromCity: null, shippingFlatRateCents: 500000 },
    address,
  ]) {
    assert.ok((await rates(seller, item)).length);
    assert.equal(await hintFor(seller, item), "");
  }
});

test("shop defaults cannot mask a listing measurement outside the single-label limit", async () => {
  const seller = { ...address, defaultPkgLengthCm: 30 };
  const listing = { ...item, listingType: "IN_STOCK", stockQuantity: 1, packagedLengthCm: 1001 };
  assert.deepEqual(await rates(seller, listing), []);
  assert.match(await hintFor(seller, listing), /length/);
});

test("private pieces skip the delivery read, and unavailable settings do not imply missing setup", async () => {
  assert.equal(await formHint({ ...item, isPrivate: true }), null);
  for (const missing of [null, new Error("read error")]) {
    const hint = await hintFor(missing, item);
    assert.match(hint, /check delivery settings/);
    assert.doesNotMatch(hint, /flat rate|pickup required/);
  }
});

test("package review checks each saved measurement for calculated rates even with pickup and backup", async () => {
  const shop = { ...address, shippingFlatRateCents: 800, allowLocalPickup: true, defaultPkgLengthCm: 7 };
  const listing = { ...item, packagedLengthCm: null, packagedHeightCm: null };
  assert.equal(await hintFor(shop, listing), "");
  const review = { setup: "packages", packagePage: "1" };
  const message = await hintFor(shop, listing, review);
  assert.match(message, /height/);
  assert.doesNotMatch(message, /length/);
  assert.match(await hintFor(shop, item, review), /all four measurements/i);
  assert.match(await hintFor({ ...shop, shipFromCity: null }, item, review), /ship-from address/);
  assert.match(await hintFor({ ...shop, useCalculatedShipping: false }, item, review), /flat rate/i);
  const free = await hintFor({ ...shop, useCalculatedShipping: false, shippingFlatRateCents: 0 }, item, review);
  assert.match(free, /free shipping/);
  assert.doesNotMatch(free, /flat rate/);
  assert.doesNotMatch(await hintFor(shop, item, review), /amber-/);
  assert.match(await hintFor(null, item, review), /check delivery settings/i);
});

test("missing or unusable shop defaults cannot be fixed by leaving the field blank", async () => {
  const seller = { ...address, shipFromCountry: null, defaultPkgHeightCm: 1001 };
  const listing = { ...item, packagedHeightCm: null };
  assert.deepEqual(await rates(seller, listing), []);
  for (const height of [null, 1001]) {
    const message = await hintFor({ ...seller, defaultPkgHeightCm: height }, listing);
    assert.match(message, /packed height.*set a shop default/);
    assert.doesNotMatch(message, /leave.*blank|clear|1001/);
  }
  const corrected = { ...seller, defaultPkgHeightCm: 12 };
  assert.ok((await rates(corrected, listing)).length);
  assert.equal(await hintFor(corrected, listing), "");
});

test("only suggest clearing an invalid override when the matching default can be used", async () => {
  const seller = { ...address, defaultPkgWidthCm: 30, defaultPkgHeightCm: null };
  const listing = { ...item, packagedWidthCm: 1001, packagedHeightCm: null };
  const message = await hintFor(seller, listing);
  assert.match(message, /packed height.*set a shop default/);
  assert.match(message, /Correct the packed width or clear/);
  assert.doesNotMatch(message, /1001|30|clear.*height/);
  const cleared = { ...listing, packagedWidthCm: null };
  assert.deepEqual(await rates(seller, cleared), []);
  assert.ok((await rates(seller, { ...cleared, packagedHeightCm: 15 })).length);
});

test("a saved oversized measurement still wins after setting a shop default", async () => {
  const oversized = { ...item, packagedHeightCm: 1001 };
  const withDefault = { ...address, defaultPkgHeightCm: 12 };
  const cleared = { ...oversized, packagedHeightCm: null };
  for (const [seller, listing, expected] of [
    [address, oversized, false], [withDefault, oversized, false],
    [withDefault, cleared, true], [address, item, true],
  ]) {
    const line = { listing, quantity: 1, priceCents: item.priceCents, priceVersion: item.priceVersion, variantKey: "" };
    const cart = await quote([line], { mode: "cart", sellerId: item.sellerId }, { seller });
    assert.equal(cart.status, 200);
    assert.equal(cart.rates.length > 0, expected);
    assert.equal((await rates(seller, listing)).length > 0, expected);
  }
  assert.match(await hintFor(withDefault, oversized), /Correct the packed height or clear/);
  for (const height of [null, 1001]) {
    const message = await hintFor({ ...address, defaultPkgHeightCm: height }, oversized);
    assert.match(message, /Correct the packed height on this listing/);
    assert.doesNotMatch(message, /set a shop default|clear|1001/);
  }
});

test("package review distinguishes missing, unusable, and defaultable fields", async () => {
  const seller = { ...address, allowLocalPickup: true, defaultPkgLengthCm: 32, defaultPkgWidthCm: 1001 };
  const listing = { ...item, packagedHeightCm: null, packagedLengthCm: 1001, packagedWidthCm: 1001 };
  assert.equal(await hintFor(seller, listing), "");
  const message = await hintFor(seller, listing, { setup: "packages", packagePage: "1" });
  assert.match(message, /Correct the packed width on this listing/);
  assert.match(message, /packed height for one item or set a shop default/);
  assert.match(message, /Correct the packed length or clear that field/);
});

test("a complete saved parcel with no delivery method directs the maker to the missing origin", async () => {
  // One dimension comes from the shop, the other three from this listing.
  const listing = { ...item, packagedHeightCm: null };
  const shop = { ...address, defaultPkgHeightCm: 12, shipFromCity: " ", freeShippingOverCents: 1 };
  const line = { listing, quantity: 1, priceCents: item.priceCents, priceVersion: item.priceVersion, variantKey: "" };
  for (const [seller, available] of [[shop, false], [{ ...shop, shipFromCity: "Sample" }, true]]) {
    for (const request of [
      { mode: "single", listingId: listing.id, quantity: 1 },
      { mode: "cart", sellerId: listing.sellerId },
    ]) {
      const result = await quote([line], request, { seller });
      assert.equal(result.status, 200);
      assert.equal(result.rates.length > 0, available);
      assert.equal(result.calls.some(Array.isArray), available);
    }
    const html = await hintFor(seller, listing);
    if (available) assert.equal(html, "");
    else {
      assert.match(html, /saved package has all four measurements/i);
      assert.match(html, /complete your ship-from address/i);
      assert.doesNotMatch(html, /enter the packed|set a shop default|and packed measurements/i);
      assert.equal(html.match(/role="status"/g)?.length, 1);
    }
  }
  for (const alternative of [{ allowLocalPickup: true }, { shippingFlatRateCents: 0 }]) {
    assert.equal(await hintFor({ ...shop, ...alternative }, listing), "");
  }
  const incomplete = await hintFor({ ...shop, defaultPkgHeightCm: null }, listing);
  assert.match(incomplete, /ship-from address and packed measurements/);
  assert.doesNotMatch(incomplete, /all four measurements/);
});

test("a missing ship-from address does not hide the saved package fields that need attention", async () => {
  const shop = { ...address, shipFromCity: null, defaultPkgLengthCm: 32, defaultPkgWidthCm: 1001 };
  const piece = { ...item, packagedLengthCm: 1001, packagedWidthCm: 1001, packagedHeightCm: null };
  for (const [listing, params] of [
    [piece, {}],
    [piece, { setup: "packages" }],
    [{ ...piece, status: "DRAFT" }, { setup: "draft-package" }],
  ]) {
    const message = await hintFor(shop, listing, params, link => assert.match(link.href, /#ship-from$/));
    assert.match(message, /flat rate.*local pickup.*ship-from/);
    assert.match(message, /packed height for one item or set a shop default/);
    assert.match(message, /Correct the packed width on this listing/);
    assert.match(message, /Correct the packed length or clear that field/);
    assert.doesNotMatch(message, /weight|all four measurements|1001/);
    assert.equal(message.match(/role="status"/g)?.length, 1);
  }
  const fixedOrigin = { ...shop, shipFromCity: "Sample" };
  const fixedPackage = { ...piece, packagedLengthCm: null, packagedWidthCm: 25, packagedHeightCm: 10 };
  assert.deepEqual(await rates(fixedOrigin, piece), []);
  assert.deepEqual(await rates(shop, fixedPackage), []);
  assert.ok((await rates(fixedOrigin, fixedPackage)).length);
  for (const fallback of [{ allowLocalPickup: true }, { shippingFlatRateCents: 0 }]) {
    assert.equal(await hintFor({ ...shop, ...fallback }, piece), "");
  }
});

test("a package review reopened after switching to pickup still explains what live rates need", async () => {
  const shop = { ...address, allowLocalPickup: true, shippingFlatRateCents: null, shipFromCity: null };
  const listing = { ...item, packagedHeightCm: null };
  const fixedOrigin = { ...shop, shipFromCity: "Sample" };
  const withHeight = { ...fixedOrigin, defaultPkgHeightCm: 10 };
  for (const seller of [shop, fixedOrigin]) {
    assert.deepEqual((await rates(seller, listing)).map(rate => rate.objectId), ["pickup"]);
  }
  assert.ok((await rates(withHeight, listing)).some(rate => rate.objectId !== "pickup"));
  assert.equal(await hintFor(shop, listing), "");
  for (const [piece, params] of [
    [listing, { setup: "packages", packagePage: "2" }],
    [{ ...listing, status: "DRAFT" }, { setup: "draft-package" }],
  ]) {
    let href;
    const message = await hintFor(shop, piece, params, link => { href = link.href; });
    assert.match(message, /offers pickup.*ship-from address.*packed height/);
    assert.doesNotMatch(message, /amber-|weight|width|length/);
    assert.equal(href, "/dashboard/seller?section=shipping&from=listing#ship-from");
  }
  const complete = await hintFor({ ...shop, defaultPkgHeightCm: 10 }, listing, { setup: "packages" });
  assert.match(complete, /offers pickup.*ship-from address/);
  assert.doesNotMatch(complete, /packed height|amber-/);
});

test("saved package links focus the missing address without sending draft or listing data", async () => {
  const draft = { ...item, status: "DRAFT", title: "Walnut stool" };
  for (const [shop, piece, params, hash] of [
    [{ ...address, shipFromCity: null }, draft, { setup: "draft-package" }, "#ship-from"],
    [{ ...address, shipFromLine1: "" }, item, {}, "#ship-from"],
    [{ ...address, shipFromPostal: null, shippingFlatRateCents: 500 }, item, { setup: "packages" }, "#ship-from"],
    [address, { ...item, packagedLengthCm: null }, {}, ""],
    [null, item, {}, ""],
    [new Error("read error"), item, {}, ""],
    [{ ...address, shipFromCity: null }, undefined, {}, ""],
  ]) {
    let link;
    await hintFor(shop, piece, params, props => { link = props; });
    assert.equal(new URL(link.href, "https://example.test").hash, hash);
  }
});

test("edit offers recent sizes only when the owner's calculated parcel needs dimensions", async () => {
  const blank = { ...item, packagedLengthCm: null, packagedWidthCm: null, packagedHeightCm: null,
    reservedForUserId: null, customOrderConversationId: null };
  const recent = [{ lengthIn: 12, widthIn: 9, heightIn: 5 }];
  const reads = [];
  const offer = async (shop, patch = {}, params = {}) => {
    const node = await formHint({ ...blank, ...patch }, params);
    if (!node) return null;
    const hint = loadWithStubs("src/components/ListingDeliveryHint.tsx", {
      ...modules,
      "@/lib/sellerDeliveryReadiness": delivery,
      "@/lib/sellerOwnerPrivateAccess": { sellerOwnerShopSettingsState: async () => shop },
      "@/lib/listingOwnerAccess": { listingOwnerRecentPackageSizes: async (...args) => {
        reads.push(args);
        return recent;
      } },
      "@/components/ReusePackageSize": { default: Marker },
    });
    const tree = await hint.default(node.props);
    const sizes = findHint(tree, hint.RecentPackageSizes);
    return sizes ? sizes.type(sizes.props) : null;
  };
  const review = { setup: "packages" };
  for (const patch of [
    { packagedLengthCm: 1 }, { packagedWidthCm: 0 }, { packagedHeightCm: 2 },
    { isPrivate: true }, { sellerId: "different" }, { reservedForUserId: "buyer" },
    { customOrderConversationId: "custom" }, { status: "SOLD" },
  ]) assert.equal(await offer(address, patch, review), null);
  for (const shop of [
    null, { ...address, allowLocalPickup: true, shipFromCity: null },
    { ...address, shippingFlatRateCents: 0, useCalculatedShipping: false },
    { ...address, shippingFlatRateCents: 800, useCalculatedShipping: false },
    { ...address, defaultPkgLengthCm: 12, defaultPkgWidthCm: 9, defaultPkgHeightCm: 5 },
  ]) assert.equal(await offer(shop, { packagedWeightGrams: null }, review), null);
  assert.deepEqual(reads, []);
  const withPickup = { ...address, allowLocalPickup: true, shippingFlatRateCents: 700 };
  for (const result of [
    await offer(address), await offer(withPickup), await offer(withPickup, {}, review),
    await offer(address, { status: "DRAFT", packagedWeightGrams: null }, { setup: "draft-package" }),
  ]) {
    assert.ok(result, "blank calculated parcel should offer recent sizes");
    assert.equal(result.type, Marker);
    assert.deepEqual(result.props, { viewerId: "clerk", recent });
  }
  assert.deepEqual(reads, Array(4).fill(["owner", "shop"]));
});
