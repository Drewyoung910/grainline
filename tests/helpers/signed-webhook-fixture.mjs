import assert from "node:assert/strict";
import Stripe from "stripe";
import * as sqlErrors from "../../src/lib/prismaRawSqlError.ts";
import * as refs from "../../src/lib/checkoutPaymentIntentRefs.ts";
import { loadWithStubs } from "./load-with-stubs.mjs";
import * as signature from "../../src/lib/stripeWebhookSignatureRotation.mjs";
import * as lease from "../../src/lib/stripeWebhookEventState.ts";
import * as repair from "../../src/lib/checkoutStockReservationRepairState.ts";
import * as webhook from "../../src/lib/stripeWebhookState.ts";
import * as payment from "../../src/lib/orderPaymentSignedWebhook.ts";
import * as body from "../../src/lib/requestBody.ts";
import * as statuses from "../../src/lib/httpStatus.ts";
import * as connect from "../../src/lib/stripeConnectV2State.ts";

const stripe = new Stripe("sk_test_signature_fixture");
const secret = "whsec_local_only";
export async function deliver(payload, options = {}) {
  const calls = [];
  let failedError;
  let existingReads = 0;
  const requestBody = JSON.stringify(payload);
  const header = stripe.webhooks.generateTestHeaderString({ payload: requestBody, secret });
  const db = {
    async $queryRaw(strings, ...args) {
      calls.push(["observe", strings.join("?"), ...args]);
      return options.rows ?? [{ result: "recorded" }];
    },
  };
  const { POST } = loadWithStubs("src/app/api/stripe/webhook/route.ts", {
    "@/lib/searchCache": loadWithStubs("src/lib/searchCache.ts", {
      "next/cache": { revalidateTag(tag) { calls.push([tag]); throw new Error("offline"); } },
      "@/lib/serverErrorLogger": { logServerError() { throw new Error("telemetry offline"); } },
    }),
    "next/headers": { headers: async () => new Headers({ "stripe-signature": options.bad ? "bad" : header }) },
    "next/server": { NextResponse: Response },
    "@/lib/db": { prisma: { ...db, $transaction: (run) => run(db) } },
    "@/lib/stripe": { stripe: {
      accounts: { retrieve: options.accountLookup },
      webhooks: stripe.webhooks, events: { retrieve: async () => options.full },
      checkout: { sessions: {
        retrieve: async () => options.session ?? payload.data.object,
        listLineItems: async (id, params) => options.page
          ? options.page(id, params) : { data: options.lines ?? [], has_more: false },
      } },
    } },
    "@/lib/stripeWebhookMirror": { mirrorStripeChargesEnabled: options.mirror },
    "@/lib/stripeWebhookState": webhook,
    "@/lib/stripeWebhookEventState": lease,
    "@/lib/checkoutStockReservationRepairState": repair,
    "@/lib/checkoutSessionLock": { releaseCheckoutLock: async (key, id) => {
      if (key) calls.push(["release", key, id]);
    } },
    "@/lib/prismaRawSqlError": sqlErrors,
    ...(options.lines ? {
      "@/lib/checkoutPaymentIntentRefs": refs,
      "@/lib/orderCheckoutExistingAuthority": { readExistingCheckoutOrder: async () => ({ outcome: options.existing?.[existingReads++] ?? "absent" }) },
      "@/lib/orderPaidCheckoutAuthority": { createOrderFromPaidCheckout: async input => {
        calls.push(["write", input]);
        if (options.writeError) throw options.writeError;
        return { outcome: options.writeOutcome ?? "created" };
      } },
      "@/lib/orderCheckoutPostpaymentAuthority": { readCheckoutPostpaymentProjection: async () => ({ outcome: "blocked" }) },
    } : {}),
    ...(options.checkout ? {
      "@/lib/security": { logSecurityEvent: () => {} },
      "@/lib/checkoutPaymentIntentRefs": refs,
      "@/lib/orderCheckoutExistingAuthority": { readExistingCheckoutOrder: async () => ({
        outcome: "retry", orderId: "order", retryReason: "blocked", sellerUserIds: [],
      }) },
      "@/lib/orderRefundClaimAuthority": { claimBlockedCheckoutOrderRefund: async () => ({
        claimId: "claim", claimGeneration: 2n, source: "BLOCKED_CHECKOUT",
      }) },
      "@/lib/orderRefundProviderReconciliation": {
        resolveOrderRefundProviderOutcome: async () => {
          calls.push(["provider"]);
          return { primaryRefundId: "re_fixture", refundIds: ["re_fixture"] };
        },
      },
      "@/lib/orderRefundRecordAuthority": { orderRefundProviderEvidence: () => ({ refundStatus: "pending" }) },
      "@/lib/orderRefundFinalization": { finalizeBlockedCheckoutOrderRefund: async () => {
        calls.push(["record"]);
        if (options.errors.length) throw options.errors.shift();
        return { restoredActiveListingCount: options.restock ? 1 : 0 };
      } },
      "@/lib/orderRefundReconciliationAuthority": { markOrderRefundClaimAmbiguous: async ({ claim, reason }) =>
        calls.push(["review", claim.claimId, claim.claimGeneration, reason]) },
    } : {}),
    "@/lib/orderPaymentSignedWebhook": payment,
    "@/lib/stripeWebhookSignatureRotation.mjs": signature,
    "@/lib/httpStatus": statuses, "@/lib/requestBody": body, "@/lib/stripeConnectV2": connect,
    "@/lib/stripeWebhookEvents": {
      beginStripeWebhookEvent: async (...args) => {
        calls.push(["reserve", ...args]);
        return { action: options.action ?? "process", claimGeneration: options.claimGeneration ?? 3n };
      },
      markStripeWebhookEventProcessed: async (...args) => calls.push(["complete", ...args]),
      markStripeWebhookEventFailed: async (id, generation, error) => { failedError = error; calls.push(["fail", id, generation]); },
    },
  });
  const previous = { ...process.env };
  try {
    process.env.STRIPE_WEBHOOK_SECRET = secret;
    delete process.env.STRIPE_WEBHOOK_SECRET_NEXT;
    process.env.STRIPE_SECRET_KEY = "sk_test_fixture";
    const response = POST(new Request("http://localhost", { method: "POST", body: requestBody }));
    const result = await response;
    if (options.expectedError) {
      assert.equal(result.status, 500);
      assert.equal(failedError, options.expectedError);
    }
    return { status: result.status, calls };
  } finally {
    for (const key of ["STRIPE_WEBHOOK_SECRET", "STRIPE_WEBHOOK_SECRET_NEXT", "STRIPE_SECRET_KEY"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}
