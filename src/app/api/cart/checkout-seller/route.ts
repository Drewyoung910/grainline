// src/app/api/cart/checkout-seller/route.ts
import { auth } from "@clerk/nextjs/server";
import { clientSecretMatchesSession, isReadyCheckoutLock, matchesCheckoutAttempt } from "@/lib/checkoutStockReservationRepairState";
import { stripe } from "@/lib/stripe";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { PACKAGE_QUOTES_PAUSED, PER_UNIT_SHIPPING, shippingRateExpiresAtIsTooFarFuture, shippingRateSubjectHash, verifyRate } from "@/lib/shipping-token";
import { checkoutRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { calculateCheckoutAmounts, checkoutPriceChanged } from "@/lib/checkoutAmounts";
import { resolveListingVariantSelection, validateVariantUnitPriceCents, type SelectedVariantSnapshot } from "@/lib/listingVariants";
import { stripeStatementDescriptorSuffix } from "@/lib/stripeStatementDescriptor";
import {
  acquireCheckoutLock,
  cartCheckoutLockKey,
  checkoutPayloadHash,
  checkoutSessionCreateIdempotencyKey,
  getCheckoutLock,
  markCheckoutLockReady,
  releasePreparingCheckoutLock,
  stripeRefusedCheckoutSessionCreate,
} from "@/lib/checkoutSessionLock";
import {
  checkoutStockReservationMetadata,
  recoverFailedCheckoutCreation,
} from "@/lib/checkoutStockRestore";
import {
  bindCheckoutStockReservationSession,
  createSnapshotCartCheckoutStockReservation,
  isCheckoutReservationSourceChangedDatabaseError,
  isCheckoutStockUnavailableDatabaseError,
} from "@/lib/checkoutStockReservationAuthority";
import {
  cartCheckoutReservationSnapshotWitness,
} from "@/lib/checkoutReservationSourceState";
import { logSecurityEvent } from "@/lib/security";
import { sellerOrderBlockMessage, sellerOrderBlockReason } from "@/lib/sellerOrderState";
import { DEFAULT_CURRENCY } from "@/lib/money";
import { MAX_CHECKOUT_MAKERS } from "@/lib/cartCheckoutHold";
import { ownerCartForCheckoutSeller } from "@/lib/cartOwnerAccess";
import { cartPriceReviewState } from "@/lib/cartPriceReviewState";
import { isPickupRateObjectId, sellerShippingRateChanged } from "@/lib/shippingQuoteState";
import { SHIPPING_ESTIMATED_DAYS_MAX } from "@/lib/stripeWebhookState";
import { normalizeCheckoutShippingAddress } from "@/lib/addressFields";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { getPrismaRawSqlState } from "@/lib/prismaRawSqlError";
import { sanitizeText, truncateText } from "@/lib/sanitize";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { APP_BASE_URL } from "@/lib/appBaseUrl";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { logServerError } from "@/lib/serverErrorLogger";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { hashIdentifierForTelemetry } from "@/lib/privacyTelemetry";
import { checkoutShippingPackageMetadata } from "@/lib/orderItemSnapshot";
import { normalizeUsState } from "@/lib/usStates";
import { CHECKOUT_PAIR_UNAVAILABLE_MESSAGE, checkoutPairIsBlocked } from "@/lib/checkoutBlockState";
import { cartQuantitiesByListing } from "@/lib/stockMutationState";
import { checkoutCarrierChoiceChanged } from "@/lib/sellerShippingPrivateAccess";
import { sellerCheckoutPrivateState } from "@/lib/sellerCheckoutPrivateAccess";
import {
  MARKETPLACE_TRANSACTIONS_DISABLED_MESSAGE,
  MARKETPLACE_TRANSACTIONS_RETRY_AFTER_SECONDS,
  marketplaceTransactionsEnabled,
} from "@/lib/marketplaceTransactionGate";

const CheckoutSellerSchema = z.object({
  sellerId: z.string().min(1),
  checkoutGroupId: z.string().uuid(),
  checkoutSellerIds: z.array(z.string().min(1).max(191)).min(1).max(MAX_CHECKOUT_MAKERS).optional(),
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
  }),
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
  reviewedAmounts: z.object({
    itemsCents: z.number().int().nonnegative(),
    wrapCents: z.number().int().nonnegative(),
  }).optional(),
});

export const runtime = "nodejs";
export const maxDuration = 60;
const CHECKOUT_BODY_MAX_BYTES = 64 * 1024;
const CHECKOUT_SESSION_CREATE_TIMEOUT_MS = 20_000;
const CHECKOUT_NOT_STARTED_MESSAGE = "Your last checkout didn't start. Try again in a few minutes.";

export async function POST(req: Request) {
  let checkoutReservationId: string | null = null;
  let checkoutReservationItemCount = 0;
  let checkoutLockKeyValue: string | null = null;
  let checkoutLockAcquired = false;
  let checkoutLockOwnerToken: string | null = null;
  let created: { sessionId: string; livemode: boolean } | null = null;
  let checkoutConflict = false;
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
      body = CheckoutSellerSchema.parse(await readBoundedJson(req, CHECKOUT_BODY_MAX_BYTES));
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
    const sellerId = body.sellerId;

    const giftNote = body.giftNote ? truncateText(sanitizeText(body.giftNote), 200) : "";
    const giftWrapping: boolean = body.giftWrapping === true;
    // Gift wrap price is resolved below from the seller's server-side
    // giftWrappingPriceCents — do NOT trust client input for this.

    // The signed Clerk bootstrap already returned the same account row.
    const buyerEmail = me.email;
    if (!buyerEmail) {
      return privateJson({ error: "Buyer email required for tax calculation" }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    // Load cart (filter items to this seller)
    const cart = await ownerCartForCheckoutSeller(me.id);
    if (!cart) return privateJson({ code: "CART_CHANGED", error: "Cart is empty" }, { status: HTTP_STATUS.BAD_REQUEST });

    // Older tabs check out the whole cart. A selection can only narrow the
    // receipt group. Prices, stock and order lines still come from this cart.
    const cartSellers = new Set(cart.items.map((it) => it.listing.sellerId));
    const selected = body.checkoutSellerIds;
    if (selected && (!selected.includes(sellerId) || new Set(selected).size !== selected.length ||
        selected.some(id => !cartSellers.has(id)))) {
      return privateJson({ code: "CART_CHANGED", error: "Review the makers in your cart before checking out." },
        { status: HTTP_STATUS.CONFLICT });
    }
    const cartSellerCount = selected?.length ?? cartSellers.size;
    const sellerItems = cart.items.filter((it) => it.listing.sellerId === sellerId);
    if (sellerItems.length === 0) {
      return privateJson({ code: "CART_CHANGED", error: "No items for this seller" }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    const currency = (sellerItems[0].listing.currency || DEFAULT_CURRENCY).toLowerCase();
    const mixedCurrencyItem = sellerItems.find(
      (item) => (item.listing.currency || DEFAULT_CURRENCY).toLowerCase() !== currency,
    );
    if (mixedCurrencyItem) {
      return privateJson(
        { error: "Items with different currencies cannot be checked out together." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }
    if (body.selectedRate.currency.toLowerCase() !== currency) {
      return privateJson({ code: "CART_CHANGED", error: "Invalid shipping rate currency." }, { status: HTTP_STATUS.BAD_REQUEST });
    }
    const sellerChargesEnabled = sellerItems[0].listing.seller.chargesEnabled ?? false;

    const sellerBlockReason = sellerOrderBlockReason(sellerItems[0].listing.seller);
    if (sellerBlockReason) {
      return privateJson(
        {
          error: sellerOrderBlockMessage(sellerBlockReason),
          blockedSellers: [{ sellerId, reason: sellerBlockReason }],
        },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    // Pre-flight: verify seller can accept payments
    if (!sellerChargesEnabled || !sellerItems[0].listing.seller.stripeAccountSupported) {
      return privateJson({ error: "This seller is not currently accepting orders. Please try again later." }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    // Block self-purchase (Stripe ToS violation)
    if (sellerItems[0].listing.seller.userId === me.id) {
      return privateJson(
        { error: "You cannot purchase your own listings." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }
    if (await checkoutPairIsBlocked(me.id, sellerItems[0].listing.seller.userId)) {
      return privateJson(
        { error: CHECKOUT_PAIR_UNAVAILABLE_MESSAGE },
        { status: HTTP_STATUS.FORBIDDEN },
      );
    }

    // Only ACTIVE listings are purchasable.
    // Blocks DRAFT, SOLD, SOLD_OUT, HIDDEN, PENDING_REVIEW, REJECTED.
    const inactiveItem = sellerItems.find(
      (it) => it.listing.status !== "ACTIVE",
    );
    if (inactiveItem) {
      return privateJson(
        { code: "CART_CHANGED", error: `"${inactiveItem.listing.title}" is no longer available.` },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    // Private/reserved listings: only the reserved buyer can purchase.
    const privateItem = sellerItems.find(
      (it) =>
        it.listing.isPrivate &&
        it.listing.reservedForUserId !== me.id,
    );
    if (privateItem) {
      return privateJson(
        { error: "One or more items in your cart are not available for purchase." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    const quantities = cartQuantitiesByListing(sellerItems);
    for (const item of sellerItems) {
      if (item.listing.listingType === "MADE_TO_ORDER" && item.quantity !== 1) {
        return privateJson(
          { error: `"${item.listing.title}" can only be ordered one at a time.` },
          { status: HTTP_STATUS.BAD_REQUEST },
        );
      }
      if (item.listing.listingType === "IN_STOCK") {
        const available = item.listing.stockQuantity ?? 0;
        if (available <= 0) {
          return privateJson(
            { code: "CART_CHANGED", error: `"${item.listing.title}" is currently out of stock.` },
            { status: HTTP_STATUS.BAD_REQUEST },
          );
        }
        const total = quantities.get(item.listing.id) ?? item.quantity;
        if (total > available) {
          return privateJson(
            { code: "CART_CHANGED", error: total > item.quantity
              ? `Only ${available} available across all options of "${item.listing.title}".`
              : `Only ${available} available for "${item.listing.title}".` },
            { status: HTTP_STATUS.BAD_REQUEST },
          );
        }
      }
    }

    const sellerContext = {
      buyerUserId: me.id,
      sellerProfileId: sellerId,
      cartId: cart.id,
      listingId: null,
    };
    const checkoutPrivateState = await sellerCheckoutPrivateState(sellerContext);
    if (!checkoutPrivateState) {
      return privateJson(
        { error: "This seller is not currently accepting orders. Please try again later." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }
    const destination = checkoutPrivateState.stripeAccountId;

    // Gift wrapping: reject if buyer requested it but seller does not offer it.
    if (giftWrapping && !sellerItems[0].listing.seller.offersGiftWrapping) {
      return privateJson(
        { code: "CART_CHANGED", error: "This seller does not offer gift wrapping." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    // Gift wrap price: sourced server-side from the seller's profile.
    // Client input for this amount is ignored to prevent price manipulation.
    const giftWrappingPriceCents: number = giftWrapping
      ? (sellerItems[0].listing.seller.giftWrappingPriceCents ?? 0)
      : 0;

    const resolvedSellerItems: Array<(typeof sellerItems)[number] & {
      unitPriceCents: number;
      variantKey: string;
      selectedVariantLabels: string[];
      selectedVariantsSnapshot: SelectedVariantSnapshot[];
    }> = [];

    for (const item of sellerItems) {
      const variantResolution = resolveListingVariantSelection(
        item.listing.variantGroups,
        item.selectedVariantOptionIds ?? [],
      );
      if (!variantResolution.ok) {
        return privateJson(
          { code: "CART_CHANGED", error: `"${item.listing.title}": ${variantResolution.error}` },
          { status: HTTP_STATUS.BAD_REQUEST },
        );
      }

      const unitPriceCents = item.listing.priceCents + variantResolution.variantAdjustCents;
      if (validateVariantUnitPriceCents(unitPriceCents)) {
        return privateJson(
          { error: `"${item.listing.title}" has an invalid variant price.` },
          { status: HTTP_STATUS.BAD_REQUEST },
        );
      }
      const priceReview = cartPriceReviewState({
        oldPriceCents: item.priceCents,
        newPriceCents: unitPriceCents,
        oldPriceVersion: item.priceVersion,
        newPriceVersion: item.listing.priceVersion,
      });
      if (priceReview) {
        return privateJson(
          {
            error: "Price changed since this item was added to your cart. Review your cart before checking out.",
            code: "PRICE_CHANGED",
            cartItemId: item.id,
            listingId: item.listingId,
            ...priceReview,
          },
          { status: HTTP_STATUS.CONFLICT },
        );
      }
      resolvedSellerItems.push({
        ...item,
        unitPriceCents,
        variantKey: variantResolution.variantKey,
        selectedVariantLabels: variantResolution.selectedVariantLabels,
        selectedVariantsSnapshot: variantResolution.selectedVariantsSnapshot,
      });
    }

    // Verify every shipping rate, including fallback. Fallback rates must be
    // signed by /api/shipping/quote; clients cannot force the fallback objectId.
    const contextId = body.sellerId;
    const sellerDefaults = checkoutPrivateState;
    const multipleUnits = resolvedSellerItems.reduce((n, item) => n + item.quantity, 0) > 1;
    const expectUnitPackages = PER_UNIT_SHIPPING === true && multipleUnits;
    const subjectHash = shippingRateSubjectHash({
      ...(expectUnitPackages ? { packagePlan: "unit-v1" } : {}),
      mode: "cart",
      sellerId,
      items: resolvedSellerItems
        .map((it) => ({
          cartItemId: it.id,
          listingId: it.listingId,
          quantity: it.quantity,
          variantKey: it.variantKey ?? "",
          unitPriceCents: it.unitPriceCents,
          priceVersion: it.listing.priceVersion,
          weight: it.listing.packagedWeightGrams ?? sellerDefaults.defaultPkgWeightGrams ?? 0,
          length: it.listing.packagedLengthCm ?? sellerDefaults.defaultPkgLengthCm ?? 0,
          width: it.listing.packagedWidthCm ?? sellerDefaults.defaultPkgWidthCm ?? 0,
          height: it.listing.packagedHeightCm ?? sellerDefaults.defaultPkgHeightCm ?? 0,
        }))
        .sort((a, b) => a.cartItemId.localeCompare(b.cartItemId)),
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
          route: "/api/cart/checkout-seller",
          reason: "invalid shipping rate token",
          sellerId: body.sellerId,
          objectIdPresent: !!body.selectedRate.objectId,
          tokenLength: body.selectedRate.token.length,
        });
      }
      return privateJson(
        // Verification used the server's hash. The echoed hash only helps
        // the client recover after refusal, never authorize a payment.
        body.selectedRate.subjectHash !== subjectHash
          ? { code: "CART_CHANGED", error: "Your cart or package changed. Review your items and choose shipping again." }
          : { code: "SHIPPING_CHANGED", error: rateVerification.error },
        { status: rateVerification.status },
      );
    }

    if (PACKAGE_QUOTES_PAUSED === true && multipleUnits
        && !isPickupRateObjectId(body.selectedRate.objectId)) {
      return privateJson(
        { code: "SHIPPING_CHANGED", error: "Shipping multiple items is temporarily unavailable. Refresh your options." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }
    if (isPickupRateObjectId(body.selectedRate.objectId) && !sellerItems[0].listing.seller.allowLocalPickup) {
      return privateJson(
        { code: "SHIPPING_CHANGED", error: "Local pickup is no longer available for this seller. Please re-select a shipping option." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    // Stripe line items
    const line_items: {
      quantity: number;
      price_data: { currency: string; unit_amount: number; product_data: { name: string; images?: string[]; metadata?: Record<string, string>; tax_code?: string } };
    }[] = resolvedSellerItems.map((i) => {
      const variantSuffix = i.selectedVariantLabels.length > 0 ? ` (${i.selectedVariantLabels.join(", ")})` : "";
      return {
        quantity: i.quantity,
        price_data: {
          currency,
          unit_amount: i.unitPriceCents,
          product_data: {
            name: `${i.listing.title}${variantSuffix}`,
            images: i.listing.photos?.length ? [i.listing.photos[0]!.url] : undefined,
            metadata: {
              listingId: i.listing.id,
              cartItemId: i.id,
              variantKey: i.variantKey,
              ...checkoutShippingPackageMetadata({
                shippingWeightGrams:
                  i.listing.packagedWeightGrams ?? checkoutPrivateState.defaultPkgWeightGrams,
                shippingLengthCm:
                  i.listing.packagedLengthCm ?? checkoutPrivateState.defaultPkgLengthCm,
                shippingWidthCm:
                  i.listing.packagedWidthCm ?? checkoutPrivateState.defaultPkgWidthCm,
                shippingHeightCm:
                  i.listing.packagedHeightCm ?? checkoutPrivateState.defaultPkgHeightCm,
              }),
            },
            tax_code: "txcd_99999999", // General - Tangible Personal Property
          },
        },
      };
    });

    if (giftWrapping && giftWrappingPriceCents > 0) {
      line_items.push({
        quantity: 1,
        price_data: {
          currency,
          unit_amount: giftWrappingPriceCents,
          product_data: { name: "Gift Wrapping", tax_code: "txcd_99999999" },
        },
      });
    }

    const itemsSubtotalCents = resolvedSellerItems.reduce(
      (sum, it) => sum + it.unitPriceCents * it.quantity,
      0
    );

    // Amount is trusted because the selected rate was signed above.
    const shippingAmountCents = body.selectedRate.amountCents;

    const giftWrapCents = giftWrapping ? giftWrappingPriceCents : 0;
    if (checkoutPriceChanged(body.reviewedAmounts, itemsSubtotalCents, giftWrapCents)) {
      return privateJson(
        { code: "PRICE_CHANGED", error: "The item or gift wrapping price changed. Review your cart before paying." },
        { status: HTTP_STATUS.CONFLICT },
      );
    }
    if (sellerShippingRateChanged(body.selectedRate, sellerItems[0].listing.seller, itemsSubtotalCents)) {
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
    const sellerTransferAmount = checkoutAmounts.sellerTransferAmountCents;

    if (checkoutAmounts.belowMinimumSellerTransfer) {
      return privateJson(
        { error: "This order is too small to process. Add another piece to continue." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    checkoutLockKeyValue = cartCheckoutLockKey(cart.id, sellerId);
    const payloadHash = checkoutPayloadHash({
      buyerId: me.id,
      cartId: cart.id,
      sellerId,
      checkoutGroupId: body.checkoutGroupId,
      ...(selected ? { checkoutSellerIds: [...selected].sort() } : {}),
      items: resolvedSellerItems.map((it) => ({
        cartItemId: it.id,
        listingId: it.listingId,
        quantity: it.quantity,
        variantKey: it.variantKey,
        unitPriceCents: it.unitPriceCents,
      })),
      shippingAddress,
      // Reuse only the same package snapshot and delivery terms. A fresh
      // signature or expiry alone must still recover the existing session.
      subjectHash,
      selectedRate: {
        carrier: body.selectedRate.carrier,
        displayName: body.selectedRate.displayName,
        objectId: body.selectedRate.objectId,
        amountCents: shippingAmountCents,
        currency,
        estDays: body.selectedRate.estDays,
      },
      giftWrapping,
      giftNote,
      ...(giftWrapping ? { giftWrapCents } : {}),
    });

    const existingCheckoutLock = await getCheckoutLock(checkoutLockKeyValue);
    if (existingCheckoutLock) {
      if (
        existingCheckoutLock.payloadHash === payloadHash &&
        isReadyCheckoutLock(existingCheckoutLock)
      ) {
        return privateJson({
          clientSecret: existingCheckoutLock.clientSecret,
          sessionId: existingCheckoutLock.sessionId,
          reused: true,
        });
      }
      // The provider may have created a session, but it is not ready to
      // share. Leave the lock with the original attempt until it clears.
      // CHECKOUT_HELD tells the cart a payable checkout exists, so it can
      // look it up and offer Continue or Cancel instead of only this message.
      return privateJson(
        existingCheckoutLock.state === "preparing"
          ? { error: CHECKOUT_NOT_STARTED_MESSAGE }
          : {
              error: "These pieces are held by a checkout you already started. Finish it, or try again in about 30 minutes.",
              code: "CHECKOUT_HELD",
            },
        { status: HTTP_STATUS.CONFLICT },
      );
    }

    if (await checkoutCarrierChoiceChanged(sellerContext, body.selectedRate)) {
      return privateJson(
        { code: "SHIPPING_CHANGED", error: "Shipping options changed. Choose a new option before paying." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }

    checkoutPayloadHashValue = payloadHash;
    const checkoutLockOwnerTokenValue = await acquireCheckoutLock(checkoutLockKeyValue, payloadHash);
    checkoutLockOwnerToken = checkoutLockOwnerTokenValue;
    checkoutLockAcquired = checkoutLockOwnerTokenValue !== null;
    if (!checkoutLockAcquired) {
      const racedCheckoutLock = await getCheckoutLock(checkoutLockKeyValue);
      if (
        racedCheckoutLock?.payloadHash === payloadHash &&
        isReadyCheckoutLock(racedCheckoutLock)
      ) {
        return privateJson({
          clientSecret: racedCheckoutLock.clientSecret,
          sessionId: racedCheckoutLock.sessionId,
          reused: true,
        });
      }
      return privateJson(
        isReadyCheckoutLock(racedCheckoutLock)
          ? { code: "CHECKOUT_HELD", error: "These pieces are held by a checkout you already started." }
          : { error: "A checkout session is already being prepared. Please try again in a moment." },
        { status: HTTP_STATUS.CONFLICT },
      );
    }
    if (!checkoutLockOwnerTokenValue) {
      throw new Error("Checkout lock acquisition returned no ownership token");
    }

    const reservableItems = resolvedSellerItems
      .filter((it) => it.listing.listingType === "IN_STOCK")
      .map((it) => ({
        listingId: it.listing.id,
        sellerId: it.listing.sellerId,
        quantity: it.quantity,
        title: it.listing.title,
      }));
    checkoutReservationItemCount = reservableItems.length;
    const checkoutSourceItems = resolvedSellerItems.map((item) => ({
      ...item,
      listing: {
        ...item.listing,
        seller: {
          ...item.listing.seller,
          ...checkoutPrivateState,
        },
      },
    }));
    const pricedSourceWitness = cartCheckoutReservationSnapshotWitness(
      me.id,
      sellerId,
      checkoutSourceItems,
    );
    if (!pricedSourceWitness) {
      await releasePreparingCheckoutLock(checkoutLockKeyValue, checkoutLockOwnerTokenValue);
      return privateJson(
        { code: "CART_CHANGED", error: "Your cart changed while checkout was starting. Review it and try again." },
        { status: HTTP_STATUS.CONFLICT },
      );
    }
    let reservation: Awaited<ReturnType<typeof createSnapshotCartCheckoutStockReservation>>;
    try {
      reservation = await createSnapshotCartCheckoutStockReservation({
        cartId: cart.id,
        sellerProfileId: sellerId,
        checkoutGroupId: body.checkoutGroupId,
        payloadHash,
        buyerId: me.id,
        sourceWitness: pricedSourceWitness,
      });
      if (!reservation) throw new Error("Snapshot cart reservation returned no reservation");
      checkoutReservationId = reservation.id;
    } catch (reservationError) {
      const released = await releasePreparingCheckoutLock(checkoutLockKeyValue, checkoutLockOwnerTokenValue);
      if (released) checkoutLockOwnerToken = null;
      if (isCheckoutReservationSourceChangedDatabaseError(reservationError)) {
        Sentry.captureMessage("Checkout source changed before cart reservation commit", {
          level: "warning",
          tags: { source: "checkout_stock_reservation_source", route: "cart_checkout_seller" },
          extra: { pricedItemCount: resolvedSellerItems.length },
        });
        return privateJson(
          { code: "CART_CHANGED", error: "Your cart changed while checkout was starting. Review it and try again." },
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
          { code: "CART_CHANGED", error: "One or more items do not have enough stock." },
          { status: HTTP_STATUS.BAD_REQUEST },
        );
      }
      throw reservationError;
    }

    const return_url = `${APP_BASE_URL}/checkout/success?session_id={CHECKOUT_SESSION_ID}`;

    const csDescriptor = stripeStatementDescriptorSuffix(sellerItems[0].listing.seller.displayName);
    const reservedStockMetadata = reservableItems
      .map((item) => `${item.listingId}:${item.quantity}`)
      .join(",");
    const checkoutMetadata: Record<string, string> = {
      cartId: cart.id,
      buyerId: me.id,
      sellerId,
      sellerStripeAccountId: destination,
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
      giftNote: giftNote ?? "",
      giftWrapping: giftWrapping ? "true" : "false",
      giftWrappingPriceCents: giftWrapping && giftWrappingPriceCents > 0 ? String(giftWrappingPriceCents) : "",
      cartSellerCount: String(cartSellerCount),
      ...(cartSellers.size > cartSellerCount ? { otherMakersInCart: "true" } : {}),
      multiSellerCheckout: cartSellerCount > 1 ? "true" : "false",
      checkoutLockKey: checkoutLockKeyValue,
      checkoutPayloadHash: payloadHash,
      ...checkoutStockReservationMetadata(checkoutReservationId, body.checkoutGroupId),
      ...(reservedStockMetadata.length <= 500 ? { reservedStock: reservedStockMetadata } : {}),
    };

    checkoutSessionCreateAttempted = true;
    const session = await stripe.checkout.sessions.create({
      ui_mode: "embedded",
      redirect_on_completion: "if_required",
      // ~30-minute expiry — stock is reserved at checkout, restored on expiry.
      // 31 min (not 30) provides a buffer against clock skew — Stripe's minimum is 30.
      expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
      mode: "payment",
      payment_method_types: ["card"],
      return_url,
      line_items,
      shipping_options: [
        {
          shipping_rate_data: {
            type: "fixed_amount",
            fixed_amount: { amount: shippingAmountCents, currency },
            display_name: body.selectedRate.displayName,
            tax_behavior: "exclusive",
            metadata: {
              objectId: body.selectedRate.objectId,
              estDays: body.selectedRate.estDays != null ? String(body.selectedRate.estDays) : "",
            },
          },
        },
      ],
      customer_email: buyerEmail,
      automatic_tax: { enabled: true, liability: { type: "self" as const } },
      payment_intent_data: {
        transfer_data: {
          destination,
          // Platform fee is retained by transferring only the seller portion.
          // Do not also set application_fee_amount with this manual transfer model.
          amount: sellerTransferAmount,
        },
        statement_descriptor_suffix: csDescriptor,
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
    // Never hand out or attempt to expire an unrelated session.
    if (!matchesCheckoutAttempt(session, {
      sessionId: session.id, reservationId: checkoutReservationId, buyerId: me.id,
      payloadHash, lockKey: checkoutLockKeyValue,
    }) || session.ui_mode !== "embedded" || session.status !== "open" || session.payment_status !== "unpaid") {
      throw new Error("Checkout session did not match the reservation");
    }
    created = { sessionId: session.id, livemode: session.livemode };
    if (!clientSecretMatchesSession(session.id, session.client_secret)) {
      throw new Error("Checkout session client secret is missing or mismatched");
    }

    checkoutReservationSessionBound = await bindCheckoutStockReservationSession({
      reservationId: checkoutReservationId,
      buyerId: me.id,
      payloadHash,
      sessionId: session.id,
    });
    if (!checkoutReservationSessionBound) {
      Sentry.captureMessage("Checkout stock reservation session transition rejected", {
        level: "warning",
        tags: { source: "checkout_stock_reservation_session", route: "cart_checkout_seller" },
      });
    } else {
      const lockContext = {
        tags: { source: "checkout_lock_ready", route: "cart_checkout_seller" },
        extra: { checkoutLockKeyHash: hashIdentifierForTelemetry(checkoutLockKeyValue) },
      };
      try {
        const ready = await markCheckoutLockReady(
          checkoutLockKeyValue,
          payloadHash,
          checkoutLockOwnerTokenValue,
          session.id,
          session.client_secret,
        );
        if (ready) return privateJson({ clientSecret: session.client_secret, sessionId: session.id });
        Sentry.captureMessage("Checkout lock ready transition rejected", { ...lockContext, level: "warning" });
      } catch (lockErr) {
        Sentry.captureException(lockErr, lockContext);
      }
    }
    checkoutConflict = true;
  } catch (err: unknown) {
    const accountResponse = accountAccessErrorResponse(err);
    if (accountResponse && !checkoutLockAcquired) return accountResponse;

    logServerError(err, {
      source: "checkout_seller_route",
      tags: { route: "/api/cart/checkout-seller" },
      extra: {
        checkoutReservationId,
        reservedItemCount: checkoutReservationItemCount,
        checkoutLockAcquired,
        checkoutSessionCreateAttempted,
      },
    });
  }

  if (checkoutLockAcquired && checkoutLockOwnerToken && checkoutLockKeyValue) {
    if (checkoutReservationId && checkoutBuyerId && checkoutPayloadHashValue) {
      await recoverFailedCheckoutCreation({
        route: "cart_checkout_seller",
        buyerId: checkoutBuyerId,
        payloadHash: checkoutPayloadHashValue,
        reservationId: checkoutReservationId,
        lockKey: checkoutLockKeyValue,
        ownerToken: checkoutLockOwnerToken,
        createAttempted: checkoutSessionCreateAttempted,
        created,
        bound: checkoutReservationSessionBound,
      });
    } else if (!checkoutSessionCreateAttempted && !checkoutReservationId) {
      await releasePreparingCheckoutLock(checkoutLockKeyValue, checkoutLockOwnerToken);
    }
  }

  return checkoutConflict
    ? privateJson({ error: "Checkout state changed. Please try again." }, { status: HTTP_STATUS.CONFLICT })
    : privateJson({ error: "Server error creating checkout session" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
}
