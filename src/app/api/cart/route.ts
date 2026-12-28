// src/app/api/cart/route.ts
import { canOfferGiftWrapping } from "@/lib/cartGiftSelection";
import { checkoutAccountConflict } from "@/lib/checkoutRequest";
import { auth } from "@clerk/nextjs/server";
import { ensureUserByClerkId, isAccountAccessError } from "@/lib/ensureUser";
import { resolveListingVariantSelection, validateVariantUnitPriceCents } from "@/lib/listingVariants";
import {
  cartItemExceedsLiveStock,
  cartQuantitiesByListing,
  exceedsPrivateCommissionLimit,
} from "@/lib/stockMutationState";
import { cartReadRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { listingReadinessLabel } from "@/lib/listingFulfillmentDays";
import { DEFAULT_CURRENCY } from "@/lib/money";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { logServerError } from "@/lib/serverErrorLogger";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { ownerCartForDisplay, ownerCartQuantity } from "@/lib/cartOwnerAccess";
import {
  MARKETPLACE_TRANSACTIONS_DISABLED_MESSAGE,
  marketplaceTransactionsEnabled,
} from "@/lib/marketplaceTransactionGate";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const { userId } = await auth();
    if (!userId) return privateJson({ error: "Sign in required" }, { status: HTTP_STATUS.UNAUTHORIZED });

    const accountConflict = checkoutAccountConflict(request, userId);
    if (accountConflict) return accountConflict;
    const { success, reset } = await safeRateLimit(cartReadRatelimit, userId);
    if (!success) return privateResponse(rateLimitResponse(reset, "Too many cart reads."));

    const me = await ensureUserByClerkId(userId);

    if (new URL(request.url).searchParams.get("view") === "count") {
      return privateJson({ count: await ownerCartQuantity(me.id) });
    }
    const cart = await ownerCartForDisplay(me.id);

    // Stock is per piece, but each choice of options is its own cart line, so
    // check the combined quantity of a piece's lines against its stock.
    const cartQuantityByListing = cartQuantitiesByListing(cart?.items ?? []);
    const items = (cart?.items ?? []).map((ci) => {
      const seller = ci.listing.seller;
      const freeOverCents = seller?.freeShippingOverCents ?? null;
      const shippingFlatRateCents = seller?.shippingFlatRateCents ?? null;
      // Resolve variant option labels
      const variantLabels: string[] = [];
      if (ci.selectedVariantOptionIds?.length) {
        for (const optId of ci.selectedVariantOptionIds) {
          for (const g of ci.listing.variantGroups ?? []) {
            const opt = g.options.find((o: { id: string }) => o.id === optId);
            if (opt) variantLabels.push(`${g.name}: ${(opt as { label: string }).label}`);
          }
        }
      }
      const variantResolution = resolveListingVariantSelection(
        ci.listing.variantGroups,
        ci.selectedVariantOptionIds ?? [],
      );
      const livePriceCents = variantResolution.ok
        ? ci.listing.priceCents + variantResolution.variantAdjustCents
        : ci.listing.priceCents;
      const variantUnavailable = !variantResolution.ok || validateVariantUnitPriceCents(livePriceCents) !== null;
      const listingCartQuantity = cartQuantityByListing.get(ci.listing.id) ?? ci.quantity;
      const otherLinesQuantity = listingCartQuantity - ci.quantity;
      // This line can go up to what the piece's other lines leave.
      const maxQuantity = ci.listing.listingType === "MADE_TO_ORDER"
        ? 1
        : Math.min(99, Math.max(0, (ci.listing.stockQuantity ?? 0) - otherLinesQuantity));
      const stockExceeded = ci.listing.listingType === "MADE_TO_ORDER"
        ? ci.quantity !== 1 || exceedsPrivateCommissionLimit(ci.listing, listingCartQuantity)
        : cartItemExceedsLiveStock({
            listingType: ci.listing.listingType,
            quantity: listingCartQuantity,
            stockQuantity: ci.listing.stockQuantity,
          });
      const priceChanged = variantUnavailable || livePriceCents !== ci.priceCents
        || ci.listing.priceVersion !== ci.priceVersion;
      const sellerUnavailable = !seller?.chargesEnabled || !!seller?.vacationMode
        || seller?.ownerAccountActive !== true;
      // Preparation is per piece. A cart can mix pickup, shipping and different makers.
      const showPreparation = ci.listing.status === "ACTIVE" && !stockExceeded && !priceChanged
        && !sellerUnavailable && seller?.stripeAccountSupported && seller.acceptingNewOrders
        && seller.userId !== me.id && (!ci.listing.isPrivate || ci.listing.reservedForUserId === me.id);
      return {
        id: ci.id,
        quantity: ci.quantity,
        priceCents: ci.priceCents,
        priceVersion: ci.priceVersion,
        livePriceCents,
        livePriceVersion: ci.listing.priceVersion,
        priceChanged,
        variantUnavailable,
        stockExceeded,
        // Set when other option lines of the same piece share its stock.
        sharedStock: ci.listing.listingType === "IN_STOCK" && otherLinesQuantity > 0
          ? { available: Math.max(0, ci.listing.stockQuantity ?? 0), inCart: listingCartQuantity }
          : null,
        variantLabels,
        selectedVariantOptionIds: ci.selectedVariantOptionIds ?? [],
        listing: {
          id: ci.listing.id,
          title: ci.listing.title,
          sellerId: ci.listing.sellerId,
          currency: ci.listing.currency || DEFAULT_CURRENCY,
          listingType: ci.listing.listingType,
          processingLabel: showPreparation ? listingReadinessLabel(ci.listing) : null,
          maxQuantity,
          status: ci.listing.status,
          sellerName:
            seller?.displayName ??
            "Seller",
          sellerVacationMode: !!seller?.vacationMode,
          sellerUnavailable,
          photos: ci.listing.photos.map((p) => ({ url: p.url })),
          // expose seller shipping knobs so Cart UI can display hints
          shippingFlatRate: shippingFlatRateCents != null ? shippingFlatRateCents / 100 : null,
          freeShippingOver: freeOverCents != null ? freeOverCents / 100 : null,
          freeOverCents: freeOverCents ?? 0,
          allowLocalPickup: !!seller?.allowLocalPickup,
          offersGiftWrapping: canOfferGiftWrapping(seller),
          giftWrappingPriceCents: seller?.giftWrappingPriceCents ?? null,
        },
      };
    });

    return privateJson({
      items,
      checkoutAvailability: {
        newCheckoutEnabled: marketplaceTransactionsEnabled(),
        disabledMessage: MARKETPLACE_TRANSACTIONS_DISABLED_MESSAGE,
      },
    });
  } catch (err) {
    if (isAccountAccessError(err)) {
      return privateJson({ error: err.message, code: err.code }, { status: err.status });
    }
    logServerError(err, { source: "cart_route", tags: { route: "/api/cart" } });
    return privateJson({ error: "Server error" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
  }
}
