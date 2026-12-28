import { canOfferGiftWrapping } from "@/lib/cartGiftSelection";
import { auth } from "@clerk/nextjs/server";
import { createCheckoutTaxCustomer, TAX_ADDRESS_REJECTED_MESSAGE } from "@/lib/checkoutTaxCustomer";
import {
  checkoutRecoveryOptions,
  requireUnpaidExpiry,
} from "@/lib/checkoutStockReservationRepairState";
import { stripe } from "@/lib/stripe";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { checkoutRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { PACKAGE_QUOTES_PAUSED, PER_UNIT_SHIPPING, shippingRateExpiresAtIsTooFarFuture, shippingRateSubjectHash, verifyRate } from "@/lib/shipping-token";
import { resolveListingVariantSelection, validateVariantUnitPriceCents } from "@/lib/listingVariants";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { type CheckoutLineItem, calculateCheckoutAmounts, checkoutPriceChanged } from "@/lib/checkoutAmounts";
import { stripeStatementDescriptorSuffix } from "@/lib/stripeStatementDescriptor";
import {
  acquireCheckoutLock,
  checkoutPayloadHash,
  checkoutSessionCreateIdempotencyKey,
  getCheckoutLock,
  markCheckoutLockReady,
  releaseCheckoutLock,
  releasePreparingCheckoutLock,
  stripeRefusedCheckoutSessionCreate,
  singleCheckoutLockKey,
} from "@/lib/checkoutSessionLock";
import {
  checkoutStockReservationMetadata,
  restoreBuyerExpiredCheckoutStockOnce,
} from "@/lib/checkoutStockRestore";
import {
  abortCheckoutStockReservation,
  bindCheckoutStockReservationSession,
  createSnapshotSingleCheckoutStockReservation,
  isCheckoutReservationSourceChangedDatabaseError,
  isCheckoutStockUnavailableDatabaseError,
} from "@/lib/checkoutStockReservationAuthority";
import {
  singleCheckoutReservationSnapshotWitness,
} from "@/lib/checkoutReservationSourceState";
import { sanitizeText, truncateText } from "@/lib/sanitize";
import { logSecurityEvent } from "@/lib/security";
import { sellerOrderBlockMessage, sellerOrderBlockReason } from "@/lib/sellerOrderState";
import { DEFAULT_CURRENCY } from "@/lib/money";
import { checkoutAccountConflict } from "@/lib/checkoutRequest";
import { checkoutCarrierChoiceChanged } from "@/lib/sellerShippingPrivateAccess";
import { checkoutShippingOption } from "@/lib/checkoutShippingOption";
import { isPickupRateObjectId, sellerShippingRateChanged } from "@/lib/shippingQuoteState";
import { SHIPPING_ESTIMATED_DAYS_MAX } from "@/lib/stripeWebhookState";
import { checkAddressLengths, normalizeCheckoutShippingAddress } from "@/lib/addressFields";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { getPrismaRawSqlState } from "@/lib/prismaRawSqlError";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { APP_BASE_URL } from "@/lib/appBaseUrl";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { logServerError } from "@/lib/serverErrorLogger";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { CHECKOUT_PAIR_UNAVAILABLE_MESSAGE, checkoutPairIsBlocked } from "@/lib/checkoutBlockState";
import { hashIdentifierForTelemetry } from "@/lib/privacyTelemetry";
import { buyNowListingProductMetadata } from "@/lib/orderItemSnapshot";
import { normalizeUsState } from "@/lib/usStates";
import { sellerCheckoutPrivateState } from "@/lib/sellerCheckoutPrivateAccess";
import { sellerSingleCheckoutSource } from "@/lib/sellerTransactionAccess";
import {
  MARKETPLACE_TRANSACTIONS_DISABLED_MESSAGE,
  MARKETPLACE_TRANSACTIONS_RETRY_AFTER_SECONDS,
  marketplaceTransactionsEnabled,
} from "@/lib/marketplaceTransactionGate";

const CheckoutSingleSchema = z.object({
  listingId: z.string().min(1),
  quantity: z.number().int().min(1).max(99).default(1),
  shippingAddress: z.object({
    name: z.string().min(1).max(100),
    line1: z.string().min(1).max(200),
    line2: z.string().max(200).optional().nullable(),
    city: z.string().min(1).max(100),
    state: z.string().length(2).refine(
      (value) => normalizeUsState(value) !== "",
      "Select a valid US state.",
    ),
    postalCode: z.string().regex(/^\d{5}(-\d{4})?$/),
    phone: z.string().max(20).optional().nullable(),
  }).superRefine(checkAddressLengths),
  selectedRate: z.object({
    objectId: z.string().min(1),
    amountCents: z.number().int().min(0),
    currency: z.string().length(3),
    displayName: z.string().min(1).max(100),
    carrier: z.string().max(100),
    estDays: z.number().int().min(1).max(SHIPPING_ESTIMATED_DAYS_MAX).nullable(),
    subjectHash: z.string().min(1).max(64),
    token: z.string().min(1),
    expiresAt: z.number().int().min(0).refine(
      (expiresAt) => !shippingRateExpiresAtIsTooFarFuture(expiresAt),
      "Shipping rate expiry is too far in the future.",
    ),
  }),
  giftNote: z.string().max(200).optional().nullable(),
  giftWrapping: z.boolean().optional().default(false),
  reviewedTitle: z.string().min(1).max(300).optional(), // 150 code points, up to two UTF-16 units each.
  reviewedAmounts: z.object({
    itemsCents: z.number().int().nonnegative(),
    wrapCents: z.number().int().nonnegative(),
  }).optional(),
  selectedVariantOptionIds: z.array(z.string()).max(30).optional().default([]),
});

export const runtime = "nodejs";
export const maxDuration = 60;
const CHECKOUT_BODY_MAX_BYTES = 64 * 1024;
const CHECKOUT_SESSION_CREATE_TIMEOUT_MS = 20_000;
const CHECKOUT_PROVIDER_DEADLINE_MARGIN_MS = 5_000;
const CHECKOUT_NOT_STARTED_MESSAGE = "Your last checkout didn't start. Try again in a few minutes.";

function expireCreatedCheckoutSession(sessionId: string, deadline: number) {
  const options = checkoutRecoveryOptions(deadline);
  if (!options) return Promise.reject(new Error("Checkout cleanup provider deadline exhausted"));
  return stripe.checkout.sessions.expire(sessionId, {}, options);
}

export async function POST(req: Request) {
  const providerDeadline = Date.now() + maxDuration * 1_000 - CHECKOUT_PROVIDER_DEADLINE_MARGIN_MS;
  let checkoutReservationId: string | null = null;
  let checkoutReservationItemCount = 0;
  let checkoutLockKeyValue: string | null = null;
  let checkoutLockAcquired = false;
  let checkoutLockOwnerToken: string | null = null;
  let createdCheckoutSessionId: string | null = null;
  let createdCheckoutSessionExpired = false;
  let checkoutSessionCreateAttempted = false;
  let checkoutBuyerId: string | null = null;
  let checkoutPayloadHashValue: string | null = null;
  let checkoutReservationSessionBound = false;

  try {
    const crossOriginRejection = getExplicitCrossOriginPostRejection(req);
    if (crossOriginRejection) {
      return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
    }

    const { userId } = await auth();
    if (!userId) return privateJson({ error: "Sign in required" }, { status: HTTP_STATUS.UNAUTHORIZED });
    const accountConflict = checkoutAccountConflict(req, userId);
    if (accountConflict) return accountConflict;

    if (!marketplaceTransactionsEnabled()) {
      return privateJson(
        {
          error: MARKETPLACE_TRANSACTIONS_DISABLED_MESSAGE,
          code: "MARKETPLACE_TRANSACTIONS_DISABLED",
        },
        {
          status: HTTP_STATUS.SERVICE_UNAVAILABLE,
          headers: {
            "Retry-After": String(MARKETPLACE_TRANSACTIONS_RETRY_AFTER_SECONDS),
          },
        },
      );
    }

    const { success, reset } = await safeRateLimit(checkoutRatelimit, userId);
    if (!success) return privateResponse(rateLimitResponse(reset, "Too many checkout attempts."));

    const me = await ensureUserByClerkId(userId);
    checkoutBuyerId = me.id;

    let body;
    try {
      body = CheckoutSingleSchema.parse(await readBoundedJson(req, CHECKOUT_BODY_MAX_BYTES));
    } catch (e) {
      if (isRequestBodyTooLargeError(e)) {
        return privateJson({ error: "Request body too large" }, { status: HTTP_STATUS.PAYLOAD_TOO_LARGE });
      }
      if (isInvalidJsonBodyError(e)) {
        return privateJson({ error: "Invalid JSON" }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      if (e instanceof z.ZodError) {
        return privateJson({ error: "Invalid input", details: e.issues }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      throw e;
    }
    const shippingAddress = normalizeCheckoutShippingAddress(body.shippingAddress);
    if (!shippingAddress.name || !shippingAddress.line1 || !shippingAddress.city) {
      return privateJson({ error: "Shipping address is incomplete." }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    const listing = await sellerSingleCheckoutSource(me.id, body.listingId);
    if (!listing) return privateJson({ error: "Listing not found" }, { status: HTTP_STATUS.NOT_FOUND });

    // Only ACTIVE listings are purchasable.
    // Blocks DRAFT, SOLD, SOLD_OUT, HIDDEN, PENDING_REVIEW, REJECTED.
    if (listing.status !== "ACTIVE") {
      return privateJson(
        { error: "This listing is not currently available." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    // Private/reserved listings: only the reserved buyer can purchase.
    if (listing.isPrivate && listing.reservedForUserId !== me.id) {
      return privateJson(
        { error: "This listing is not available for purchase." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    if (listing.seller.userId === me.id) {
      return privateJson({ error: "You cannot buy your own listing." }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    const sellerBlockReason = sellerOrderBlockReason(listing.seller);
    if (sellerBlockReason) {
      return privateJson(
        { error: sellerOrderBlockMessage(sellerBlockReason) },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }
    if (await checkoutPairIsBlocked(me.id, listing.seller.userId)) {
      return privateJson(
        { error: CHECKOUT_PAIR_UNAVAILABLE_MESSAGE },
        { status: HTTP_STATUS.FORBIDDEN },
      );
    }

    const sellerContext = {
      buyerUserId: me.id,
      sellerProfileId: listing.sellerId,
      cartId: null,
      listingId: listing.id,
    };
    const checkoutPrivateState = await sellerCheckoutPrivateState(sellerContext);
    if (!checkoutPrivateState) {
      return privateJson(
        { error: "This seller is not currently accepting orders. Please try again later." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    if (listing.listingType === "MADE_TO_ORDER" && body.quantity > 1) {
      return privateJson(
        { error: "Made-to-order items can only be ordered one at a time." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }
    const currency = (listing.currency || DEFAULT_CURRENCY).toLowerCase();
    if (body.selectedRate.currency.toLowerCase() !== currency) {
      return privateJson({ error: "Invalid shipping rate currency." }, { status: HTTP_STATUS.BAD_REQUEST });
    }
    const sellerStripeAccountId = checkoutPrivateState.stripeAccountId;
    const sp = listing.seller;

    // Pre-flight: verify seller can accept payments
    if (!sp.chargesEnabled || !sp.stripeAccountSupported) {
      return privateJson(
        { error: "This seller is not currently accepting orders. Please try again later." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    // Gift wrapping: reject if buyer requested it but seller does not offer it.
    if (body.giftWrapping && !canOfferGiftWrapping(listing.seller)) {
      return privateJson(
        { error: "Gift wrapping is unavailable. Turn it off to continue. You can still include a gift note." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    // Variant validation + price calculation must happen before both rate
    // verification and stock reservation. Seller-configured free shipping is
    // derived from this price, so the signed subject binds the exact variant.
    const variantResolution = resolveListingVariantSelection(
      listing.variantGroups,
      body.selectedVariantOptionIds,
    );
    if (!variantResolution.ok) {
      return privateJson({ error: variantResolution.error }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    const selectedVariantLabels = variantResolution.selectedVariantLabels;
    const selectedVariantsSnapshot = variantResolution.selectedVariantsSnapshot;
    const unitPriceCents = listing.priceCents + variantResolution.variantAdjustCents;
    const unitPriceError = validateVariantUnitPriceCents(unitPriceCents);
    if (unitPriceError) {
      return privateJson({ error: unitPriceError }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    // Verify every shipping rate, including fallback. Fallback rates must be
    // signed by /api/shipping/quote; clients cannot force the fallback objectId.
    const contextId = body.listingId;
    const multipleUnits = body.quantity > 1;
    const expectUnitPackages = PER_UNIT_SHIPPING === true && multipleUnits;
    const subjectHash = shippingRateSubjectHash({
      ...(expectUnitPackages ? { packagePlan: "unit-v1" } : {}),
      mode: "single",
      listingId: listing.id,
      quantity: body.quantity,
      variantKey: variantResolution.variantKey,
      unitPriceCents,
      priceVersion: listing.priceVersion,
      weight: listing.packagedWeightGrams ?? checkoutPrivateState.defaultPkgWeightGrams ?? 0,
      length: listing.packagedLengthCm ?? checkoutPrivateState.defaultPkgLengthCm ?? 0,
      width: listing.packagedWidthCm ?? checkoutPrivateState.defaultPkgWidthCm ?? 0,
      height: listing.packagedHeightCm ?? checkoutPrivateState.defaultPkgHeightCm ?? 0,
    });
    const rateVerification = verifyRate(
      {
        expectUnitPackages,
        objectId: body.selectedRate.objectId,
        amountCents: body.selectedRate.amountCents,
        currency,
        displayName: body.selectedRate.displayName,
        carrier: body.selectedRate.carrier,
        estDays: body.selectedRate.estDays,
        contextId,
        buyerId: me.id,
        buyerCity: shippingAddress.city,
        buyerState: shippingAddress.state,
        buyerPostal: shippingAddress.postalCode,
        buyerCountry: "US",
        subjectHash,
      },
      body.selectedRate.token,
      body.selectedRate.expiresAt,
    );

    if (!rateVerification.ok) {
      if (rateVerification.status === HTTP_STATUS.BAD_REQUEST) {
        logSecurityEvent("token_rejected", {
          userId: me.id,
          route: "/api/cart/checkout/single",
          reason: "invalid shipping rate token",
          listingId: body.listingId,
          objectIdPresent: !!body.selectedRate.objectId,
          tokenLength: body.selectedRate.token.length,
        });
      }
      return privateJson(
        { code: "SHIPPING_CHANGED", error: rateVerification.error },
        { status: rateVerification.status },
      );
    }

    if (PACKAGE_QUOTES_PAUSED === true && multipleUnits && !isPickupRateObjectId(body.selectedRate.objectId)) {
      return privateJson(
        { code: "SHIPPING_CHANGED", error: "Shipping multiple items is temporarily unavailable. Refresh your options." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }
    if (isPickupRateObjectId(body.selectedRate.objectId) && !listing.seller.allowLocalPickup) {
      return privateJson(
        { code: "SHIPPING_CHANGED", error: "Local pickup is no longer available for this seller. Please re-select a shipping option." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    // Resolve shipping amount from the signed selected rate.
    const shippingAmountCents = body.selectedRate.amountCents;

    // Gift wrap price is sourced server-side from the seller's profile
    const giftWrapCents = body.giftWrapping
      ? (listing.seller.giftWrappingPriceCents ?? 0)
      : 0;

    const itemsSubtotalCents = unitPriceCents * body.quantity;
    if (sellerShippingRateChanged(body.selectedRate, listing.seller, itemsSubtotalCents)) {
      return privateJson(
        { code: "SHIPPING_CHANGED", error: "This maker’s shipping price changed. Review the updated options before paying." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }
    const checkoutAmounts = calculateCheckoutAmounts({
      itemsSubtotalCents,
      shippingAmountCents,
      giftWrapCents,
    });

    // Seller receives items + shipping + gift wrap - platform fee.
    // Platform absorbs Stripe processing fees from the platform fee.
    // Tax is excluded — platform retains tax (marketplace facilitator).
    const sellerTransferAmount = checkoutAmounts.sellerTransferAmountCents;

    // Block orders where the effective payout is under $1.
    if (checkoutAmounts.belowMinimumSellerTransfer) {
      return privateJson(
        { error: "This order is too small to process. Add another piece to continue." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    checkoutLockKeyValue = singleCheckoutLockKey(me.id, listing.id);
    const payloadHash = checkoutPayloadHash({
      buyerId: me.id,
      listingId: listing.id,
      quantity: body.quantity,
      variantKey: variantResolution.variantKey,
      unitPriceCents,
      shippingAddress,
      selectedRate: {
        objectId: body.selectedRate.objectId,
        amountCents: shippingAmountCents,
        currency,
        estDays: body.selectedRate.estDays,
      },
      giftWrapping: body.giftWrapping === true,
      ...(body.giftWrapping ? { giftWrapCents } : {}),
      giftNote: body.giftNote ? truncateText(sanitizeText(body.giftNote), 200) : "",
    });

    const existingCheckoutLock = await getCheckoutLock(checkoutLockKeyValue);
    if (existingCheckoutLock) {
      if (
        existingCheckoutLock.payloadHash === payloadHash &&
        existingCheckoutLock.state === "ready" &&
        existingCheckoutLock.clientSecret &&
        existingCheckoutLock.sessionId
      ) {
        return privateJson({
          clientSecret: existingCheckoutLock.clientSecret,
          sessionId: existingCheckoutLock.sessionId,
          reused: true,
        });
      }
      // A preparing lock has no session behind it: Stripe's answer was lost, so
      // there is nothing to finish. It clears when the lock expires.
      return privateJson(
        {
          error: existingCheckoutLock.state === "preparing"
            ? CHECKOUT_NOT_STARTED_MESSAGE
            : "This piece is held by a checkout you already started. Finish it, or try again in about 30 minutes.",
        },
        { status: HTTP_STATUS.CONFLICT },
      );
    }

    // A successful first request may reserve the final unit before its HTTP
    // response reaches the buyer. Keep the exact ready-lock recovery above
    // availability checks so an identical retry can recover that Session.
    // New or payload-different attempts still reach the authoritative stock
    // checks below and cannot oversell the listing.
    if (listing.listingType === "IN_STOCK") {
      const available = listing.stockQuantity ?? 0;
      if (available <= 0) {
        return privateJson({ error: "This item is currently out of stock." }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      if (body.quantity > available) {
        return privateJson({ error: `Only ${available} available.` }, { status: HTTP_STATUS.BAD_REQUEST });
      }
    }

    // Preserve the existing checkout above, including last-unit retries.
    if (checkoutPriceChanged(body.reviewedAmounts, itemsSubtotalCents, giftWrapCents)) {
      return privateJson(
        { code: "PRICE_CHANGED", error: "The item or gift wrapping price changed. Review the updated listing before paying." },
        { status: HTTP_STATUS.CONFLICT },
      );
    }

    // A reapproved title can change without a price change. Keep existing
    // attempts recoverable and derive the payment item from the seller read.
    if (body.reviewedTitle !== undefined && body.reviewedTitle !== listing.title) {
      return privateJson(
        { code: "LISTING_CHANGED", error: "This listing changed while checkout was starting. Review it and try again." },
        { status: HTTP_STATUS.CONFLICT },
      );
    }

    checkoutPayloadHashValue = payloadHash;
    if (await checkoutCarrierChoiceChanged(sellerContext, body.selectedRate)) {
      return privateJson(
        { code: "SHIPPING_CHANGED", error: "Shipping options changed. Choose a new option before paying." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }
    // Before the lock and the stock hold, so a refused address leaves nothing behind.
    const taxCustomerId = await createCheckoutTaxCustomer(
      { buyerId: me.id, email: me.email, address: shippingAddress }, stripe,
    );
    if (!taxCustomerId) {
      return privateJson(
        { code: "ADDRESS_REJECTED", error: TAX_ADDRESS_REJECTED_MESSAGE },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }
    const checkoutLockOwnerTokenValue = await acquireCheckoutLock(checkoutLockKeyValue, payloadHash);
    checkoutLockOwnerToken = checkoutLockOwnerTokenValue;
    checkoutLockAcquired = checkoutLockOwnerTokenValue !== null;
    if (!checkoutLockAcquired) {
      const racedCheckoutLock = await getCheckoutLock(checkoutLockKeyValue);
      if (
        racedCheckoutLock?.payloadHash === payloadHash &&
        racedCheckoutLock.state === "ready" &&
        racedCheckoutLock.clientSecret &&
        racedCheckoutLock.sessionId
      ) {
        return privateJson({
          clientSecret: racedCheckoutLock.clientSecret,
          sessionId: racedCheckoutLock.sessionId,
          reused: true,
        });
      }
      return privateJson(
        { error: "A checkout session is already being prepared. Please try again in a moment." },
        { status: HTTP_STATUS.CONFLICT },
      );
    }
    if (!checkoutLockOwnerTokenValue) {
      throw new Error("Checkout lock acquisition returned no ownership token");
    }

    const reservableItems = listing.listingType === "IN_STOCK"
      ? [{
          listingId: listing.id,
          sellerId: listing.sellerId,
          quantity: body.quantity,
          title: listing.title,
        }]
      : [];
    checkoutReservationItemCount = reservableItems.length;
    const checkoutSourceListing = {
      ...listing,
      seller: {
        ...listing.seller,
        ...checkoutPrivateState,
      },
    };
    const pricedSourceWitness = singleCheckoutReservationSnapshotWitness(
      me.id,
      checkoutSourceListing,
      body.quantity,
      body.selectedVariantOptionIds,
    );
    if (!pricedSourceWitness) {
      await releasePreparingCheckoutLock(checkoutLockKeyValue, checkoutLockOwnerTokenValue);
      return privateJson(
        { code: "LISTING_CHANGED", error: "This listing changed while checkout was starting. Review it and try again." },
        { status: HTTP_STATUS.CONFLICT },
      );
    }
    let reservation: Awaited<ReturnType<typeof createSnapshotSingleCheckoutStockReservation>>;
    try {
      reservation = await createSnapshotSingleCheckoutStockReservation({
        listingId: listing.id,
        quantity: body.quantity,
        selectedVariantOptionIds: body.selectedVariantOptionIds,
        payloadHash,
        buyerId: me.id,
        sourceWitness: pricedSourceWitness,
      });
      if (!reservation) {
        throw new Error("Snapshot single reservation returned no reservation");
      }
      checkoutReservationId = reservation.id;
    } catch (reservationError) {
      await releasePreparingCheckoutLock(checkoutLockKeyValue, checkoutLockOwnerTokenValue);
      if (isCheckoutReservationSourceChangedDatabaseError(reservationError, "single")) {
        Sentry.captureMessage("Checkout source changed before single reservation commit", {
          level: "warning",
          tags: { source: "checkout_stock_reservation_source", route: "single_checkout" },
          extra: { pricedItemCount: 1 },
        });
        return privateJson(
          { code: "LISTING_CHANGED", error: "This listing changed while checkout was starting. Review it and try again." },
          { status: HTTP_STATUS.CONFLICT },
        );
      }
      // The last attempt's reservation is still active after its lock expired.
      if (getPrismaRawSqlState(reservationError) === "23505") {
        return privateJson(
          { error: CHECKOUT_NOT_STARTED_MESSAGE },
          { status: HTTP_STATUS.CONFLICT },
        );
      }
      if (isCheckoutStockUnavailableDatabaseError(reservationError)) {
        return privateJson(
          { error: "Not enough stock available for this item." },
          { status: HTTP_STATUS.BAD_REQUEST },
        );
      }
      throw reservationError;
    }

    // Variant description suffix for Stripe line item name
    const variantDesc = selectedVariantLabels.length > 0
      ? ` (${selectedVariantLabels.join(", ")})`
      : "";

    // Line items
    const line_items: CheckoutLineItem[] = [
      {
        quantity: body.quantity,
        price_data: {
          currency,
          tax_behavior: "exclusive",
          unit_amount: unitPriceCents,
          product_data: {
            name: `${listing.title}${variantDesc}`,
            images: listing.photos.length ? [listing.photos[0].url] : undefined,
            metadata: buyNowListingProductMetadata({
              listingId: listing.id,
              variantKey: variantResolution.variantKey,
              shippingWeightGrams:
                listing.packagedWeightGrams ?? checkoutPrivateState.defaultPkgWeightGrams,
              shippingLengthCm:
                listing.packagedLengthCm ?? checkoutPrivateState.defaultPkgLengthCm,
              shippingWidthCm:
                listing.packagedWidthCm ?? checkoutPrivateState.defaultPkgWidthCm,
              shippingHeightCm:
                listing.packagedHeightCm ?? checkoutPrivateState.defaultPkgHeightCm,
            }),
            tax_code: "txcd_99999999", // General - Tangible Personal Property
          },
        },
      },
    ];

    if (body.giftWrapping && giftWrapCents > 0) {
      line_items.push({
        quantity: 1,
        price_data: {
          currency,
          tax_behavior: "exclusive",
          unit_amount: giftWrapCents,
          product_data: { name: "Gift Wrapping", tax_code: "txcd_99999999" },
        },
      });
    }

    // Buyer email (for Stripe receipt)

    // Statement descriptor: shows seller name on buyer's card statement
    const descriptorSuffix = stripeStatementDescriptorSuffix(sp.displayName);
    const selectedVariantsMetadata = (() => {
      if (selectedVariantsSnapshot.length === 0) return "";
      const json = JSON.stringify(selectedVariantsSnapshot);
      if (json.length <= 500) return json;
      const compactJson = JSON.stringify(
        selectedVariantsSnapshot.map((v) => ({
          groupName: truncateText(v.groupName, 20),
          optionLabel: truncateText(v.optionLabel, 20),
          priceAdjustCents: v.priceAdjustCents,
        }))
      );
      return truncateText(compactJson, 500);
    })();
    const checkoutMetadata: Record<string, string> = {
      listingId: body.listingId,
      sellerId: listing.sellerId,
      sellerStripeAccountId,
      quantity: String(body.quantity),
      priceCents: String(unitPriceCents),
      priceVersion: String(listing.priceVersion),
      buyerId: me.id,
      taxRetainedAtCreation: "true",
      selectedRateObjectId: body.selectedRate.objectId,
      quotedToName: shippingAddress.name,
      quotedToLine1: shippingAddress.line1,
      quotedToLine2: shippingAddress.line2 ?? "",
      quotedToCity: shippingAddress.city,
      quotedToState: shippingAddress.state,
      quotedToPostalCode: shippingAddress.postalCode,
      quotedToCountry: "US",
      quotedToPhone: shippingAddress.phone ?? "",
      quotedShippingAmountCents: String(shippingAmountCents),
      itemsSubtotalCents: String(itemsSubtotalCents),
      giftNote: body.giftNote ? truncateText(sanitizeText(body.giftNote), 200) : "",
      giftWrapping: body.giftWrapping ? "true" : "false",
      giftWrappingPriceCents: body.giftWrapping ? String(giftWrapCents) : "",
      selectedVariants: selectedVariantsMetadata,
      checkoutLockKey: checkoutLockKeyValue,
      checkoutPayloadHash: payloadHash,
      ...checkoutStockReservationMetadata(checkoutReservationId),
      reservedStock: `${body.listingId}:${body.quantity}`,
    };

    checkoutSessionCreateAttempted = true;
    const session = await stripe.checkout.sessions.create({
      ui_mode: "embedded",
      // CRITICAL: "if_required" lets onComplete fire for card payments.
      // "always" (the default) redirects instead of firing onComplete.
      redirect_on_completion: "if_required",
      // ~30-minute expiry — stock is reserved at checkout, restored on expiry.
      // 31 min (not 30) provides a buffer against clock skew — Stripe's minimum is 30.
      expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
      return_url: `${APP_BASE_URL}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      mode: "payment",
      payment_method_types: ["card"],
      line_items,
      shipping_options: [checkoutShippingOption(body.selectedRate, currency)],
      // Its shipping address decides the sales tax. See checkoutTaxCustomer.ts.
      customer: taxCustomerId,
      automatic_tax: {
        enabled: true,
        liability: { type: "self" as const },
      },
      payment_intent_data: {
        transfer_data: {
          destination: sellerStripeAccountId,
          // Platform fee is retained by transferring only the seller portion.
          // Do not also set application_fee_amount with this manual transfer model.
          amount: sellerTransferAmount,
        },
        statement_descriptor_suffix: descriptorSuffix,
        // NOTE: on_behalf_of intentionally omitted —
        // deferred until Terms update
      },
      metadata: checkoutMetadata,
    }, {
      idempotencyKey: checkoutSessionCreateIdempotencyKey(checkoutLockOwnerTokenValue),
      // Two attempts must fail inside maxDuration, or the catch below never runs.
      timeout: CHECKOUT_SESSION_CREATE_TIMEOUT_MS,
      maxNetworkRetries: 1,
    }).catch((createError: unknown) => {
      // A refusal created nothing, so the catch below can release the stock.
      if (stripeRefusedCheckoutSessionCreate(createError)) checkoutSessionCreateAttempted = false;
      throw createError;
    });
    createdCheckoutSessionId = session.id;

    if (checkoutReservationId) {
      const reservationSessionRecorded = await bindCheckoutStockReservationSession({
        reservationId: checkoutReservationId,
        buyerId: me.id,
        payloadHash,
        sessionId: session.id,
      });
      if (!reservationSessionRecorded) {
        Sentry.captureMessage("Checkout stock reservation session transition rejected", {
          level: "warning",
          tags: { source: "checkout_stock_reservation_session", route: "single_checkout" },
          extra: { checkoutReservationId, stripeSessionId: session.id },
        });
        let staleSessionExpired = false;
        await expireCreatedCheckoutSession(session.id, providerDeadline).then((expired) => {
          requireUnpaidExpiry(session.id, expired);
          staleSessionExpired = true;
          createdCheckoutSessionExpired = true;
        }).catch((error) => {
          Sentry.captureException(error, { tags: { source: "checkout_stock_reservation_expire_stale" } });
        });
        if (staleSessionExpired) {
          const abortResult = await abortCheckoutStockReservation({
            reservationId: checkoutReservationId,
            buyerId: me.id,
            payloadHash,
          }).catch((error) => {
            Sentry.captureException(error, { tags: { source: "checkout_stock_reservation_restore_stale" } });
            return null;
          });
          if (abortResult && abortResult.result !== "retained") {
            await releasePreparingCheckoutLock(checkoutLockKeyValue, checkoutLockOwnerTokenValue);
          }
        }
        return privateJson(
          { error: "Checkout state changed. Please try again." },
          { status: HTTP_STATUS.CONFLICT },
        );
      }
      checkoutReservationSessionBound = true;
    }

    try {
      const lockMarkedReady = await markCheckoutLockReady(
        checkoutLockKeyValue,
        payloadHash,
        checkoutLockOwnerTokenValue,
        session.id,
        session.client_secret,
      );
      if (!lockMarkedReady) {
        Sentry.captureMessage("Checkout lock ready transition rejected", {
          level: "warning",
          tags: { source: "checkout_lock_ready", route: "single_checkout" },
          extra: {
            checkoutLockKeyHash: hashIdentifierForTelemetry(checkoutLockKeyValue),
            stripeSessionId: session.id,
          },
        });
        let staleSessionExpired = false;
        await expireCreatedCheckoutSession(session.id, providerDeadline).then((expired) => {
          requireUnpaidExpiry(session.id, expired);
          staleSessionExpired = true;
          createdCheckoutSessionExpired = true;
        }).catch((error) => {
          Sentry.captureException(error, { tags: { source: "checkout_lock_expire_stale" } });
        });
        if (staleSessionExpired) {
          if (checkoutReservationId) {
            await restoreBuyerExpiredCheckoutStockOnce({
              buyerId: me.id,
              sessionId: session.id,
              metadata: checkoutMetadata,
            });
          }
          await releaseCheckoutLock(checkoutLockKeyValue, session.id);
          await releasePreparingCheckoutLock(checkoutLockKeyValue, checkoutLockOwnerTokenValue);
        }
        return privateJson(
          { error: "Checkout state changed. Please try again." },
          { status: HTTP_STATUS.CONFLICT },
        );
      }
    } catch (lockErr) {
      Sentry.captureException(lockErr, {
        tags: { source: "checkout_lock_ready", route: "single_checkout" },
        extra: {
          checkoutLockKeyHash: hashIdentifierForTelemetry(checkoutLockKeyValue),
          stripeSessionId: session.id,
        },
      });
      let staleSessionExpired = false;
      await expireCreatedCheckoutSession(session.id, providerDeadline).then((expired) => {
        requireUnpaidExpiry(session.id, expired);
        staleSessionExpired = true;
        createdCheckoutSessionExpired = true;
      }).catch((error) => {
        Sentry.captureException(error, { tags: { source: "checkout_lock_expire_stale" } });
      });
      if (staleSessionExpired) {
        if (checkoutReservationId) {
          await restoreBuyerExpiredCheckoutStockOnce({
            buyerId: me.id,
            sessionId: session.id,
            metadata: checkoutMetadata,
          });
        }
        await releaseCheckoutLock(checkoutLockKeyValue, session.id);
        await releasePreparingCheckoutLock(checkoutLockKeyValue, checkoutLockOwnerTokenValue);
      }
      return privateJson(
        { error: "Checkout state changed. Please try again." },
        { status: HTTP_STATUS.CONFLICT },
      );
    }

    return privateJson({ clientSecret: session.client_secret, sessionId: session.id });
  } catch (err: unknown) {
    const accountResponse = accountAccessErrorResponse(err);
    if (accountResponse) return accountResponse;

    logServerError(err, {
      source: "checkout_single_route",
      tags: { route: "/api/cart/checkout/single" },
      extra: {
        checkoutReservationId,
        reservedItemCount: checkoutReservationItemCount,
        checkoutLockAcquired,
        checkoutSessionCreateAttempted,
      },
    });

    if (createdCheckoutSessionId && !createdCheckoutSessionExpired) {
      const expectedId = createdCheckoutSessionId;
      await expireCreatedCheckoutSession(createdCheckoutSessionId, providerDeadline).then((expired) => {
        requireUnpaidExpiry(expectedId, expired);
        createdCheckoutSessionExpired = true;
      }).catch((expireError) => {
        Sentry.captureException(expireError, {
          level: "warning",
          tags: { source: "checkout_outer_error_session_expire", route: "cart_checkout_single" },
          extra: { checkoutReservationId, stripeSessionId: createdCheckoutSessionId },
        });
      });
    }

    const reservationCanBeRestored = !checkoutSessionCreateAttempted || createdCheckoutSessionExpired;
    let databaseReservationReleased = !checkoutReservationId;
    if (
      checkoutReservationId &&
      reservationCanBeRestored &&
      checkoutReservationSessionBound &&
      createdCheckoutSessionId &&
      checkoutBuyerId
    ) {
      databaseReservationReleased = await restoreBuyerExpiredCheckoutStockOnce({
        buyerId: checkoutBuyerId,
        sessionId: createdCheckoutSessionId,
        metadata: { checkoutReservationId },
      }).then(() => true).catch((restoreError) => {
        Sentry.captureException(restoreError, {
          level: "warning",
          tags: { source: "checkout_stock_restore_failed", route: "cart_checkout_single" },
          extra: { checkoutReservationId, reason: "confirmed_session_expired" },
        });
        return false;
      });
    } else if (
      checkoutReservationId &&
      reservationCanBeRestored &&
      checkoutBuyerId &&
      checkoutPayloadHashValue
    ) {
      const abortResult = await abortCheckoutStockReservation({
        reservationId: checkoutReservationId,
        buyerId: checkoutBuyerId,
        payloadHash: checkoutPayloadHashValue,
      }).catch((restoreError) => {
        Sentry.captureException(restoreError, {
          level: "warning",
          tags: { source: "checkout_stock_restore_failed", route: "cart_checkout_single" },
          extra: { checkoutReservationId, reason: "checkout_create_error" },
        });
        return null;
      });
      databaseReservationReleased = Boolean(abortResult && abortResult.result !== "retained");
    } else if (checkoutReservationId) {
      Sentry.captureMessage("Checkout reservation retained because Stripe session expiry was not confirmed", {
        level: "warning",
        tags: { source: "checkout_outer_error_reservation_retained", route: "cart_checkout_single" },
        extra: {
          checkoutReservationId,
          stripeSessionId: createdCheckoutSessionId,
          checkoutSessionCreateAttempted,
        },
      });
    }

    if (checkoutLockAcquired && reservationCanBeRestored && databaseReservationReleased) {
      if (createdCheckoutSessionId) {
        await releaseCheckoutLock(checkoutLockKeyValue, createdCheckoutSessionId);
      }
      if (checkoutLockOwnerToken) {
        await releasePreparingCheckoutLock(checkoutLockKeyValue, checkoutLockOwnerToken);
      }
    }

    return privateJson({ error: "Server error creating checkout session" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
  }
}
