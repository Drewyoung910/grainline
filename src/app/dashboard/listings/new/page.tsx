// src/app/dashboard/listings/new/page.tsx
import { auth } from "@clerk/nextjs/server";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { ensureSeller, existingSellerForEdit } from "@/lib/ensureSeller";
import { sendFirstListingCongratsIfFirst } from "@/lib/firstListingEmail";
import { listingCreateRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { sanitizeText, truncateText } from "@/lib/sanitize";
import { verifyFirstPartyMediaUrlPairsForUser } from "@/lib/uploadPersistenceVerification";
import { fanOutListingToFollowers } from "@/lib/followerListingNotifications";
import { maybeGrantFoundingMaker } from "@/lib/foundingMaker";
import NewListingCsv from "@/components/NewListingCsv";
import PhotoManager from "@/components/PhotoManager";
import ActionForm, { SubmitButton } from "@/components/ActionForm";
import CharCounter, { InputCharCounter } from "@/components/CharCounter";
import TagsInput from "@/components/TagsInput";
import ListingTypeVariantSection from "@/components/ListingTypeVariantSection";
import ReusePackageSize from "@/components/ReusePackageSize";
import ListingPackageFields from "@/components/ListingPackageFields";
import { Suspense } from "react";
import ListingDeliveryHint from "@/components/ListingDeliveryHint";
import { ListingStatus } from "@prisma/client";
import type { AIReviewResult } from "@/lib/ai-review";
import { publicListingPath } from "@/lib/publicPaths";
import { savedListingText } from "@/lib/listingEditState";
import { listingCreationPhotos } from "@/lib/listingPhotoInput";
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
import { revalidateFooterMetrosCache } from "@/lib/footerMetros";
import { backfillEmptyAltTexts } from "@/lib/photoAltTextBackfill";
import { syncGuildMemberListingThreshold } from "@/lib/guildListingThreshold";
import { logServerError } from "@/lib/serverErrorLogger";
import { listingProcessingWindowError, parseListingFulfillmentDays } from "@/lib/listingFulfillmentDays";
import { parseListingPackageInput, savedPackageSize } from "@/lib/listingPackageInput";
import {
  sellerOwnerListingMetroSource,
  sellerOwnerListingReview,
} from "@/lib/sellerProfileOwnerAccess";
import { applyVersionBoundListingAiReviewTransition } from "@/lib/listingAiReviewTransition";
import {
  assignListingOwnerMetros,
  createListingOwner,
  listingOwnerActionState,
  listingOwnerAiReviewContext,
  listingOwnerEditor,
  listingOwnerRecentPackageSizes,
} from "@/lib/listingOwnerAccess";
import type { Metadata } from "next";

export const metadata: Metadata = { robots: { index: false, follow: false } };
const PUBLISH_REQUIRES_STRIPE_MESSAGE = "Connect Stripe payouts before publishing. Save as Draft is still available.";
const PUBLISH_REQUIRES_ACTIVE_SHOP_MESSAGE = "Turn off vacation mode before publishing. Save as Draft is still available.";

async function createListing(displayedSellerId: string, _prevState: unknown, formData: FormData) {
  "use server";

  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/listings/new");

  const intent = formData.getAll("saveAsDraft");
  if (intent.length !== 1 || (intent[0] !== "true" && intent[0] !== "false")) {
    return { ok: false, error: "Choose Save as Draft or Publish to continue." };
  }
  const saveAsDraft = intent[0] === "true";

  const { success: rlOk } = await safeRateLimit(listingCreateRatelimit, userId);
  if (!rlOk) return { ok: false, error: "You can create up to 20 listings per day. Try again tomorrow." };

  const seller = await existingSellerForEdit(userId, displayedSellerId);
  if (!seller) {
    return { ok: false, error: "Your shop changed. Switch back to the original shop before saving this listing." };
  }

  // Check current shop settings for publishing. Drafts remain available.
  if (!saveAsDraft && !seller.chargesEnabled) {
    return { ok: false, error: PUBLISH_REQUIRES_STRIPE_MESSAGE };
  }
  if (!saveAsDraft && seller.vacationMode) {
    return { ok: false, error: PUBLISH_REQUIRES_ACTIVE_SHOP_MESSAGE };
  }

  const text = listingTextInput(formData);
  if (!text.ok) return text;
  const { title, description, metaDescription } = text.value;
  const priceCents = parseMoneyInputToCents(formData.get("price"));

  // Photos
  const photos = listingCreationPhotos(formData);
  if (!photos.ok) return photos;
  const { imageUrls, imageOriginalUrls, imageAltTexts } = photos.value;
  const verifiedPhotoPairs = await verifyFirstPartyMediaUrlPairsForUser({
    urls: imageUrls,
    originalUrls: imageOriginalUrls,
    max: 10,
    clerkUserId: userId,
    accountUserId: seller.userId,
    allowedEndpoints: ["listingImage"],
  });
  if (!verifiedPhotoPairs.ok) {
    return { ok: false, error: verifiedPhotoPairs.error };
  }
  const photoPairs = verifiedPhotoPairs.pairs;

  // Materials (comma-separated string converted to an array)
  const materialsResult = parseListingMaterials(String(formData.get("materials") ?? ""));
  if (!materialsResult.ok) return { ok: false, error: materialsResult.error };
  const materials = materialsResult.value;

  // Product dimensions (inches — stored directly, separate from packaged dims)
  const dimensions = listingDimensions(formData);
  if (!dimensions.ok) return dimensions;
  const { productLengthIn, productWidthIn, productHeightIn } = dimensions.value;

  // Tags
  const tagInput = listingTagsInput(formData);
  if (!tagInput.ok) return tagInput;
  const tags = tagInput.value;

  // Sellers use inches/pounds; the database and shipping providers use cm/grams.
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
  const inventory = listingInventoryInput(formData);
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

  const options = listingVariantInput(formData);
  if (!options.ok) return options;
  const variantGroups = options.value;

  if (!title || !imageUrls.length || priceCents === null || priceCents <= 0) {
    return { ok: false, error: "Please fill title, price, and upload at least one photo." };
  }
  const priceMaxError = listingPriceMaxError(priceCents);
  if (priceMaxError) return { ok: false, error: priceMaxError };
  const variantPriceError = validateVariantGroupsForBasePrice(variantGroups, priceCents);
  if (variantPriceError) return { ok: false, error: variantPriceError };
  const processingWindowError = listingProcessingWindowError(processingTimeMinDays, processingTimeMaxDays);
  if (processingWindowError) return { ok: false, error: processingWindowError };

  const created = await createListingOwner(seller.userId, {
    status: saveAsDraft ? ListingStatus.DRAFT : ListingStatus.PENDING_REVIEW,
    isPrivate: false,
    reservedForUserId: null,
    customOrderConversationId: null,
    title,
    description,
    priceCents,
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
    photos: photoPairs.map((photo, index) => ({
      url: photo.url,
      originalUrl: photo.originalUrl,
      altText: imageAltTexts[index]
        ? truncateText(sanitizeText(imageAltTexts[index].trim()), 200) || null
        : null,
    })),
    variantGroups: variantGroups.map((group) => ({
      name: group.name,
      options: group.options.filter((option) => option.label).map((option) => ({
        label: option.label,
        priceAdjustCents: option.priceAdjustCents,
        inStock: option.inStock,
      })),
    })),
  });
  if (!created) {
    return { ok: false, error: "Your shop changed while the listing was being saved. Refresh and try again." };
  }
  let reviewedListingVersion = created.updatedAt;

  revalidatePath("/browse");
  revalidatePath("/dashboard");

  // Assign metro geography from seller's location — non-fatal (runs for both draft and publish)
  try {
    const sellerLocation = await sellerOwnerListingMetroSource(seller.userId, seller.id);
    if (sellerLocation?.lat != null && sellerLocation?.lng != null) {
      const { findOrCreateMetro } = await import("@/lib/geo-metro");
      const { metroId, cityMetroId } = await findOrCreateMetro(sellerLocation.lat, sellerLocation.lng);
      if (metroId) {
        const assignment = await assignListingOwnerMetros(seller.userId, {
          listingId: created.id,
          expectedUpdatedAt: reviewedListingVersion,
          metroId,
          cityMetroId,
        });
        if (assignment.applied) reviewedListingVersion = assignment.updatedAt;
      }
    }
  } catch (e) {
    logServerError(e, {
      source: "listing_create_geo_metro_assignment",
      level: "warning",
      extra: { listingId: created.id, sellerProfileId: seller.id },
    });
  }

  // Draft: redirect to preview so seller can see what it looks like
  if (saveAsDraft) {
    redirect(`${publicListingPath(created.id, created.title)}?preview=1`);
  }

  // Bind the AI verdict to the exact Listing revision and child manifests that
  // were reviewed. A stale request cannot publish newer seller content.
  let activatedByThisReview = false;
  try {
    const sellerInfo = await sellerOwnerListingReview(seller.userId);
    if (sellerInfo && sellerInfo.sellerProfileId !== seller.id) {
      throw new Error("Seller listing-review authority returned a different seller");
    }

    const listingCount = sellerInfo?.totalListingCount ?? 0;
    const aiContext = await listingOwnerAiReviewContext(seller.userId, created.id);
    if (
      !aiContext
      || aiContext.sellerProfileId !== seller.id
      || aiContext.listingUpdatedAt.getTime() !== reviewedListingVersion.getTime()
    ) {
      throw new Error("Listing AI-review context changed before review");
    }
    const reviewedImageUrls = [...aiContext.photoUrls];
    const { reviewListingWithAI } = await import("@/lib/ai-review");
    const aiResult = await reviewListingWithAI({
      listingId: created.id,
      sellerId: seller.id,
      title,
      description,
      priceCents,
      currency: created.currency,
      category: category ?? null,
      tags,
      sellerName: sellerInfo?.displayName ?? seller.displayName ?? "Unknown",
      listingCount,
      imageUrls: reviewedImageUrls,
      metaDescription,
      materials,
      variantLabels: variantGroups.flatMap((group) => [
        group.name,
        ...group.options.map((option) => option.label),
      ]),
      photoAltTexts: imageAltTexts,
      recentListingTitles: aiContext.recentTitles.map((recentTitle) => ({
        title: recentTitle,
      })),
    }).catch((): AIReviewResult => ({
      approved: false,
      flags: ["AI review error"],
      confidence: 0,
      reason: "AI error, sending to staff review",
      altTexts: [],
    }));

    const shouldHold = !aiResult.approved
      || aiResult.flags.length > 0
      || aiResult.confidence < 0.8;
    const reviewApplied = await applyVersionBoundListingAiReviewTransition(
      seller.userId,
      {
        listingId: created.id,
        reviewedAt: reviewedListingVersion,
        sourceStatus: ListingStatus.PENDING_REVIEW,
        status: shouldHold ? ListingStatus.PENDING_REVIEW : ListingStatus.ACTIVE,
        flags: aiResult.flags,
        score: aiResult.confidence,
      },
    );
    activatedByThisReview = reviewApplied && !shouldHold;

    if (reviewApplied) {
      await backfillEmptyAltTexts(
        seller.userId,
        created.id,
        aiResult.altTexts,
        reviewedImageUrls,
      );
    }
  } catch (error) {
    logServerError(error, {
      source: "listing_create_ai_review",
      level: "warning",
      extra: { listingId: created.id, sellerProfileId: seller.id },
    });
    await applyVersionBoundListingAiReviewTransition(seller.userId, {
      listingId: created.id,
      reviewedAt: reviewedListingVersion,
      sourceStatus: ListingStatus.PENDING_REVIEW,
      status: ListingStatus.PENDING_REVIEW,
      flags: ["AI review error"],
      score: 0,
    }).catch((updateError) => {
      logServerError(updateError, {
        source: "listing_create_ai_error_mark_failed",
        level: "error",
        extra: { listingId: created.id, sellerProfileId: seller.id },
      });
    });
  }
  // Only notify followers if the listing went live (not held for review)
  const finalListing = await listingOwnerActionState(seller.userId, created.id).catch((error) => {
    logServerError(error, {
      source: "listing_create_final_status",
      level: "warning",
      extra: { listingId: created.id },
    });
    return null;
  });
  if (!finalListing || finalListing.archivedAt || finalListing.sellerId !== seller.id) {
    redirect("/dashboard/listings?check=saved");
  }
  if (finalListing?.status === "ACTIVE" && activatedByThisReview) {
    // Guild bookkeeping must not turn a committed publish into a failed submission.
    await syncGuildMemberListingThreshold(seller.id).catch((error) => {
      logServerError(error, {
        source: "listing_create_guild_threshold",
        level: "warning",
        extra: { listingId: created.id, sellerProfileId: seller.id },
      });
    });
    revalidateListingSearchCaches();
    revalidateFeaturedMakerCaches();
    revalidateFooterMetrosCache();
    // First active listing might earn this seller the Founding Maker badge.
    await maybeGrantFoundingMaker(seller.id);
    await sendFirstListingCongratsIfFirst({
      sellerProfileId: seller.id,
      sellerUserId: seller.userId,
      sellerDisplayName: seller.displayName,
      listing: {
        id: created.id,
        title: created.title,
        priceCents: created.priceCents,
        currency: created.currency,
      },
    });
    // Notify followers after the response so listing creation stays responsive.
    after(async () => {
      try {
        await fanOutListingToFollowers({
          sellerProfileId: seller.id,
          sellerDisplayName: seller.displayName,
          listing: { id: created.id, title: created.title, priceCents: created.priceCents, currency: created.currency },
        });
      } catch (error) {
        logServerError(error, {
          source: "listing_create_follower_fanout",
          level: "warning",
          extra: { listingId: created.id, sellerProfileId: seller.id },
        });
      }
    });
  }

  // Final redirect: the public listing page 404s for non-ACTIVE statuses, so
  // pick the right destination from the post-AI-review status. PENDING_REVIEW
  // listings go to the preview URL (same UX as the edit flow) so the seller
  // sees their work in a buyer-perspective preview with an "under review"
  // banner instead of the "page got sanded down" 404.
  if (finalListing?.status === "ACTIVE") {
    redirect(publicListingPath(created.id, created.title));
  }
  redirect(`${publicListingPath(created.id, created.title)}?preview=1`);
}

async function newListingContext(userId: string, params: Record<string, string | string[]>) {
  const { copyText, fromShop } = params;
  if (copyText === undefined && fromShop === undefined) {
    const { me, seller } = await ensureSeller();
    return { seller, text: null, size: null, showRecent: me?.clerkId === userId && me.id === seller.userId };
  }

  // A stale copy link must never create a shop for another signed-in account.
  if (typeof copyText !== "string" || !copyText || typeof fromShop !== "string" || !fromShop) notFound();
  const seller = await existingSellerForEdit(userId, fromShop);
  if (!seller) notFound();
  const source = await listingOwnerEditor(seller.userId, copyText);
  if (!source || source.id !== copyText || source.sellerId !== seller.id) notFound();
  const text = savedListingText(source);
  if (!text) notFound();
  return { seller, text, size: savedPackageSize(source), showRecent: false };
}

async function RecentPackageSizes({ actorId, sellerId, viewerId }: {
  actorId: string; sellerId: string; viewerId: string;
}) {
  const recent = await listingOwnerRecentPackageSizes(actorId, sellerId).catch(error => {
    logServerError(error, { source: "listing_recent_package_sizes", level: "warning" });
    return [];
  });
  return recent.length ? <ReusePackageSize key={JSON.stringify(recent)} viewerId={viewerId} recent={recent} /> : null;
}

export default async function NewListingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[]>>;
}) {
  const sp = await searchParams;
  const { userId } = await auth();
  if (!userId) {
    if (sp.copyText !== undefined || sp.fromShop !== undefined) notFound();
    redirect("/sign-in?redirect_url=/dashboard/listings/new");
  }

  const { seller, text, size, showRecent } = await newListingContext(userId, sp);
  const chargesEnabled = seller.chargesEnabled;
  const vacationMode = seller.vacationMode;
  const publishBlockedMessage = !chargesEnabled
    ? PUBLISH_REQUIRES_STRIPE_MESSAGE
    : vacationMode
      ? PUBLISH_REQUIRES_ACTIVE_SHOP_MESSAGE
      : undefined;

  const errorMessage = sp.error === "stripe"
    ? PUBLISH_REQUIRES_STRIPE_MESSAGE
    : null;

  return (
    <main className="mx-auto max-w-2xl">
      {!chargesEnabled && (
        <div className="mb-6 bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900 rounded">
          Connect your bank account in{" "}
          <Link href="/dashboard/seller" className="underline font-medium">Shop Settings</Link>{" "}
          to publish. You can still save drafts; buyers won&apos;t see them until they&apos;re published.
        </div>
      )}
      {vacationMode && (
        <div className="mb-6 bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900 rounded">
          Turn off vacation mode in{" "}
          <Link href="/dashboard/seller" className="underline font-medium">Shop Settings</Link>{" "}
          before publishing. You can still save drafts.
        </div>
      )}

      <h1 className="font-display page-title mb-6">Create a listing</h1>

      {text && (
        <p className="mb-4 text-sm text-neutral-700">
          Only the saved title, description and search description were copied.
          Give this piece its own descriptive title.
          Review the text, add new photos and set the price, options and delivery details before saving.
        </p>
      )}

      <NewListingCsv key={text ? JSON.stringify([seller.id, sp.copyText]) : seller.id} viewerId={text ? null : userId}>
      <ActionForm
        key={text ? JSON.stringify([seller.id, sp.copyText]) : seller.id}
        action={createListing.bind(null, seller.id)}
        className="space-y-4"
        preventEnterSubmit preserveOnError warnOnUnsavedChanges
      >
        <div>
          <label htmlFor="listing-title" className="block text-sm font-medium text-neutral-700 mb-1">Title</label>
          <InputCharCounter id="listing-title" name="title" maxLength={100} defaultValue={text?.title} required />
        </div>

        <div>
          <p className="block text-sm font-medium text-neutral-700 mb-1">Photos</p>
          <PhotoManager max={10} />
        </div>

        <div>
          <label htmlFor="listing-price" className="block text-sm font-medium text-neutral-700 mb-1">Price</label>
          <div className="flex items-center rounded-md border border-neutral-200 bg-white field-shell">
            <span className="pl-3 text-sm text-neutral-500" aria-hidden="true">$</span>
            <input id="listing-price" name="price" type="text" inputMode="decimal" pattern={"\\d+(\\.\\d{1,2})?|\\.\\d{1,2}"} required placeholder="0.00" className="w-full rounded-md border-0 bg-transparent px-2 py-2 text-sm focus-visible:shadow-none focus-visible:outline-none" />
          </div>
        </div>

        <div>
          <label htmlFor="listing-description" className="block text-sm font-medium text-neutral-700 mb-1">
            Description
          </label>
          <CharCounter
            id="listing-description"
            name="description"
            defaultValue={text?.description}
            maxLength={2000}
            rows={6}
            placeholder="Materials, dimensions, technique, the story behind it"
          />
          <p className="mt-1 text-xs text-neutral-500">Listings without a description are held for a manual review before they go live.</p>
        </div>

        <div>
          <label htmlFor="listing-materials" className="block text-sm font-medium text-neutral-700 mb-1">Materials used</label>
          <input
            id="listing-materials"
            name="materials"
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
              aria-label="Product length in inches" placeholder="Length" className="w-full border border-neutral-200 bg-white rounded-md px-3 py-2 text-sm" />
            <input name="productWidthIn" type="number" inputMode="decimal" step="any" min="0"
              aria-label="Product width in inches" placeholder="Width" className="w-full border border-neutral-200 bg-white rounded-md px-3 py-2 text-sm" />
            <input name="productHeightIn" type="number" inputMode="decimal" step="any" min="0"
              aria-label="Product height in inches" placeholder="Height" className="w-full border border-neutral-200 bg-white rounded-md px-3 py-2 text-sm" />
          </div>
          <p className="text-xs text-neutral-500 mt-1">The actual product size, not the shipping package.</p>
        </fieldset>

        <div>
          <p className="block text-sm font-medium text-neutral-700 mb-1">Tags</p>
          <TagsInput />
        </div>

        <div>
          <label htmlFor="listing-meta-description" className="block text-sm font-medium text-neutral-700 mb-1">
            Search result description
            <span className="text-neutral-500 ml-1 font-normal">
              optional; the short text Google shows under your listing
            </span>
          </label>
          <CharCounter
            id="listing-meta-description"
            name="metaDescription"
            defaultValue={text?.metaDescription}
            maxLength={160}
            rows={2}
            placeholder="Briefly describe your piece for Google search results (160 chars max)"
          />
        </div>

        <ListingTypeVariantSection />

        {size && <ReusePackageSize key={JSON.stringify(size)} viewerId={userId} size={size} />}
        {showRecent && (
          <Suspense fallback={null}>
            <RecentPackageSizes actorId={seller.userId} sellerId={seller.id} viewerId={userId} />
          </Suspense>
        )}
        <ListingPackageFields />
        <Suspense fallback={null}>
          <ListingDeliveryHint sellerId={seller.id} userId={seller.userId} />
        </Suspense>

        {errorMessage && (
          <p className="text-sm text-red-600">{errorMessage}</p>
        )}

        <div className="flex flex-col sm:flex-row gap-3 pt-2">
          <span className="flex-1" title={publishBlockedMessage}>
            <SubmitButton
              name="saveAsDraft"
              value="false"
              disabled={Boolean(publishBlockedMessage)}
              title={publishBlockedMessage}
              pendingLabel="Publishing…"
              aria-describedby={publishBlockedMessage ? "publish-blocked-reason" : undefined}
              className="btn btn-primary w-full disabled:cursor-not-allowed"
            >
              Publish
            </SubmitButton>
          </span>
          <SubmitButton
            name="saveAsDraft"
            value="true"
            pendingLabel="Saving draft…"
            className="btn btn-secondary flex-1 disabled:cursor-default"
          >
            Save as Draft
          </SubmitButton>
        </div>
        {publishBlockedMessage && (
          <p id="publish-blocked-reason" className="sr-only">
            {publishBlockedMessage}
          </p>
        )}
      </ActionForm>
      </NewListingCsv>
    </main>
  );
}
