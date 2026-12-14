import assert from "node:assert/strict";
import test from "node:test";
import { ListingStatus } from "@prisma/client";
import * as crypto from "node:crypto";
import * as fulfillmentDays from "../src/lib/listingFulfillmentDays.ts";
import * as rawError from "../src/lib/prismaRawSqlError.ts";
import * as editState from "../src/lib/listingEditState.ts";
import * as listingEditorInput from "../src/lib/listingEditorInput.ts";
import * as listingPrice from "../src/lib/listingPrice.ts";
import * as listingMaterials from "../src/lib/listingMaterials.ts";
import * as listingPackageInput from "../src/lib/listingPackageInput.ts";
import * as stockMutation from "../src/lib/listingStockMutation.ts";
import * as listingVariants from "../src/lib/listingVariants.ts";
import * as money from "../src/lib/money.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function findAction(node, prop = "action") {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findAction(child, prop);
      if (found) return found;
    }
    return null;
  }
  if (node.props?.[prop]) return node.props[prop];
  return findAction(node.props?.children, prop);
}

function formWith(fields) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

async function loadEditAction({ listing, currentStock = listing.stockQuantity, aiApproved = true, stock = {}, checkoutClear = true, writeError, publish, cacheFailures }) {
  const statusWrites = [];
  const contentUpdates = [];
  let currentStatus = listing.status;
  let savedStock = currentStock;
  let currentUpdatedAt = listing.updatedAt;
  const client = {
    listing: { update: async () => ({ title: listing.title, updatedAt: new Date(0) }) },
    listingVariantGroup: { deleteMany: async () => ({}), create: async () => ({}) },
    photo: { deleteMany: async () => ({}), updateMany: async () => ({ count: 1 }), create: async () => ({}) },
  };
  const prisma = {
    $transaction: (fn) => fn(client),
    photo: { findMany: async () => [] },
    listing: {
      findFirst: async () => listing,
      findUnique: async () => ({ status: listing.status, title: listing.title }),
      findUniqueOrThrow: async () => ({ listingType: listing.listingType, stockQuantity: currentStock, isPrivate: listing.isPrivate }),
      updateMany: async (write) => { statusWrites.push(write); return { count: 1 }; },
    },
  };
  const ownerState = () => ({
    ...listing,
    status: currentStatus,
    stockQuantity: savedStock,
    updatedAt: currentUpdatedAt,
  });
  const page = loadWithStubs("src/app/dashboard/listings/[id]/edit/page.tsx", {
    "node:crypto": crypto,
    "@/app/seller/[id]/shop/actions": { publishListingAction: publish },
    "next/cache": { revalidatePath() { if (cacheFailures) throw Error("cache unavailable"); } },
    "@/lib/serverErrorLogger": { logServerError: (_, info) => cacheFailures?.push(info.source) },
    "@prisma/client": { ListingStatus },
    "next/navigation": {
      notFound: () => { throw new Error("not found"); },
      redirect: (path) => { throw new Error(`redirect:${path}`); },
    },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-1" }) },
    "@/lib/db": { prisma },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/userIdentityAccess": { userClerkGate: async () => ({ id: "user-1", banned: false, deletedAt: null }) },
    "@/lib/sellerProfileOwnerAccess": {
      sellerOwnerCore: async () => ({ sellerProfileId: "seller-1", chargesEnabled: true, displayName: "Oak Shop" }),
      sellerOwnerListingReview: async () => ({ sellerProfileId: "seller-1", totalListingCount: 3 }),
    },
    "@/lib/dbUserContext": {
      withDbUserContext: async (_userId, operation) => operation(client),
    },
    "@/lib/listingOwnerAccess": {
      listingHasNoOpenCheckout: async () => checkoutClear,
      listingOwnerEditor: async () => ownerState(),
      listingOwnerActionState: async () => ownerState(),
      listingOwnerAiReviewContext: async () => ({
        sellerProfileId: listing.sellerId,
        listingUpdatedAt: currentUpdatedAt,
        recentTitles: [],
        photoUrls: listing.photos.map((photo) => photo.url),
      }),
      updateListingOwnerContent: async (_tx, input) => {
        if (writeError) throw writeError;
        contentUpdates.push(input);
        const requiresReview =
          currentStatus === ListingStatus.ACTIVE || currentStatus === ListingStatus.SOLD_OUT;
        currentUpdatedAt = new Date(currentUpdatedAt.getTime() + 1);
        if (requiresReview) currentStatus = ListingStatus.PENDING_REVIEW;
        return {
          applied: true,
          title: input.title,
          updatedAt: currentUpdatedAt,
          requiresReview,
          approvedStatus: editState.approvedListingStatus(input.expectedStatus, {
            listingType: input.listingType,
            stockQuantity: input.expectedListingType === input.listingType ? currentStock : input.stockQuantity,
            isPrivate: listing.isPrivate,
          }),
        };
      },
      listingOwnerTransition: async (_userId, input) => {
        currentStatus = input.operation === "RETURN_TO_DRAFT" ? ListingStatus.DRAFT : currentStatus;
        return true;
      },
    },
    "@/lib/listingAiReviewTransition": {
      applyVersionBoundListingAiReviewTransition: async (_userId, input) => {
        statusWrites.push({
          where: { stockQuantity: currentStock },
          data: { status: input.status },
        });
        currentStatus = input.status;
        return true;
      },
    },
    "@/lib/listingEditState": editState,
    "@/lib/prismaRawSqlError": rawError,
    "@/lib/listingFulfillmentDays": fulfillmentDays,
    "@/lib/listingPrice": listingPrice,
    "@/lib/listingMaterials": listingMaterials,
    "@/lib/listingPackageInput": listingPackageInput,
    "@/lib/listingStockMutation": { ...stockMutation, lockListingStock: async () => listing, ...stock },
    "@/lib/listingVariants": listingVariants,
    "@/lib/money": money,
    "@/lib/sanitize": sanitize,
    "@/lib/listingEditorInput": listingEditorInput,
    "@/lib/photoAltTextBackfill": { backfillEmptyAltTexts: async () => {} },
    "@/lib/publicPaths": { publicListingPath: (id) => `/listing/${id}` },
    "@/lib/ai-review": {
      reviewListingWithAI: async () => ({ approved: aiApproved, flags: [], confidence: 0.99, reason: "", altTexts: [] }),
    },
  });
  const tree = await page.default({ params: Promise.resolve({ id: listing.id }), searchParams: Promise.resolve({}) });
  const save = findAction(tree);
  const revision = findAction(tree, "revision");
  const stockRevision = findAction(tree, "stockRevision");
  assert.match(revision, /^[a-f0-9]{64}$/);
  return {
    action: (prev, form) => {
      form.append("editorRevision", revision);
      form.append("editorStockRevision", stockRevision);
      return save(prev, form);
    },
    statusWrites,
    contentUpdates,
    reserveStock() { savedStock -= 1; },
    changeSavedListing(patch) {
      if ("stockQuantity" in patch) savedStock = patch.stockQuantity;
      if ("status" in patch) currentStatus = patch.status;
      Object.assign(listing, patch);
      currentUpdatedAt = new Date(currentUpdatedAt.getTime() + 1);
    },
  };
}

const baseListing = {
  id: "listing-1",
  sellerId: "seller-1",
  title: "Walnut desk",
  description: "A desk",
  priceCents: 10_000,
  currency: "usd",
  status: ListingStatus.DRAFT,
  isPrivate: false,
  archivedAt: null,
  rejectionReason: null,
  listingType: "MADE_TO_ORDER",
  stockQuantity: null,
  priceVersion: 1,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  tags: [],
  materials: [],
  photos: [],
  variantGroups: [],
};

const validForm = {
  publish: "false", category: "", materials: "", metaDescription: "",
  processingTimeMinDays: "", processingTimeMaxDays: "",
  photoManifestJson: "[]", tagsJson: "[]", productLengthIn: "", productWidthIn: "", productHeightIn: "",
  pkgLengthIn: "", pkgWidthIn: "", pkgHeightIn: "", pkgWeightLb: "",
  variantGroupsJson: "[]", title: "Walnut desk", description: "A desk", price: "100", listingType: "MADE_TO_ORDER" };

test("a private custom listing with no photos can be saved, because photos are optional for it", async () => {
  const { action } = await loadEditAction({ listing: { ...baseListing, isPrivate: true, reservedForUserId: "buyer", customOrderConversationId: "thread" } });
  await assert.rejects(action(null, formWith(validForm)), /redirect:\/dashboard\/listings\/listing-1\/edit\?saved=1/);
});

test("a predecessor rejecting a photo-free custom edit gives recovery advice without swallowing other errors", async () => {
  const listing = { ...baseListing, isPrivate: true, reservedForUserId: "buyer", customOrderConversationId: "thread" };
  const writeError = { name: "PrismaClientKnownRequestError", clientVersion: "7", code: "P2010", meta: { code: "22023" } };
  const { action, statusWrites } = await loadEditAction({ listing, writeError });
  assert.match((await action(null, formWith(validForm))).error, /Add a photo/);
  writeError.meta.code = "42501";
  await assert.rejects(action(null, formWith(validForm)), error => error === writeError);
  assert.equal(statusWrites.length, 0);
});

test("a public listing still needs a photo", async () => {
  const { action } = await loadEditAction({ listing: baseListing });
  const result = await action(null, formWith(validForm));
  assert.equal(result.ok, false);
  assert.match(result.error, /photo/);
});

const soldOutInStock = {
  ...baseListing,
  status: ListingStatus.SOLD_OUT,
  listingType: "IN_STOCK",
  stockQuantity: 0,
  photos: [{ id: "photo-1", url: "https://cdn.example/a.jpg", originalUrl: null, altText: null }],
};
const photo = { id: "photo-1", url: "https://cdn.example/a.jpg", originalUrl: "https://cdn.example/a.jpg", altText: "" };
const inStockForm = { ...validForm, shipsWithinDays: "", listingType: "IN_STOCK", stockQuantity: "0", photoManifestJson: JSON.stringify([photo]) };

test("changing type cannot discard another tab’s inventory change or skip a missing receipt lock", async () => {
  const listing = { ...soldOutInStock, stockQuantity: 2, status: ListingStatus.ACTIVE };
  const form = () => formWith({ ...validForm, photoManifestJson: JSON.stringify([photo]) });
  const first = await loadEditAction({ listing, stock: { prepareListingStockMutation: assert.fail } });
  first.changeSavedListing({ stockQuantity: 8 });
  assert.match((await first.action(null, form())).error, /check stock/);
  assert.equal(first.contentUpdates.length, 0);
  const second = await loadEditAction({ listing, stock: { prepareListingStockMutation: async () => null } });
  assert.match((await second.action(null, form())).error, /confirm stock/);
  assert.equal(second.contentUpdates.length, 0);
});

test("a reservation that leaves updatedAt unchanged protects stock before and during conversion", async () => {
  const listing = { ...soldOutInStock, stockQuantity: 3, status: ListingStatus.ACTIVE };
  const form = () => formWith({ ...validForm, photoManifestJson: JSON.stringify([photo]) });
  for (const beforeRead of [true, false]) {
    const subject = await loadEditAction({
      listing,
      stock: {
        prepareListingStockMutation: beforeRead ? assert.fail : async () => ({
          listing: { ...listing, stockQuantity: 2 }, replayed: false,
        }),
        recordListingStockMutation: assert.fail,
      },
    });
    if (beforeRead) subject.reserveStock();
    assert.match((await subject.action(null, form())).error, /check stock/);
    assert.equal(subject.contentUpdates.length, 0);
  }
});

test("sold-out conversion waits for checkout and only reopens a public piece after approval", async () => {
  for (const [isPrivate, checkoutClear] of [[false, false], [false, true], [true, true]]) {
    const listing = { ...soldOutInStock, isPrivate };
    const receipts = [];
    const { action, contentUpdates, statusWrites } = await loadEditAction({
      listing, checkoutClear,
      stock: {
        prepareListingStockMutation: async () => ({ listing, replayed: false }),
        recordListingStockMutation: async (_, __, data) => receipts.push(data),
      },
    });
    const save = action(null, formWith({ ...validForm, photoManifestJson: JSON.stringify([photo]) }));
    if (!checkoutClear) {
      assert.match((await save).error, /checkout/);
      assert.equal(contentUpdates.length + receipts.length + statusWrites.length, 0);
    } else {
      await assert.rejects(save, /redirect:/);
      assert.deepEqual(receipts, [{ listingType: "MADE_TO_ORDER", stockQuantity: null }]);
      assert.equal(statusWrites[0].data.status, isPrivate ? ListingStatus.SOLD_OUT : ListingStatus.ACTIVE);
    }
  }
});

test("stock restored before the edit commits brings the listing back to ACTIVE", async () => {
  const { action, statusWrites } = await loadEditAction({ listing: soldOutInStock, currentStock: 1 });
  await assert.rejects(action(null, formWith(inStockForm)), /redirect:/);
  assert.equal(statusWrites.length, 1);
  assert.equal(statusWrites[0].data.status, ListingStatus.ACTIVE);
  assert.equal(statusWrites[0].where.stockQuantity, 1);
});

test("an approved edit keeps a listing with no stock sold out", async () => {
  const { action, statusWrites } = await loadEditAction({ listing: soldOutInStock, currentStock: 0 });
  await assert.rejects(action(null, formWith(inStockForm)), /redirect:/);
  assert.equal(statusWrites[0].data.status, ListingStatus.SOLD_OUT);
});

test("an active listing whose stock ran out before the edit comes back sold out", async () => {
  const { action, statusWrites } = await loadEditAction({
    listing: { ...soldOutInStock, status: ListingStatus.ACTIVE, stockQuantity: 1 },
    currentStock: 0,
  });
  await assert.rejects(action(null, formWith(inStockForm)), /redirect:/);
  assert.equal(statusWrites[0].data.status, ListingStatus.SOLD_OUT);
});

test("a sold-out private custom listing is not reopened by restored stock", async () => {
  const { action, statusWrites } = await loadEditAction({
    listing: { ...soldOutInStock, isPrivate: true },
    currentStock: 1,
  });
  await assert.rejects(action(null, formWith(inStockForm)), /redirect:/);
  assert.equal(statusWrites[0].data.status, ListingStatus.SOLD_OUT);
});

test("an edit page left open too long says to reload, not to check the device clock", async () => {
  const { action } = await loadEditAction({
    listing: { ...baseListing, photos: soldOutInStock.photos },
    stock: {
      prepareListingStockMutation: async () => {
        throw new stockMutation.StockMutationExpired("mutation-1", 0);
      },
    },
  });
  const result = await action(null, formWith({ ...inStockForm, stockQuantity: "3" }));
  assert.equal(result.ok, false);
  assert.doesNotMatch(result.error, /clock/);
  assert.match(result.error, /[Rr]eload/);
});

test("saving a live listing lands on its page with a saved confirmation", async () => {
  const { action } = await loadEditAction({
    listing: { ...soldOutInStock, status: ListingStatus.ACTIVE, stockQuantity: 2 },
    currentStock: 2,
  });
  await assert.rejects(action(null, formWith(inStockForm)), /redirect:\/listing\/listing-1\?saved=1/);
});

test("listing edits convert package inches and pounds back to storage units", async () => {
  const { action, contentUpdates } = await loadEditAction({
    listing: { ...baseListing, isPrivate: true, reservedForUserId: "buyer", customOrderConversationId: "thread" },
  });
  await assert.rejects(
    action(null, formWith({
      ...validForm,
      pkgLengthIn: "24",
      pkgWidthIn: "12.3",
      pkgHeightIn: "8",
      pkgWeightLb: "5.5",
    })),
    /redirect:/,
  );
  assert.equal(contentUpdates.length, 1);
  assert.equal(contentUpdates[0].packagedLengthCm, 60.96);
  assert.equal(contentUpdates[0].packagedWidthCm, 31.24);
  assert.equal(contentUpdates[0].packagedHeightCm, 20.32);
  assert.equal(contentUpdates[0].packagedWeightGrams, 2495);
});

test("invalid listing package values return an inline action error before mutation", async () => {
  for (const [field, value] of [
    ["pkgLengthIn", "-1"],
    ["pkgWidthIn", "Infinity"],
    ["pkgHeightIn", "240.1"],
    ["pkgWeightLb", "500.1"],
  ]) {
    const { action, contentUpdates } = await loadEditAction({
      listing: { ...baseListing, isPrivate: true, reservedForUserId: "buyer", customOrderConversationId: "thread" },
    });
    const result = await action(null, formWith({ ...validForm, [field]: value }));
    assert.equal(result.ok, false);
    assert.match(result.error, /Package|finite|between/);
    assert.equal(contentUpdates.length, 0);
  }
});

test("invalid variant submissions never reach the listing content write", async () => {
  const { action, contentUpdates, statusWrites } = await loadEditAction({ listing: { ...baseListing, isPrivate: true, reservedForUserId: "buyer", customOrderConversationId: "thread" } });
  for (const raw of [null, "{", '[{"name":"Wood","options":[]}]',
    '[{"name":"Wood","options":[{"label":"Oak","priceAdjustCents":-10000,"inStock":true}]}]']) {
    const form = formWith(validForm);
    if (raw === null) form.delete("variantGroupsJson");
    else form.set("variantGroupsJson", raw);
    const result = await action(null, form);
    assert.equal(result.ok, false);
    assert.match(result.error, /variant/i);
  }
  assert.deepEqual(contentUpdates, []);
  assert.deepEqual(statusWrites, []);
});

test("another tab's price, photos or packing edits survive a stale content save", async () => {
  for (const edit of [{ priceCents: 12000 }, { packagedWeightGrams: 1500 },
    { photos: soldOutInStock.photos }, { tags: ["oak"] }]) {
    const { action, changeSavedListing, contentUpdates } = await loadEditAction({
      listing: { ...baseListing, isPrivate: true, reservedForUserId: "buyer", customOrderConversationId: "thread" },
    });
    changeSavedListing(edit);
    const result = await action(null, formWith(validForm));
    assert.equal(result.ok, false);
    assert.match(result.error, /changed/i);
    assert.deepEqual(contentUpdates, []);
  }
});

test("a stock-only refresh does not block content saves or write a quantity", async () => {
  const { action, changeSavedListing, contentUpdates } = await loadEditAction({
    listing: { ...soldOutInStock, status: ListingStatus.DRAFT, stockQuantity: 2 },
  });
  changeSavedListing({ stockQuantity: 1 });
  await assert.rejects(action(null, formWith(inStockForm)), /redirect:/);
  assert.equal(contentUpdates[0].stockQuantity, null);
  assert.equal(contentUpdates[0].expectedUpdatedAt.getTime(), 1);
});

test("damaged edit payloads never clear photos, tags or packaging", async () => {
  const { action, contentUpdates } = await loadEditAction({
    listing: { ...soldOutInStock, isPrivate: true, tags: ["oak"], packagedWeightGrams: 2000 },
  });
  for (const field of ["publish", "description", "category", "metaDescription", "materials", "shipsWithinDays", "photoManifestJson", "tagsJson", "productLengthIn", "pkgWeightLb"]) {
    for (const missing of [true, false]) {
      const form = formWith(inStockForm);
      if (missing) form.delete(field);
      else form.append(field, form.get(field));
      assert.equal((await action(null, form)).ok, false);
    }
  }
  for (const photos of [[photo, photo], [{ ...photo, id: "wrong" }], [{ ...photo, altText: {} }]]) {
    const result = await action(null, formWith({ ...inStockForm, photoManifestJson: JSON.stringify(photos) }));
    assert.match(result.error, /photo/i);
  }
  assert.deepEqual(contentUpdates, []);
});

test("explicit removals still work on a private listing", async () => {
  const { action, contentUpdates } = await loadEditAction({
    listing: { ...baseListing, isPrivate: true, reservedForUserId: "buyer", customOrderConversationId: "thread", photos: soldOutInStock.photos, tags: ["oak"], packagedWeightGrams: 2000 },
  });
  await assert.rejects(action(null, formWith(validForm)), /redirect:.*saved=1&saveId=/);
  assert.deepEqual(contentUpdates[0].photos, []);
  assert.deepEqual(contentUpdates[0].tags, []);
  assert.equal(contentUpdates[0].packagedWeightGrams, null);
});

test("new listing submission requires explicit intent and keeps the verified original with its crop", async () => {
  const writes = [];
  let prior = null;
  const effects = [];
  let finalState = { status: "ACTIVE" };
  const page = loadWithStubs("src/app/dashboard/listings/new/page.tsx", {
    "next/server": { after: () => effects.push("scheduled") },
    "@/lib/sellerProfileOwnerAccess": {
      sellerOwnerListingMetroSource: async () => null,
      sellerOwnerListingReview: async () => ({ sellerProfileId: "seller-1" }),
    },
    "@/lib/searchCache": { revalidateListingSearchCaches() { throw Error("cache unavailable"); } },
    "@/lib/ai-review": { reviewListingWithAI: async () => ({ approved: true, flags: [], confidence: 1, altTexts: [] }) },
    "@/lib/listingAiReviewTransition": {
      applyVersionBoundListingAiReviewTransition: async (_, input) => { effects.push(input.status); return true; },
    },
    "@/lib/guildListingThreshold": { syncGuildMemberListingThreshold: async () => { throw Error("guild"); } },
    "@/lib/serverErrorLogger": { logServerError: (_, info) => effects.push(info.source) },
    "@/lib/firstListingEmail": { sendFirstListingCongratsIfFirst: async () => effects.push("first") },
    "node:crypto": crypto,
    "@prisma/client": { ListingStatus },
    "next/navigation": { redirect: path => { throw new Error("redirect:" + path); } },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-1" }) },
    "@/lib/ensureSeller": { ensureSeller: async () => ({ seller: { id: "seller-1", userId: "user-1", chargesEnabled: true } }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/listingEditorInput": listingEditorInput,
    "@/lib/listingPackageInput": listingPackageInput,
    "@/lib/listingPrice": listingPrice,
    "@/lib/listingVariants": listingVariants,
    "@/lib/listingFulfillmentDays": fulfillmentDays,
    "@/lib/listingMaterials": listingMaterials,
    "@/lib/sanitize": sanitize,
    "@/lib/money": money,
    "@/lib/publicPaths": { publicListingPath: id => "/listing/" + id },
    "@/lib/uploadPersistenceVerification": {
      verifyFirstPartyMediaUrlPairsForUser: async input => {
        assert.equal(input.accountUserId, "user-1");
        assert.equal(input.clerkUserId, "clerk-1");
        assert.deepEqual(input.allowedEndpoints, ["listingImage"]);
        assert.deepEqual(input.urls, ["cropped"]);
        assert.deepEqual(input.originalUrls, ["original"]);
        return { ok: true, pairs: [{ url: "cropped", originalUrl: "original" }] };
      },
    },
    "@/lib/listingOwnerAccess": {
      listingOwnerAiReviewContext: async () => ({
        sellerProfileId: "seller-1", listingUpdatedAt: new Date(0), photoUrls: ["cropped"], recentTitles: [],
      }),
      listingOwnerActionState: async () => finalState,
      savedListingAttempt: async (actor, attempt) => {
        assert.equal(actor, "user-1");
        assert.equal(attempt, writes[0].listingAttempt);
        return prior;
      },
      createListingOwner: async (userId, row) => {
        if (writes.length) throw Error("lost response");
        assert.equal(userId, "user-1");
        writes.push(row);
        return { id: "created", updatedAt: new Date(0) };
      },
    },
  });
  const action = findAction(await page.default({ searchParams: Promise.resolve({}) }));
  const data = formWith({ ...validForm, category: "FURNITURE", imageUrlsJson: '["cropped"]',
    imageOriginalUrlsJson: '["original"]', imageAltTextsJson: '["Wood desk"]' });
  data.delete("publish");
  assert.match((await action(null, data)).error, /Save as Draft/);
  data.append("saveAsDraft", "false");
  data.append("saveAsDraft", "true");
  assert.match((await action(null, data)).error, /Save as Draft/);
  assert.deepEqual(writes, []);
  data.set("saveAsDraft", "true");
  assert.match((await action(null, data)).error, /reload/);
  data.set("listingAttempt", crypto.randomUUID());
  data.append("listingAttempt", crypto.randomUUID());
  assert.match((await action(null, data)).error, /reload/);
  data.set("listingAttempt", crypto.randomUUID());
  await assert.rejects(action(null, data), /redirect:.*preview=1/);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].listingAttempt, data.get("listingAttempt"));
  data.set("saveAsDraft", "false");
  await assert.rejects(action(null, data), /lost response/);
  prior = { listing: { sellerId: "seller-1", title: "First desk" } };
  assert.match((await action(null, data)).error, /First desk.*no changes/);
  prior = { listing: null };
  assert.match((await action(null, data)).error, /no longer available/);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].status, ListingStatus.DRAFT);
  assert.equal(writes[0].category, "FURNITURE");
  assert.deepEqual(writes[0].photos, [{ url: "cropped", originalUrl: "original", altText: "Wood desk" }]);
  assert.deepEqual(effects, []);
  writes.length = 0;
  data.set("listingAttempt", crypto.randomUUID());
  await assert.rejects(action(null, data), /redirect:\/listing\/created$/);
  assert.deepEqual(effects, ["ACTIVE", "listing_create_guild_threshold", "listing_create_cache_refresh", "first", "scheduled"]);
  for (finalState of [null, { status: "ACTIVE", archivedAt: new Date() }]) {
    effects.length = writes.length = 0;
    data.set("listingAttempt", crypto.randomUUID());
    await assert.rejects(action(null, data), /redirect:\/dashboard\/listings$/);
    assert.deepEqual(effects, ["ACTIVE"]);
  }
});

test("publishing a reserved draft with uncertain delivery opens recovery for the saved listing", async () => {
  const cacheFailures = [];
  const { action, contentUpdates } = await loadEditAction({
    cacheFailures,
    listing: { ...baseListing, isPrivate: true, reservedForUserId: "buyer", customOrderConversationId: "thread" },
    publish: async (id, revision) => {
      assert.equal(id, baseListing.id);
      assert.equal(revision, 1);
      return { status: "ACTIVE", warning: "Delivery unconfirmed" };
    },
  });
  await assert.rejects(
    action(null, formWith({ ...validForm, publish: "true" })),
    /redirect:\/dashboard\/listings\/custom\?savedListing=listing-1/,
  );
  assert.deepEqual(cacheFailures, ["listing_edit_cache_refresh"]);
  assert.equal(contentUpdates.length, 1);
});

test("saved edits survive a declined or unconfirmed publication without a second submission", async () => {
  for (const lost of [true, false]) {
    let calls = 0;
    const { action, contentUpdates } = await loadEditAction({
      listing: { ...baseListing, photos: soldOutInStock.photos },
      publish: async () => {
        calls++;
        if (lost) throw Error("connection lost");
        return { error: "Turn off vacation mode." };
      },
    });
    const result = await action(null, formWith({ ...validForm, photoManifestJson: JSON.stringify([photo]), publish: "true" }));
    assert.match(result.error, /edits were saved/);
    assert.match(result.error, lost ? /confirm publication/ : /vacation mode/);
    assert.equal(calls, 1);
    assert.equal(contentUpdates.length, 1);
  }
});

test("archiving after publication returns to Workshop instead of opening the removed listing", async () => {
  const edit = await loadEditAction({
    listing: { ...baseListing, photos: soldOutInStock.photos },
    publish: async () => {
      edit.changeSavedListing({ status: "HIDDEN", archivedAt: new Date() });
      return { status: "ACTIVE" };
    },
  });
  await assert.rejects(edit.action(null, formWith({ ...validForm, photoManifestJson: JSON.stringify([photo]), publish: "true" })), /redirect:\/dashboard\/listings$/);
});
