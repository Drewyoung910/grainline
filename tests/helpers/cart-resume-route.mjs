import * as checkoutRequest from "../../src/lib/checkoutRequest.ts";
import * as checkoutForm from "../../src/lib/checkoutForm.ts";
import { validCheckoutDestination } from "../../src/lib/checkoutAddress.ts";
import { isPickupRateObjectId } from "../../src/lib/shippingQuoteState.ts";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { mapWithConcurrency } from "../../src/lib/concurrency.ts";
import * as repairPolicy from "../../src/lib/checkoutStockReservationRepairState.ts";
import * as cartHandoff from "../../src/lib/cartHandoff.ts";
import { HTTP_STATUS } from "../../src/lib/httpStatus.ts";

export function compile(source) {
  return ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
}

export const delivery = {
  quotedToName: "Test Buyer", quotedToLine1: "1 Sample", quotedToLine2: "Unit 3",
  quotedToCity: "Austin", quotedToState: "TX", quotedToPostalCode: "78701", quotedToPhone: "5550100",
};

export function checkoutSellers(count) {
  return Array.from({ length: count }, (_, i) => ({
    sellerId: `seller${i}`, sellerUserId: `owner${i}`, sellerName: `Shop ${i}`,
    sessionId: `cs_${i}`, clientSecret: `cs_${i}_secret_x`, status: "open", paymentStatus: "unpaid",
    metadata: { ...delivery, quotedToLine1: `Address ${i}` },
  }));
}

export function resumeRoute({
  destinationCheck = async (_buyer, shops) => shops.every(shop => shop.sellerStripeAccountId === "acct_active"),
  allow = () => true,
  retrieveFails = false,
  sessionOverrides = {},
  metadataOverrides = {},
  completedRows = [],
  readCompleted,
  pastSession,
  blocked = false,
  sessionConfigs,
  unheldSellers = [],
  now = Date.now,
  actor = { buyerId: "buyer", cartId: "cart" },
  beforeLock,
  beforeRetrieve,
} = {}) {
  const path = "src/app/api/cart/checkout/resume/route.ts";
  const group = "6f1d6a5e-6d7b-4c58-9d55-2f1e7f6f0a11";
  const hash = "A".repeat(32);
  const configs = sessionConfigs ?? [
    {
      sellerId: "seller",
      sellerName: "Maker",
      sellerUserId: "maker",
      sessionId: "cs_1",
      clientSecret: "cs_1_secret_x",
      status: "open",
      paymentStatus: "unpaid",
    },
  ];
  const state = {
    limiters: [],
    completedLookups: 0,
    retrieved: [],
    retrieveOptions: null,
    logged: 0,
  };
  const checkoutLimiter = { name: "checkout" };
  const readLimiter = { name: "read" };
  const stub = () =>
    new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    "@/lib/checkoutRequest": checkoutRequest,
    "@/lib/checkoutAddress": { validCheckoutDestination },
    "@/lib/shippingQuoteState": { isPickupRateObjectId },
    "@/lib/cartHandoff": cartHandoff,
    "@/lib/concurrency": { mapWithConcurrency },
    "@/lib/checkoutStockReservationRepairState": repairPolicy,
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureUser": {
      ensureUserByClerkId: async () => ({ id: actor.buyerId }),
      isAccountAccessError: () => false,
    },
    "@/lib/checkoutForm": checkoutForm,
    "@/lib/checkoutSessionLock": {
      cartCheckoutLockKey: (_cartId, sellerId) => `lock:${sellerId}`,
      getCheckoutLock: async (checkoutLockKey) => {
        await beforeLock?.(checkoutLockKey);
        const config = configs.find(
          (candidate) => `lock:${candidate.sellerId}` === checkoutLockKey,
        );
        return config
          ? {
              state: config.lockState ?? "ready",
              reservationId: config.reservationId,
              formHash: config.formHash,
              payloadHash: config.payloadHash ?? hash,
              sessionId: config.sessionId,
              clientSecret: config.clientSecret,
            }
          : null;
      },
    },
    "@/lib/stripe": {
      stripe: {
        checkout: {
          sessions: {
            retrieve: async (id, _params, options) => {
              state.retrieved.push(id);
              state.retrieveOptions = options;
              await beforeRetrieve?.(id, options);
              if (retrieveFails) throw new Error("Stripe timed out");
              const config = configs.find(
                (candidate) => candidate.sessionId === id,
              );
              if (!config && pastSession) return typeof pastSession === "function" ? pastSession(id) : pastSession;
              if (!config) throw new Error("Unknown Session");
              return {
                id,
                mode: "payment", ui_mode: "embedded", livemode: false,
                status: config.status,
                expires_at: Math.floor(now() / 1000) + 1800,
                payment_status: config.paymentStatus,
                client_secret: config.clientSecret,
                metadata: {
                  buyerId: "buyer",
                  cartId: "cart",
                  sellerId: config.sellerId,
                  sellerStripeAccountId: "acct_active",
                  checkoutLockKey: `lock:${config.sellerId}`,
                  checkoutPayloadHash: hash,
                  checkoutGroupId: group,
                  checkoutReservationId: configs.length === 1 ? "reservation" : "reservation-" + config.sessionId,
                  ...metadataOverrides,
                  ...config.metadata,
                },
                ...sessionOverrides,
              };
            },
          },
        },
      },
    },
    "@/lib/ratelimit": {
      checkoutRatelimit: checkoutLimiter,
      cartReadRatelimit: readLimiter,
      safeRateLimit: async (limiter, key) => {
        state.limiters.push(limiter.name);
        return { success: allow(key), reset: 0 };
      },
      rateLimitResponse: () => Response.json({}, { status: 429 }),
    },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/httpStatus": { HTTP_STATUS },
    "@/lib/sellerCheckoutPrivateAccess": { checkoutDestinationsMatch: destinationCheck },
    "@/lib/cartOwnerAccess": {
      ownerCartForCheckoutResume: async () => ({
        id: actor.cartId,
        items: [...configs, ...unheldSellers.map(sellerId => ({ sellerId }))].map((config) => ({
          listing: {
            id: "piece_" + config.sellerId,
            sellerId: config.sellerId,
            seller: {
              displayName: config.sellerName,
              userId: config.sellerUserId,
            },
          },
        })),
      }),
    },
    "@/lib/checkoutStockReservationAuthority": {
      resumeCheckoutStockReservations: async input => {
        state.completedLookups += 1;
        return readCompleted ? readCompleted(input) : completedRows;
      },
    },
    "@/lib/blocks": { getBlockedUserIdsFor: async () => new Set(blocked ? ["maker"] : []) },
    "@/lib/serverErrorLogger": {
      logServerError: () => {
        state.logged += 1;
      },
    },
  };
  const exports = {};
  vm.runInNewContext(
    compile(readFileSync(path, "utf8")),
    {
      Date: { now },
      exports,
      Response,
      URL,
      Map,
      Set,
      Array,
      console,
      require: (name) => dependencies[name] ?? stub(),
    },
    { filename: path },
  );
  return {
    group, state,
    get: (query = "", headers) =>
      exports.GET(
        new Request(`https://example.test/api/cart/checkout/resume${query}`, { headers }),
      ),
  };
}
