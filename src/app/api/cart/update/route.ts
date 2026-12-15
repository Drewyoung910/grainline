import { checkoutAccountConflict } from "@/lib/checkoutRequest";
import { auth } from "@clerk/nextjs/server";
import { ensureUserByClerkId, isAccountAccessError } from "@/lib/ensureUser";
import { resolveListingVariantSelection, validateVariantUnitPriceCents } from "@/lib/listingVariants";
import { cartMutationRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { sellerOrderBlockMessage, sellerOrderBlockReason } from "@/lib/sellerOrderState";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { z } from "zod";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { logServerError } from "@/lib/serverErrorLogger";
import {
  deleteOwnerCartItem,
  findOwnerCartItemById,
  lockOwnerCart,
  lockOwnerCartItem,
  ownerCartByUserId,
  ownerCartItemListingQuantityStats,
  ownerCartItemQuantityStats,
  ownerCartItemsByListing,
  updateOwnerCartItemQuantity,
  withOwnerCartTransaction,
} from "@/lib/cartOwnerAccess";
import { CHECKOUT_PAIR_UNAVAILABLE_MESSAGE, checkoutPairIsBlocked } from "@/lib/checkoutBlockState";
import { sellerCheckoutPrivateState } from "@/lib/sellerCheckoutPrivateAccess";
import { sellerListingTransactionSource } from "@/lib/sellerTransactionAccess";
import { projectCartListingStock } from "@/lib/cartAddMutation";

const CartUpdateSchema = z.object({
  cartItemId: z.string().min(1).optional(),
  listingId: z.string().min(1).optional(),
  quantity: z.number().int().min(0).max(99),
  expectedQuantity: z.number().int().min(1).max(99).optional(),
  acceptPrice: z.object({
    cents: z.number().int().positive(),
    version: z.number().int().positive(),
  }).optional(),
});
const CART_UPDATE_BODY_MAX_BYTES = 16 * 1024;
const MAX_CART_TOTAL_QUANTITY = 200;

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const crossOriginRejection = getExplicitCrossOriginPostRejection(req);
    if (crossOriginRejection) {
      return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
    }

    const { userId } = await auth();
    if (!userId) return privateJson({ error: "Sign in required" }, { status: HTTP_STATUS.UNAUTHORIZED });
    const accountConflict = checkoutAccountConflict(req, userId);
    if (accountConflict) return accountConflict;

    const me = await ensureUserByClerkId(userId);
    const { success, reset } = await safeRateLimit(cartMutationRatelimit, me.id);
    if (!success) return privateResponse(rateLimitResponse(reset, "Too many cart updates."));

    let parsed;
    try {
      parsed = CartUpdateSchema.parse(await readBoundedJson(req, CART_UPDATE_BODY_MAX_BYTES));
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
    const { cartItemId, listingId, quantity, acceptPrice } = parsed;
    if (acceptPrice && (!cartItemId || quantity === 0)) {
      return privateJson({ error: "Select a cart line to review its price." }, { status: HTTP_STATUS.BAD_REQUEST });
    }
    if (!cartItemId && !listingId) {
      return privateJson({ error: "cartItemId or listingId required" }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    // Find the cart item — prefer cartItemId. Listing-only updates are a
    // legacy fallback and are ambiguous once variants create multiple rows.
    const source = await withOwnerCartTransaction(me.id, async (tx) => {
      const cart = await ownerCartByUserId(me.id, tx);
      if (!cart) return { cart: null, item: null, ambiguous: false };
      let item = cartItemId
        ? await findOwnerCartItemById(me.id, cart.id, cartItemId, tx)
        : null;
      if (!item && !cartItemId && listingId) {
        const matchingItems = await ownerCartItemsByListing(me.id, cart.id, listingId, tx);
        if (matchingItems.length > 1) {
          return { cart, item: null, ambiguous: true };
        }
        item = matchingItems[0] ?? null;
      }
      return { cart, item, ambiguous: false };
    });
    if (!source.cart) {
      return privateJson({ error: "Cart not found" }, { status: HTTP_STATUS.NOT_FOUND });
    }
    if (source.ambiguous) {
      return privateJson(
        { error: "Use cartItemId to update variant cart lines." },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }
    const cart = source.cart;
    const item = source.item;
    if (!item) return privateJson({ error: "Item not in cart" }, { status: HTTP_STATUS.NOT_FOUND });

    let livePriceCents = item.priceCents;
    let livePriceVersion = item.priceVersion;
    let availableListingStock: number | null = null;

    if (quantity > 0) {
      const listing = await sellerListingTransactionSource(me.id, item.listingId);
      if (!listing || listing.status !== "ACTIVE") {
        return privateJson({ error: "This item is no longer available." }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      if (listing.isPrivate && listing.reservedForUserId !== me.id) {
        return privateJson({ error: "This item is no longer available." }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      if (
        !listing.seller.chargesEnabled ||
        !listing.seller.stripeAccountSupported ||
        !listing.seller.ownerAccountActive
      ) {
        return privateJson({ error: "This seller is not currently accepting orders." }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      const sellerBlockReason = sellerOrderBlockReason(listing.seller);
      if (sellerBlockReason) {
        return privateJson({ error: sellerOrderBlockMessage(sellerBlockReason) }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      if (await checkoutPairIsBlocked(me.id, listing.seller.userId)) {
        return privateJson(
          { error: CHECKOUT_PAIR_UNAVAILABLE_MESSAGE },
          { status: HTTP_STATUS.FORBIDDEN },
        );
      }
      const checkoutPrivateState = await sellerCheckoutPrivateState({
        buyerUserId: me.id,
        sellerProfileId: listing.seller.id,
        cartId: null,
        listingId: item.listingId,
      });
      if (!checkoutPrivateState) {
        return privateJson({ error: "This seller is not currently accepting orders." }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      if (listing?.listingType === "MADE_TO_ORDER" && quantity > 1) {
        return privateJson(
          { error: "Made-to-order items can only be ordered one at a time." },
          { status: HTTP_STATUS.BAD_REQUEST },
        );
      }
      if (listing.listingType === "IN_STOCK") {
        availableListingStock = listing.stockQuantity ?? 0;
      }
      const variantResolution = resolveListingVariantSelection(listing.variantGroups, item.selectedVariantOptionIds ?? []);
      if (!variantResolution.ok) {
        return privateJson({ error: variantResolution.error }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      livePriceCents = listing.priceCents + variantResolution.variantAdjustCents;
      const unitPriceError = validateVariantUnitPriceCents(livePriceCents);
      if (unitPriceError) {
        return privateJson({ error: unitPriceError }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      livePriceVersion = listing.priceVersion;
    }

    const mutation = await withOwnerCartTransaction(me.id, async (tx) => {
      await lockOwnerCart(me.id, cart.id, tx);

      const lockedItem = await lockOwnerCartItem(me.id, item.cartId, item.id, tx);

      // A paid checkout or another tab may have consumed units since the
      // buyer saw this line. Older clients still get the read-to-lock check.
      if (!lockedItem || lockedItem.quantity !== (parsed.expectedQuantity ?? item.quantity)) {
        return {
          ok: false as const,
          error: "Cart item changed. Refresh and try again.",
          status: HTTP_STATUS.CONFLICT,
        };
      }

      // A quantity press never acknowledges a price. A price confirmation
      // must not overwrite a quantity changed since the buyer saw the line.
      if (acceptPrice && (acceptPrice.cents !== livePriceCents ||
        acceptPrice.version !== livePriceVersion || quantity !== lockedItem.quantity)) {
        return {
          ok: false as const,
          error: "This item changed again. Review the updated cart before continuing.",
          status: HTTP_STATUS.CONFLICT,
        };
      }

      if (quantity === 0) {
        await deleteOwnerCartItem(me.id, lockedItem.cartId, lockedItem.id, tx);
        return { ok: true as const };
      }

      // Reducing an existing line reserves nothing. Other options may still
      // need reducing before the cart can be quoted or checked out.
      if (availableListingStock !== null && quantity >= lockedItem.quantity) {
        const listingQuantityStats = await ownerCartItemListingQuantityStats(
          me.id,
          cart.id,
          item.listingId,
          tx,
        );
        const listingInCart = listingQuantityStats._sum.quantity ?? 0;
        const listingStock = projectCartListingStock(
          availableListingStock,
          Math.max(0, listingInCart - lockedItem.quantity),
          quantity,
        );
        if (listingStock.exceedsAvailable) {
          return {
            ok: false as const,
            error: availableListingStock > 0
              ? `Only ${availableListingStock} available across all options of this piece.`
              : "This piece is held in a checkout right now. It may come back if that checkout doesn't finish.",
            status: HTTP_STATUS.BAD_REQUEST,
          };
        }
      }

      const cartStats = await ownerCartItemQuantityStats(me.id, cart.id, tx);
      const projectedTotalQuantity = (cartStats._sum.quantity ?? 0) - lockedItem.quantity + quantity;
      if (projectedTotalQuantity > MAX_CART_TOTAL_QUANTITY) {
        return {
          ok: false as const,
          error: "Your cart can hold up to 200 total items.",
          status: HTTP_STATUS.BAD_REQUEST,
        };
      }

      const updated = await updateOwnerCartItemQuantity(
        me.id,
        lockedItem.cartId,
        lockedItem.id,
        acceptPrice
          ? { priceCents: livePriceCents, priceVersion: livePriceVersion }
          : { quantity },
        tx,
      );
      if (updated.count === 0) {
        return {
          ok: false as const,
          error: "Cart item changed. Refresh and try again.",
          status: HTTP_STATUS.CONFLICT,
        };
      }

      return { ok: true as const };
    });

    if (!mutation.ok) {
      return privateJson({ error: mutation.error }, { status: mutation.status });
    }

    return privateJson({ ok: true });
  } catch (err) {
    if (isAccountAccessError(err)) {
      return privateJson({ error: err.message, code: err.code }, { status: err.status });
    }
    logServerError(err, {
      source: "cart_update_route",
      tags: { route: "/api/cart/update" },
    });
    return privateJson({ error: "Server error updating cart" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
  }
}
