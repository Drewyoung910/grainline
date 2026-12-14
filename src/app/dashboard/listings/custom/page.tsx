// src/app/dashboard/listings/custom/page.tsx
import CustomListingAttempt from "./CustomListingAttempt";
import { randomUUID } from "node:crypto";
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
import { ListingStatus } from "@prisma/client";
import type { AIReviewResult } from "@/lib/ai-review";
import { publicListingPath } from "@/lib/publicPaths";
import { parseListingCommonFields, parseListingInventory, parseNewListingPhotos } from "@/lib/listingEditorInput";
import { DEFAULT_CURRENCY, formatCurrencyCents, parseMoneyInputToCents } from "@/lib/money";
import { listingPriceMaxError } from "@/lib/listingPrice";
import { listingCreateRatelimit, listingMutationRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { backfillEmptyAltTexts } from "@/lib/photoAltTextBackfill";
import {
  findLatestActorCustomOrderRequest,
  getActorConversation,
  listLatestActorMessages,
  startActorConversation,
} from "@/lib/conversationMessageAuthority";
import {
  parseCommissionInterestMessageBody,
  parseCustomOrderRequestMessageBody,
} from "@/lib/messageBodies";
import { formatCommissionBudgetRange } from "@/lib/commissionBudget";
import { listingProcessingWindowError, parseListingFulfillmentDays } from "@/lib/listingFulfillmentDays";
import { parseListingPackageInput } from "@/lib/listingPackageInput";
import { logServerError } from "@/lib/serverErrorLogger";
import { getPrismaRawSqlState } from "@/lib/prismaRawSqlError";
import { userConversationParticipants } from "@/lib/userRelationshipAccess";
import { sellerOwnerListingReview } from "@/lib/sellerProfileOwnerAccess";
import {
  createListingOwner,
  customListingAttemptId,
  listingOwnerActionState,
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

  const conversationId = formData.get("conversationId");
  const reservedForUserId = formData.get("reservedForUserId");

  if (formData.getAll("conversationId").length !== 1 || formData.getAll("reservedForUserId").length !== 1 ||
      !validReference(conversationId) || !validReference(reservedForUserId)) {
    return { ok: false, error: "Missing conversation or buyer context." };
  }

  const customAttempt = formData.get("customAttempt");
  if (formData.getAll("customAttempt").length !== 1 || typeof customAttempt !== "string") {
    return { ok: false, error: "Reload the form before creating a custom listing." };
  }
  const attemptId = customListingAttemptId(me.id, customAttempt);
  if (!attemptId || seller.userId !== me.id) {
    return { ok: false, error: "Reload the form before creating a custom listing." };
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

  const common = parseListingCommonFields(formData);
  if (!common.ok) return common;
  const { category } = common;
  const inventory = parseListingInventory(formData);
  if (!inventory.ok) return inventory;
  const { listingType, stockQuantity } = inventory;

  // Custom orders may have an empty photo list.
  const photos = parseNewListingPhotos(formData);
  if (!photos.ok) return photos;
  const verifiedPhotoPairs = await verifyFirstPartyMediaUrlPairsForUser({
    urls: photos.urls,
    originalUrls: photos.originalUrls,
    max: 10,
    clerkUserId: userId,
    accountUserId: seller.userId,
    allowedEndpoints: ["listingImage"],
  });
  if (!verifiedPhotoPairs.ok) {
    return { ok: false, error: verifiedPhotoPairs.error };
  }
  const photoPairs = verifiedPhotoPairs.pairs;
  const imageAltTexts = photos.altTexts;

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
      customAttempt,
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
        altText: imageAltTexts[index] || null,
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
    // A unique conflict or a lost commit response can mean the first
    // submission already saved. Read outside the failed transaction. Never
    // repeat review, publish, or send a card based on a replayed payload.
    const saved = await savedCustomListing(me.id, seller.id, attemptId);
    if (!saved || saved.reservedForUserId !== reservedForUserId ||
        saved.customOrderConversationId !== conversationId) throw error;
    revalidatePath("/dashboard/listings");
    redirect(`/dashboard/listings/custom?savedListing=${attemptId}&recovered=1`);
  }
  if (!created) {
    return { ok: false, error: "The conversation or shop changed. Return to Messages and try again." };
  }

  // Creation has committed. Neither a stale review nor a lost reply from
  // the message writer is a reason to submit the creation form again.
  const recovery = `/dashboard/listings/custom?savedListing=${encodeURIComponent(created.id)}`;
  let destination = recovery;
  try {
    destination = await finishCustomListing(created, seller, imageAltTexts, conversationId, recovery);
  } catch (error) {
    logServerError(error, { source: "custom_listing_after_create", extra: { listingId: created.id } });
  }
  revalidatePath(`/messages/${conversationId}`);
  revalidatePath("/dashboard/listings");
  revalidatePath("/dashboard");
  redirect(destination);
}

async function finishCustomListing(
  created: NonNullable<Awaited<ReturnType<typeof createListingOwner>>>,
  seller: Awaited<ReturnType<typeof ensureSeller>>["seller"],
  imageAltTexts: string[],
  conversationId: string,
  recovery: string,
): Promise<string> {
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
    return recovery;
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
    if (!held) return recovery;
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
    return recovery;
  }
  await backfillEmptyAltTexts(seller.userId, created.id, aiResult.altTexts, reviewedImageUrls);

  const readyLink = await sendCustomOrderReadyLink({
    listingId: created.id,
    sellerUserId: seller.userId,
  });

  if (!readyLink.messageDelivered) {
    await listingOwnerTransition(seller.userId, {
      listingId: created.id,
      operation: "RETURN_TO_DRAFT",
      expectedUpdatedAt: activation.updatedAt,
    });
    return recovery;
  }
  return `/messages/${conversationId}`;
}

function validReference(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_:-][A-Za-z0-9_.:-]{0,190}$/.test(value);
}

async function savedCustomListing(userId: string, sellerId: string, listingId: string) {
  if (!validReference(listingId)) return null;
  const listing = await listingOwnerActionState(userId, listingId);
  if (!listing || listing.sellerId !== sellerId || listing.archivedAt || !listing.isPrivate ||
      !listing.reservedForUserId || !validReference(listing.customOrderConversationId)) return null;
  return listing;
}

async function retryReadyLink(listingId: string, revision: number) {
  "use server";
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard");
  const { success } = await safeRateLimit(listingMutationRatelimit, userId);
  if (!success) return { ok: false, error: "Too many attempts. Please try again later." };
  const { me, seller } = await ensureSeller();
  const listing = await savedCustomListing(me.id, seller.id, listingId);
  if (!listing || listing.status !== ListingStatus.ACTIVE || listing.updatedAt.getTime() !== revision) {
    return { ok: false, error: "This listing changed. Reload before trying again." };
  }
  // The message authority derives the buyer and conversation from the listing
  // and reuses an existing matching card. Never revert on uncertain delivery.
  try {
    const result = await sendCustomOrderReadyLink({ listingId, sellerUserId: me.id });
    if (!result.messageDelivered) {
      return { ok: false, error: "Delivery is unavailable. Check your shop and conversation settings." };
    }
  } catch (error) {
    logServerError(error, { source: "custom_listing_retry_delivery", extra: { listingId } });
    if (getPrismaRawSqlState(error) === "23514") {
      return { ok: false, error: "We couldn’t verify the purchase link against this listing. Check the conversation and contact support before sending another link." };
    }
    return { ok: false, error: "Delivery is still unconfirmed. Check Messages before retrying." };
  }
  revalidatePath(`/messages/${listing.customOrderConversationId}`);
  redirect(`/messages/${listing.customOrderConversationId}`);
}

export default async function CustomListingPage({
  searchParams,
}: {
  searchParams: Promise<{
    conversationId?: string;
    buyerId?: string;
    requestId?: string;
    savedListing?: string;
    recovered?: string;
  }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard");

  const { me, seller } = await ensureSeller();
  const { conversationId, buyerId, requestId, savedListing, recovered } = await searchParams;

  if (savedListing !== undefined) {
    const listing = await savedCustomListing(me.id, seller.id, savedListing);
    if (!listing) redirect("/dashboard/listings");
    return (
      <main className="mx-auto max-w-2xl space-y-4 p-6">
        <h1 className="font-display page-title">Custom listing saved</h1>
        <p className="break-words font-medium">{listing.title} · {formatCurrencyCents(listing.priceCents, listing.currency)}</p>
        {recovered === "1" && (
          <p>This form already saved a listing. Check the original details in your Workshop. Any changes made on retry weren’t applied.</p>
        )}
        {listing.status === ListingStatus.ACTIVE ? (
          <>
            <p>Check Messages for the purchase link. If it’s missing, send it from this listing. An existing matching card won’t be duplicated.</p>
            <ActionForm
              action={retryReadyLink.bind(null, listing.id, listing.updatedAt.getTime())}
              connectionErrorMessage={{
                offline: "You’re offline. Check Messages when you reconnect.",
                unconfirmed: "Delivery is unconfirmed. Check Messages before retrying.",
              }}
            >
              <SubmitButton className="btn btn-primary" pendingLabel="Checking…">Check or send purchase link</SubmitButton>
            </ActionForm>
          </>
        ) : listing.status === ListingStatus.DRAFT ? (
          <>
            <p>The listing is a draft. Check your shop and conversation settings, then publish this draft when ready.</p>
            <Link className="btn btn-primary" href={`/dashboard/listings/${listing.id}/edit`}>Open draft</Link>
          </>
        ) : (
          <p>{listing.status === ListingStatus.PENDING_REVIEW
            ? "This listing is awaiting review. You don’t need to create it again."
            : "Check the listing’s current status in your Workshop."}</p>
        )}
        <div className="flex flex-wrap gap-4">
          <Link className="underline" href={`/messages/${listing.customOrderConversationId}`}>Open conversation</Link>
          <Link className="underline" href="/dashboard/listings">Workshop listings</Link>
        </div>
      </main>
    );
  }

  if (!validReference(conversationId) || !validReference(buyerId) ||
      (requestId !== undefined && !validReference(requestId))) redirect("/messages");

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
  let requestData: RequestContext | null = null;
  let requestFallback = false;
  if (requestId) {
    const recent = await listLatestActorMessages(me.id, convo, 200);
    const clicked = recent.find((message) => message.id === requestId);
    if (clicked?.kind === "custom_order_request" && clicked.senderId === buyerId) {
      const req = parseCustomOrderRequestMessageBody(clicked.body);
      requestData = {
        kind: "custom",
        description: req.description,
        dimensions: req.dimensions,
        budget: req.budget != null ? formatCurrencyCents(Math.round(Number(req.budget) * 100), DEFAULT_CURRENCY) : null,
        timelineLabel: req.timelineLabel,
        listingTitle: req.listingTitle,
      };
    } else if (clicked?.kind === "commission_interest_card" && clicked.senderId === me.id) {
      const card = parseCommissionInterestMessageBody(clicked.body);
      requestData = {
        kind: "commission",
        description: card.commissionTitle ?? null,
        budget: formatCommissionBudgetRange(card.budgetMinCents, card.budgetMaxCents) || null,
        timelineLabel: card.timeline ?? null,
        commissionId: card.commissionId,
      };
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
      const req = parseCustomOrderRequestMessageBody(requestMsg.body);
      requestData = {
        kind: "custom",
        description: req.description,
        dimensions: req.dimensions,
        budget: req.budget != null ? formatCurrencyCents(Math.round(Number(req.budget) * 100), DEFAULT_CURRENCY) : null,
        timelineLabel: req.timelineLabel,
        listingTitle: req.listingTitle,
      };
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
        <span className="font-medium">{sellerFacingUserLabel(buyer, "the buyer")}</span>. After approval, we’ll send a purchase link in your conversation.
      </p>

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

      <ActionForm
        key={JSON.stringify([me.id, conversationId, buyerId, requestId])}
        action={createCustomListing} className="space-y-4" preventEnterSubmit preserveOnError warnOnUnsavedChanges
        connectionErrorMessage={{
          offline: "You’re offline. When you reconnect, check Workshop listings or retry this same form.",
          unconfirmed: "We couldn’t confirm the save. Check Workshop listings or retry this same form before starting another.",
        }}
      >
        <CustomListingAttempt initial={randomUUID()} />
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
