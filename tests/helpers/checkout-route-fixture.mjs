import * as checkoutRequest from "../../src/lib/checkoutRequest.ts";
import * as checkoutForm from "../../src/lib/checkoutForm.ts";
import * as addressSchema from "../../src/lib/checkoutAddressSchema.ts";
import * as shippingState from "../../src/lib/shippingQuoteState.ts";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";
import * as orderItemSnapshot from "../../src/lib/orderItemSnapshot.ts";
import * as listingVariants from "../../src/lib/listingVariants.ts";
import * as stockMutationState from "../../src/lib/stockMutationState.ts";
import * as cartPriceReview from "../../src/lib/cartPriceReviewState.ts";
import * as cartHold from "../../src/lib/cartCheckoutHold.ts";
import * as checkoutAmounts from "../../src/lib/checkoutAmounts.ts";
import { HTTP_STATUS } from "../../src/lib/httpStatus.ts";

import * as repairState from "../../src/lib/checkoutStockReservationRepairState.ts";
import { loadWithStubs } from "./load-with-stubs.mjs";
import { stripeRefusedCheckoutSessionCreate } from "../../src/lib/checkoutLockState.ts";

import * as rawSql from "../../src/lib/prismaRawSqlError.ts";

const require = createRequire(import.meta.url);
const authority = loadWithStubs("src/lib/checkoutStockReservationAuthority.ts", {
  "@/lib/prismaRawSqlError": rawSql,
});

// Runs the real checkout routes with the database, Redis and Stripe replaced.
export function checkoutRouteFixture(path, {
  listingType = "IN_STOCK",
  createSession,
  signal,
  retrieveSession = async session => session,
  expireSession = async (session) => ({ ...session, status: "expired" }),
  bindSession = async () => true,
  markReady = async () => true,
  abort = async () => ({ result: "restored" }),
  restore = async () => ({ result: "restored", checkoutLockKey: "lock", stockVisibilityChanged: 1 }),
  buyerId = "buyer",
  reservationId = "reservation",
  sellerStripeAccountId = "acct",
  destinationCheck = async () => true,
  existingLock = null,
  racedLock = null,
  reserveError = null,
  transactionsEnabled = true,
  listingOverrides = {},
  itemOverrides = {},
  cartItems,
  shippingToken,
  carrierPolicy = { preferredCarriers: [], useCalculatedShipping: true, shippingFlatRateCents: null },
  payloadHash = () => "hash",
  cartCheckoutLockKey = () => "lock",
} = {}) {
  const state = {
    reservations: 0,
    lookups: [],
    lockReads: 0,
    aborts: 0,
    restores: 0,
    expired: [],
    released: [],
    warnings: [],
    ready: 0,
    binds: 0,
    lockReleases: 0,
    createCalls: 0,
    createOptions: null,
  };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const seller = {
    id: "seller", userId: "maker", displayName: "Maker", chargesEnabled: true,
    stripeAccountSupported: true, offersGiftWrapping: false, allowLocalPickup: false,
  };
  const listing = {
    id: "listing_1", sellerId: "seller", title: "Bench", status: "ACTIVE", isPrivate: false,
    reservedForUserId: null, listingType, stockQuantity: 1, currency: "usd", priceCents: 5000,
    priceVersion: 1, variantGroups: [], photos: [], ...listingOverrides,
    seller: { ...seller, ...listingOverrides.seller },
  };
  const reserve = async () => {
    if (reserveError) throw reserveError;
    state.reservations += 1;
    return { id: reservationId };
  };
  let session;
  state.policyReads = [];
  const shippingAccess = loadWithStubs("src/lib/sellerShippingPrivateAccess.ts", {
    "./shippingQuoteState.ts": shippingState,
    "@/lib/db": { prisma: { $queryRaw: async (sql, ...values) => {
      state.policyReads.push({ sql: sql.join("?"), values });
      return carrierPolicy === null ? [] : [carrierPolicy];
    } } },
  });
  const dependencies = {
    "@/lib/checkoutRequest": checkoutRequest,
    "@/lib/sellerShippingPrivateAccess": shippingAccess,
    zod: require("zod"),
    "@sentry/nextjs": {
      captureMessage: (message, context) => state.warnings.push([message, context]),
      captureException: () => {},
    },
    "@/lib/checkoutStockReservationRepairState": repairState,
    "@/lib/privacyTelemetry": { hashIdentifierForTelemetry: () => "hashed" },
    "@/lib/searchCache": { refreshCommittedInventoryCaches() {} },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: buyerId, email: "b@example.test" }) },
    "@/lib/ratelimit": {
      checkoutRatelimit: { name: "attempts" },
      safeRateLimit: async () => ({ success: true, reset: 0 }),
      rateLimitResponse: (_reset, message) => Response.json({ error: message }, { status: 429 }),
    },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
    "@/lib/prismaRawSqlError": { getPrismaRawSqlState: (error) => error?.sqlState ?? null },
    "@/lib/requestBody": {
      readBoundedJson: (request) => request.json(),
      isRequestBodyTooLargeError: () => false,
      isInvalidJsonBodyError: () => false,
    },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/httpStatus": { HTTP_STATUS },
    "@/lib/marketplaceTransactionGate": {
      MARKETPLACE_TRANSACTIONS_DISABLED_MESSAGE: "Checkout disabled",
      MARKETPLACE_TRANSACTIONS_RETRY_AFTER_SECONDS: 3600,
      marketplaceTransactionsEnabled: () => transactionsEnabled,
    },
    "@/lib/checkoutAddressSchema": addressSchema,
    "@/lib/shipping-token": shippingToken ?? {
      shippingRateExpiresAtIsTooFarFuture: () => false,
      shippingRateSubjectHash: () => "subject",
      verifyRate: () => ({ ok: true }),
    },
    "@/lib/shippingQuoteState": shippingState,
    "@/lib/stripeWebhookState": { SHIPPING_ESTIMATED_DAYS_MAX: 60 },
    "@/types/checkout": { isFallbackRate: () => false },
    "@/lib/sellerTransactionAccess": { sellerSingleCheckoutSource: async () => listing },
    "@/lib/cartOwnerAccess": {
      ownerCartForCheckoutSeller: async () => ({
        id: "cart",
        items: cartItems ?? [{
          id: "line", listingId: listing.id, quantity: 1, priceCents: 5000, priceVersion: 1,
          selectedVariantOptionIds: [], ...itemOverrides, listing,
        }],
      }),
    },
    "@/lib/stockMutationState": stockMutationState,
    "@/lib/cartPriceReviewState": cartPriceReview,
    "@/lib/sellerOrderState": { sellerOrderBlockReason: () => null, sellerOrderBlockMessage: () => "" },
    "@/lib/checkoutBlockState": { checkoutPairIsBlocked: async () => false, CHECKOUT_PAIR_UNAVAILABLE_MESSAGE: "" },
    "@/lib/sellerCheckoutPrivateAccess": {
      checkoutDestinationsMatch: destinationCheck,
      sellerCheckoutPrivateState: async () => {
        state.sellerReads = (state.sellerReads ?? 0) + 1;
        return { stripeAccountId: sellerStripeAccountId };
      },
    },
    "@/lib/listingVariants": listingVariants,
    "@/lib/cartCheckoutHold": cartHold,
    "@/lib/checkoutAmounts": checkoutAmounts,
    "@/lib/checkoutForm": checkoutForm,
    "@/lib/checkoutSessionLock": {
      singleCheckoutLockKey: () => "lock",
      cartCheckoutLockKey,
      checkoutPayloadHash: payloadHash,
      checkoutSessionCreateIdempotencyKey: () => "key",
      getCheckoutLock: async () => { state.lockReads++; return state.lockReads > 1 ? racedLock : existingLock; },
      acquireCheckoutLock: async () => racedLock ? null : "owner",
      markCheckoutLockReady: async (...args) => {
        state.ready++;
        state.formHash = args[6];
        return markReady(...args);
      },
      releaseCheckoutLock: async (...args) => { state.released.push(args); return true; },
      releasePreparingCheckoutLock: async (...args) => {
        state.released.push(args);
        state.lockReleases += 1;
        return true;
      },
      stripeRefusedCheckoutSessionCreate,
    },
    "@/lib/checkoutReservationSourceState": {
      singleCheckoutReservationSnapshotWitness: () => ({ witness: true }),
      cartCheckoutReservationSnapshotWitness: () => ({ witness: true }),
    },
    "@/lib/checkoutStockReservationAuthority": {
      createSnapshotSingleCheckoutStockReservation: reserve,
      createSnapshotCartCheckoutStockReservation: reserve,
      bindCheckoutStockReservationSession: async (input) => { state.binds++; return bindSession(input); },
      abortCheckoutStockReservation: async (input) => { state.aborts++; return abort(input); },
      restoreBuyerExpiredCheckoutStockReservation: async (input) => { state.restores++; return restore(input); },
      isCheckoutReservationSourceChangedDatabaseError: authority.isCheckoutReservationSourceChangedDatabaseError,
      isCheckoutStockUnavailableDatabaseError: authority.isCheckoutStockUnavailableDatabaseError,
    },
    "@/lib/stripe": {
      stripe: {
        checkout: {
          sessions: {
            retrieve: async (id, _params, options) => {
              state.lookups.push({ id, ...options });
              const lock = existingLock ?? racedLock;
              const single = path.includes("checkout/single");
              return retrieveSession({
                id, client_secret: lock.clientSecret, mode: "payment", ui_mode: "embedded",
                livemode: false, status: "open", payment_status: "unpaid", expires_at: Math.floor(Date.now() / 1000) + 1800,
                metadata: {
                  buyerId, sellerId: listing.sellerId, sellerStripeAccountId,
                  checkoutLockKey: "lock", checkoutPayloadHash: lock.payloadHash,
                  checkoutReservationId: reservationId,
                  ...(single ? { listingId: listing.id } : { cartId: "cart", checkoutGroupId: body.checkoutGroupId }),
                },
              });
            },
            create: async (params, options) => {
              state.lines = params.line_items;
              state.metadata = params.metadata;
              state.expiresAt = params.expires_at;
              state.destination = params.payment_intent_data.transfer_data.destination;
              state.shippingOptions = params.shipping_options;
              state.createCalls += 1;
              state.createOptions = options;
              const created = {
                id: "cs_test_example", client_secret: "cs_test_example_secret_x",
                mode: params.mode, ui_mode: params.ui_mode, livemode: false, status: "open", payment_status: "unpaid",
                expires_at: params.expires_at, metadata: { ...params.metadata },
                currency: params.line_items[0].price_data.currency,
                amount_subtotal: params.line_items.reduce((sum, line) =>
                  sum + line.quantity * line.price_data.unit_amount, 0),
                shipping_cost: { amount_subtotal: params.shipping_options[0].shipping_rate_data.fixed_amount.amount },
              };
              session = createSession ? await createSession(created, params, options) : created;
              return session;
            },
            expire: async (id, _params, options) => {
              state.expireOptions = options;
              state.expired.push(id);
              return expireSession(session);
            },
          },
        },
      },
    },
    "@/lib/stripeStatementDescriptor": { stripeStatementDescriptorSuffix: () => "MAKER" },
    "@/lib/orderItemSnapshot": orderItemSnapshot,
    "@/lib/sanitize": { sanitizeText: (text) => text, truncateText: (text) => text },
    "@/lib/money": { DEFAULT_CURRENCY: "usd" },
    "@/lib/appBaseUrl": { APP_BASE_URL: "https://example.test" },
    "@/lib/apiAccountAccess": { accountAccessErrorResponse: () => null },
  };
  dependencies["@/lib/checkoutRetry"] = loadWithStubs("src/lib/checkoutRetry.ts", dependencies);
  dependencies["@/lib/checkoutStockRestore"] = loadWithStubs("src/lib/checkoutStockRestore.ts", dependencies);
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports, Response, Date, Set, Map, JSON, Math, console,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: path });
  const body = {
    listingId: "listing_1",
    sellerId: "seller",
    checkoutGroupId: "6f1d6a5e-6d7b-4c58-9d55-2f1e7f6f0a11",
    quantity: 1,
    shippingAddress: { name: "B", line1: "1 Main", city: "Austin", state: "TX", postalCode: "78701" },
    selectedRate: {
      objectId: "rate", amountCents: 500, currency: "usd", displayName: "Ground", carrier: "USPS",
      estDays: 3, subjectHash: "subject", token: "token", expiresAt: 1,
    },
  };
  return {
    state,
    post: (fields = {}, headers) => exports.POST(new Request("https://example.test/checkout", {
      method: "POST", signal, headers,
      body: JSON.stringify({ ...body, ...fields }),
    })),
  };
}
