// src/app/dashboard/listings/[id]/edit/page.tsx
import { keepSavedOptionIds } from "@/lib/savedOptionIds";
import { notFound, redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { after } from "next/server";
import ActionForm, { SubmitButton } from "@/components/ActionForm";
import CharCounter, { InputCharCounter } from "@/components/CharCounter";
import EditPhotoGrid from "@/components/EditPhotoGrid";
import ListingTypeVariantSection from "@/components/ListingTypeVariantSection";
import ListingPackageFields from "@/components/ListingPackageFields";
import { Suspense } from "react";
import ListingDeliveryHint from "@/components/ListingDeliveryHint";
import TagsInput from "@/components/TagsInput";
import { ListingStatus, type ListingType } from "@prisma/client";
import { normalizeFormLineBreaks, sanitizeText, truncateText } from "@/lib/sanitize";
import { publicListingPath } from "@/lib/publicPaths";
import { listingRestockNotice } from "@/lib/listingActionState";
import { listingEditBlockReason, savedListingText } from "@/lib/listingEditState";
import {
  listingDimensions,
  listingCategoryInput,
  listingInventoryInput,
  listingTagsInput,
  listingTextInput,
  listingVariantInput,
} from "@/lib/listingFormInput";
import { parseMoneyInputToCents } from "@/lib/money";
import { listingPriceMaxError } from "@/lib/listingPrice";
import {
  MAX_LISTING_MATERIAL_CODE_POINTS,
  MAX_LISTING_MATERIALS,
  parseListingMaterials,
} from "@/lib/listingMaterials";
import { validateVariantGroupsForBasePrice } from "@/lib/listingVariants";
import { revalidateFeaturedMakerCaches, revalidateListingSearchCaches } from "@/lib/searchCache";
import { isFirstPartyMediaUrlForUser } from "@/lib/urlValidation";
import { filterVerifiedFirstPartyMediaUrlsForUser } from "@/lib/uploadPersistenceVerification";
import { syncListingDirectUploadReferences } from "@/lib/directUploadLifecycle";
import { expireOpenCheckoutSessionsForListing } from "@/lib/checkoutSessionExpiry";
import { listingMutationRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { logServerError } from "@/lib/serverErrorLogger";
import type { Metadata } from "next";
import { createHash, randomUUID } from "node:crypto";
import InventoryQuantityControl from "@/components/InventoryQuantityControl";
import { assertListingTypeChangeAvailable, lockListingStock, prepareListingStockMutation, recordListingStockMutation, StockMutationConflict, StockMutationExpired } from "@/lib/listingStockMutation";
import { listingProcessingWindowError, parseListingFulfillmentDays } from "@/lib/listingFulfillmentDays";
import {
  parseListingPackageInput,
  storedPackageDimensionCmToIn,
  storedPackageWeightGramsToLb,
} from "@/lib/listingPackageInput";
import { userClerkGate } from "@/lib/userIdentityAccess";
import { sellerOwnerCore, sellerOwnerListingReview } from "@/lib/sellerProfileOwnerAccess";
import {
  listingOwnerActionState,
  listingOwnerAiReviewContext,
  listingOwnerEditor,
  readListingOwnerEditor,
  listingOwnerTransition,
  updateListingOwnerContent,
} from "@/lib/listingOwnerAccess";
import { applyVersionBoundListingAiReviewTransition } from "@/lib/listingAiReviewTransition";
import { withDbUserContext } from "@/lib/dbUserContext";

export const metadata: Metadata = { robots: { index: false, follow: false } };

type SaveResult = { ok: boolean; error?: string; savedRevisions?: string[] };
type EditContext = { status: ListingStatus; listingType: ListingType; stockQuantity: number | null; mutationId: string; issuedAt: number; revision: string };

function packageReviewPath(page: number, draft: boolean, from: unknown) {
  const filter = from === "all" ? "all" : draft ? "draft" : "active";
  const status = filter === "all" ? "" : `status=${filter}&`;
  return `/dashboard/listings?${status}setup=packages&page=${page}#workshop-listings-results`;
}

function queueCheckoutSessionExpiryForListing(listingId: string, sellerId: string, source: string) {
  after(() =>
    expireOpenCheckoutSessionsForListing({
      listingId,
      sellerId,
      source,
    }),
  );
}

function normalizeVariantGroupsForCompare(
  groups: ReadonlyArray<{
    name: string;
    sortOrder: number;
    options: ReadonlyArray<{ label: string; priceAdjustCents: number; sortOrder: number; inStock: boolean }>;
  }>
) {
  return groups
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((group) => ({
      name: group.name,
      options: group.options
        .slice()
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((option) => ({
          label: option.label,
          priceAdjustCents: option.priceAdjustCents,
          inStock: option.inStock,
        })),
    }));
}

type ExistingPhotoForManifest = {
  id: string;
  url: string;
  originalUrl: string | null;
  altText: string | null;
};

type PhotoManifestItem = {
  id: string | null;
  url: string;
  originalUrl: string | null;
  altText: string | null;
};

function parsePhotoManifestField(
  value: FormDataEntryValue | null,
  existingPhotos: ReadonlyArray<ExistingPhotoForManifest>,
  clerkUserId: string,
): { ok: true; photos: PhotoManifestItem[] } | { ok: false; error: string } {
  if (typeof value !== "string" || value.trim() === "") {
    return {
      ok: true,
      photos: existingPhotos.map((photo) => ({
        id: photo.id,
        url: photo.url,
        originalUrl: photo.originalUrl,
        altText: photo.altText,
      })),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return { ok: false, error: "Invalid photo data. Refresh and try again." };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, error: "Invalid photo data. Refresh and try again." };
  }
  if (parsed.length > 10) {
    return { ok: false, error: "Listings can have up to 10 photos." };
  }

  const existingById = new Map(existingPhotos.map((photo) => [photo.id, photo]));
  const photos: PhotoManifestItem[] = [];
  for (const raw of parsed) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, error: "Invalid photo data. Refresh and try again." };
    }
    const item = raw as Record<string, unknown>;
    const rawId = typeof item.id === "string" && item.id.trim() ? item.id.trim() : null;
    const existingPhoto = rawId ? existingById.get(rawId) : null;
    if (rawId && !existingPhoto) {
      return { ok: false, error: "Invalid photo data. Refresh and try again." };
    }
    const url = typeof item.url === "string" ? item.url.trim() : "";
    const isExistingUrl =
      Boolean(existingPhoto) &&
      (url === existingPhoto?.url || (existingPhoto?.originalUrl ? url === existingPhoto.originalUrl : false));
    if (!url || (!isExistingUrl && !isFirstPartyMediaUrlForUser(url, clerkUserId, ["listingImage"]))) {
      return { ok: false, error: "Invalid photo URL. Use uploaded Grainline images only." };
    }
    const rawOriginalUrl = typeof item.originalUrl === "string" ? item.originalUrl.trim() : "";
    const originalUrl = existingPhoto
      ? existingPhoto.originalUrl ?? existingPhoto.url
      : rawOriginalUrl && isFirstPartyMediaUrlForUser(rawOriginalUrl, clerkUserId, ["listingImage"])
        ? rawOriginalUrl
        : url;
    const altText = truncateText(sanitizeText(String(item.altText ?? "").trim()), 200) || null;
    photos.push({ id: rawId, url, originalUrl, altText });
  }

  return { ok: true, photos };
}

// Inventory and public counters can move independently of an open editor.
// Compare editable content first, then use the fresh timestamp for the SQL
// compare-and-set, which closes the gap between that read and the write.
function editorRevision(listing: NonNullable<Awaited<ReturnType<typeof listingOwnerEditor>>>) {
  const { stockQuantity: _quantity, updatedAt: _timestamp, ...content } = listing;
  // The last sale or a restock changes availability, not the maker's edits.
  if (content.listingType === "IN_STOCK" && content.status === ListingStatus.SOLD_OUT) {
    content.status = ListingStatus.ACTIVE;
  }
  return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

async function updateListing(
  listingId: string,
  stockContext: EditContext,
  previous: unknown,
  formData: FormData
): Promise<SaveResult> {
  "use server";

  // A refresh can race another editor. Previous form state can only narrow
  // the bound revision check, never replace it or grant access to a new row.
  const savedRevisions = previous && typeof previous === "object" && "savedRevisions" in previous
    && Array.isArray(previous.savedRevisions) && previous.savedRevisions.length <= 2
    && previous.savedRevisions.every(value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value))
    ? previous.savedRevisions : undefined;
  if (savedRevisions && !savedRevisions.includes(stockContext.revision)) {
    return { ok: false, savedRevisions, error: staleEditMessage };
  }
  const result = await saveListing(listingId, stockContext, formData);
  // Validation errors replace useActionState as well. Keep the guard until
  // the next committed save supplies its own revision or redirects.
  return savedRevisions && !result.savedRevisions ? { ...result, savedRevisions: [stockContext.revision] } : result;
}

const staleEditMessage = "This listing changed since you opened it. Copy your edits, then refresh to review the newer version.";

async function saveListing(listingId: string, stockContext: EditContext, formData: FormData): Promise<SaveResult> {
  const { userId } = await auth();
  if (!userId) return { ok: false, error: "Not signed in" };
  const { success: rlOk } = await safeRateLimit(listingMutationRatelimit, userId);
  if (!rlOk) return { ok: false, error: "Too many listing updates. Try again shortly." };
  const actor = await userClerkGate(prisma, userId);
  if (!actor || actor.banned || actor.deletedAt) {
    return { ok: false, error: "Your account is not available." };
  }
  const sellerCore = await sellerOwnerCore(actor.id);
  if (!sellerCore) return { ok: false, error: "Not allowed" };

  const text = listingTextInput(formData);
  if (!text.ok) return text;
  const { title, description, metaDescription } = text.value;
  const priceCents = parseMoneyInputToCents(formData.get("price"));

  // Tags
  const tagInput = listingTagsInput(formData);
  if (!tagInput.ok) return tagInput;
  const tags = tagInput.value;

  // Match create: sellers edit inches/pounds while storage remains cm/grams.
  const packageResult = parseListingPackageInput({
    lengthIn: formData.get("pkgLengthIn"),
    widthIn: formData.get("pkgWidthIn"),
    heightIn: formData.get("pkgHeightIn"),
    weightLb: formData.get("pkgWeightLb"),
  });
  if (!packageResult.ok) return packageResult;
  const {
    packagedLengthCm,
    packagedWidthCm,
    packagedHeightCm,
    packagedWeightGrams,
  } = packageResult.value;

  const categoryInput = listingCategoryInput(formData);
  if (!categoryInput.ok) return categoryInput;
  const category = categoryInput.value;

  // Listing type & inventory
  const inventory = listingInventoryInput(formData, stockContext.listingType);
  if (!inventory.ok) return inventory;
  const { listingType, stockQuantity } = inventory.value;
  const shipsWithinDaysResult = listingType === "IN_STOCK"
    ? parseListingFulfillmentDays(formData.get("shipsWithinDays"), "Ships-within time")
    : { ok: true as const, value: null };
  if (!shipsWithinDaysResult.ok) return shipsWithinDaysResult;
  const shipsWithinDays = shipsWithinDaysResult.value;

  // Processing time (only for MADE_TO_ORDER)
  const processingTimeMinDaysResult = listingType === "MADE_TO_ORDER"
    ? parseListingFulfillmentDays(formData.get("processingTimeMinDays"), "Minimum processing time")
    : { ok: true as const, value: null };
  if (!processingTimeMinDaysResult.ok) return processingTimeMinDaysResult;
  const processingTimeMaxDaysResult = listingType === "MADE_TO_ORDER"
    ? parseListingFulfillmentDays(formData.get("processingTimeMaxDays"), "Maximum processing time")
    : { ok: true as const, value: null };
  if (!processingTimeMaxDaysResult.ok) return processingTimeMaxDaysResult;
  const processingTimeMinDays = processingTimeMinDaysResult.value;
  const processingTimeMaxDays = processingTimeMaxDaysResult.value;

  // Materials (comma-separated string converted to an array)
  const materialsResult = parseListingMaterials(String(formData.get("materials") ?? ""));
  if (!materialsResult.ok) return { ok: false, error: materialsResult.error };
  const materials = materialsResult.value;

  // Product dimensions (inches)
  const dimensions = listingDimensions(formData);
  if (!dimensions.ok) return dimensions;
  const { productLengthIn, productWidthIn, productHeightIn } = dimensions.value;

  // Variants
  const options = listingVariantInput(formData);
  if (!options.ok) return options;
  const variantGroups = options.value;

  if (!title || priceCents === null || priceCents <= 0) {
    return { ok: false, error: "Please provide a valid title and price." };
  }
  const priceMaxError = listingPriceMaxError(priceCents);
  if (priceMaxError) return { ok: false, error: priceMaxError };
  const variantPriceError = validateVariantGroupsForBasePrice(variantGroups, priceCents);
  if (variantPriceError) return { ok: false, error: variantPriceError };
  const processingWindowError = listingProcessingWindowError(processingTimeMinDays, processingTimeMaxDays);
  if (processingWindowError) return { ok: false, error: processingWindowError };

  // Guard ownership
  const listing = await listingOwnerEditor(actor.id, listingId);
  if (!listing) return { ok: false, error: "Not allowed" };
  const blockReason = listingEditBlockReason(listing);
  if (blockReason) return { ok: false, error: blockReason };

  // Converting the listing type is an inventory mutation, unlike a content save.
  const changingType = listingType !== stockContext.listingType;
  if (
    editorRevision(listing) !== stockContext.revision ||
    (changingType && (listing.status !== stockContext.status || listing.stockQuantity !== stockContext.stockQuantity))
  ) {
    return { ok: false, error: staleEditMessage };
  }

  const photoManifest = parsePhotoManifestField(formData.get("photoManifestJson"), listing.photos, userId);
  if (!photoManifest.ok) return { ok: false, error: photoManifest.error };
  // Photos are optional on a private custom listing, as its create form says.
  if (photoManifest.photos.length === 0 && !listing.isPrivate) {
    return { ok: false, error: "Add at least one listing photo before saving." };
  }
  const existingPhotoUrls = new Set(
    listing.photos.flatMap((photo) => [photo.url, photo.originalUrl].filter((url): url is string => Boolean(url))),
  );
  const submittedNewPhotoUrls = new Set<string>();
  for (const photo of photoManifest.photos) {
    for (const url of [photo.url, photo.originalUrl].filter((value): value is string => Boolean(value))) {
      if (!existingPhotoUrls.has(url)) submittedNewPhotoUrls.add(url);
    }
  }
  if (submittedNewPhotoUrls.size > 0) {
    const verifiedNewPhotoUrls = new Set(await filterVerifiedFirstPartyMediaUrlsForUser({
      urls: [...submittedNewPhotoUrls],
      max: submittedNewPhotoUrls.size,
      clerkUserId: userId,
      accountUserId: actor.id,
      allowedEndpoints: ["listingImage"],
    }));
    if (verifiedNewPhotoUrls.size !== submittedNewPhotoUrls.size) {
      return { ok: false, error: "Invalid photo URL. Re-upload the photo and try again." };
    }
  }
  // Detect price/variant changes for priceVersion bump and to flag this
  // save as a content edit that should go through AI re-review.
  const priceValueChanged = priceCents !== listing.priceCents;
  const previousVariantGroups = normalizeVariantGroupsForCompare(listing.variantGroups);
  const nextVariantGroups = normalizeVariantGroupsForCompare(
    variantGroups.map((group, groupIndex) => ({
      name: group.name,
      sortOrder: groupIndex,
      options: group.options.map((option, optionIndex) => ({
        label: option.label,
        priceAdjustCents: option.priceAdjustCents,
        sortOrder: optionIndex,
        inStock: option.inStock,
      })),
    }))
  );
  const variantsChanged = JSON.stringify(previousVariantGroups) !== JSON.stringify(nextVariantGroups);
  // Save on an ACTIVE or SOLD_OUT public listing triggers AI re-review of the
  // new content before that content can remain public or be restocked to ACTIVE.
  // Photo upload alone does NOT (that was the original "kick-out" bug —
  // photos route used to flip status mid-edit). The seller controls
  // when review runs by clicking Save. Bypassing review by skipping
  // Save isn't possible because Save is the only way to commit edits.
  const wantsPublish = formData.get("publish") === "true";
  let updatedListing: {
    savedEditor: Awaited<ReturnType<typeof listingOwnerEditor>>;
    title: string;
    updatedAt: Date;
    requiresReview: boolean;
    approvedStatus: ListingStatus;
  };
  try {
    updatedListing = await withDbUserContext(actor.id, async (tx) => {
      // Ordinary content saves never rewrite stock. A listing-type conversion
      // is an explicit, separately identified inventory operation in this same
      // transaction, so replay cannot recreate stock after a later conversion.
      const scope = { listingId, sellerId: listing.sellerId, actorId: actor.id };
      const modeMutation = changingType
        ? await prepareListingStockMutation(tx, scope, stockContext, {
            kind: "listing-type", previousType: stockContext.listingType, listingType, stockQuantity,
          })
        : null;
      if (changingType && !modeMutation) throw new StockMutationConflict(staleEditMessage);
      if (modeMutation?.replayed) throw new StockMutationConflict("This listing-type change was already saved. Refresh the listing before editing again.");
      const locked = modeMutation?.listing ?? await lockListingStock(tx, scope);
      if (!locked || locked.listingType !== stockContext.listingType || locked.status !== listing.status) {
        throw new StockMutationConflict("Listing state changed. Refresh before saving; newer stock was preserved.");
      }
      const lockedBlockReason = listingEditBlockReason({ ...locked, status: locked.status as ListingStatus });
      if (lockedBlockReason) throw new StockMutationConflict(lockedBlockReason);
      if (modeMutation) {
        if (locked.stockQuantity !== listing.stockQuantity) throw new StockMutationConflict(staleEditMessage);
        await assertListingTypeChangeAvailable(tx, scope);
      }
      const updated = await updateListingOwnerContent(tx, {
        listingId,
        expectedUpdatedAt: listing.updatedAt,
        expectedStatus: listing.status,
        expectedListingType: stockContext.listingType,
        title,
        description,
        priceCents,
        incrementPriceVersion: priceValueChanged || variantsChanged,
        tags,
        metaDescription,
        materials,
        productLengthIn,
        productWidthIn,
        productHeightIn,
        packagedLengthCm,
        packagedWidthCm,
        packagedHeightCm,
        packagedWeightGrams,
        category,
        listingType,
        stockQuantity,
        shipsWithinDays,
        processingTimeMinDays,
        processingTimeMaxDays,
        photos: photoManifest.photos.map((photo) => ({
          id: photo.id,
          url: photo.url,
          originalUrl: photo.originalUrl ?? photo.url,
          altText: photo.altText,
        })),
        variantGroups: keepSavedOptionIds(variantGroups.map((group) => ({
          name: group.name,
          options: group.options.filter((option) => option.label).map((option) => ({
            label: option.label,
            priceAdjustCents: option.priceAdjustCents,
            inStock: option.inStock,
          })),
        })), listing.variantGroups),
      });
      if (!updated.applied) {
        throw new StockMutationConflict(
          "Listing state changed. Refresh before saving; newer edits were preserved.",
        );
      }

      await syncListingDirectUploadReferences({
        client: tx,
        userId: actor.id,
        listingId,
      });

      if (modeMutation) await recordListingStockMutation(tx, modeMutation, { listingType, stockQuantity });

      // Capture generated photo and option IDs under the same row lock. A
      // post-publication read could already contain somebody else's edits.
      const savedEditor = wantsPublish && !updated.requiresReview
        ? await readListingOwnerEditor(tx, listingId)
        : null;
      return { ...updated, savedEditor };
    });
    if (updatedListing.requiresReview && listing.status === ListingStatus.ACTIVE) {
      queueCheckoutSessionExpiryForListing(listingId, listing.sellerId, "listing_edit_pending_review");
    }
  } catch (error) {
    // The token behind a listing-type change is issued by the server when this
    // page loads, so the shared "check your device clock" text would be wrong.
    if (error instanceof StockMutationExpired) {
      return { ok: false, error: "This page has been open for more than a day. Reload it, then change the listing type again." };
    }
    if (error instanceof StockMutationConflict) {
      // The transaction left new uploads unreferenced. The fenced lifecycle
      // worker removes them without racing a valid public reuse.
      return { ok: false, error: error.message };
    }
    throw error;
  }

  // Save on an ACTIVE or SOLD_OUT listing commits edited content into
  // PENDING_REVIEW first, then restores the public status only after AI approval.
  // Photo changes are staged in the edit form and committed here, so
  // upload/re-crop/reorder/delete cannot kick the seller into review before they
  // press Save.
  // - If AI approves: listing stays in its public status, new content is live.
  // - If AI flags or errors: listing flips to PENDING_REVIEW. The seller
  //   stays on the edit page (?saved=pending banner) instead of being
  //   redirected to a 404'd public listing path.
  if (updatedListing.requiresReview) {
    try {
      const sellerReview = await sellerOwnerListingReview(actor.id);
      if (
        sellerReview?.sellerProfileId === listing.sellerId
        && sellerCore.chargesEnabled
      ) {
        const aiContext = await listingOwnerAiReviewContext(actor.id, listingId);
        if (
          !aiContext
          || aiContext.sellerProfileId !== listing.sellerId
          || aiContext.listingUpdatedAt.getTime() !== updatedListing.updatedAt.getTime()
        ) {
          throw new Error("Listing AI-review context changed before review");
        }
        const { reviewListingWithAI } = await import("@/lib/ai-review");
        const reviewedImageUrls = [...aiContext.photoUrls];
        const aiResult = await reviewListingWithAI({
          listingId,
          sellerId: sellerCore.sellerProfileId,
          title,
          description,
          priceCents,
          currency: listing.currency,
          category: category ?? null,
          tags,
          sellerName: sellerCore.displayName,
          listingCount: sellerReview.totalListingCount,
          imageUrls: reviewedImageUrls,
          metaDescription,
          materials,
          variantLabels: variantGroups.flatMap((group) => [group.name, ...group.options.map((option) => option.label)]),
          photoAltTexts: photoManifest.photos.map((photo) => photo.altText),
          recentListingTitles: aiContext.recentTitles.map((recentTitle) => ({
            title: recentTitle,
          })),
        }).catch(() => ({
          approved: false,
          flags: ["AI review error"] as string[],
          confidence: 0,
          reason: "AI error, sending to staff review",
          altTexts: [] as string[],
        }));

        const shouldHold =
          !aiResult.approved || aiResult.flags.length > 0 || aiResult.confidence < 0.8;
        if (shouldHold) {
          const holdResult = await applyVersionBoundListingAiReviewTransition(actor.id, {
            listingId,
            reviewedAt: updatedListing.updatedAt,
            sourceStatus: ListingStatus.PENDING_REVIEW,
            status: ListingStatus.PENDING_REVIEW,
            flags: aiResult.flags,
            score: aiResult.confidence,
          });
          if (holdResult) {
            const { backfillEmptyAltTexts } = await import("@/lib/photoAltTextBackfill");
            await backfillEmptyAltTexts(actor.id, listingId, aiResult.altTexts, reviewedImageUrls);
            queueCheckoutSessionExpiryForListing(
              listingId,
              sellerCore.sellerProfileId,
              "listing_edit_ai_hold",
            );
          }
        } else {
          // Stays in the current public status; refresh AI metadata for this pass.
          const activationResult = await applyVersionBoundListingAiReviewTransition(actor.id, {
            listingId,
            reviewedAt: updatedListing.updatedAt,
            sourceStatus: ListingStatus.PENDING_REVIEW,
            status: updatedListing.approvedStatus,
            flags: aiResult.flags,
            score: aiResult.confidence,
          });
          if (activationResult) {
            const { backfillEmptyAltTexts } = await import("@/lib/photoAltTextBackfill");
            await backfillEmptyAltTexts(actor.id, listingId, aiResult.altTexts, reviewedImageUrls);
          }
        }
      } else {
        // Seller lost chargesEnabled mid-edit: send the listing to draft.
        const returnedToDraft = await listingOwnerTransition(actor.id, {
          listingId,
          operation: "RETURN_TO_DRAFT",
          expectedUpdatedAt: updatedListing.updatedAt,
        });
        if (returnedToDraft) {
          queueCheckoutSessionExpiryForListing(
            listingId,
            sellerCore.sellerProfileId,
            "listing_edit_seller_disconnected",
          );
        }
      }
    } catch (err) {
      logServerError(err, {
        source: "listing_update_ai_re_review",
        level: "warning",
        extra: { listingId, sellerId: listing.sellerId },
      });
      // AI infrastructure error — flip to PENDING_REVIEW conservatively so
      // staff can review the new content.
      const pendingResult = await applyVersionBoundListingAiReviewTransition(actor.id, {
        listingId,
        reviewedAt: updatedListing.updatedAt,
        sourceStatus: ListingStatus.PENDING_REVIEW,
        status: ListingStatus.PENDING_REVIEW,
        flags: ["AI review error"],
        score: 0,
      });
      if (pendingResult) {
        queueCheckoutSessionExpiryForListing(listingId, listing.sellerId, "listing_edit_ai_error");
      }
    }
  }

  // Publish-on-save: if the user clicked the Publish button on the edit form
  // (only shown for DRAFT/HIDDEN/REJECTED — these are not-yet-public statuses
  // that need the publish flow to transition to ACTIVE). For ACTIVE/SOLD_OUT
  // source listings the Save branch above already runs AI re-review, so no
  // Publish button is shown on those statuses.
  if (wantsPublish && !updatedListing.requiresReview && (
    listing.status === ListingStatus.DRAFT ||
    listing.status === ListingStatus.HIDDEN ||
    listing.status === ListingStatus.REJECTED
  )) {
    // Another tab can save a new draft before publication reads the listing.
    const { publishListingAction } = await import("@/app/seller/[id]/shop/actions");
    const publishResult = await publishListingAction(listingId, updatedListing.updatedAt.getTime());
    const error = "error" in publishResult ? publishResult.error : publishResult.warning;
    if (error) {
      // The save committed. Refresh the bound action and stock controls,
      // leaving ActionForm mounted to restore edits made during the request.
      const saved = updatedListing.savedEditor;
      if (!saved) return { ok: false, error };
      const expected = "error" in publishResult
        ? saved
        : { ...saved, status: publishResult.status, rejectionReason: null };
      const savedRevisions = [editorRevision(expected)];
      // Photo descriptions are best-effort after activation. Allow just the
      // reviewed fill or the original photos, never an arbitrary later edit.
      if ("photoFills" in publishResult && publishResult.photoFills?.length) {
        const fills = new Map(publishResult.photoFills.map(fill => [fill.id, fill.altText]));
        const photos = saved.photos.map(p => ({ ...p, altText: fills.get(p.id) ?? p.altText }));
        savedRevisions.push(editorRevision({ ...expected, photos }));
      }
      revalidatePath(`/dashboard/listings/${listingId}/edit`);
      return { ok: false, error, savedRevisions };
    }
  }

  revalidatePath(`/dashboard/listings/${listingId}/edit`);
  revalidatePath(`/listing/${listingId}`);
  revalidatePath(`/seller/${listing.sellerId}`);
  revalidatePath(`/seller/${listing.sellerId}/shop`);
  revalidatePath("/dashboard");
  revalidatePath("/browse");
  revalidateListingSearchCaches();
  revalidateFeaturedMakerCaches();

  // Re-query final status after AI re-review may have transitioned the listing.
  // Public listing path 404s for DRAFT, HIDDEN, REJECTED, PENDING_REVIEW — must
  // redirect to the edit page with a saved banner instead of the public URL.
  const final = await listingOwnerActionState(actor.id, listingId);
  const finalStatus = final?.status ?? listing.status;
  const finalTitle = final?.title ?? updatedListing.title;

  // Only a confirmed save in the same editable state returns to the checklist.
  // Publishing, an intervening sale and review decisions keep their usual destinations.
  const setup = formData.get("setup");
  if (!wantsPublish && final?.status === listing.status && (
    (setup === "packages" && final.status === ListingStatus.ACTIVE) ||
    (setup === "draft-package" && final.status === ListingStatus.DRAFT)
  )) {
    revalidatePath("/dashboard/onboarding");
    revalidatePath("/dashboard/listings");
    const rawPage = formData.get("packagePage");
    if (setup === "draft-package" && rawPage === null) {
      redirect(`/dashboard/listings/${listingId}/edit?saved=1&setup=draft-package#package`);
    }
    const page = parseBoundedPositiveIntParam(typeof rawPage === "string" ? rawPage : null, 1, 10_000);
    redirect(packageReviewPath(page, setup === "draft-package", formData.get("from")));
  }

  if (
    finalStatus === ListingStatus.ACTIVE ||
    finalStatus === ListingStatus.SOLD ||
    finalStatus === ListingStatus.SOLD_OUT
  ) {
    redirect(`${publicListingPath(listingId, finalTitle)}?saved=1`);
  }

  // PENDING_REVIEW: redirect to the preview URL so the seller sees how their
  // listing appears (buyer-perspective). The edit page would block them with
  // editBlockReason, and the public listing page would 404 — preview is the
  // right surface to land on right after publishing or after AI auto-hold.
  if (finalStatus === ListingStatus.PENDING_REVIEW) {
    redirect(`${publicListingPath(listingId, finalTitle)}?preview=1`);
  }

  // DRAFT / HIDDEN / REJECTED: stay on the edit page with a saved banner so the
  // seller can keep editing.
  redirect(`/dashboard/listings/${listingId}/edit?saved=1`);
}

export default async function EditListingPage(props: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[]>>;
}) {
  const { id } = await props.params;
  const sp = props.searchParams ? await props.searchParams : {};
  const savedFlag = typeof sp.saved === "string" ? sp.saved : null;

  const { userId } = await auth();
  if (!userId) return notFound();
  const actor = await userClerkGate(prisma, userId);
  if (!actor || actor.banned || actor.deletedAt) return notFound();
  const sellerCore = await sellerOwnerCore(actor.id);
  if (!sellerCore) return notFound();

  const listing = await listingOwnerEditor(actor.id, id);
  if (!listing) return notFound();
  if (listing.archivedAt) return notFound();
  const editBlockReason = listingEditBlockReason(listing);
  const chargesEnabled = sellerCore.chargesEnabled;

  const deliveryNotice = listing.isPrivate && listing.customOrderConversationId &&
    (sp.readyLink === "check" || sp.readyLink === "unavailable") ? (
      <div role="status" className="mb-6 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        {sp.readyLink === "unavailable" && listing.status === ListingStatus.DRAFT
          ? "This private listing is a draft. Check the conversation and block settings before publishing it again."
          : listing.status === ListingStatus.ACTIVE
            ? "This private listing is active. Check the conversation before sending another link."
            : "This private listing already exists. Check its status and the conversation before creating another copy."}
        {" "}
        <Link className="underline" href={`/messages/${encodeURIComponent(listing.customOrderConversationId)}?workspace=workshop`}>Open conversation</Link>
      </div>
    ) : null;

  if (editBlockReason) {
    return (
      <main className="max-w-4xl mx-auto p-8">
        <h1 className="font-display page-title mb-6">Edit listing</h1>
        {deliveryNotice}
        <div className="mb-6 rounded-md border border-amber-300 bg-amber-50 px-4 py-3">
          <p className="text-sm font-medium text-amber-900">This listing cannot be edited right now.</p>
          <p className="text-sm text-amber-800 mt-1">{editBlockReason}</p>
        </div>
        <Link href={`/seller/${listing.sellerId}/shop`} className="text-sm underline">
          Back to shop
        </Link>
      </main>
    );
  }

  const canReuseSize = listing.sellerId === sellerCore.sellerProfileId
    && listing.reservedForUserId === null && listing.customOrderConversationId === null
    && listing.packagedLengthCm === null && listing.packagedWidthCm === null && listing.packagedHeightCm === null;
  const draftPackage = sp.setup === "draft-package" && listing.status === ListingStatus.DRAFT;
  const reviewingPackage = draftPackage || (sp.setup === "packages" && listing.status === ListingStatus.ACTIVE);
  const fromSetup = draftPackage && sp.packagePage === undefined;
  const reviewPage = parseBoundedPositiveIntParam(sp.packagePage, 1, 10_000);
  const description = normalizeFormLineBreaks(listing.description ?? "");
  const restockNotice = listingRestockNotice(listing);

  // Publish button is shown on not-yet-public statuses only — for ACTIVE
  // listings the Save flow already runs AI re-review on edits, so no
  // separate Publish/Resubmit button is needed (and shouldn't be visible —
  // having one would imply Save bypasses review, which it does not).
  const canPublishFromEdit =
    listing.status === "DRAFT" ||
    listing.status === "HIDDEN" ||
    listing.status === "REJECTED";
  const publishDisabledTitle = !chargesEnabled
    ? "Connect Stripe payouts in Shop Settings before publishing."
    : undefined;

  return (
    <main className="max-w-4xl mx-auto p-8">
      <h1 className="font-display page-title mb-6">Edit listing</h1>

      {listing.sellerId === sellerCore.sellerProfileId && savedListingText(listing) && (
        <p className="mb-4 text-sm">
          <Link
            href={`/dashboard/listings/new?copyText=${encodeURIComponent(listing.id)}&fromShop=${encodeURIComponent(listing.sellerId)}`}
            className="underline underline-offset-4"
            prefetch={false}
            target="_blank"
            rel="noopener noreferrer"
          >
            Start a new listing with the saved text (opens in a new tab)
          </Link>
        </p>
      )}

      {deliveryNotice}
      {savedFlag === "1" && (
        <div className="mb-6 rounded-md border border-green-200 bg-green-50 px-4 py-3">
          <p className="text-sm font-medium text-green-800">Changes saved.</p>
        </div>
      )}

      {listing.status === "REJECTED" && listing.rejectionReason && (
        <div className="mb-6 rounded-md border border-red-300 bg-red-50 px-4 py-3">
          <p className="text-sm font-medium text-red-800">This listing was rejected by our review team:</p>
          <p className="text-sm text-red-700 mt-1">{listing.rejectionReason}</p>
          <p className="text-sm text-red-600 mt-2">Please make the necessary changes and resubmit for review from your shop page.</p>
        </div>
      )}

      {listing.status === "REJECTED" && !listing.rejectionReason && (
        <div className="mb-6 rounded-md border border-red-300 bg-red-50 px-4 py-3">
          <p className="text-sm font-medium text-red-800">This listing was rejected by our review team.</p>
          <p className="text-sm text-red-600 mt-1">Please make changes and resubmit for review from your shop page.</p>
        </div>
      )}

      <ActionForm action={updateListing.bind(null, id, {
        status: listing.status,
        listingType: listing.listingType,
        stockQuantity: listing.stockQuantity,
        mutationId: randomUUID(),
        issuedAt: Date.now(),
        revision: editorRevision(listing),
      })} className="space-y-4 mb-10" preventEnterSubmit preserveOnError warnOnUnsavedChanges>
        {/* Section order intentionally mirrors the create-listing page:
            Title, Description, Meta, Materials, Product dimensions, Price,
            Tags, Listing type/variants, and Packaged dimensions.
            Keep these in lockstep so the create and edit flows feel like
            the same form. */}
        <div>
          <label htmlFor="listing-title" className="block text-sm font-medium text-neutral-700 mb-1">Title</label>
          <InputCharCounter id="listing-title" name="title" required
            maxLength={Math.max(listing.isPrivate ? 150 : 100, listing.title.length)}
            defaultValue={listing.title}
          />
        </div>

        <div>
          <label htmlFor="listing-description" className="block text-sm font-medium text-neutral-700 mb-1">Description</label>
          <CharCounter id="listing-description" name="description" rows={4}
            maxLength={Math.max(listing.isPrivate ? 5000 : 2000, description.length)}
            defaultValue={description}
          />
        </div>

        <div>
          <label htmlFor="listing-meta-description" className="block text-sm font-medium text-neutral-700 mb-1">
            Meta description
            <span className="text-neutral-500 ml-1 font-normal">
              helps your listing rank in search results
            </span>
          </label>
          <CharCounter
            id="listing-meta-description"
            name="metaDescription"
            maxLength={160}
            rows={2}
            defaultValue={normalizeFormLineBreaks(listing.metaDescription ?? "")}
            placeholder="Briefly describe your piece for Google search results (160 chars max)"
          />
        </div>

        <div>
          <label htmlFor="listing-materials" className="block text-sm font-medium text-neutral-700 mb-1">Materials used</label>
          <input
            id="listing-materials"
            name="materials"
            defaultValue={(listing.materials ?? []).join(", ")}
            placeholder="e.g. walnut, maple, brass hardware"
            className="w-full border border-neutral-200 bg-white rounded-md px-3 py-2 text-sm"
          />
          <p className="text-xs text-neutral-500 mt-1">
            Comma-separated, up to {MAX_LISTING_MATERIALS}; {MAX_LISTING_MATERIAL_CODE_POINTS} characters each.
          </p>
        </div>

        <fieldset>
          <legend className="block text-sm font-medium text-neutral-700 mb-1">
            Product dimensions (inches)
            <span className="text-neutral-500 ml-1 font-normal">optional</span>
          </legend>
          <div className="grid grid-cols-3 gap-3">
            <input name="productLengthIn" type="number" inputMode="decimal" step="any" min="0"
              defaultValue={listing.productLengthIn ?? ""}
              aria-label="Product length in inches" placeholder="Length" className="w-full border border-neutral-200 bg-white rounded-md px-3 py-2 text-sm" />
            <input name="productWidthIn" type="number" inputMode="decimal" step="any" min="0"
              defaultValue={listing.productWidthIn ?? ""}
              aria-label="Product width in inches" placeholder="Width" className="w-full border border-neutral-200 bg-white rounded-md px-3 py-2 text-sm" />
            <input name="productHeightIn" type="number" inputMode="decimal" step="any" min="0"
              defaultValue={listing.productHeightIn ?? ""}
              aria-label="Product height in inches" placeholder="Height" className="w-full border border-neutral-200 bg-white rounded-md px-3 py-2 text-sm" />
          </div>
          <p className="text-xs text-neutral-500 mt-1">The actual product size, not the shipping package.</p>
        </fieldset>

        <div>
          <label htmlFor="listing-price" className="block text-sm font-medium text-neutral-700 mb-1">Price (USD)</label>
          <input
            id="listing-price"
            name="price"
            type="text"
            inputMode="decimal"
            pattern={"\\d+(\\.\\d{1,2})?|\\.\\d{1,2}"}
            defaultValue={(listing.priceCents / 100).toFixed(2)}
            required
            className="w-full border border-neutral-200 bg-white rounded-md px-3 py-2 text-sm"
          />
        </div>

        <div>
          <p className="block text-sm font-medium text-neutral-700 mb-1">Tags</p>
          <TagsInput initial={listing.tags ?? []} />
        </div>

        <ListingTypeVariantSection
          listingType={listing.listingType}
          minDays={listing.processingTimeMinDays}
          maxDays={listing.processingTimeMaxDays}
          stockQuantity={listing.stockQuantity}
          stockQuantityEditor={listing.listingType === "IN_STOCK" ? (
            <>
              {restockNotice && <p className="mb-2 text-sm text-neutral-600">{restockNotice}</p>}
              <InventoryQuantityControl key={JSON.stringify([userId, listing.id])} listing={listing} actorScope={userId} />
            </>
          ) : undefined}
          shipsWithinDays={listing.shipsWithinDays}
          category={listing.category}
          initialVariantGroups={listing.variantGroups.map((g) => ({
              id: g.id,
              name: g.name,
              options: g.options.map((o) => ({
                id: o.id,
                label: o.label,
                priceAdjustCents: o.priceAdjustCents,
                inStock: o.inStock,
              })),
            }))}
        />

        {reviewingPackage && (
          <section id="package" className="scroll-mt-28 rounded-xl bg-[#EFEAE0] px-4 py-3 text-sm">
            <input type="hidden" name="setup" value={draftPackage ? "draft-package" : "packages"} />
            {!fromSetup && <input type="hidden" name="packagePage" value={reviewPage} />}
            {!fromSetup && sp.from === "all" && <input type="hidden" name="from" value="all" />}
            {fromSetup && savedFlag === "1" && <p role="status" className="mb-2 text-green-800">Draft changes saved.</p>}
            <h2 className="font-medium">Check the package for {listing.title}</h2>
            <p className="mt-1">
              {draftPackage
                ? "Save changes to keep this piece in drafts. Publishing is a separate choice."
                : "Saving applies all your edits and may send this piece for review."}
            </p>
            <Link
              href={fromSetup ? "/dashboard/onboarding" : packageReviewPath(reviewPage, draftPackage, sp.from)}
              className="mt-2 inline-block underline underline-offset-4"
            >
              {fromSetup ? "Return to setup without saving further changes" : "Return to listings without saving"}
            </Link>
          </section>
        )}
        <ListingPackageFields
          initialValues={{
            lengthIn: storedPackageDimensionCmToIn(listing.packagedLengthCm),
            widthIn: storedPackageDimensionCmToIn(listing.packagedWidthCm),
            heightIn: storedPackageDimensionCmToIn(listing.packagedHeightCm),
            weightLb: storedPackageWeightGramsToLb(listing.packagedWeightGrams),
          }}
        />
        {!listing.isPrivate && (
          <Suspense fallback={null}>
            <ListingDeliveryHint
              sellerId={listing.sellerId} userId={actor.id} listing={listing} review={reviewingPackage}
              sizeViewerId={canReuseSize ? userId : undefined}
            />
          </Suspense>
        )}

        {/* Photos section — changes are staged in the form and saved together
            with the rest of the listing so ACTIVE edits hit AI review at the
            explicit Save boundary. */}
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">Photos</h2>

          <EditPhotoGrid
            key={canPublishFromEdit ? "unpublished" : "published"}
            photos={listing.photos.map((p) => ({ id: p.id, url: p.url, originalUrl: p.originalUrl, altText: p.altText }))}
            maxPhotos={10}
          />
        </section>

        <div className="flex flex-col gap-3 pt-2 sm:flex-row">
          <SubmitButton
            name="publish"
            value="false"
            pendingLabel="Saving..."
            className={`btn ${canPublishFromEdit ? "btn-secondary" : "btn-primary"} flex-1 disabled:cursor-default`}
          >
            {reviewingPackage && !fromSetup ? "Save and return to listings" : "Save changes"}
          </SubmitButton>
          {canPublishFromEdit && (
            <span className="flex-1" title={publishDisabledTitle}>
              <SubmitButton
                name="publish"
                value="true"
                disabled={!chargesEnabled}
                pendingLabel="Publishing..."
                title={publishDisabledTitle}
                className="btn btn-primary w-full disabled:cursor-not-allowed"
              >
                {listing.status === "REJECTED" ? "Publish (Resubmit)" : "Publish"}
              </SubmitButton>
            </span>
          )}
        </div>
        {canPublishFromEdit && !chargesEnabled && (
          <p className="mt-2 text-xs text-amber-800">
            Connect Stripe payouts in{" "}
            <Link href="/dashboard/seller" className="underline">Shop Settings</Link>{" "}
            before publishing.
          </p>
        )}
      </ActionForm>
    </main>
  );
}
