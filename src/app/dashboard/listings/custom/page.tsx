// src/app/dashboard/listings/custom/page.tsx
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { ensureSeller } from "@/lib/ensureSeller";
import { verifyFirstPartyMediaUrlPairsForUser } from "@/lib/uploadPersistenceVerification";
import { sanitizeRichText, sanitizeText, truncateText } from "@/lib/sanitize";
import { sendCustomOrderReadyLink } from "@/lib/customOrderReadyLink";
import { sellerFacingUserLabel } from "@/lib/sellerFacingUser";
import ActionForm, { SubmitButton } from "@/components/ActionForm";
import PhotoManager from "@/components/PhotoManager";
import ListingTypeFields from "@/components/ListingTypeFields";
import ListingPackageFields from "@/components/ListingPackageFields";
import type { Metadata } from "next";

export const metadata: Metadata = { robots: { index: false, follow: false } };
import { Palette } from "@/components/icons";
import { ListingStatus, type Category, type ListingType } from "@prisma/client";
import { CATEGORY_VALUES } from "@/lib/categories";
import type { AIReviewResult } from "@/lib/ai-review";
import { publicListingPath } from "@/lib/publicPaths";
import { parseJsonArrayField } from "@/lib/formJson";
import { DEFAULT_CURRENCY, formatCurrencyCents, parseMoneyInputToCents } from "@/lib/money";
import { listingPriceMaxError } from "@/lib/listingPrice";
import { listingCreateRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { backfillEmptyAltTexts } from "@/lib/photoAltTextBackfill";
import { MAX_MANUAL_STOCK_QUANTITY } from "@/lib/stockMutationState";
import {
  findLatestActorCustomOrderRequest,
  getActorConversation,
  listLatestActorMessages,
  startActorConversation,
} from "@/lib/conversationMessageAuthority";
import {
  hasCommissionContext,
  hasCustomRequestContext,
  parseCommissionInterestMessageBody,
  parseCustomOrderRequestMessageBody,
} from "@/lib/messageBodies";
import { formatCommissionBudgetRange } from "@/lib/commissionBudget";
import { listingProcessingWindowError, parseListingFulfillmentDays } from "@/lib/listingFulfillmentDays";
import { parseListingPackageInput } from "@/lib/listingPackageInput";
import { getPrismaRawSqlState } from "@/lib/prismaRawSqlError";
import { userConversationParticipants } from "@/lib/userRelationshipAccess";
import { sellerOwnerListingReview } from "@/lib/sellerProfileOwnerAccess";
import {
  createListingOwner,
  listingOwnerAiReviewContext,
  listingOwnerTransition,
} from "@/lib/listingOwnerAccess";
import {
  applyVersionBoundListingAiReviewTransition,
  applyVersionBoundListingAiReviewTransitionState,
} from "@/lib/listingAiReviewTransition";

async function createCustomListing(_prevState: unknown, formData: FormData) {
  "use server";

  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard");
  const { success: rlOk } = await safeRateLimit(listingCreateRatelimit, userId);
  if (!rlOk) return { ok: false, error: "You can create up to 20 listings per day. Try again tomorrow." };

  const { me, seller } = await ensureSeller();

  const conversationId = String(formData.get("conversationId") ?? "").trim();
  const sourceRequestId = truncateText(String(formData.get("requestId") ?? "").trim(), 64);
  const reservedForUserId = String(formData.get("reservedForUserId") ?? "").trim();

  if (!conversationId || !reservedForUserId) {
    return { ok: false, error: "Missing conversation or buyer context." };
  }

  // Guard: seller must have Stripe connected and not be on vacation/banned
  if (!seller.chargesEnabled) {
    return { ok: false, error: "Connect your bank account in Shop Settings to create listings." };
  }
  if (seller.vacationMode) {
    return { ok: false, error: "Turn off vacation mode before creating listings." };
  }

  // Verify seller is a participant in this conversation
  const convo = await getActorConversation(me.id, conversationId);
  const isParticipant = convo
    && (convo.userAId === me.id || convo.userBId === me.id);
  if (!isParticipant) return { ok: false, error: "Conversation not found." };

  // Validate reservedForUserId is the OTHER participant in this conversation
  const otherUserId = convo.userAId === me.id ? convo.userBId : convo.userAId;
  if (reservedForUserId !== otherUserId) {
    return { ok: false, error: "Reserved user must be the conversation participant." };
  }

  try {
    const availableConversation = await startActorConversation(me.id, reservedForUserId, null);
    if (availableConversation.conversationId !== conversationId) {
      return { ok: false, error: "Conversation changed. Return to Messages and try again." };
    }
  } catch (error) {
    const sqlState = getPrismaRawSqlState(error);
    if (sqlState === "22023" || sqlState === "42501") {
      return {
        ok: false,
        error: "This buyer is no longer available for custom orders. Check the conversation and block settings before trying again.",
      };
    }
    throw error;
  }

  const title = truncateText(sanitizeText(String(formData.get("title") ?? "").trim()), 150);
  const description = truncateText(sanitizeRichText(String(formData.get("description") ?? "").trim()), 5000);
  const priceCents = parseMoneyInputToCents(formData.get("price"));

  if (!title || priceCents === null || priceCents <= 0) {
    return { ok: false, error: "Please fill title and price." };
  }
  const priceMaxError = listingPriceMaxError(priceCents);
  if (priceMaxError) return { ok: false, error: priceMaxError };

  // Photos (optional for custom listings)
  let imageUrls: string[] = [];
  const json = formData.get("imageUrlsJson");
  const imageUrlsResult = parseJsonArrayField(json);
  if (imageUrlsResult.ok) {
    imageUrls = imageUrlsResult.value.map((value) =>
      typeof value === "string" ? value.trim() : "",
    );
  } else {
    console.warn("[custom-listing] invalid imageUrlsJson:", imageUrlsResult.error);
  }
  if (imageUrls.length === 0) {
    imageUrls = formData.getAll("imageUrls").map(String).filter(Boolean);
  }
  // Original (pre-crop) URLs paired by index with imageUrls — same
  // validation, used so the seller can re-crop from the full original.
  let imageOriginalUrls: string[] = [];
  const originalJson = formData.get("imageOriginalUrlsJson");
  const imageOriginalUrlsResult = parseJsonArrayField(originalJson);
  if (imageOriginalUrlsResult.ok) {
    imageOriginalUrls = imageOriginalUrlsResult.value.map((value) =>
      typeof value === "string" ? value.trim() : "",
    );
  } else {
    console.warn("[custom-listing] invalid imageOriginalUrlsJson:", imageOriginalUrlsResult.error);
  }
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
  imageUrls = photoPairs.map((photo) => photo.url);

  let imageAltTexts: string[] = [];
  const altJson = formData.get("imageAltTextsJson");
  const imageAltTextsResult = parseJsonArrayField(altJson);
  if (imageAltTextsResult.ok) {
    imageAltTexts = imageAltTextsResult.value.map((value) =>
      typeof value === "string" ? value : "",
    );
  } else {
    console.warn("[custom-listing] invalid imageAltTextsJson:", imageAltTextsResult.error);
  }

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

  // Listing type
  const listingTypeRaw = String(formData.get("listingType") ?? "MADE_TO_ORDER");
  const listingType: ListingType = listingTypeRaw === "IN_STOCK" ? "IN_STOCK" : "MADE_TO_ORDER";
  // The form offers a category; keep what the maker picked.
  const categoryRaw = String(formData.get("category") ?? "").trim().toUpperCase();
  const category: Category | null = CATEGORY_VALUES.includes(categoryRaw) ? (categoryRaw as Category) : null;
  const stockQuantityRaw = parseInt(String(formData.get("stockQuantity") ?? ""), 10);
  const stockQuantity =
    listingType === "IN_STOCK" && Number.isFinite(stockQuantityRaw) && stockQuantityRaw > 0
      ? stockQuantityRaw
      : null;
  if (listingType === "IN_STOCK" && stockQuantity === null) {
    return { ok: false, error: "In-stock custom listings need a stock quantity greater than zero." };
  }
  if (stockQuantity !== null && stockQuantity > MAX_MANUAL_STOCK_QUANTITY) {
    return { ok: false, error: `Stock quantity cannot exceed ${MAX_MANUAL_STOCK_QUANTITY}.` };
  }
  const shipsWithinDaysResult = listingType === "IN_STOCK"
    ? parseListingFulfillmentDays(formData.get("shipsWithinDays"), "Ships-within time")
    : { ok: true as const, value: null };
  if (!shipsWithinDaysResult.ok) return shipsWithinDaysResult;
  const shipsWithinDays = shipsWithinDaysResult.value;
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
  const processingWindowError = listingProcessingWindowError(processingTimeMinDays, processingTimeMaxDays);
  if (processingWindowError) return { ok: false, error: processingWindowError };

  let created: Awaited<ReturnType<typeof createListingOwner>>;
  try {
    created = await createListingOwner(seller.userId, {
      status: ListingStatus.PENDING_REVIEW,
      isPrivate: true,
      reservedForUserId,
      customOrderConversationId: conversationId,
      title,
      description,
      priceCents,
      tags: [],
      metaDescription: null,
      materials: [],
      productLengthIn: null,
      productWidthIn: null,
      productHeightIn: null,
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
      variantGroups: [],
    });
  } catch (error) {
    const sqlState = getPrismaRawSqlState(error);
    if (sqlState === "22023" || sqlState === "42501") {
      return {
        ok: false,
        error: "This buyer is no longer available for custom orders. Check the conversation and block settings before trying again.",
      };
    }
    throw error;
  }
  if (!created) {
    return { ok: false, error: "The conversation or shop changed. Return to Messages and try again." };
  }

  const sellerInfo = await sellerOwnerListingReview(seller.userId);
  if (sellerInfo && sellerInfo.sellerProfileId !== seller.id) {
    throw new Error("Seller listing-review authority returned a different seller");
  }
  const aiContext = await listingOwnerAiReviewContext(seller.userId, created.id);
  if (
    !aiContext
    || aiContext.sellerProfileId !== seller.id
    || aiContext.listingUpdatedAt.getTime() !== created.updatedAt.getTime()
  ) {
    return { ok: false, error: "The listing changed before review. Refresh and try again." };
  }
  const reviewedImageUrls = [...aiContext.photoUrls];
  const { reviewListingWithAI } = await import("@/lib/ai-review");
  const aiResult = await reviewListingWithAI({
    listingId: created.id,
    sellerId: seller.id,
    title: created.title,
    description: created.description,
    priceCents: created.priceCents,
    currency: created.currency,
    category: created.category ?? null,
    tags: [...created.tags],
    sellerName: sellerInfo?.displayName ?? seller.displayName ?? "Unknown",
    listingCount: sellerInfo?.totalListingCount ?? 0,
    imageUrls: reviewedImageUrls,
    photoAltTexts: imageAltTexts,
    recentListingTitles: aiContext.recentTitles.map((title) => ({ title })),
  }).catch((): AIReviewResult => ({
    approved: false,
    flags: ["AI review error"],
    confidence: 0,
    reason: "AI error, sending to staff review",
    altTexts: [],
  }));
  const shouldHold = !aiResult.approved || aiResult.flags.length > 0 || aiResult.confidence < 0.8;

  if (shouldHold) {
    const held = await applyVersionBoundListingAiReviewTransition(seller.userId, {
      listingId: created.id,
      reviewedAt: created.updatedAt,
      sourceStatus: ListingStatus.PENDING_REVIEW,
      status: ListingStatus.PENDING_REVIEW,
      flags: aiResult.flags,
      score: aiResult.confidence,
    });
    if (!held) return { ok: false, error: "Listing state changed during review. Refresh and try again." };
    await backfillEmptyAltTexts(seller.userId, created.id, aiResult.altTexts, reviewedImageUrls);
    revalidatePath(`/messages/${conversationId}`);
    redirect(`${publicListingPath(created.id, created.title)}?preview=1`);
  }

  const activation = await applyVersionBoundListingAiReviewTransitionState(seller.userId, {
    listingId: created.id,
    reviewedAt: created.updatedAt,
    sourceStatus: ListingStatus.PENDING_REVIEW,
    status: ListingStatus.ACTIVE,
    flags: aiResult.flags,
    score: aiResult.confidence,
  });
  if (!activation.applied) {
    return { ok: false, error: "Listing state changed during review. Refresh and try again." };
  }
  await backfillEmptyAltTexts(seller.userId, created.id, aiResult.altTexts, reviewedImageUrls);

  const readyLink = await sendCustomOrderReadyLink({
    listingId: created.id,
    sellerUserId: seller.userId,
  });

  if (!readyLink.messageDelivered) {
    const returnedToDraft = await listingOwnerTransition(seller.userId, {
      listingId: created.id,
      operation: "RETURN_TO_DRAFT",
      expectedUpdatedAt: activation.updatedAt,
    });
    if (!returnedToDraft) {
      return {
        ok: false,
        error: "Listing state changed after review. Refresh and verify the buyer notification.",
      };
    }
    revalidatePath(`/messages/${conversationId}`);
    revalidatePath("/dashboard");
    redirect(
      `/dashboard/listings/custom?conversationId=${encodeURIComponent(conversationId)}`
      + `&buyerId=${encodeURIComponent(reservedForUserId)}`
      + (sourceRequestId ? `&requestId=${encodeURIComponent(sourceRequestId)}` : "")
      + "&readyLink=unavailable",
    );
  }

  revalidatePath(`/messages/${conversationId}`);
  redirect(`/messages/${conversationId}`);
}

export default async function CustomListingPage({
  searchParams,
}: {
  searchParams: Promise<{
    conversationId?: string;
    buyerId?: string;
    requestId?: string;
    readyLink?: string;
  }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard");

  const { me } = await ensureSeller();
  const { conversationId, buyerId, requestId, readyLink } = await searchParams;

  if (!conversationId || !buyerId) redirect("/messages");

  // Fetch conversation + find the custom order request message
  const convo = await getActorConversation(me.id, conversationId);
  const isParticipant = convo
    && (convo.userAId === me.id || convo.userBId === me.id);
  if (!isParticipant) redirect("/messages");

  // Verify reservedForUserId matches the other conversation participant
  const otherParticipant = convo.userAId === me.id ? convo.userBId : convo.userAId;
  if (buyerId !== otherParticipant) {
    redirect("/dashboard");
  }

  // Show the request whose card was clicked. Cards pass their message id; the
  // thread's latest messages come from the participant-checked list, so an id
  // from another conversation can't be loaded here. Without an id (or if the
  // card is too far back), fall back to the buyer's latest request and say so.
  type RequestContext = {
    kind: "custom" | "commission";
    description?: string | null;
    dimensions?: string | null;
    budget?: string | null;
    timelineLabel?: string | null;
    listingTitle?: string | null;
    commissionId?: string;
  };
  function customRequest(body: string): RequestContext | null {
    const req = parseCustomOrderRequestMessageBody(body);
    if (!hasCustomRequestContext(req)) return null;
    return {
      kind: "custom",
      description: req.description,
      dimensions: req.dimensions,
      budget: req.budget != null
        ? formatCurrencyCents(Math.round(req.budget * 100), DEFAULT_CURRENCY)
        : null,
      timelineLabel: req.timelineLabel,
      listingTitle: req.listingTitle,
    };
  }

  let requestData: RequestContext | null = null;
  let requestFallback = false;
  if (requestId) {
    const recent = await listLatestActorMessages(me.id, convo, 200);
    const clicked = recent.find((message) => message.id === requestId);
    if (
      clicked?.kind === "custom_order_request"
      && clicked.senderId === buyerId
      && clicked.recipientId === me.id
    ) {
      requestData = customRequest(clicked.body);
    } else if (
      clicked?.kind === "commission_interest_card"
      && clicked.senderId === me.id
      && clicked.recipientId === buyerId
    ) {
      const card = parseCommissionInterestMessageBody(clicked.body);
      requestData = hasCommissionContext(card)
        ? {
          kind: "commission",
          description: card.commissionTitle ?? null,
          budget: formatCommissionBudgetRange(card.budgetMinCents, card.budgetMaxCents) || null,
          timelineLabel: card.timeline ?? null,
          commissionId: card.commissionId,
        }
        : null;
    } else {
      requestFallback = true;
    }
  }
  if (!requestData && (!requestId || requestFallback)) {
    const requestMsg = await findLatestActorCustomOrderRequest(
      me.id,
      conversationId,
      buyerId,
    );
    if (requestMsg) {
      requestData = customRequest(requestMsg.body);
    }
  }

  // Fetch buyer info for display
  const participants = await userConversationParticipants(prisma, {
    actorId: me.id,
    conversationId,
  });
  const buyer = participants.find((participant) => participant.id === buyerId);

  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="font-display page-title mb-2">Create a Custom Listing</h1>
      <p className="text-sm text-neutral-500 mb-6">
        This listing will be private and reserved for{" "}
        <span className="font-medium">{sellerFacingUserLabel(buyer, "the buyer")}</span>. Once
        you create it, a link will be sent to them in the conversation.
      </p>

      {readyLink === "unavailable" && (
        <div className="mb-6 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          The listing was saved as a draft because the buyer could not be notified. Check the
          conversation and block settings, then publish it from your Workshop when the buyer is
          available.
        </div>
      )}

      {/* The request this listing answers */}
      {requestFallback && (
        <p className="mb-3 text-sm text-neutral-600">
          That request is too far back in the conversation to load here, so this shows the
          buyer&apos;s latest request instead. Check the thread for the details you agreed on.
        </p>
      )}
      {requestData && (
        <div className="mb-6 space-y-2 rounded-2xl bg-[#EFEAE0] p-4">
          <div className="flex items-center gap-1.5 text-sm font-semibold text-neutral-900">
            <Palette size={14} />
            {requestData.kind === "commission" ? "Commission request" : "Buyer\u2019s request"}
          </div>
          {requestData.description && (
            <p className="whitespace-pre-wrap text-sm text-neutral-800">{requestData.description}</p>
          )}
          {requestData.dimensions && (
            <p className="text-xs text-neutral-600">
              <span className="font-medium">Size:</span> {requestData.dimensions}
            </p>
          )}
          {requestData.budget && (
            <p className="text-xs text-neutral-600">
              <span className="font-medium">Budget:</span> {requestData.budget}
            </p>
          )}
          {requestData.timelineLabel && (
            <p className="text-xs text-neutral-600">
              <span className="font-medium">Timeline:</span> {requestData.timelineLabel}
            </p>
          )}
          {requestData.listingTitle && (
            <p className="text-xs text-neutral-600">
              <span className="font-medium">Inspired by:</span> {requestData.listingTitle}
            </p>
          )}
          {requestData.commissionId && (
            <Link href={`/commission/${requestData.commissionId}`} className="inline-block text-xs font-medium text-[#2C1F1A] underline">
              View the full request
            </Link>
          )}
        </div>
      )}

      <ActionForm action={createCustomListing} className="space-y-4" preventEnterSubmit preserveOnError warnOnUnsavedChanges>
        {/* Hidden fields */}
        <input type="hidden" name="conversationId" value={conversationId} />
        {requestId && <input type="hidden" name="requestId" value={requestId} />}
        <input type="hidden" name="reservedForUserId" value={buyerId} />

        <div>
          <label htmlFor="custom-listing-title" className="block text-sm mb-1">Title</label>
          <input
            id="custom-listing-title"
            name="title"
            maxLength={150}
            required
            className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
            placeholder="e.g. Custom walnut dining table"
          />
        </div>

        <div>
          <label htmlFor="custom-listing-price" className="block text-sm mb-1">Price (USD)</label>
          <input
            id="custom-listing-price"
            name="price"
            type="text"
            inputMode="decimal"
            pattern={"\\d+(\\.\\d{1,2})?|\\.\\d{1,2}"}
            required
            className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label htmlFor="custom-listing-description" className="block text-sm mb-1">Description</label>
          <textarea
            id="custom-listing-description"
            name="description"
            maxLength={5000}
            rows={4}
            className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm resize-none"
            placeholder="Describe what you're making and any specifics…"
          />
        </div>

        <div>
          <p className="block text-sm mb-1">Photos (optional for custom orders)</p>
          <PhotoManager max={10} />
        </div>

        <div className="card-section p-4">
          <div className="font-medium mb-2">Listing type</div>
          <ListingTypeFields />
        </div>

        <ListingPackageFields />

        <SubmitButton className="btn btn-primary" pendingLabel="Creating…">
          Create Custom Listing &amp; Notify Buyer
        </SubmitButton>
      </ActionForm>
    </main>
  );
}
