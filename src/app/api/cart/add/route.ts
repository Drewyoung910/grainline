import { checkoutAccountConflict } from "@/lib/checkoutRequest";
import { auth } from "@clerk/nextjs/server";
import { ensureUserByClerkId, isAccountAccessError } from "@/lib/ensureUser";
import { resolveListingVariantSelection, validateVariantUnitPriceCents } from "@/lib/listingVariants";
import { cartMutationRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { sellerOrderBlockMessage, sellerOrderBlockReason } from "@/lib/sellerOrderState";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import * as Sentry from "@sentry/nextjs";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { logServerError } from "@/lib/serverErrorLogger";
import { HTTP_STATUS } from "@/lib/httpStatus";
import {
  createOwnerCartItem,
  findOwnerCartItemByVariant,
  findOwnerCartItemByVariantState,
  incrementOwnerCartItemQuantity,
  lockOwnerCart,
  markOwnerCartItemMadeToOrder,
  ownerCartItemListingQuantityStats,
  ownerCartItemStats,
  upsertOwnerCart,
  withOwnerCartTransaction,
} from "@/lib/cartOwnerAccess";
import { applyCartAddMutation, projectCartListingStock } from "@/lib/cartAddMutation";
import { CHECKOUT_PAIR_UNAVAILABLE_MESSAGE, checkoutPairIsBlocked } from "@/lib/checkoutBlockState";
import {
  sellerCheckoutPrivateState,
} from "@/lib/sellerCheckoutPrivateAccess";
import { sellerListingTransactionSource } from "@/lib/sellerTransactionAccess";
import { exceedsPrivateCommissionLimit } from "@/lib/stockMutationState";

const CartLineSchema = z.object({
  listingId: z.string().min(1),
  quantity: z.number().int().min(1).max(99).optional(),
  selectedVariantOptionIds: z.array(z.string()).max(30).optional(),
});
// A restore must never be interpreted by an older server as an additive click.
const CartAddSchema = z.union([
  z.object({ restore: CartLineSchema.required({ quantity: true }) }).strict(),
  CartLineSchema.extend({ restore: z.never().optional() }),
]);
const CART_ADD_BODY_MAX_BYTES = 16 * 1024;
const MAX_CART_DISTINCT_ITEMS = 50;
const MAX_CART_TOTAL_QUANTITY = 200;

export const runtime = "nodejs";

class CartAddError extends Error {
  status: number;
  /** For a stock refusal: listing-wide room plus the matching option line. */
  stock?: { addable: number; inCart: number; lineInCart: number };

  constructor(
    message: string,
    status = HTTP_STATUS.BAD_REQUEST,
    stock?: { addable: number; inCart: number; lineInCart: number },
  ) {
    super(message);
    this.name = "CartAddError";
    this.status = status;
    this.stock = stock;
  }
}

function cartAddErrorResponse(err: CartAddError) {
  return privateJson(
    {
      error: err.message,
      ...(err.stock
        ? {
            addable: err.stock.addable,
            inCart: err.stock.inCart,
            lineInCart: err.stock.lineInCart,
          }
        : {}),
    },
    { status: err.status },
  );
}

// Prisma codes that indicate a transient DB-side problem (connection pool
// exhaustion, network blip, server-closed-connection). Worth one retry
// rather than surfacing a 500 to the buyer.
// Only errors from before the query ran. A timeout or dropped connection can follow
// a commit, and retrying the increment then adds the piece twice.
function isTransientPrismaError(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    return err.code === "P2024" || err.code === "P1001";
  }
  if (err instanceof Prisma.PrismaClientInitializationError) return true;
  if (err instanceof Prisma.PrismaClientRustPanicError) return false;
  return false;
}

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
      parsed = CartAddSchema.parse(await readBoundedJson(req, CART_ADD_BODY_MAX_BYTES));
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

    const restoring = parsed.restore !== undefined;
    const line = parsed.restore ?? parsed;
    const listingId = line.listingId;
    const quantity = line.quantity ?? 1;
    const selectedVariantOptionIds = line.selectedVariantOptionIds ?? [];

    const listing = await sellerListingTransactionSource(me.id, listingId);
    if (!listing) return privateJson({ error: "Listing not found" }, { status: HTTP_STATUS.NOT_FOUND });

    if (listing.status !== "ACTIVE") {
      return privateJson({ error: "This listing is not available." }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    // prevent adding your own listing
    if (listing.seller.userId === me.id) {
      return privateJson({ error: "You cannot add your own listing to cart." }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    if (!listing.seller.chargesEnabled || !listing.seller.stripeAccountSupported) {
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

    // Block private/reserved listings
    if (listing.isPrivate && listing.reservedForUserId !== me.id) {
      return privateJson({ error: "This listing is not available." }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    const checkoutPrivateState = await sellerCheckoutPrivateState({
      buyerUserId: me.id,
      sellerProfileId: listing.sellerId,
      cartId: null,
      listingId: listing.id,
    });
    if (!checkoutPrivateState) {
      return privateJson({ error: "This seller is not currently accepting orders." }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    // Cap made-to-order quantity at 1
    if (listing.listingType === "MADE_TO_ORDER" && quantity > 1) {
      return privateJson({ error: "Made-to-order items can only be ordered one at a time." }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    const variantResolution = resolveListingVariantSelection(
      listing.variantGroups,
      selectedVariantOptionIds,
    );
    if (!variantResolution.ok) {
      return privateJson({ error: variantResolution.error }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    const totalPriceCents = listing.priceCents + variantResolution.variantAdjustCents;
    const unitPriceError = validateVariantUnitPriceCents(totalPriceCents);
    if (unitPriceError) {
      return privateJson({ error: unitPriceError }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    const variantKey = variantResolution.variantKey;
    const listingForCart = listing;

    // Serialize adds: lock this buyer's cart row, re-read cap state inside the
    // transaction, then create or increment. The row lock serializes concurrent
    // adds for one cart so distinct-item and total-quantity caps are not only
    // best-effort prechecks.
    async function addOrIncrement() {
      return withOwnerCartTransaction(me.id, async (tx) => {
        const cart = await upsertOwnerCart(me.id, tx);
        await lockOwnerCart(me.id, cart.id, tx);

        const existingCartItem = await findOwnerCartItemByVariant(me.id, cart.id, listingId, variantKey, tx);
        // A guest line only fills a missing option. A lost response, another
        // tab or a later retry must not increase an existing account quantity.
        if (restoring && existingCartItem) {
          return { item: existingCartItem, keptAccountQuantity: true };
        }
        const cartStats = await ownerCartItemStats(me.id, cart.id, tx);
        const listingQuantityStats = await ownerCartItemListingQuantityStats(
          me.id,
          cart.id,
          listingId,
          tx,
        );

        const projectedItemQuantity = listingForCart.listingType === "MADE_TO_ORDER"
          ? 1
          : (existingCartItem?.quantity ?? 0) + quantity;
        if (projectedItemQuantity > 99) {
          throw new CartAddError("Cart quantity cannot exceed 99.");
        }
        const listingInCart = listingQuantityStats._sum.quantity ?? 0;
        const otherOptionsQuantity = listingInCart - (existingCartItem?.quantity ?? 0);
        if (exceedsPrivateCommissionLimit(
          listingForCart,
          otherOptionsQuantity + projectedItemQuantity,
        )) {
          return { customOptionConflict: true as const };
        }
        const listingStock = projectCartListingStock(
          listingForCart.stockQuantity ?? 0,
          listingInCart,
          quantity,
        );
        if (listingForCart.listingType === "IN_STOCK" && listingStock.exceedsAvailable) {
          const available = listingForCart.stockQuantity ?? 0;
          const inCart = listingInCart;
          // Name what the cart already holds, or "Only 3 available" reads as
          // wrong to someone adding 1 with 3 in the cart.
          const message = available <= 0
            ? "This piece is held in a checkout right now. It may come back if that checkout doesn't finish."
            : inCart >= available
              ? `Your cart already has all ${available} available.`
              : inCart > 0
                ? `Only ${available} available, and ${inCart} ${inCart === 1 ? "is" : "are"} already in your cart.`
                : `Only ${available} available.`;
          throw new CartAddError(message, HTTP_STATUS.BAD_REQUEST, {
            addable: listingStock.addable,
            inCart,
            lineInCart: existingCartItem?.quantity ?? 0,
          });
        }
        const projectedDistinctItems = cartStats._count.id + (existingCartItem ? 0 : 1);
        if (projectedDistinctItems > MAX_CART_DISTINCT_ITEMS) {
          throw new CartAddError("Your cart can hold up to 50 different items.");
        }
        const projectedTotalQuantity =
          (cartStats._sum.quantity ?? 0) - (existingCartItem?.quantity ?? 0) + projectedItemQuantity;
        if (projectedTotalQuantity > MAX_CART_TOTAL_QUANTITY) {
          throw new CartAddError("Your cart can hold up to 200 total items.");
        }

        const createQuantity = listingForCart.listingType === "MADE_TO_ORDER" ? 1 : quantity;
        const mutation = await applyCartAddMutation({
          existingQuantity: existingCartItem?.quantity ?? null,
          madeToOrder: listingForCart.listingType === "MADE_TO_ORDER",
          create: () => createOwnerCartItem(
            me.id,
            cart.id,
            {
              listingId,
              quantity: createQuantity,
              priceCents: totalPriceCents,
              priceVersion: listingForCart.priceVersion,
              selectedVariantOptionIds,
              variantKey,
            },
            tx,
          ),
          // Adding again is not consent to a different price. Only a new
          // line snapshots today's price. Existing lines keep their review.
          markMadeToOrder: () => markOwnerCartItemMadeToOrder(
            me.id,
            cart.id,
            listingId,
            variantKey,
            tx,
          ),
          increment: () => incrementOwnerCartItemQuantity(
            me.id,
            cart.id,
            listingId,
            variantKey,
            quantity,
            tx,
          ),
          readUpdated: () => findOwnerCartItemByVariantState(
            me.id,
            cart.id,
            listingId,
            variantKey,
            tx,
          ),
        });
        if (!mutation.ok) {
          throw new CartAddError("Cart quantity cannot exceed 99.");
        }
        return { item: mutation.item };
      });
    }

    let result;
    try {
      result = await addOrIncrement();
    } catch (err) {
      if (err instanceof CartAddError) {
        return cartAddErrorResponse(err);
      }
      if (isTransientPrismaError(err)) {
        Sentry.captureMessage("Cart add: transient Prisma error, retrying once", {
          level: "warning",
          tags: { source: "cart_add_route", listingId, variantKey: variantKey || "(none)" },
          extra: { errCode: err instanceof Prisma.PrismaClientKnownRequestError ? err.code : null },
        });
        try {
          result = await addOrIncrement();
        } catch (retryErr) {
          if (retryErr instanceof CartAddError) {
            return cartAddErrorResponse(retryErr);
          }
          throw retryErr;
        }
      } else {
        throw err;
      }
    }

    if (result.customOptionConflict) {
      return privateJson(
        {
          code: "CUSTOM_OPTION_IN_CART",
          error: "This custom piece is already in your cart. Remove it before switching options.",
        },
        { status: HTTP_STATUS.CONFLICT },
      );
    }

    if (!result.item) {
      return privateJson({ error: "Cart quantity cannot exceed 99." }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    return privateJson({ ok: true, ...result });
  } catch (err) {
    if (isAccountAccessError(err)) {
      return privateJson({ error: err.message, code: err.code }, { status: err.status });
    }
    const errCode = err instanceof Prisma.PrismaClientKnownRequestError ? err.code : null;
    logServerError(err, {
      source: "cart_add_route",
      tags: { route: "/api/cart/add" },
      extra: { prismaErrorCode: errCode ?? "(none)" },
    });
    // The previous generic 500 left buyers staring at "Server error adding to
    // cart" with no path forward. Surface a slightly more useful retry hint
    // so the user knows it wasn't a duplicate-add or validation problem.
    return privateJson(
      { error: "We couldn't add this to your cart. Please try again in a moment." },
      { status: HTTP_STATUS.INTERNAL_SERVER_ERROR },
    );
  }
}
