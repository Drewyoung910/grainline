import assert from "node:assert/strict";
import test from "node:test";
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
import * as variantState from "../src/lib/variantEditorState.ts";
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

async function loadEditAction({ listing, currentStock = listing.stockQuantity, aiApproved = true, stock = {}, competingSave }) {
  const statusWrites = [];
  const contentUpdates = [];
  const reviewedTitles = [];
  let currentTitle = listing.title;
  let currentStatus = listing.status;
  let currentUpdatedAt = listing.updatedAt;
  function saveOtherDraft() {
    currentTitle = "Unfinished sample";
    currentUpdatedAt = new Date(currentUpdatedAt.getTime() + 1);
  }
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
    title: currentTitle,
    status: currentStatus,
    stockQuantity: currentStock,
    updatedAt: currentUpdatedAt,
  });
  const ports = {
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
      listingOwnerEditor: async () => ownerState(),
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
    "@/lib/listingFulfillmentDays": fulfillmentDays,
    "@/lib/listingPrice": listingPrice,
    "@/lib/listingMaterials": listingMaterials,
    "@/lib/listingPackageInput": listingPackageInput,
    "@/lib/listingFormInput": listingInput,
    "@/lib/listingStockMutation": { ...stockMutation, lockListingStock: async () => listing, ...stock },
    "@/lib/listingVariants": listingVariants,
    "@/lib/money": money,
    "@/lib/sanitize": sanitize,
    "@/lib/categories": { CATEGORY_VALUES: [] },
    "@/lib/stockMutationState": { MAX_MANUAL_STOCK_QUANTITY: 9999 },
    "@/lib/photoAltTextBackfill": { backfillEmptyAltTexts: async () => {} },
    "@/lib/publicPaths": { publicListingPath: (id) => `/listing/${id}` },
    "@/lib/ai-review": {
      reviewListingWithAI: async ({ title }) => {
        reviewedTitles.push(title);
        if (competingSave === "during review") saveOtherDraft();
        return { approved: aiApproved, flags: [], confidence: 0.99, reason: "", altTexts: [] };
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
    "@/app/seller/[id]/shop/actions": shop,
  });
  const tree = await page.default({ params: Promise.resolve({ id: listing.id }), searchParams: Promise.resolve({}) });
  const action = findNode(tree, node => typeof node.props?.action === "function").props.action;
  const field = name => renderToStaticMarkup(findNode(tree, node => node.props?.name === name));
  return { tree, action, field, statusWrites, contentUpdates, reviewedTitles };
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

async function loadCreateAction(kind) {
  const writes = [];
  const Page = loadWithStubs(`src/app/dashboard/listings/${kind}/page.tsx`, {
    "@prisma/client": { ListingStatus },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/ensureSeller": { ensureSeller: () => ({
      me: { id: "maker" }, seller: { id: "shop", userId: "maker", chargesEnabled: true, vacationMode: false },
    }) },
    "@/lib/userRelationshipAccess": { userConversationParticipants: () => [] },
    "@/lib/conversationMessageAuthority": {
      getActorConversation: () => ({ id: "thread", userAId: "maker", userBId: "buyer" }),
      startActorConversation: () => ({ conversationId: "thread" }),
      findLatestActorCustomOrderRequest: () => null,
    },
    "@/lib/listingOwnerAccess": {
      // Stop at the write boundary before any review or notification.
      createListingOwner: (_userId, input) => { writes.push(input); return null; },
    },
    "@/lib/uploadPersistenceVerification": { verifyFirstPartyMediaUrlPairsForUser: ({ urls }) =>
      ({ ok: true, pairs: urls.map(url => ({ url, originalUrl: null })) }) },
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
  const tree = await Page({ searchParams: Promise.resolve({ conversationId: "thread", buyerId: "buyer" }) });
  const { action } = findNode(tree, node => typeof node.props?.action === "function").props;
  return { action, writes };
}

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

test("clearing a saved option name cannot silently remove it on edit", async () => {
  const listing = { ...draft, variantGroups: [{ id: "wood", name: "Wood", sortOrder: 0, options: [
    { id: "oak", label: "Oak", sortOrder: 0, inStock: true, priceAdjustCents: 0 },
    { id: "ash", label: "Ash", sortOrder: 1, inStock: false, priceAdjustCents: 250 },
  ] }] };
  const { action, tree, contentUpdates } = await loadEditAction({ listing });
  const { initialVariantGroups, listingType } = findNode(tree, node => node.props?.initialVariantGroups).props;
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
    name: "Wood", options: [{ label: "Ash", priceAdjustCents: 250, inStock: false }],
  }]);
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

for (const competingSave of ["before publish read", "during review"]) {
  test(`a competing draft save ${competingSave} stops publication of the edited listing`, async () => {
    const harness = await loadEditAction({ listing: draft, competingSave });
    const result = await harness.action(null, formWith(publishForm));
    assert.equal(result.ok, false);
    assert.match(result.error, /changed/i);
    assert.equal(harness.contentUpdates.length, 1);
    assert.deepEqual(harness.reviewedTitles, competingSave === "during review" ? ["Finished desk"] : []);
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
