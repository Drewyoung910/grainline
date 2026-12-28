import { reviewedCartSchema, cartReviewChanged } from "../../src/lib/cartPriceReviewState.ts";
import * as checkoutTaxCustomer from "../../src/lib/checkoutTaxCustomer.ts";
import * as checkoutAmounts from "../../src/lib/checkoutAmounts.ts";
import { loadWithStubs } from "./load-with-stubs.mjs";
import * as addressFields from "../../src/lib/addressFields.ts";
import * as checkoutRequest from "../../src/lib/checkoutRequest.ts";
import * as shippingState from "../../src/lib/shippingQuoteState.ts";
import * as orderItemSnapshot from "../../src/lib/orderItemSnapshot.ts";
import * as listingVariants from "../../src/lib/listingVariants.ts";
import * as stockMutationState from "../../src/lib/stockMutationState.ts";
import * as checkoutShippingOption from "../../src/lib/checkoutShippingOption.ts";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";
import * as cartGiftSelection from "../../src/lib/cartGiftSelection.ts";
import { HTTP_STATUS } from "../../src/lib/httpStatus.ts";

import { stripeRefusedCheckoutSessionCreate } from "../../src/lib/checkoutLockState.ts";
import * as checkoutStockReservationRepairState from "../../src/lib/checkoutStockReservationRepairState.ts";
import * as rawSqlError from "../../src/lib/prismaRawSqlError.ts";

const require = createRequire(import.meta.url);
const reservationAuthority = loadWithStubs("src/lib/checkoutStockReservationAuthority.ts", {
  "@/lib/prismaRawSqlError": rawSqlError,
});

// Runs the real checkout routes with the database, Redis and Stripe replaced.
export function checkoutRouteFixture(path, {
  listingType = "IN_STOCK",
  createSession,
  createCustomer,
  listingOverrides = {},
  cartItems,
  shippingToken,
  carrierPolicy = { preferredCarriers: [], useCalculatedShipping: true, shippingFlatRateCents: null },
  existingLock = null,
  payloadHash = () => "hash",
  reserveError = null,
  snapshotAvailable = true,
  bindSession,
  transactionsEnabled = true,
} = {}) {
  const state = {
    lockReads: 0,
    lockAcquisitions: 0,
    sellerReads: 0,
    reservations: 0,
    aborts: 0,
    lockReleases: 0,
    createCalls: 0,
    createOptions: null,
    expireOptions: [],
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
    return { id: "reservation" };
  };
  const session = { id: "cs_test", client_secret: "cs_test_secret_x" };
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
    "@/lib/checkoutStockReservationRepairState": checkoutStockReservationRepairState,
    "@/lib/sellerShippingPrivateAccess": shippingAccess,
    "@/lib/stockMutationState": stockMutationState,
    "@/lib/checkoutShippingOption": checkoutShippingOption,

    zod: require("zod"),
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "buyer", email: "b@example.test" }) },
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
    "@/lib/addressFields": addressFields,
    "@/lib/usStates": { normalizeUsState: (value) => value },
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
          selectedVariantOptionIds: [], listing,
        }],
      }),
    },
    "@/lib/cartPriceReviewState": { cartPriceReviewState: () => null, reviewedCartSchema, cartReviewChanged },
    "@/lib/sellerOrderState": { sellerOrderBlockReason: () => null, sellerOrderBlockMessage: () => "" },
    "@/lib/checkoutBlockState": { checkoutPairIsBlocked: async () => false, CHECKOUT_PAIR_UNAVAILABLE_MESSAGE: "" },
    "@/lib/sellerCheckoutPrivateAccess": {
      sellerCheckoutPrivateState: async () => { state.sellerReads++; return { stripeAccountId: "acct" }; },
    },
    "@/lib/listingVariants": shippingToken ? listingVariants : {
      resolveListingVariantSelection: () => ({
        ok: true, variantAdjustCents: 0, variantKey: "", selectedVariantLabels: [], selectedVariantsSnapshot: [],
      }),
      validateVariantUnitPriceCents: () => null,
    },
    "@/lib/cartGiftSelection": cartGiftSelection,
    "@/lib/checkoutAmounts": checkoutAmounts,
    "@/lib/checkoutSessionLock": {
      singleCheckoutLockKey: () => "lock",
      cartCheckoutLockKey: () => "lock",
      checkoutPayloadHash: payloadHash,
      checkoutSessionCreateIdempotencyKey: () => "key",
      getCheckoutLock: async () => { state.lockReads++; return existingLock; },
      acquireCheckoutLock: async () => { state.lockAcquisitions++; return "owner"; },
      markCheckoutLockReady: async () => true,
      releaseCheckoutLock: async () => true,
      releasePreparingCheckoutLock: async () => {
        state.lockReleases += 1;
        return true;
      },
      stripeRefusedCheckoutSessionCreate,
    },
    "@/lib/checkoutReservationSourceState": {
      singleCheckoutReservationSnapshotWitness: () => snapshotAvailable ? { witness: true } : null,
      cartCheckoutReservationSnapshotWitness: () => snapshotAvailable ? { witness: true } : null,
    },
    "@/lib/checkoutStockReservationAuthority": {
      createSnapshotSingleCheckoutStockReservation: reserve,
      createSnapshotCartCheckoutStockReservation: reserve,
      bindCheckoutStockReservationSession: async (...args) => bindSession ? bindSession(...args) : true,
      abortCheckoutStockReservation: async () => {
        state.aborts += 1;
        return { result: "restored" };
      },
      isCheckoutReservationSourceChangedDatabaseError: reservationAuthority.isCheckoutReservationSourceChangedDatabaseError,
      isCheckoutStockUnavailableDatabaseError: reservationAuthority.isCheckoutStockUnavailableDatabaseError,
    },
    "@/lib/checkoutStockRestore": {
      checkoutStockReservationMetadata: () => ({}),
      restoreBuyerExpiredCheckoutStockOnce: async () => {},
    },
    "@/lib/checkoutTaxCustomer": checkoutTaxCustomer,
    "@/lib/stripe": {
      stripe: {
        customers: {
          create: async (params) => {
            state.taxCustomer = params;
            state.locksBeforeCustomer = state.lockAcquisitions;
            return createCustomer ? createCustomer() : { id: "cus_fixture" };
          },
        },
        checkout: {
          sessions: {
            create: async (params, options) => {
              state.sessionParams = params;
              state.lines = params.line_items;
              state.metadata = params.metadata;
              state.shippingOptions = params.shipping_options;
              state.createCalls += 1;
              state.createOptions = options;
              return createSession ? createSession() : session;
            },
            expire: async (id, params, options) => {
              state.expireOptions.push(options);
              return { id, mode: "payment", livemode: false, ui_mode: "embedded", status: "expired", payment_status: "unpaid", metadata: {} };
            },
          },
        },
      },
    },
    "@/lib/stripeStatementDescriptor": { stripeStatementDescriptorSuffix: () => "MAKER" },
    "@/lib/orderItemSnapshot": shippingToken ? orderItemSnapshot : {
      buyNowListingProductMetadata: () => ({}),
      checkoutShippingPackageMetadata: () => ({}),
    },
    "@/lib/sanitize": { sanitizeText: (text) => text, truncateText: (text) => text },
    "@/lib/money": { DEFAULT_CURRENCY: "usd" },
    "@/lib/appBaseUrl": { APP_BASE_URL: "https://example.test" },
    "@/lib/apiAccountAccess": { accountAccessErrorResponse: () => null },
  };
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
    post: (fields = {}, headers = {}) => exports.POST(new Request("https://example.test/checkout", {
      method: "POST",
      headers,
      body: JSON.stringify({ ...body, ...fields }),
    })),
  };
}
