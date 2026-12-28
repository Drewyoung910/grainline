// src/app/dashboard/listings/custom/page.tsx
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { ensureSeller } from "@/lib/ensureSeller";
import { logServerError } from "@/lib/serverErrorLogger";
import { verifyFirstPartyMediaUrlPairsForUser } from "@/lib/uploadPersistenceVerification";
import { sanitizeText, truncateText } from "@/lib/sanitize";
import { sendCustomOrderReadyLink } from "@/lib/customOrderReadyLink";
import { sellerFacingUserLabel } from "@/lib/sellerFacingUser";
import ActionForm, { SubmitButton } from "@/components/ActionForm";
import PhotoManager from "@/components/PhotoManager";
import ListingTypeFields from "@/components/ListingTypeFields";
import ListingPackageFields from "@/components/ListingPackageFields";
import type { Metadata } from "next";

export const metadata: Metadata = { robots: { index: false, follow: false } };
import { Palette } from "@/components/icons";
import { ListingStatus } from "@prisma/client";
import type { AIReviewResult } from "@/lib/ai-review";
import { publicListingPath } from "@/lib/publicPaths";
import { listingCreationPhotos } from "@/lib/listingPhotoInput";
import { listingCategoryInput, listingInventoryInput, listingTextInput } from "@/lib/listingFormInput";
import { DEFAULT_CURRENCY, formatCurrencyCents, parseMoneyInputToCents } from "@/lib/money";
import { listingPriceMaxError } from "@/lib/listingPrice";
import { listingCreateRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { backfillEmptyAltTexts } from "@/lib/photoAltTextBackfill";
import {
  findLatestActorCustomOrderRequest,
  getActorConversation,
  listActorMessages,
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
  type ListingOwnerCreateState,
  listingOwnerAiReviewContext,
  listingOwnerTransition,
} from "@/lib/listingOwnerAccess";
import {
  applyVersionBoundListingAiReviewTransition,
  applyVersionBoundListingAiReviewTransitionState,
} from "@/lib/listingAiReviewTransition";

function workshopThread(conversationId: string) {
  return `/messages/${encodeURIComponent(conversationId)}?workspace=workshop`;
}

async function createCustomListing(_prevState: unknown, formData: FormData) {
  "use server";

  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard");
  const { success: rlOk } = await safeRateLimit(listingCreateRatelimit, userId);
  if (!rlOk) return { ok: false, error: "You can create up to 20 listings per day. Try again tomorrow." };

  const { me, seller } = await ensureSeller();

  const conversationId = String(formData.get("conversationId") ?? "").trim();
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

  const text = listingTextInput(formData, { includeMetaDescription: false });
  if (!text.ok) return text;
  const { title, description } = text.value;
  const priceCents = parseMoneyInputToCents(formData.get("price"));

  if (!title || priceCents === null || priceCents <= 0) {
    return { ok: false, error: "Please fill title and price." };
  }
  const priceMaxError = listingPriceMaxError(priceCents);
  if (priceMaxError) return { ok: false, error: priceMaxError };

  // Photos (optional for custom listings)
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

  const inventory = listingInventoryInput(formData);
  if (!inventory.ok) return inventory;
  const { listingType, stockQuantity } = inventory.value;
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

  // The listing exists. A failed check or interrupted delivery cannot tell us
  // whether the buyer received a card. Keep the maker on this same listing.
  const editPath = `/dashboard/listings/${encodeURIComponent(created.id)}/edit`;
  const destination = await finishCustomListing(created, seller, imageAltTexts, conversationId, editPath).catch((error) => {
    logServerError(error, { source: "custom_listing_after_create", level: "warning", extra: { listingId: created.id } });
    return `${editPath}?readyLink=check`;
  });
  revalidatePath("/dashboard/listings");
  revalidatePath(`/messages/${conversationId}`);
  if (destination !== workshopThread(conversationId)) revalidatePath("/dashboard");
  redirect(destination);
}

async function finishCustomListing(
  created: ListingOwnerCreateState,
  seller: { id: string; userId: string; displayName: string | null },
  imageAltTexts: string[],
  conversationId: string,
  editPath: string,
) {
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
    return `${editPath}?readyLink=check`;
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
    if (!held) return `${editPath}?readyLink=check`;
    await backfillEmptyAltTexts(seller.userId, created.id, aiResult.altTexts, reviewedImageUrls);
    return `${publicListingPath(created.id, created.title)}?preview=1`;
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
    return `${editPath}?readyLink=check`;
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
    if (!returnedToDraft) return `${editPath}?readyLink=check`;
    return `${editPath}?readyLink=unavailable`;
  }

  return workshopThread(conversationId);
}

export default async function CustomListingPage({
  searchParams,
}: {
  searchParams: Promise<{
    conversationId?: string;
    buyerId?: string;
    requestId?: string | string[];
    requestAt?: string | string[];
    readyLink?: string;
  }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard");

  const { me } = await ensureSeller();
  const { conversationId, buyerId, requestId: rawRequestId, requestAt, readyLink } = await searchParams;
  const selectedRequest = rawRequestId !== undefined || requestAt !== undefined;
  const requestId = typeof rawRequestId === "string" ? rawRequestId : undefined;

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

  // Earlier versions redirected a refused delivery back to this creation form.
  if (readyLink === "unavailable") redirect("/dashboard/listings?status=draft");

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
  if (requestId) {
    // The timestamp only locates a page. Match the exact ID, kind and participants
    // even when several messages arrived in the same millisecond.
    const time = typeof requestAt === "string" && /^\d{1,13}$/u.test(requestAt) ? Number(requestAt) : null;
    const recent = time === null
      ? await listLatestActorMessages(me.id, convo, 200)
      : await listActorMessages(me.id, conversationId, {
          direction: "before",
          cursor: { createdAt: new Date(time + 1), id: conversationId },
          limit: 12,
        });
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
    }
  } else if (!selectedRequest) {
    // Only legacy links with no selection can show a different, newer request.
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

      {/* The request this listing answers */}
      {selectedRequest && !requestData && (
        <p className="mb-4 rounded-md bg-amber-50 p-4 text-sm text-amber-900">
          We couldn’t load the selected request.{" "}
          <Link className="underline" href={workshopThread(convo.id)}>Check the conversation</Link>
          {" "}for the agreed details before creating a listing.
        </p>
      )}
      {requestData && (
        <div className="mb-6 space-y-2 rounded-2xl bg-[#EFEAE0] p-4 wrap-anywhere">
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
