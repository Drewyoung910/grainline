import assert from "node:assert/strict";
import test from "node:test";
import * as crypto from "node:crypto";
import { ListingStatus } from "@prisma/client";
import { renderToStaticMarkup } from "react-dom/server";
import * as formJson from "../src/lib/formJson.ts";
import * as fulfillmentDays from "../src/lib/listingFulfillmentDays.ts";
import * as editState from "../src/lib/listingEditState.ts";
import * as listingActionState from "../src/lib/listingActionState.ts";
import * as listingPrice from "../src/lib/listingPrice.ts";
import * as listingMaterials from "../src/lib/listingMaterials.ts";
import * as listingPackageInput from "../src/lib/listingPackageInput.ts";
import * as listingInput from "../src/lib/listingFormInput.ts";
import * as stockMutation from "../src/lib/listingStockMutation.ts";
import * as listingVariants from "../src/lib/listingVariants.ts";
import * as savedOptionIds from "../src/lib/savedOptionIds.ts";
import * as variantState from "../src/lib/variantEditorState.ts";
import { planPhotoAltTextBackfill } from "../src/lib/photoAltTextBackfillState.ts";
import * as queryParams from "../src/lib/queryParams.ts";
import * as money from "../src/lib/money.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function findNode(node, matches) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findNode(child, matches);
      if (found) return found;
    }
    return null;
  }
  if (matches(node)) return node;
  return findNode(node.props?.children, matches);
}

function formWith(fields) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

async function loadEditAction({ listing, currentStock = listing.stockQuantity, aiApproved = true, stock = {}, stockClient = {}, competingSave, renderOnly, generatedAlt }) {
  const statusWrites = [];
  const newer = {};
  let refreshEditor = false;
  const contentUpdates = [];
  const reviewedTitles = [];
  let currentTitle = listing.title;
  let currentPhotos = listing.photos;
  let currentStatus = listing.status;
  let currentUpdatedAt = listing.updatedAt;
  function saveOtherDraft() {
    currentTitle = "Unfinished sample";
    currentUpdatedAt = new Date(currentUpdatedAt.getTime() + 1);
  }
  function changeStock(status, quantity) {
    currentStatus = status;
    currentStock = quantity;
    currentUpdatedAt = new Date(currentUpdatedAt.getTime() + 1);
  }
  const client = {
    ...stockClient,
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
    title: currentTitle,
    photos: currentPhotos,
    status: currentStatus,
    stockQuantity: currentStock,
    updatedAt: currentUpdatedAt,
  });
  const ports = {
    "@/lib/queryParams": queryParams,
    "node:crypto": crypto,
    "next/cache": { revalidatePath: path => {
      if (path === `/dashboard/listings/${listing.id}/edit`) refreshEditor = true;
    } },
    "@prisma/client": { ListingStatus },
    "@/components/CharCounter": loadWithStubs("src/components/CharCounter.tsx"),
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
      sellerOwnerListingPublishReview: async () => ({
        chargesEnabled: true, vacationMode: false, publishReviewListingCount: 3, displayName: "Oak Shop",
      }),
    },
    "@/lib/dbUserContext": {
      withDbUserContext: async (_userId, operation) => operation(client),
    },
    "@/lib/listingOwnerAccess": {
      listingOwnerEditor: async () => ({ ...ownerState(), ...newer }),
      readListingOwnerEditor: async (tx, id) => {
        assert.equal(tx, client);
        assert.equal(id, listing.id);
        return ownerState();
      },
      listingOwnerActionState: async () => ownerState(),
      listingOwnerAiReviewContext: async () => ({
        sellerProfileId: listing.sellerId,
        listingUpdatedAt: currentUpdatedAt,
        recentTitles: [],
        photoUrls: listing.photos.map((photo) => photo.url),
      }),
      updateListingOwnerContent: async (_tx, input) => {
        contentUpdates.push(input);
        currentTitle = input.title;
        const requiresReview =
          currentStatus === ListingStatus.ACTIVE || currentStatus === ListingStatus.SOLD_OUT;
        currentUpdatedAt = new Date(currentUpdatedAt.getTime() + 1);
        if (requiresReview) currentStatus = ListingStatus.PENDING_REVIEW;
        return {
          applied: true,
          title: input.title,
          updatedAt: currentUpdatedAt,
          requiresReview,
          approvedStatus:
            listing.isPrivate || input.listingType !== "IN_STOCK" || currentStock === 0
              ? ListingStatus.SOLD_OUT
              : ListingStatus.ACTIVE,
        };
      },
      listingOwnerTransition: async (_userId, input) => {
        currentStatus = input.operation === "RETURN_TO_DRAFT" ? ListingStatus.DRAFT : currentStatus;
        return true;
      },
    },
    "@/lib/listingAiReviewTransition": {
      applyVersionBoundListingAiReviewTransition: async (_userId, input) => {
        if (input.reviewedAt.getTime() !== currentUpdatedAt.getTime() || input.sourceStatus !== currentStatus) return false;
        statusWrites.push({
          where: { stockQuantity: currentStock },
          data: { status: input.status },
        });
        currentStatus = input.status;
        return true;
      },
    },
    "@/lib/formJson": formJson,
    "@/lib/listingEditState": editState,
    "@/lib/savedOptionIds": savedOptionIds,
    "@/lib/listingFulfillmentDays": fulfillmentDays,
    "@/lib/listingPrice": listingPrice,
    "@/lib/listingMaterials": listingMaterials,
    "@/lib/listingPackageInput": listingPackageInput,
    "@/lib/listingFormInput": listingInput,
    "@/lib/listingStockMutation": { ...stockMutation, lockListingStock: async () => ownerState(), ...stock },
    "@/lib/listingVariants": listingVariants,
    "@/lib/money": money,
    "@/lib/sanitize": sanitize,
    "@/lib/categories": { CATEGORY_VALUES: [] },
    "@/lib/stockMutationState": { MAX_MANUAL_STOCK_QUANTITY: 9999 },
    "@/lib/photoAltTextBackfillState": { planPhotoAltTextBackfill },
    "@/lib/photoAltTextBackfill": {
      backfillEmptyAltTexts: async () => {
        if (generatedAlt) currentPhotos = currentPhotos.map(p => ({ ...p, altText: p.altText || generatedAlt }));
      },
    },
    "@/lib/customOrderReadyLink": { sendCustomOrderReadyLink: async () => ({ messageDelivered: false }) },
    "@/lib/publicPaths": { publicListingPath: (id) => `/listing/${id}` },
    "@/lib/ai-review": {
      reviewListingWithAI: async ({ title }) => {
        reviewedTitles.push(title);
        if (competingSave === "during review") saveOtherDraft();
        return { approved: aiApproved, flags: [], confidence: 0.99, reason: "", altTexts: generatedAlt ? [generatedAlt] : [] };
      },
    },
  };
  // Execute the real publish action against the same versioned draft as the editor.
  const shop = loadWithStubs("src/app/seller/[id]/shop/actions.ts", {
    ...ports,
    "@/lib/listingOwnerAccess": {
      ...ports["@/lib/listingOwnerAccess"],
      listingOwnerEditor: async () => {
        if (competingSave === "before publish read") saveOtherDraft();
        return ownerState();
      },
    },
    "@/lib/listingActionState": listingActionState,
    "@/lib/audit": { logAdminAction: async () => {} },
    "@/lib/guildListingThreshold": { syncGuildMemberListingThreshold: async () => {} },
  });
  const page = loadWithStubs("src/app/dashboard/listings/[id]/edit/page.tsx", {
    ...ports,
    "@/lib/listingActionState": listingActionState,
    "@/components/InventoryQuantityControl": inventoryQuantityControl,
    "@/app/seller/[id]/shop/actions": shop,
  });
  const tree = await page.default({ params: Promise.resolve({ id: listing.id }), searchParams: Promise.resolve(renderOnly ?? {}) });
  if (renderOnly) return tree;
  const actionFor = rendered => findNode(rendered, node => typeof node.props?.action === "function").props.action;
  let bound = actionFor(tree);
  // Next re-renders the editor for this path and React preserves the
  // useActionState result when swapping in the freshly bound action.
  async function action(previous, form) {
    if (refreshEditor) {
      refreshEditor = false;
      bound = actionFor(await page.default({ params: Promise.resolve({ id: listing.id }), searchParams: Promise.resolve({}) }));
    }
    return bound(previous, form);
  }
  const field = name => renderToStaticMarkup(findNode(tree, node => node.props?.name === name));
  return { tree, action, field, statusWrites, contentUpdates, reviewedTitles, newer, changeStock, saveOtherDraft };
}

const inventoryQuantityControl = loadWithStubs("src/components/InventoryQuantityControl.tsx", {
  "react-dom": { useFormStatus: () => ({ pending: false }) },
  "@/lib/stockMutationState": loadWithStubs("src/lib/stockMutationState.ts"),
});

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

for (const [name, changes, warn] of [
  ["public sold out", {}, true],
  ["legacy empty quantity", { stockQuantity: null }, true],
  ["private", { isPrivate: true }, false],
  ["not published", { status: "DRAFT" }, false],
  ["hidden", { status: "HIDDEN" }, false],
  ["available again", { status: "ACTIVE", stockQuantity: 3 }, false],
  ["positive quantity", { stockQuantity: 3 }, false],
  ["made to order", { listingType: "MADE_TO_ORDER", stockQuantity: null }, false],
]) {
  test("editor restock notice: " + name, async () => {
    const listing = { ...baseListing, status: "SOLD_OUT", listingType: "IN_STOCK", stockQuantity: 0, ...changes };
    const tree = await loadEditAction({ listing, renderOnly: {} });
    const section = findNode(tree, node => node.props && "stockQuantityEditor" in node.props);
    const html = renderToStaticMarkup(section.props.stockQuantityEditor);
    const notice = "Adding stock can put this piece back on sale and notify buyers waiting for it.";
    assert.equal(html.includes("Save stock"), listing.listingType === "IN_STOCK");
    assert.equal(html.includes(notice), warn);
    if (warn) assert.ok(html.indexOf(notice) < html.indexOf("Save stock"));
  });
}

const validForm = {
  title: "Walnut desk",
  description: "A desk",
  price: "100",
  category: "",
  listingType: "MADE_TO_ORDER",
  tagsJson: "[]",
  variantGroupsJson: "[]",
  productLengthIn: "",
  productWidthIn: "",
  productHeightIn: "",
};

test("a private custom listing with no photos can be saved, because photos are optional for it", async () => {
  const { action } = await loadEditAction({ listing: { ...baseListing, isPrivate: true } });
  await assert.rejects(action(null, formWith(validForm)), /redirect:\/dashboard\/listings\/listing-1\/edit\?saved=1/);
});

test("short and long private listings can both grow to the custom form limits and save in full", async () => {
  const title = "T".repeat(150), description = "D".repeat(5000);
  for (const [initialTitle, initialDescription] of [[20, 250], [120, 2600]]) {
    const listing = {
      ...baseListing, isPrivate: true, title: title.slice(0, initialTitle), description: description.slice(0, initialDescription),
    };
    const { field, action, contentUpdates } = await loadEditAction({ listing });
    assert.match(field("title"), /<input [^>]*maxLength="150"/i);
    assert.match(field("description"), /<textarea [^>]*maxLength="5000"/i);
    await assert.rejects(action(null, formWith({ ...validForm, title, description })), /edit\?saved=1/);
    assert.equal(contentUpdates[0].title, title);
    assert.equal(contentUpdates[0].description, description);
  }
});

test("older line endings do not inflate listing counters or the public edit limit", async () => {
  for (const [isPrivate, size, limit] of [[false, 2000, 2000], [false, 2300, 2300], [true, 4900, 5000]]) {
    const description = "Oak\r\n".repeat(100) + "x".repeat(size - 400);
    const listing = { ...baseListing, isPrivate, description, metaDescription: "A\r\nB" };
    const { field } = await loadEditAction({ listing });
    assert.match(field("description"), new RegExp('maxLength="' + limit + '"', "i"));
    assert.ok(field("description").includes(size + " / " + limit + "</p>"));
    assert.match(field("metaDescription"), /3 \/ 160<\/p>/);
  }
});

async function loadCreateAction(kind, postSave = null, copy = null, listingOwnerRecentPackageSizes = async () => []) {
  const reads = [];
  const events = [];
  const writes = [];
  const current = { id: copy ? "seller-1" : "shop", userId: "maker", chargesEnabled: true, vacationMode: false };
  const calls = { bootstrap: 0, media: 0 };
  const { existingSellerForEdit } = loadWithStubs("src/lib/ensureSeller.ts", {
    "@/lib/userIdentityAccess": { userClerkGate: async (_db, clerk) => ({
      id: clerk === "clerk" ? "maker" : "other", banned: false, deletedAt: null,
    }) },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async actor => actor === current.userId
      ? { ...current, sellerProfileId: current.id } : null },
  });
  const Page = loadWithStubs(`src/app/dashboard/listings/${kind}/page.tsx`, {
    "@/components/ListingDeliveryHint": loadWithStubs("src/components/ListingDeliveryHint.tsx", {
      "@/lib/listingOwnerAccess": { listingOwnerRecentPackageSizes },
      "@/lib/serverErrorLogger": { logServerError: (_error, info) => events.push(info.source) },
    }),
    "@prisma/client": { ListingStatus },
    "@clerk/nextjs/server": { auth: async () => ({ userId: copy?.signedOut ? null : current.userId === "maker" ? "clerk" : "clerk-2" }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/ensureSeller": {
      existingSellerForEdit,
      ensureSeller: () => {
        calls.bootstrap++;
        return { me: { id: current.userId, clerkId: "clerk" }, seller: { ...current } };
      },
    },
    "@/lib/userRelationshipAccess": { userConversationParticipants: () => [] },
    "@/lib/conversationMessageAuthority": {
      getActorConversation: () => ({ id: "thread", userAId: "maker", userBId: "buyer" }),
      startActorConversation: () => ({ conversationId: "thread" }),
      findLatestActorCustomOrderRequest: () => null,
    },
    "@/lib/listingEditState": editState,
    "@/lib/savedOptionIds": savedOptionIds,
    "@/components/CharCounter": loadWithStubs("src/components/CharCounter.tsx"),
    "@/lib/listingOwnerAccess": {
      listingOwnerEditor: async (actor, id) => {
        reads.push([actor, id]);
        return copy.source;
      },
      createListingOwner: async (_userId, input) => {
        writes.push(input);
        if (copy) return { ...baseListing, id: "new-listing", title: input.title };
        return postSave && postSave.stage !== "not-created" ? baseListing : null;
      },
      listingOwnerAiReviewContext: async () => {
        if (postSave.stage === "read-error") throw new Error("review read unavailable");
        if (postSave.stage === "stale") return null;
        return { sellerProfileId: "shop", listingUpdatedAt: baseListing.updatedAt, photoUrls: ["synthetic"], recentTitles: [] };
      },
      listingOwnerTransition: async (owner, input) => {
        events.push([owner, input]);
        return postSave.stage !== "draft-conflict";
      },
      listingOwnerActionState: async () => {
        if (postSave.readError) throw new Error("status unavailable");
        return postSave.result;
      },
    },
    "@/lib/sellerProfileOwnerAccess": {
      sellerOwnerListingMetroSource: async () => null,
      sellerOwnerListingReview: async () => ({ sellerProfileId: "shop" }),
    },
    "@/lib/ai-review": { reviewListingWithAI: async () => ({
      approved: !postSave.hold, confidence: 1, flags: [], altTexts: [],
    }) },
    "@/lib/listingAiReviewTransition": {
      applyVersionBoundListingAiReviewTransition: async (_owner, input) => {
        events.push(input.status);
        return postSave.stage !== "stale-transition";
      },
      applyVersionBoundListingAiReviewTransitionState: async (_owner, input) => {
        events.push(input.status);
        return { applied: postSave.stage !== "stale-transition", updatedAt: new Date(12) };
      },
    },
    "@/lib/customOrderReadyLink": { sendCustomOrderReadyLink: async input => {
      events.push(input);
      if (postSave.stage === "unknown") throw new Error("delivery unknown");
      return { messageDelivered: postSave.stage === "sent" };
    } },
    "@/lib/guildListingThreshold": { syncGuildMemberListingThreshold: async () => {
      events.push("guild");
      if (postSave.guildError) throw new Error("guild unavailable");
    } },
    "@/lib/serverErrorLogger": { logServerError: (_error, info) => events.push(info.source) },
    "@/lib/foundingMaker": { maybeGrantFoundingMaker: async () => events.push("badge") },
    "@/lib/firstListingEmail": { sendFirstListingCongratsIfFirst: async () => events.push("firstListing") },
    "next/server": { after: () => events.push("followersScheduled") },
    "next/navigation": {
      redirect: path => { throw new Error(`redirect:${path}`); },
      notFound: () => { throw new Error("not found"); },
    },
    "@/lib/publicPaths": { publicListingPath: id => `/listing/${id}` },
    "@/lib/uploadPersistenceVerification": { verifyFirstPartyMediaUrlPairsForUser: ({ urls }) => {
      calls.media++;
      return { ok: true, pairs: urls.map(url => ({ url, originalUrl: null })) };
    } },
    "@/lib/listingPhotoInput": await import("../src/lib/listingPhotoInput.ts"),
    "@/lib/listingFulfillmentDays": fulfillmentDays,
    "@/lib/listingPrice": listingPrice,
    "@/lib/listingMaterials": listingMaterials,
    "@/lib/listingPackageInput": listingPackageInput,
    "@/lib/listingFormInput": listingInput,
    "@/lib/listingVariants": listingVariants,
    "@/lib/money": money,
    "@/lib/sanitize": sanitize,
    "@/lib/categories": { CATEGORY_VALUES: [] },
  }).default;
  const tree = await Page({ searchParams: Promise.resolve(copy?.params ?? { conversationId: "thread", buyerId: "buyer" }) });
  const form = findNode(tree, node => typeof node.props?.action === "function");
  return { action: form.props.action, writes, current, calls, events, reads, form, tree };
}

function newListingForm(...intents) {
  const data = formWith({ ...validForm, imageUrls: "synthetic" });
  for (const intent of intents) data.append("saveAsDraft", intent);
  return data;
}

const savedTextSource = {
  ...baseListing, status: ListingStatus.ACTIVE, reservedForUserId: null, customOrderConversationId: null,
  title: "Tall walnut desk", description: "Wax finish\r\nMade by hand", metaDescription: "Handmade desk",
  listingType: "IN_STOCK", stockQuantity: 11, priceCents: 9567, tags: ["oldtag"],
  materials: ["oldmaterial"], packagedLengthCm: 61, productWidthIn: 23,
};

test("the active ordinary editor offers a separate new listing from saved text only", async () => {
  const tree = await loadEditAction({ listing: savedTextSource, renderOnly: {} });
  const link = findNode(tree, n => n.props?.href?.startsWith("/dashboard/listings/new?"));
  assert.ok(link, "missing saved text link");
  assert.equal(link.props.target, "_blank");
  assert.equal(link.props.prefetch, false);
  assert.match(link.props.children, /saved text.*new tab/i);
  const params = Object.fromEntries(new URL(link.props.href, "https://example.test").searchParams);
  assert.deepEqual(params, { copyText: savedTextSource.id, fromShop: savedTextSource.sellerId });
  const source = { ...savedTextSource, photos: [{ url: "source-photo" }], variantGroups: [{ name: "source-option" }] };
  const copy = await loadCreateAction("new", null, { params, source });
  assert.equal(copy.calls.bootstrap, 0);
  assert.equal(copy.calls.media, 0);
  assert.deepEqual(copy.reads, [["maker", source.id]]);
  assert.deepEqual(copy.writes, []);
  const field = name => findNode(copy.form, n => n.props?.name === name);
  assert.equal(field("title").props.defaultValue, source.title);
  assert.match(renderToStaticMarkup(field("title")), /value="Tall walnut desk"/);
  assert.match(renderToStaticMarkup(field("description")), /Wax finish\nMade by hand/);
  assert.equal(field("description").props.defaultValue, "Wax finish\nMade by hand");
  assert.equal(field("metaDescription").props.defaultValue, source.metaDescription);
  for (const name of ["price", "materials", "productWidthIn"]) assert.equal(field(name).props.defaultValue, undefined);
  assert.doesNotMatch(JSON.stringify(copy.form.props.children), /source-photo|source-option|9567|oldtag|oldmaterial/);
  const blank = await loadCreateAction("new", null, { params: {} });
  const another = await loadCreateAction("new", null, {
    params: { ...params, copyText: "two" }, source: { ...source, id: "two" },
  });
  assert.equal(new Set([copy.form.key, blank.form.key, another.form.key]).size, 3);
  assert.equal(findNode(blank.form, n => n.props?.name === "title").props.defaultValue, undefined);
  assert.deepEqual(blank.reads, []);
  const form = newListingForm("true");
  form.set("title", "Edited walnut desk");
  form.set("description", field("description").props.defaultValue);
  form.delete("imageUrls");
  assert.match((await copy.action(null, form)).error, /photo/i);
  assert.deepEqual(copy.writes, []);
  form.set("imageUrlsJson", JSON.stringify(["fresh-photo"]));
  form.set("imageOriginalUrlsJson", JSON.stringify(["fresh-photo"]));
  form.set("imageAltTextsJson", JSON.stringify(["New desk"]));
  await assert.rejects(copy.action(null, form), /^Error: redirect:\/listing\/new-listing\?preview=1$/);
  assert.deepEqual(copy.events, []);
  assert.equal(copy.writes.length, 1);
  const [draft] = copy.writes;
  assert.equal(draft.status, "DRAFT");
  assert.equal(draft.isPrivate, false);
  assert.equal(draft.reservedForUserId, null);
  assert.equal(draft.customOrderConversationId, null);
  assert.equal(draft.title, "Edited walnut desk");
  assert.equal(draft.description, "Wax finish\nMade by hand");
  assert.deepEqual(draft.photos.map(p => p.url), ["fresh-photo"]);
  assert.deepEqual(draft.variantGroups, []);
  assert.equal(draft.stockQuantity, null);
  assert.equal(draft.priceCents, 10000);
  Object.assign(another.current, { id: "other-shop", userId: "other" });
  assert.match((await another.action(null, form)).error, /shop changed/i);
  assert.deepEqual(another.writes, []);
});

test("the copied listing offers a complete saved parcel size separately from the weight", async () => {
  const params = { copyText: savedTextSource.id, fromShop: savedTextSource.sellerId };
  const source = { ...savedTextSource, packagedLengthCm: 60.96, packagedWidthCm: 31.24,
    packagedHeightCm: 20.32, packagedWeightGrams: 3530 };
  const offer = copy => findNode(copy.form, n => n.props?.size?.heightIn);
  const copy = await loadCreateAction("new", null, { params, source });
  assert.deepEqual(copy.reads, [["maker", source.id]]);
  assert.deepEqual(copy.writes, []);
  assert.ok(offer(copy), "missing optional parcel size");
  assert.deepEqual(offer(copy).props, { viewerId: "clerk", size: { lengthIn: 24, widthIn: 12.3, heightIn: 8 } });
  assert.equal(offer(await loadCreateAction("new")), null);
  for (const packagedWidthCm of [null, 0, NaN, 0.01, 31.241, 610]) {
    assert.equal(listingPackageInput.savedPackageSize({ ...source, packagedWidthCm }), null);
  }
  const partial = { ...source, packagedHeightCm: null, productHeightIn: 17 };
  assert.equal(offer(await loadCreateAction("new", null, { params, source: partial })), null);
  assert.deepEqual(listingPackageInput.savedPackageSize({ ...source, packagedWeightGrams: null }), offer(copy).props.size);
});

test("using saved size fills only empty live number inputs, preserves weight and uses normal draft events", async () => {
  const viewer = { isLoaded: true, userId: "clerk", sessionId: "session" };
  let saving = false;
  const UseSize = loadWithStubs("src/components/ReusePackageSize.tsx", {
    react: { useEffect: () => {}, useState: value => [value, () => {}] },
    "react-dom": { useFormStatus: () => ({ pending: false }) },
    "@clerk/nextjs": { useAuth: () => viewer },
    "@/components/ActionForm": { useActionFormPending: () => saving },
  }).default;
  const source = { ...savedTextSource, packagedLengthCm: 60.96, packagedWidthCm: 31.24,
    packagedHeightCm: 20.32, packagedWeightGrams: 3530 };
  const copy = await loadCreateAction("new", null, { params: { copyText: source.id, fromShop: source.sellerId }, source });
  const props = findNode(copy.form, n => n.props?.size?.heightIn).props;
  const button = () => findNode(UseSize(props), n => n.type === "button");
  assert.match(renderToStaticMarkup(UseSize(props)), /24 × 12.3 × 8 in/);
  assert.equal(button().props.type, "button");
  viewer.userId = "other";
  assert.equal(button(), null);
  viewer.userId = "clerk";
  saving = true;
  assert.equal(button().props.disabled, true);
  saving = false;

  const original = globalThis.HTMLInputElement;
  const events = [];
  const form = { elements: { namedItem: name => controls[name] } };
  class Field {
    constructor(name) {
      Object.assign(this, { form, name, type: "number", value: "", validity: { badInput: false } });
    }
    matches() { return this.disabled; }
    dispatchEvent(e) { events.push([this.name, e.type, e.bubbles]); }
    focus() { events.push(this.name); }
  }
  const keys = ["pkgLengthIn", "pkgWidthIn", "pkgHeightIn"];
  const controls = Object.fromEntries([...keys, "pkgWeightLb"].map(k => [k, new Field(k)]));
  const click = (isConnected = true) => button().props.onClick({ currentTarget: { isConnected, form } });
  globalThis.HTMLInputElement = Field;
  try {
    controls.pkgWeightLb.value = "2.50";
    click(false);
    for (const patch of [{ value: "7" }, { readOnly: true }, { disabled: true },
      { form: {} }, { type: "hidden" }, { validity: { badInput: true } }]) {
      controls.pkgHeightIn = Object.assign(new Field("pkgHeightIn"), patch);
      click();
      assert.equal(controls.pkgHeightIn.value, patch.value ?? "");
      assert.equal(controls.pkgLengthIn.value + controls.pkgWidthIn.value, "");
      assert.deepEqual(events, []);
    }
    controls.pkgHeightIn = new Field("pkgHeightIn");
    click();
    assert.deepEqual(keys.map(k => controls[k].value), ["24", "12.3", "8"]);
    assert.equal(controls.pkgWeightLb.value, "2.50");
    controls.pkgWidthIn.value = "17";
    click();
    assert.equal(controls.pkgWidthIn.value, "17");
    assert.deepEqual(events, [...keys.map(k => [k, "input", true]), "pkgLengthIn"]);
  } finally {
    if (original) globalThis.HTMLInputElement = original;
    else delete globalThis.HTMLInputElement;
  }
  assert.deepEqual(copy.writes, []);
  const draft = newListingForm("true");
  draft.delete("imageUrls");
  draft.set("imageUrlsJson", JSON.stringify(["fresh-photo"]));
  draft.set("imageOriginalUrlsJson", JSON.stringify(["fresh-photo"]));
  draft.set("imageAltTextsJson", JSON.stringify(["New desk"]));
  for (const field of Object.values(controls)) draft.set(field.name, field.value);
  await assert.rejects(copy.action(null, draft), /^Error: redirect:\/listing\/new-listing\?preview=1$/);
  assert.equal(copy.writes.length, 1);
  const saved = copy.writes[0];
  assert.deepEqual([saved.packagedLengthCm, saved.packagedWidthCm, saved.packagedHeightCm, saved.packagedWeightGrams],
    [60.96, 43.18, 20.32, 1134]);
});

function recentNode(page) {
  return findNode(page.form, n => n.props?.actorId && n.props?.viewerId && n.props?.sellerId);
}

test("new listing can use a recent size without importing other listing data or changing defaults", async () => {
  const box = { sellerProfileId: "shop", packagedLengthCm: 60.96, packagedWidthCm: 31.24, packagedHeightCm: 20.32 };
  const small = { ...box, packagedLengthCm: 38.1 };
  let rows = [box, { ...box, packagedWeightGrams: 7000, title: "Private" },
    { ...box, packagedWidthCm: null }, { ...box, packagedHeightCm: 10.111 }, small,
    { ...box, packagedLengthCm: 25.4 }, { ...box, packagedLengthCm: 50.8 }];
  const calls = [];
  const { listingOwnerRecentPackageSizes } = loadWithStubs("src/lib/listingOwnerAccess.ts", {
    "@prisma/client": { ListingStatus, ListingType: {}, Category: {} },
    "@/lib/listingPackageInput": listingPackageInput,
    "@/lib/dbUserContext": { withDbUserContext: (user, fn) => fn({
      $queryRaw(strings, ...values) {
        const sql = strings.join("?");
        calls.push([user, values, sql]);
        return Promise.resolve(rows);
      },
    }) },
  });
  const fresh = await loadCreateAction("new", {}, null, listingOwnerRecentPackageSizes);
  const node = recentNode(fresh);
  assert.ok(node, "missing recent sizes on fresh listing");
  const panel = await node.type(node.props);
  assert.deepEqual(panel.props, { viewerId: "clerk", recent: [
    { lengthIn: 24, widthIn: 12.3, heightIn: 8 },
    { lengthIn: 15, widthIn: 12.3, heightIn: 8 },
    { lengthIn: 10, widthIn: 12.3, heightIn: 8 },
  ] });
  assert.deepEqual(calls.map(([user, values]) => [user, values]), [["maker", [12, "shop"]]]);
  const sql = calls[0][2];
  assert.match(sql, /grainline_listing_owner_export_page\(NULL::timestamp, NULL::text, \?::integer\)/);
  assert.match(sql, /grainline_listing_owner_action_state\(recent.id\)/);
  assert.match(sql, /owned\."sellerProfileId" = \?::text/);
  assert.match(sql, /owned.status = 'ACTIVE' AND owned."archivedAt" IS NULL/);
  assert.match(sql, /owned."isPrivate" = false AND owned."reservedForUserId" IS NULL/);
  assert.match(sql, /owned."customOrderConversationId" IS NULL/);
  assert.doesNotMatch(sql, /weight|price|title|default|description|product|\*/i);
  for (const invalid of [[], [box, { ...box, sellerProfileId: "other" }], Array(13).fill(box),
    [{ ...box, packagedLengthCm: null, defaultPkgLengthCm: 15 }]]) {
    rows = invalid;
    assert.equal(await node.type(node.props), null);
  }
  assert.deepEqual(fresh.writes, []);

  const viewer = { userId: "clerk", sessionId: "session", isLoaded: true };
  const Size = loadWithStubs("src/components/ReusePackageSize.tsx", {
    react: { useState: v => [v, () => {}], useEffect() {} },
    "react-dom": { useFormStatus: () => ({ pending: false }) },
    "@clerk/nextjs": { useAuth: () => viewer },
    "@/components/ActionForm": { useActionFormPending: () => false },
  }).default;
  const element = Size(panel.props);
  const button = findNode(element, n => n.props?.children === "Use 15 × 12.3 × 8 in");
  assert.equal(button.props.type, "button");
  assert.equal(button.props.name, undefined);
  viewer.userId = "other";
  assert.equal(Size(panel.props), null);
  viewer.userId = "clerk";
  const fields = {};
  const form = { elements: { namedItem: key => fields[key] } };
  const orig = globalThis.HTMLInputElement;
  class Field {
    constructor(name) { Object.assign(this, { form, name, type: "number", value: "", validity: {} }); }
    matches() { return false; }
    dispatchEvent(e) { assert.equal(e.type, "input"); }
    focus() {}
  }
  globalThis.HTMLInputElement = Field;
  try {
    for (const name of ["pkgLengthIn", "pkgWidthIn", "pkgHeightIn", "pkgWeightLb"]) fields[name] = new Field(name);
    fields.pkgWeightLb.value = "2.50";
    const click = isConnected => button.props.onClick({ currentTarget: { form, isConnected } });
    click(false);
    assert.equal(fields.pkgLengthIn.value, "");
    click(true);
    assert.deepEqual(Object.values(fields).map(x => x.value), ["15", "12.3", "8", "2.50"]);
    fields.pkgWidthIn.value = "17";
    click(true);
    assert.equal(fields.pkgWidthIn.value, "17");
  } finally {
    if (orig) globalThis.HTMLInputElement = orig;
    else delete globalThis.HTMLInputElement;
  }
  assert.deepEqual(fresh.writes, []);
  const data = newListingForm("true");
  for (const field of Object.values(fields)) data.set(field.name, field.value);
  await assert.rejects(fresh.action(null, data), /redirect:.*preview=1/);
  assert.equal(fresh.writes.length, 1);
  const [draft] = fresh.writes;
  assert.deepEqual([draft.packagedLengthCm, draft.packagedWidthCm, draft.packagedHeightCm, draft.packagedWeightGrams],
    [38.1, 43.18, 20.32, 1134]);
  const edit = await loadEditAction({ listing: { ...baseListing, ...draft, id: baseListing.id, sellerId: baseListing.sellerId } });
  const initial = findNode(edit.tree, n => n.props?.initialValues?.lengthIn)?.props.initialValues;
  assert.deepEqual(initial, { lengthIn: 15, widthIn: 17, heightIn: 8, weightLb: 2.5 });
  assert.equal(recentNode({ form: edit.tree }), null);
  Object.assign(fresh.current, { userId: "other", id: "different-shop" });
  assert.match((await fresh.action(null, data)).error, /shop changed/i);
  assert.equal(fresh.writes.length, 1);
});

test("recent parcel suggestions fail softly and never replace the copy or custom path", async () => {
  const fresh = await loadCreateAction("new", null, null, async () => { throw new Error("no reader"); });
  const node = recentNode(fresh);
  assert.equal(await node.type(node.props), null);
  assert.deepEqual(fresh.events, ["listing_recent_package_sizes"]);
  assert.deepEqual(fresh.writes, []);
  assert.equal(recentNode(await loadCreateAction("custom")), null);
  assert.equal(recentNode(await loadCreateAction("new", null, {
    params: { copyText: savedTextSource.id, fromShop: savedTextSource.sellerId }, source: savedTextSource,
  })), null);
});

test("recent parcel edits hide on account changes and survive temporary auth loading", () => {
  const viewer = { isLoaded: true, userId: "clerk", sessionId: "s" };
  const form = new EventTarget();
  const state = [];
  let index, mount;
  const Editor = loadWithStubs("src/components/NewListingCsv.tsx", {
    react: {
      useRef: () => ({ current: form }),
      useState(value) {
        const slot = index++;
        if (!(slot in state)) state[slot] = value;
        return [state[slot], next => { state[slot] = next; }];
      },
      useEffect: fn => { mount = fn; },
    },
    "@clerk/nextjs": { useAuth: () => viewer },
    "@/lib/localAccountState": { LOCAL_ACCOUNT_STATE_CLEARED_EVENT: "changed" },
    "@/lib/formDraftChange": { FORM_DRAFT_CHANGE_EVENT: "draft" },
  }).default;
  const render = () => { index = 0; return Editor({ viewerId: "clerk", children: "editor" }); };
  const editor = () => findNode(render(), n => n.props?.children === "editor");
  const prior = globalThis.window;
  globalThis.window = new EventTarget();
  try {
    assert.equal(editor().props.hidden, false);
    const detach = mount();
    form.dispatchEvent(new Event("input"));
    viewer.isLoaded = false;
    assert.equal(editor().props.hidden, true);
    viewer.isLoaded = true;
    assert.equal(editor().props.hidden, false);
    viewer.sessionId = null;
    assert.equal(editor().props.hidden, true);
    viewer.sessionId = "renewed";
    assert.equal(editor().props.hidden, false);
    viewer.userId = "other";
    assert.equal(render().props.role, "alert");
    viewer.userId = "clerk";
    globalThis.window.dispatchEvent(new Event("changed"));
    assert.equal(render().props.role, "alert");
    detach();
  } finally {
    if (prior === undefined) delete globalThis.window;
    else globalThis.window = prior;
  }
});

test("only the saved text copy suggests a descriptive title without changing it", async () => {
  const params = { copyText: savedTextSource.id, fromShop: savedTextSource.sellerId };
  const copy = await loadCreateAction("new", null, { params, source: savedTextSource });
  const blank = await loadCreateAction("new");
  const reminder = /Give this piece its own descriptive title/;
  assert.match(renderToStaticMarkup(copy.tree), reminder);
  assert.doesNotMatch(renderToStaticMarkup(blank.tree), reminder);
  assert.equal(findNode(copy.form, n => n.props?.name === "title").props.defaultValue, savedTextSource.title);
});

test("a text copy cannot open from an unavailable, private or mismatched source", async () => {
  const params = { copyText: savedTextSource.id, fromShop: savedTextSource.sellerId };
  const attempt = (source, input = params) => loadCreateAction("new", null, { params: input, source });
  for (const delta of [
    { isPrivate: true }, { reservedForUserId: "buyer" }, { customOrderConversationId: "thread" },
    { status: "DRAFT" }, { status: "HIDDEN" }, { status: "SOLD_OUT" }, { status: "REJECTED" },
    { status: "SOLD" }, { status: "PENDING_REVIEW" },
    { title: "x".repeat(101) }, { description: "x".repeat(2001) }, { metaDescription: "x".repeat(161) },
  ]) {
    const listing = { ...savedTextSource, ...delta };
    const tree = await loadEditAction({ listing, renderOnly: {} });
    assert.equal(findNode(tree, n => n.props?.href?.startsWith("/dashboard/listings/new?")), null);
    await assert.rejects(attempt(listing), /not found/);
  }
  for (const delta of [{ archivedAt: new Date() }, { id: "another" }, { sellerId: "other" }]) {
    await assert.rejects(attempt({ ...savedTextSource, ...delta }), /not found/);
  }
  await assert.rejects(attempt(null), /not found/);
  await assert.rejects(loadCreateAction("new", null, { params, source: savedTextSource, signedOut: true }), /not found/);
  for (const input of [{ copyText: params.copyText }, { ...params, fromShop: "other" },
    { ...params, copyText: ["one", "two"] }, { ...params, fromShop: ["shop", "shop"] }]) {
    await assert.rejects(attempt(savedTextSource, input), /not found/);
  }
});

test("custom listing recovery cannot claim a save before the buyer and write are confirmed", async () => {
  const { action, events, writes } = await loadCreateAction("custom", { stage: "not-created" });
  const submit = reservedForUserId => action(null, formWith({ ...validForm, conversationId: "thread", reservedForUserId }));
  assert.equal((await submit("other")).ok, false);
  assert.equal(writes.length, 0);
  assert.equal((await submit("buyer")).ok, false);
  assert.equal(writes.length, 1);
  assert.deepEqual(events, []);
});

const readyCall = { listingId: "listing-1", sellerUserId: "maker" };
const fallbackCall = ["maker", { listingId: "listing-1", operation: "RETURN_TO_DRAFT", expectedUpdatedAt: new Date(12) }];
const checkLink = "/dashboard/listings/listing-1/edit?readyLink=check";
for (const [stage, hold, destination, expected] of [
  ["read-error", false, checkLink, ["custom_listing_after_create"]],
  ["stale", false, checkLink, []],
  ["stale-transition", true, checkLink, ["PENDING_REVIEW"]],
  ["stale-transition", false, checkLink, ["ACTIVE"]],
  ["refused", false, "/dashboard/listings/listing-1/edit?readyLink=unavailable", ["ACTIVE", readyCall, fallbackCall]],
  ["draft-conflict", false, checkLink, ["ACTIVE", readyCall, fallbackCall]],
  ["unknown", false, checkLink, ["ACTIVE", readyCall, "custom_listing_after_create"]],
  ["held", true, "/listing/listing-1?preview=1", ["PENDING_REVIEW"]],
  ["sent", false, "/messages/thread?workspace=workshop", ["ACTIVE", readyCall]],
]) {
  test(`custom listing recovery after creation: ${stage}, hold=${hold}`, async () => {
    const { action, events, writes } = await loadCreateAction("custom", { stage, hold });
    const outcome = await action(null, formWith({ ...validForm, conversationId: "thread", reservedForUserId: "buyer" }))
      .catch(error => error);
    assert.deepEqual(writes.map(row => [row.isPrivate, row.customOrderConversationId, row.reservedForUserId, row.priceCents]),
      [[true, "thread", "buyer", 10_000]]);
    assert.equal(outcome?.message, "redirect:" + destination);
    assert.deepEqual(events, expected);
  });
}

test("custom listing recovery reports current state and links only to its recorded conversation", async () => {
  const notice = async (status, isPrivate = true, readyLink = "check") => {
    const tree = await loadEditAction({
      listing: { ...baseListing, status, isPrivate, customOrderConversationId: "thread" },
      renderOnly: { readyLink, conversationId: "other" },
    });
    return findNode(tree, node => node.props?.role === "status");
  };
  for (const [status, link, expected] of [
    ["DRAFT", "unavailable", /draft/],
    ["ACTIVE", "check", /active/],
    ["PENDING_REVIEW", "check", /already exists/],
  ]) {
    const note = await notice(status, true, link);
    assert.equal(findNode(note, node => node.props?.href)?.props.href, "/messages/thread?workspace=workshop");
    assert.match(renderToStaticMarkup(note), expected);
  }
  assert.equal(await notice("ACTIVE", false), null);
  assert.equal(await notice("ACTIVE", true, "invalid"), null);
});

const active = { ...baseListing, sellerId: "shop", status: ListingStatus.ACTIVE };

test("new listing keeps its public redirect and later work when Guild bookkeeping fails", async () => {
  const { action, events, writes } = await loadCreateAction("new", { result: active, guildError: true });
  await assert.rejects(action(null, newListingForm("false")), /^Error: redirect:\/listing\/listing-1$/);
  assert.equal(writes.length, 1);
  assert.deepEqual(events, ["ACTIVE", "guild", "listing_create_guild_threshold", "badge", "firstListing", "followersScheduled"]);
});

test("new listing sends the maker to check Workshop if the final read failed or no longer identifies their listing", async () => {
  for (const scenario of [
    { readError: true }, { result: null }, { result: { ...active, archivedAt: new Date() } },
    { result: { ...active, sellerId: "other-shop" } },
  ]) {
    const { action, events, writes } = await loadCreateAction("new", scenario);
    await assert.rejects(action(null, newListingForm("false")), /^Error: redirect:\/dashboard\/listings\?check=saved$/);
    assert.equal(writes.length, 1);
    assert.deepEqual(events, scenario.readError ? ["ACTIVE", "listing_create_final_status"] : ["ACTIVE"]);
  }
});

test("new listing still previews a pending item without scheduling public announcements", async () => {
  const { action, events } = await loadCreateAction("new", { result: { ...active, status: ListingStatus.PENDING_REVIEW } });
  await assert.rejects(action(null, newListingForm("false")), /^Error: redirect:\/listing\/listing-1\?preview=1$/);
  assert.deepEqual(events, ["ACTIVE"]);
});

test("Workshop explains an uncertain new listing save only on the check redirect", async () => {
  const Page = loadWithStubs("src/app/dashboard/listings/(manage)/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureSeller": { ensureSeller: async () => ({ me: { id: "maker" }, seller: { id: "shop" } }) },
    "@/lib/workshopQueue": loadWithStubs("src/lib/workshopQueue.ts"),
    "@/lib/workshopData": { readWorkshopListingsPage: async () => ({
      rows: [], summary: { statusCounts: {}, inStock: 0 }, page: 1, totalPages: 1,
    }) },
  }).default;
  const notice = async params => findNode(await Page({ searchParams: Promise.resolve(params) }),
    node => node.props?.role === "status" && String(node.props.children).includes("another copy"));
  assert.ok(await notice({ check: "saved" }));
  assert.equal(await notice({}), null);
  assert.equal(await notice({ check: ["saved", "saved"] }), null);
});

test("new listing creation requires exactly one explicit draft or publish button", async () => {
  for (const values of [[], [""], ["0"], ["FALSE"], ["true", "false"], ["false", "false"], [new Blob(["false"])]]) {
    const { action, writes, calls } = await loadCreateAction("new");
    const result = await action(null, newListingForm(...values));
    assert.deepEqual(writes, []);
    assert.equal(calls.media, 0);
    assert.match(result.error, /Choose Save as Draft or Publish/);
  }
});

test("new listing submissions cannot follow an account switch or bootstrap a different shop", async () => {
  for (const intent of ["true", "false"]) {
    const { action, writes, current, calls } = await loadCreateAction("new");
    Object.assign(current, { id: "other-shop", userId: "other" });
    const form = newListingForm(intent);
    form.set("expectedSellerId", current.id);
    const result = await action(null, form);
    assert.equal(calls.bootstrap, 1, "only the initial page load should bootstrap a shop");
    assert.equal(calls.media, 0);
    assert.deepEqual(writes, []);
    assert.match(result.error, /shop changed/i);
  }
});

test("new listing actions use current payout and vacation settings without blocking drafts", async () => {
  for (const [change, message] of [[{ chargesEnabled: false }, /Connect Stripe/], [{ vacationMode: true }, /vacation mode/]]) {
    const { action, writes, current } = await loadCreateAction("new");
    Object.assign(current, change);
    assert.match((await action(null, newListingForm("false"))).error, message);
    assert.deepEqual(writes, []);
    await action(null, newListingForm("true"));
    assert.deepEqual(writes.map(w => w.status), [ListingStatus.DRAFT]);
  }
  const { action, writes } = await loadCreateAction("new");
  await action(null, newListingForm("false"));
  assert.deepEqual(writes.map(w => w.status), [ListingStatus.PENDING_REVIEW]);
});

for (const [name, limit, label] of [
  ["title", 150, /title/i],
  ["description", 5000, /description/i],
  ["metaDescription", 160, /meta description/i],
]) {
  // The form's counter accepts this length. Normalizing ½ adds two code points,
  // so a silent cut would change the width from 120 to 1.
  const suffix = " Width 120";
  const full = "A ½-inch top ".padEnd(limit - suffix.length, "a") + suffix;
  const corrected = full.slice(2);
  test(`editing a private listing keeps the final dimension in ${name}`, async () => {
    const { action, field, contentUpdates, reviewedTitles } = await loadEditAction({
      listing: { ...baseListing, isPrivate: true },
    });
    assert.match(field(name), new RegExp(`maxLength="${limit}"`, "i"));
    const result = await action(null, formWith({ ...validForm, [name]: full })).catch(error => error);
    assert.deepEqual(contentUpdates.map(input => input[name].slice(-12)), []);
    assert.deepEqual(reviewedTitles, []);
    assert.equal(result.ok, false);
    assert.match(result.error, label);
    await assert.rejects(action(null, formWith({ ...validForm, [name]: corrected })), /edit\?saved=1/);
    assert.equal(contentUpdates[0][name], corrected.normalize("NFKC"));
  });

  const kind = name === "metaDescription" ? "new" : "custom";
  test(`the ${kind} form refuses a normalized ${name} that would lose its final dimension`, async () => {
    const { action, writes } = await loadCreateAction(kind);
    const fields = kind === "new"
      ? { ...validForm, saveAsDraft: "true", imageUrls: "synthetic" }
      : { ...validForm, conversationId: "thread", reservedForUserId: "buyer" };
    const result = await action(null, formWith({ ...fields, [name]: full }));
    assert.deepEqual(writes.map(input => input[name].slice(-12)), []);
    assert.equal(result.ok, false);
    assert.match(result.error, label);
    await action(null, formWith({ ...fields, [name]: corrected }));
    assert.equal(writes[0][name], corrected.normalize("NFKC"));
  });
}

test("ordinary listing edits keep the standard limits", async () => {
  const { field } = await loadEditAction({ listing: baseListing });
  assert.match(field("title"), /<input [^>]*maxLength="100"/i);
  assert.match(field("description"), /<textarea [^>]*maxLength="2000"/i);
});

test("an existing longer value fits without raising the standard limit beyond its current length", async () => {
  const { field } = await loadEditAction({
    listing: { ...baseListing, title: "a".repeat(115), description: "b".repeat(2300) },
  });
  assert.match(field("title"), /<input [^>]*maxLength="115"/i);
  assert.match(field("description"), /<textarea [^>]*maxLength="2300"/i);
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
const inStockForm = { ...validForm, listingType: "IN_STOCK", stockQuantity: "0" };

const draft = { ...soldOutInStock, status: ListingStatus.DRAFT, stockQuantity: 4 };
const publishForm = { ...inStockForm, stockQuantity: "4", title: "Finished desk", publish: "true" };

function variantFields(initialVariantGroups, listingType) {
  const state = [];
  let index;
  const Editor = loadWithStubs("src/components/VariantEditor.tsx", {
    "@/lib/variantEditorState": variantState,
    react: {
      useCallback: fn => fn, useEffect() {}, useRef: current => ({ current }), useId: () => "id",
      useState(initial) {
        const i = index++;
        if (!(i in state)) state[i] = initial;
        return [state[i], update => { state[i] = typeof update === "function" ? update(state[i]) : update; }];
      },
    },
  }).default;
  function field(matches) {
    index = 0;
    return findNode(Editor({ initialGroups: initialVariantGroups, listingType }), matches).props;
  }
  return field;
}

test("returning to a formatted option price leaves the text stable for keyboard replacement", () => {
  const field = variantFields([{
    name: "Wood", options: [{ id: "oak", label: "Oak", priceAdjustCents: 425, inStock: false }],
  }], "IN_STOCK");
  const price = () => field(node => node.props?.id === "id-group-0-option-0-price");
  const draft = () => field(node => node.props?.name === "variantGroupsJson").value;
  for (const [typed, shown] of [["20", "20.00"], ["-$5", "-5.00"], ["1,250", "1250.00"]]) {
    price().onChange({ target: { value: typed } });
    assert.equal(price().value, typed);
    price().onBlur({ target: { value: typed } });
    assert.equal(price().value, shown);
    const previous = draft();
    price().onFocus();
    assert.equal(price().value, shown);
    assert.equal(draft(), previous);
  }
  // An explicitly typed zero displays as blank on blur. It remains editable.
  price().onChange({ target: { value: "0" } });
  price().onBlur({ target: { value: "0" } });
  assert.equal(price().value, "");
  price().onFocus();
  assert.equal(price().value, "0");
});

test("an invalid option price keeps its explanation when a failed save returns focus", () => {
  const field = variantFields([{
    name: "Wood", options: [{ id: "oak", label: "Oak", priceAdjustCents: 425, inStock: false }],
  }], "IN_STOCK");
  const byId = id => field(node => node.props?.id === id);
  const price = () => byId("id-group-0-option-0-price");
  const type = value => price().onChange({ target: { value } });
  const option = () => JSON.parse(field(node => node.props?.name === "variantGroupsJson").value)[0].options[0];

  price().onFocus();
  type("12.345");
  assert.equal(price()["aria-invalid"], undefined);
  price().onBlur({ target: { value: "12.345" } });
  const explanation = price()["aria-describedby"];
  assert.ok(explanation);
  assert.equal(byId(explanation).role, "alert");
  price().onInvalid?.();
  price().onFocus();
  assert.equal(price()["aria-describedby"], explanation);
  assert.equal(price()["aria-invalid"], true);
  assert.equal(price().value, "12.345");
  assert.equal(option().priceAdjustCents, null);

  type("12.349");
  assert.equal(price()["aria-invalid"], undefined);
  price().onInvalid?.();
  assert.equal(price()["aria-describedby"], explanation);
  type("12.35");
  assert.equal(price()["aria-describedby"], undefined);
  assert.deepEqual(option(), { label: "Oak", priceAdjustCents: 1235, inStock: false });
});

test("a form reset keeps the visible stock choice aligned with the submitted variant", () => {
  for (const inStock of [true, false]) {
    const field = variantFields([{
      name: "Wood", options: [{ id: "oak", label: "Oak", priceAdjustCents: 425, inStock }],
    }], "IN_STOCK");
    const stock = () => field(node => node.props?.type === "checkbox");
    const box = { defaultChecked: inStock };
    for (const checked of [!inStock, inStock]) {
      stock().onChange({ target: { checked } });
      const current = stock();
      current.ref?.(box);
      const [wood] = JSON.parse(field(node => node.props?.name === "variantGroupsJson").value);
      assert.equal(current.checked, checked);
      assert.equal(wood.options[0].inStock, checked);
      assert.equal(box.defaultChecked, checked);
    }
  }
});

for (const event of ["onBlur", "onInvalid"]) {
  test(`a new group needs an option immediately but waits for ${event} to flag it`, () => {
    const field = variantFields([], event === "onBlur" ? "MADE_TO_ORDER" : "IN_STOCK");
    const byId = id => field(node => node.props?.id === id);
    const label = i => byId(`id-group-${i}-option-0-label`);
    const help = i => byId(label(i)["aria-describedby"]);
    const json = () => field(node => node.props?.name === "variantGroupsJson").value;
    const parse = () => listingInput.listingVariantInput(formWith({ variantGroupsJson: json() }));
    const add = () => byId("id-add-group").onClick({ detail: 1 });
    add();
    add();
    assert.equal(label(0).required, false);
    for (const value of ["S", "Size"]) {
      byId("variant-group-0-name").onChange({ target: { value } });
      assert.equal(label(0).required, true);
      assert.equal(parse().ok, false);
      assert.equal(label(0)["aria-invalid"], undefined);
      assert.equal(help(0).role, undefined);
      assert.doesNotMatch(help(0).className, /text-red/);
      assert.match(help(0).children, /at least one option/i);
    }
    const before = json();
    label(0)[event]();
    assert.equal(json(), before);
    assert.equal(label(0)["aria-invalid"], true);
    assert.equal(help(0).role, "alert");
    assert.match(help(0).children, /remove this group/i);
    byId("variant-group-1-name").onChange({ target: { value: "S" } });
    field(node => node.props?.title === "Remove group").onClick({ detail: 1 });
    assert.equal(label(0)["aria-invalid"], undefined);
    assert.equal(label(0).required, true);
    label(0).onChange({ target: { value: "L" } });
    assert.equal(label(0)["aria-describedby"], undefined);
    assert.equal(parse().ok, true);
    label(0).onChange({ target: { value: "" } });
    assert.equal(label(0)["aria-invalid"], true);
  });
}

test("only the named group without an option needs a label, and either row can complete it", () => {
  const blank = { label: "", inStock: true, priceAdjustCents: 0 };
  const field = variantFields([
    { name: "", options: [blank] },
    { name: "Finish", options: [blank, blank] },
    { name: "Wood", options: [blank, { ...blank, label: "Oak", priceDraft: "4.25", inStock: false }] },
  ], "IN_STOCK");
  const label = (g, i) => field(node => node.props?.id === `id-group-${g}-option-${i}-label`);
  const json = () => JSON.parse(field(node => node.props?.name === "variantGroupsJson").value);
  const wood = { name: "Wood", options: [{ label: "Oak", priceAdjustCents: 425, inStock: false }] };
  assert.deepEqual(json(), [{ name: "Finish", options: [] }, wood]);
  assert.equal(label(0, 0).required, false);
  assert.equal(label(2, 0).required, false);
  assert.equal(label(1, 1).required, false);
  assert.equal(label(1, 0).required, true);
  assert.equal(label(1, 0)["aria-invalid"], true);
  const hintId = label(1, 0)["aria-describedby"];
  const hint = field(node => node.props?.id === hintId);
  assert.match(hint.children, /option.*group/i);
  label(1, 1).onChange({ target: { value: "Oil" } });
  assert.equal(label(1, 0).required, false);
  assert.deepEqual(json(), [
    { name: "Finish", options: [{ label: "Oil", priceAdjustCents: 0, inStock: true }] }, wood,
  ]);
});

for (const kind of ["create", "edit"]) {
  test(kind + " names the unfinished variant after a blank group and saves the corrected draft", async () => {
    const creating = kind === "create";
    const flow = creating ? await loadCreateAction("new", { stage: "draft" }) : await loadEditAction({ listing: draft });
    const writes = creating ? flow.writes : flow.contentUpdates;
    const blank = { label: "", inStock: true, priceAdjustCents: 0 };
    const field = variantFields([
      { name: "", options: [blank] }, { name: "Finish", options: [blank] },
      { name: "Wood", options: [{ ...blank, label: "Oak", priceDraft: "4.25", inStock: false }] },
    ], "IN_STOCK");
    const submit = () => flow.action(null, formWith({
      ...inStockForm,
      ...(creating ? { stockQuantity: "2", saveAsDraft: "true", imageUrls: "synthetic" } : {}),
      variantGroupsJson: field(node => node.props?.name === "variantGroupsJson").value,
    }));
    const refusal = await submit();
    assert.equal(refusal.ok, false);
    assert.deepEqual(writes, []);
    assert.match(refusal.error, /Finish/);
    field(node => node.props?.id === "id-group-1-option-0-label").onChange({ target: { value: "Oil" } });
    await assert.rejects(submit(), /redirect:/);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].variantGroups, [
      { name: "Finish", options: [{ label: "Oil", priceAdjustCents: 0, inStock: true }] },
      { name: "Wood", options: [{ label: "Oak", priceAdjustCents: 425, inStock: false }] },
    ]);
  });
}

test("clearing a saved option name cannot silently remove it on edit", async () => {
  const listing = { ...draft, variantGroups: [{ id: "wood", name: "Wood", sortOrder: 0, options: [
    { id: "oak", label: "Oak", sortOrder: 0, inStock: true, priceAdjustCents: 0 },
    { id: "ash", label: "Ash", sortOrder: 1, inStock: false, priceAdjustCents: 250 },
  ] }] };
  const { action, tree, contentUpdates } = await loadEditAction({ listing });
  const { initialVariantGroups, listingType } = findNode(tree, node => node.props?.initialVariantGroups).props;
  const field = variantFields(initialVariantGroups, listingType);
  const submit = () => action(null, formWith({ ...inStockForm,
    variantGroupsJson: field(node => node.props?.name === "variantGroupsJson").value,
  }));
  const oak = () => field(node => node.props?.id === "id-group-0-option-0-label");
  oak().onChange({ target: { value: "  " } });
  const result = await submit();
  assert.equal(result.ok, false);
  assert.match(result.error, /option 1 in group 1/);
  assert.deepEqual(contentUpdates, []);
  assert.equal(oak().required, true);
  assert.equal(new RegExp(oak().pattern, "v").test("  "), false);
  const errorId = oak()["aria-describedby"];
  assert.ok(errorId && field(node => node.props?.id === errorId));
  field(node => node.props?.title === "Remove option").onClick({ detail: 1 });
  await assert.rejects(submit(), /edit\?saved=1/);
  assert.deepEqual(contentUpdates[0].variantGroups, [{
    id: "wood", name: "Wood", options: [{ id: "ash", label: "Ash", priceAdjustCents: 250, inStock: false }],
  }]);
});

test("saving a listing keeps the option ids buyers already have in their carts", async () => {
  const saved = [{ id: "size", name: "Size", sortOrder: 0, options: [
    { id: "large", label: "Large", sortOrder: 0, inStock: true, priceAdjustCents: 5000 },
    { id: "small", label: "Small", sortOrder: 1, inStock: true, priceAdjustCents: 0 },
  ] }];
  const { action, contentUpdates } = await loadEditAction({ listing: { ...draft, variantGroups: saved } });
  const submit = groups => action(null, formWith({ ...inStockForm, title: "Walnut table",
    variantGroupsJson: JSON.stringify(variantState.serializeVariantGroups(groups, "IN_STOCK")) }));
  const option = (label, priceAdjustCents = 0) => ({ label, priceAdjustCents, inStock: true });
  await assert.rejects(submit([{ name: "Size", options: [option("Large", 5000), option("Small")] }]), /saved=1/);
  const [same] = contentUpdates.at(-1).variantGroups;
  assert.equal(same.id, "size");
  assert.deepEqual(same.options.map(o => o.id), ["large", "small"]);
});

test("option ids follow the name, never the position, and are used once", () => {
  const { keepSavedOptionIds } = savedOptionIds;
  const saved = [
    { id: "size", name: "Size", options: [{ id: "large", label: "Large" }, { id: "small", label: "Small" }] },
    { id: "wood", name: "Wood", options: [{ id: "oak", label: "Oak" }] },
  ];
  const ids = groups => keepSavedOptionIds(groups, saved).map(g => [g.id, g.options.map(o => o.id)]);
  const group = (name, ...labels) => ({ name, options: labels.map(label => ({ label })) });
  assert.deepEqual(ids([group("Wood", "Oak"), group("Size", "Small", "Large")]), [["wood", ["oak"]], ["size", ["small", "large"]]]);
  // A renamed option is a different choice. A buyer must not silently get it.
  assert.deepEqual(ids([group("Size", "Huge", "Small")]), [["size", [undefined, "small"]]]);
  assert.deepEqual(ids([group("Length", "Large")]), [[undefined, [undefined]]]);
  assert.deepEqual(ids([group("Size", "Large", "Large"), group("Size", "Large")]),
    [["size", ["large", undefined]], [undefined, [undefined]]]);
});

test("unnamed options with a price or stock edit must be completed before listing creation", async () => {
  for (const edit of [{ priceDraft: "12" }, { inStock: false }]) {
    const { action, writes } = await loadCreateAction("new");
    const option = { label: "Oak", priceAdjustCents: 0, inStock: true };
    const variantGroupsJson = JSON.stringify(variantState.serializeVariantGroups([
      { name: "Wood", options: [option, { ...option, label: "", ...edit }] },
    ], false));
    const result = await action(null, formWith({ ...inStockForm, variantGroupsJson,
      saveAsDraft: "true", imageUrls: "synthetic", stockQuantity: "2",
    }));
    assert.equal(result.ok, false);
    assert.deepEqual(writes, []);
    assert.match(result.error, /option 2 in group 1/);
  }
});

for (const [field, change] of [
  ["title", { title: "Revised by another tab" }],
  ["price", { priceCents: 12_000, priceVersion: 2 }],
  ["photo", { photos: [{ id: "new", url: "https://cdn.example/new.jpg", originalUrl: null, altText: null, sortOrder: 0 }] }],
  ["option", { variantGroups: [{ id: "size", name: "Size", sortOrder: 0, options: [
    { id: "small", label: "Small", sortOrder: 0, priceAdjustCents: 1200, inStock: true },
  ] }] }],
]) {
  test(`an older listing edit cannot overwrite a newer ${field}`, async () => {
    const { action, newer, contentUpdates, statusWrites, reviewedTitles } = await loadEditAction({ listing: draft });
    Object.assign(newer, change, { updatedAt: new Date(1) });
    const result = await action(null, formWith(publishForm)).catch(error => error);
    assert.deepEqual(contentUpdates, []);
    assert.deepEqual(statusWrites, []);
    assert.deepEqual(reviewedTitles, []);
    assert.equal(result.ok, false);
    assert.match(result.error, /changed since you opened/);
  });
}

test("an older listing edit still saves against the latest timestamp after a stock-only update", async () => {
  const { action, newer, contentUpdates } = await loadEditAction({ listing: draft });
  Object.assign(newer, { stockQuantity: 3, updatedAt: new Date(1) });
  await assert.rejects(action(null, formWith(inStockForm)), /redirect:.*edit\?saved=1/);
  assert.equal(contentUpdates.length, 1);
  assert.equal(contentUpdates[0].stockQuantity, null);
  assert.equal(contentUpdates[0].expectedUpdatedAt.getTime(), 1);
});

for (const [event, before, after, quantity] of [
  ["last piece sells", ListingStatus.ACTIVE, ListingStatus.SOLD_OUT, 0],
  ["piece is restocked", ListingStatus.SOLD_OUT, ListingStatus.ACTIVE, 1],
]) {
  test(`the maker can save after the ${event} without overwriting inventory`, async () => {
    const harness = await loadEditAction({ listing: { ...soldOutInStock, status: before, stockQuantity: 1 - quantity } });
    harness.changeStock(after, quantity);
    await assert.rejects(harness.action(null, formWith(inStockForm)), /redirect:.*saved=1/);
    assert.equal(harness.contentUpdates.length, 1);
    const [write] = harness.contentUpdates;
    assert.equal(write.expectedStatus, after);
    assert.equal(write.expectedUpdatedAt.getTime(), 1);
    assert.equal(write.stockQuantity, null);
    assert.equal(harness.statusWrites[0].data.status, after);
  });
}

test("a sale never authorizes overwriting a competing edit or visibility change", async () => {
  for (const change of [{ priceCents: 11000 }, { status: ListingStatus.HIDDEN }]) {
    const harness = await loadEditAction({ listing: { ...soldOutInStock, status: ListingStatus.ACTIVE, stockQuantity: 1 } });
    harness.changeStock(ListingStatus.SOLD_OUT, 0);
    Object.assign(harness.newer, change);
    const result = await harness.action(null, formWith(inStockForm));
    assert.match(result.error, /changed since you opened/);
    assert.deepEqual(harness.contentUpdates, []);
  }
});

test("a sale still requires review before converting inventory to made-to-order", async () => {
  const harness = await loadEditAction({
    listing: { ...soldOutInStock, status: ListingStatus.ACTIVE, stockQuantity: 1 },
    stock: { prepareListingStockMutation: async () => assert.fail("stale stock conversion") },
  });
  harness.changeStock(ListingStatus.SOLD_OUT, 0);
  const result = await harness.action(null, formWith({
    ...validForm, processingTimeMinDays: "3", processingTimeMaxDays: "8",
  }));
  assert.match(result.error, /changed since you opened/);
  assert.deepEqual(harness.contentUpdates, []);
});

async function conversionHarness({ fromStock = true, locked = true, lockedQuantity, opening, references = [false] } = {}) {
  const listing = opening ?? { ...soldOutInStock, status: ListingStatus.ACTIVE, stockQuantity: 3 };
  if (!fromStock) Object.assign(listing, { listingType: "MADE_TO_ORDER", stockQuantity: null });
  const events = [];
  const harness = await loadEditAction({
    listing,
    stockClient: {
      async $queryRaw([sql], ...args) {
        if (sql.includes("grainline_listing_owner_stock_lock")) {
          events.push("lock");
          assert.deepEqual(args, [listing.id, listing.sellerId]);
          return locked ? [{ ...listing, stockQuantity: lockedQuantity ?? listing.stockQuantity }] : [];
        }
        assert.match(sql, /grainline_listing_delete_reference_state/);
        assert.deepEqual(args, ["user-1", listing.id]);
        events.push("check");
        return references.map(hasCheckoutReservations => ({ hasCheckoutReservations }));
      },
      systemAuditLog: {
        findUnique: async () => null,
        create: async () => events.push("receipt"),
      },
    },
  });
  const fields = fromStock
    ? { ...validForm, processingTimeMinDays: "3", processingTimeMaxDays: "8" }
    : { ...inStockForm, stockQuantity: "3" };
  return { ...harness, events, convert: () => harness.action(null, formWith(fields)) };
}

for (const fromStock of [true, false]) {
  const target = fromStock ? "MADE_TO_ORDER" : "IN_STOCK";
  test(`an open checkout blocks a change to ${target} under the listing lock`, async () => {
    const h = await conversionHarness({ fromStock, references: [true] });
    const result = await h.convert();
    assert.match(result.error, /checkout/i);
    assert.deepEqual(h.events, ["lock", "check"]);
    assert.deepEqual(h.contentUpdates, []);
  });
  test(`an unreserved change to ${target} saves one receipt`, async () => {
    const h = await conversionHarness({ fromStock });
    await assert.rejects(h.convert(), /redirect:.*saved=1/);
    assert.deepEqual(h.events, ["lock", "check", "receipt"]);
    assert.deepEqual(h.contentUpdates.map(write => write.listingType), [target]);
  });
}

test("an ordinary content save skips the conversion check while a checkout holds one piece", async () => {
  const h = await conversionHarness({ references: [true] });
  h.changeStock(ListingStatus.ACTIVE, 2);
  await assert.rejects(h.action(null, formWith(inStockForm)), /redirect:.*saved=1/);
  assert.deepEqual(h.events, []);
  assert.deepEqual(h.contentUpdates.map(write => write.stockQuantity), [null]);
});

test("a type change requires an inventory lock and an unambiguous checkout result", async () => {
  for (const options of [{ locked: false }, { references: [] }, { references: [null] }, { references: [false, false] }]) {
    const h = await conversionHarness(options);
    assert.equal((await h.convert()).ok, false);
    assert.deepEqual(h.events, options.locked === false ? ["lock"] : ["lock", "check"]);
    assert.deepEqual(h.contentUpdates, []);
  }
});

test("an inventory change that leaves stock available still requires review before conversion", async () => {
  for (const atLock of [true, false]) {
    const h = await conversionHarness({ lockedQuantity: 2 });
    if (!atLock) h.changeStock(ListingStatus.ACTIVE, 2);
    const result = await h.convert();
    assert.match(result.error, /changed since you opened/);
    assert.deepEqual(h.events, atLock ? ["lock"] : []);
    assert.deepEqual(h.contentUpdates, []);
  }
});

test("reservation changes quantity without advancing updatedAt before the owner read", async () => {
  const h = await conversionHarness({ lockedQuantity: 2 });
  // Unlike changeStock, only the quantity changes on the fresh read.
  h.newer.stockQuantity = 2;
  const result = await h.convert();
  assert.match(result.error, /changed since you opened/);
  assert.deepEqual(h.events, []);
  assert.deepEqual(h.contentUpdates, []);
});

for (const fromStock of [true, false]) {
  const target = fromStock ? "MADE_TO_ORDER" : "IN_STOCK";
  test(`after a checkout clears, the refused conversion to ${target} can be retried once`, async () => {
    const references = [true];
    const h = await conversionHarness({ fromStock, references });
    const first = await h.convert();
    assert.match(first.error, /checkout/i);
    assert.deepEqual(h.contentUpdates, []);
    assert.deepEqual(h.events, ["lock", "check"]);
    references[0] = false;
    await assert.rejects(h.convert(), /redirect:.*saved=1/);
    assert.deepEqual(h.events, ["lock", "check", "lock", "check", "receipt"]);
    assert.deepEqual(h.contentUpdates.map(row => row.listingType), [target]);
  });
}

test("a published custom piece with a notification warning accepts further edits after photo descriptions are filled", async () => {
  const harness = await loadEditAction({
    listing: { ...draft, isPrivate: true, reservedForUserId: "buyer", customOrderConversationId: "thread" },
    generatedAlt: "A walnut desk",
  });
  const warning = await harness.action(null, formWith(publishForm));
  assert.match(warning.error, /live, but the buyer was not notified/);
  assert.equal(harness.statusWrites[0].data.status, ListingStatus.ACTIVE);
  const refreshed = [{ ...draft.photos[0], altText: "A walnut desk" }];
  await assert.rejects(harness.action(warning, formWith({
    ...inStockForm, photoManifestJson: JSON.stringify(refreshed),
  })), /redirect:.*saved=1/);
  assert.equal(harness.contentUpdates[1].expectedStatus, ListingStatus.ACTIVE);
  assert.equal(harness.contentUpdates[1].photos[0].altText, "A walnut desk");
  assert.equal(harness.contentUpdates[1].photos[0].id, draft.photos[0].id);
});

test("an automatic photo fill does not authorize overwriting a different photo description", async () => {
  const harness = await loadEditAction({
    listing: { ...draft, isPrivate: true, reservedForUserId: "buyer", customOrderConversationId: "thread" },
    generatedAlt: "A walnut desk",
  });
  const warning = await harness.action(null, formWith(publishForm));
  assert.match(warning.error, /buyer was not notified/);
  harness.newer.photos = [{ ...draft.photos[0], altText: "An edit by another tab" }];
  const result = await harness.action(warning, formWith(inStockForm));
  assert.match(result.error, /changed since you opened/);
  assert.equal(harness.contentUpdates.length, 1);
});

test("a refused publish preserves the saved draft revision through further edits and validation errors", async () => {
  const harness = await loadEditAction({ listing: { ...draft, stockQuantity: 0 } });
  const refused = await harness.action(null, formWith(publishForm));
  assert.match(refused.error, /Add stock/);
  assert.equal(harness.contentUpdates[0].title, publishForm.title);
  const invalid = await harness.action(refused, formWith({ ...inStockForm, price: "" }));
  assert.equal(invalid.ok, false);
  assert.equal(harness.contentUpdates.length, 1);
  const edited = { ...inStockForm, title: "Another edit", description: "Keep this draft" };
  await assert.rejects(harness.action(invalid, formWith(edited)), /redirect:.*edit[?]saved=1/);
  assert.equal(harness.contentUpdates.length, 2);
  const second = harness.contentUpdates[1];
  assert.equal(second.expectedUpdatedAt.getTime(), 1);
  assert.equal(second.title, edited.title);
  assert.equal(second.description, edited.description);
  assert.equal(second.stockQuantity, null);
  assert.deepEqual(harness.statusWrites, []);
});

test("a refused publish does not authorize a later save over a competing draft", async () => {
  const harness = await loadEditAction({ listing: { ...draft, stockQuantity: 0 } });
  const refused = await harness.action(null, formWith(publishForm));
  assert.match(refused.error, /Add stock/);
  harness.saveOtherDraft();
  const result = await harness.action(refused, formWith(inStockForm));
  assert.match(result.error, /changed since you opened/);
  assert.equal(harness.contentUpdates.length, 1);
});

for (const competingSave of ["before publish read", "during review"]) {
  test(`a competing draft save ${competingSave} stops publication of the edited listing`, async () => {
    const harness = await loadEditAction({ listing: draft, competingSave });
    const result = await harness.action(null, formWith(publishForm));
    assert.equal(result.ok, false);
    assert.match(result.error, /changed/i);
    assert.equal(harness.contentUpdates.length, 1);
    assert.deepEqual(harness.reviewedTitles, competingSave === "during review" ? ["Finished desk"] : []);
    const retry = await harness.action(result, formWith(inStockForm));
    assert.match(retry.error, /changed since you opened/);
    assert.equal(harness.contentUpdates.length, 1);
    assert.deepEqual(harness.statusWrites, []);
  });
}

test("an unchanged saved revision can be published from each editable nonpublic status", async () => {
  for (const status of [ListingStatus.DRAFT, ListingStatus.HIDDEN, ListingStatus.REJECTED]) {
    const harness = await loadEditAction({ listing: { ...draft, status } });
    await assert.rejects(harness.action(null, formWith(publishForm)), /redirect:\/listing\/listing-1\?saved=1/);
    assert.deepEqual(harness.reviewedTitles, ["Finished desk"]);
    assert.deepEqual(harness.statusWrites.map(write => write.data.status), [ListingStatus.ACTIVE]);
  }
});

test("a legacy save without a publish intent stays in drafts", async () => {
  const harness = await loadEditAction({ listing: draft });
  await assert.rejects(harness.action(null, formWith(inStockForm)), /redirect:.*edit\?saved=1/);
  assert.deepEqual(harness.reviewedTitles, []);
  assert.deepEqual(harness.statusWrites, []);
});

test("a matching version held for review returns the editor to preview", async () => {
  const harness = await loadEditAction({ listing: draft, aiApproved: false });
  await assert.rejects(harness.action(null, formWith(publishForm)), /redirect:\/listing\/listing-1\?preview=1/);
  assert.deepEqual(harness.reviewedTitles, ["Finished desk"]);
  assert.deepEqual(harness.statusWrites.map(write => write.data.status), [ListingStatus.PENDING_REVIEW]);
});

test("stock restored while the AI reviews an edit brings the listing back to ACTIVE", async () => {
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

test("an active listing whose stock ran out during review comes back sold out", async () => {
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
        throw new stockMutation.StockMutationExpired("mutation-1", { kind: "IN_STOCK", quantity: 0 });
      },
    },
  });
  const result = await action(null, formWith({ ...validForm, listingType: "IN_STOCK", stockQuantity: "3" }));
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
    listing: { ...baseListing, isPrivate: true },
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
      listing: { ...baseListing, isPrivate: true },
    });
    const result = await action(null, formWith({ ...validForm, [field]: value }));
    assert.equal(result.ok, false);
    assert.match(result.error, /Package|finite|between/);
    assert.equal(contentUpdates.length, 0);
  }
});

// Keep uncontrolled text while its input remains mounted. A disabled
// fieldset contributes no values, just like a field omitted from the form.
function fulfillmentFields(props) {
  const hooks = [], uncontrolled = new Map();
  let index, tree, inputs;
  const Fields = loadWithStubs("src/components/ListingTypeFields.tsx", {
    react: {
      useId: () => "id", useRef: current => ({ current }),
      useState(initial) {
        const i = index++;
        if (!(i in hooks)) hooks[i] = initial;
        return [hooks[i], value => { hooks[i] = value; }];
      },
    },
    "@/lib/categories": { CATEGORY_VALUES: [] }, "@/lib/listingFulfillmentDays": fulfillmentDays,
  }).default;
  function visit(node, disabled = false) {
    if (Array.isArray(node)) return node.forEach(child => visit(child, disabled));
    if (!node?.props) return;
    if (node.type === "fieldset") assert.equal(node.props.disabled, node.props.hidden);
    if (node.type === "input") inputs.set(node.props.name, { ...node.props, disabled: disabled || node.props.disabled });
    visit(node.props.children, disabled || node.props.disabled);
  }
  function render() {
    index = 0;
    tree = Fields(props);
    inputs = new Map();
    visit(tree);
    for (const name of uncontrolled.keys()) if (!inputs.has(name)) uncontrolled.delete(name);
  }
  render();
  return {
    change(name, value) {
      const input = inputs.get(name);
      assert.ok(input && !input.disabled);
      if (input.onChange) input.onChange({ target: { value } });
      else uncontrolled.set(name, value);
      render();
    },
    select(label) {
      findNode(tree, node => node.props?.role === "radio" && node.props.children === label).props.onClick();
      render();
    },
    description(name) {
      const id = inputs.get(name)["aria-describedby"];
      return id && findNode(tree, node => node.type === "p" && node.props.id === id)?.props.children;
    },
    restoreAfterRefusal() {
      // React resets plain fields. ActionForm restores only submitted names.
      for (const [name, input] of inputs) if (input.disabled) uncontrolled.delete(name);
      render();
    },
    values() {
      return Object.fromEntries([...inputs].filter(([, input]) => !input.disabled)
        .map(([name, input]) => [name, input.value ?? uncontrolled.get(name) ?? String(input.defaultValue)]));
    },
  };
}

test("processing guidance explains the minimum-only refusal before a maker saves", async () => {
  const fields = fulfillmentFields({});
  const minimumHelp = fields.description("processingTimeMinDays");
  const maximumHelp = fields.description("processingTimeMaxDays");
  fields.change("processingTimeMinDays", "9");
  const { action, contentUpdates } = await loadEditAction({ listing: { ...baseListing, isPrivate: true } });
  const refused = await action(null, formWith({ ...validForm, ...fields.values() }));
  assert.match(refused.error, /Add a maximum processing time/);
  assert.equal(contentUpdates.length, 0);
  assert.match(minimumHelp ?? "", /If you enter a minimum, add a maximum/);
  assert.equal(maximumHelp, minimumHelp);
  fields.change("processingTimeMinDays", "");
  fields.change("processingTimeMaxDays", "12");
  await assert.rejects(action(refused, formWith({ ...validForm, ...fields.values() })), /edit\?saved=1/);
  assert.equal(contentUpdates[0].processingTimeMinDays, null);
  assert.equal(contentUpdates[0].processingTimeMaxDays, 12);
});

test("made-to-order lead times survive a round trip through in-stock and reach the edit action", async () => {
  const fields = fulfillmentFields({ minDays: 2, maxDays: 6 });
  fields.change("processingTimeMinDays", "9");
  fields.change("processingTimeMaxDays", "12");
  fields.select("In Stock");
  fields.change("stockQuantity", "17");
  fields.change("shipsWithinDays", "8");
  fields.select("Made to Order");
  const data = fields.values();
  assert.equal("stockQuantity" in data || "shipsWithinDays" in data, false);
  const { action, contentUpdates } = await loadEditAction({
    listing: { ...baseListing, isPrivate: true, processingTimeMinDays: 2, processingTimeMaxDays: 6 },
  });
  await assert.rejects(action(null, formWith({ ...validForm, ...data })), /edit\?saved=1/);
  const { processingTimeMinDays, processingTimeMaxDays } = contentUpdates[0];
  assert.deepEqual([processingTimeMinDays, processingTimeMaxDays], [9, 12]);
});

test("new stock and dispatch drafts stay separate from a hidden invalid processing range", () => {
  const fields = fulfillmentFields({});
  fields.select("In Stock");
  fields.change("stockQuantity", "17");
  fields.change("shipsWithinDays", "8");
  fields.select("Made to Order");
  fields.change("processingTimeMinDays", "999");
  fields.select("In Stock");
  assert.deepEqual(fields.values(), { listingType: "IN_STOCK", stockQuantity: "17", shipsWithinDays: "8" });
});

test("existing inventory is always saved separately from a changed dispatch time", () => {
  const fields = fulfillmentFields({ listingType: "IN_STOCK", stockQuantityEditor: "separate control", shipsWithinDays: 3 });
  fields.change("shipsWithinDays", "6");
  fields.select("Made to Order");
  fields.select("In Stock");
  assert.deepEqual(fields.values(), { listingType: "IN_STOCK", shipsWithinDays: "6" });
});

test("a refused submit on the active tab keeps the inactive draft", () => {
  const fields = fulfillmentFields({ maxDays: 6 });
  fields.change("processingTimeMaxDays", "12");
  fields.select("In Stock");
  fields.restoreAfterRefusal();
  fields.select("Made to Order");
  assert.equal(fields.values().processingTimeMaxDays, "12");
});

test("a conversion refused at checkout must reread restored stock and newer edits before saving once", async () => {
  // The buyer reserved two out of three. The listing is still ACTIVE throughout the hold.
  const references = [true];
  const held = { ...soldOutInStock, status: ListingStatus.ACTIVE, stockQuantity: 1 };
  const first = await conversionHarness({ references, opening: held });
  const refused = await first.convert();
  assert.match(refused.error, /checkout/i);
  assert.deepEqual(first.events, ["lock", "check"]);

  // Feed the confirmed RESTORED result, not a clock-based expiry. Quantity alone can change.
  references[0] = false;
  first.newer.stockQuantity = 3;
  const form = title => formWith({ ...validForm, title, processingTimeMinDays: "3", processingTimeMaxDays: "8" });
  const stale = await first.action(refused, form(held.title));
  assert.match(stale.error, /changed since you opened/);
  assert.deepEqual(first.events, ["lock", "check"]);
  assert.deepEqual(first.contentUpdates, []);
  assert.deepEqual(first.statusWrites, []);

  const restored = { ...held, stockQuantity: 3 };
  const second = await conversionHarness({ references, opening: restored });
  second.saveOtherDraft();
  assert.match((await second.convert()).error, /changed since you opened/);
  assert.deepEqual(second.contentUpdates, []);
  assert.deepEqual(second.statusWrites, []);
  assert.deepEqual(second.events, []);

  const latest = { ...restored, title: "Unfinished sample", updatedAt: new Date(restored.updatedAt.getTime() + 1) };
  const fresh = await conversionHarness({ references, opening: latest });
  const submit = findNode(fresh.tree, node => typeof node.props?.action === "function").props.action;
  await assert.rejects(submit(null, form(latest.title)), /redirect:.*saved=1/);
  // Replay the submitted action itself, before accepting a fresh binding from Next.
  assert.match((await submit(null, form(latest.title))).error, /changed since you opened/);
  assert.deepEqual(fresh.events, ["lock", "check", "receipt"]);
  assert.equal(fresh.contentUpdates.length, 1);
  const [write] = fresh.contentUpdates;
  assert.equal(write.expectedListingType, "IN_STOCK");
  assert.deepEqual(write.expectedUpdatedAt, latest.updatedAt);
  assert.equal(write.title, latest.title);
  assert.equal(write.photos[0].id, latest.photos[0].id);
  assert.equal(write.listingType, "MADE_TO_ORDER");
  assert.equal(write.stockQuantity, null);
});

test("package review returns to the source page only after an ordinary save", async () => {
  for (const [status, setup, from, destination] of [
    ["ACTIVE", "packages", "all", "setup=packages&page=3"],
    ["ACTIVE", "packages", "https://example.invalid", "status=active&setup=packages&page=3"],
    ["DRAFT", "draft-package", "", "status=draft&setup=packages&page=3"],
  ]) {
    const listing = { ...draft, status };
    const { action } = await loadEditAction({ listing });
    const data = formWith({ ...inStockForm, setup, from, packagePage: "3" });
    await assert.rejects(action(null, data), error =>
      error.message === "redirect:/dashboard/listings?" + destination + "#workshop-listings-results");
  }
});

test("package review preserves the setup draft and never intercepts publishing or a sale", async () => {
  const setup = "draft-package";
  const { action } = await loadEditAction({ listing: draft });
  await assert.rejects(action(null, formWith({ ...inStockForm, setup })),
    /redirect:\/dashboard\/listings\/listing-1\/edit\?saved=1&setup=draft-package#package$/);
  const publishing = await loadEditAction({ listing: draft });
  await assert.rejects(publishing.action(null, formWith({ ...publishForm, setup, packagePage: "2" })),
    /redirect:\/listing\/listing-1\?saved=1$/);
  const last = await loadEditAction({ listing: { ...draft, status: "ACTIVE" } });
  last.changeStock("SOLD_OUT", 0);
  await assert.rejects(last.action(null, formWith({ ...inStockForm, setup: "packages", packagePage: "2" })),
    /redirect:\/listing\/listing-1\?saved=1$/);
});

test("package review only links back to a fixed listing or setup destination", async () => {
  const show = (listing, renderOnly) => loadEditAction({ listing, renderOnly });
  const tree = await show(draft, { setup: "draft-package", packagePage: "5", from: "all" });
  assert.ok(findNode(tree, node => node.props?.id === "package"));
  assert.equal(findNode(tree, node => node.props?.name === "packagePage").props.value, 5);
  assert.equal(findNode(tree, node => node.props?.name === "from").props.value, "all");
  assert.ok(findNode(tree, node => node.props?.href === "/dashboard/listings?setup=packages&page=5#workshop-listings-results"));
  const first = await show(draft, { setup: "draft-package" });
  assert.ok(findNode(first, node => node.props?.href === "/dashboard/onboarding"));
  assert.equal(findNode(first, node => node.props?.name === "packagePage"), null);
  for (const params of [{}, { setup: "packages" }, { setup: ["draft-package"] }]) {
    assert.equal(findNode(await show(draft, params), node => node.props?.id === "package"), null);
  }
});
