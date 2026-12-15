import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as marketplace from "../src/lib/marketplaceRefunds.ts";
import * as errors from "../src/lib/stripeRefundProviderErrors.ts";
import * as scan from "../src/lib/refundProviderScan.ts";
import * as crypto from "node:crypto";

// Execute both real replay decisions, including their database clock lookup,
// without loading the app's Stripe client or accessing a database.
function resolver(area, refunds, authorizedAt) {
  const source = readFileSync(`src/lib/${area}RefundProviderReconciliation.ts`, "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const modules = {
    "node:crypto": crypto,
    "./marketplaceRefunds.ts": marketplace,
    "./stripeRefundProviderErrors.ts": errors,
    "./refundProviderScan.ts": scan,
    "@/lib/stripe": { stripe: { refunds } },
    "@/lib/db": { prisma: { $queryRaw: async () => [{ provider_authorized_at: authorizedAt }] } },
  };
  const api = {};
  new Function("exports", "require", code)(api, name => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  });
  return area === "case"
    ? async (claim, options) => (await api.resolveCaseRefundProviderOutcome("staff", claim, options)).providerResult
    : api.resolveOrderRefundProviderOutcome;
}

for (const [source, resolution, component] of [
  ["SELLER", "FULL", "full"],
  ["BLOCKED_CHECKOUT", "FULL", "full"],
  ["SELLER", "FULL", "tax-only"],
  ["CASE", "REFUND_FULL", "platform"],
  ["CASE", "REFUND_FULL", "full"],
  ["CASE", "REFUND_PARTIAL", "seller"],
]) {
  const isCase = source === "CASE";
  const area = isCase ? "case" : "order";
  const prefix = isCase ? "case-resolve" : source === "SELLER" ? "seller-refund" : "blocked-checkout-refund";
  const claimId = (isCase ? "case_resolution" : "order_refund") + "_claim_8b0d3dbf-58cc-4c38-9c7b-fbc1d35df79d";
  const taxOnly = component === "tax-only";
  const refundAmountCents = taxOnly ? 100 : component === "seller" ? 350 : 1100;
  const claim = {
    claimId, source, sourceId: "fixture", claimGeneration: 3n,
    resolution, caseId: "case", orderId: "order", status: "PROVIDER_PENDING",
    refundAmountCents, itemsSubtotalCents: taxOnly ? 0 : 1000,
    shippingAmountCents: 0, giftWrappingPriceCents: 0, taxAmountCents: 100,
    paymentIntentId: "pi_fixture", canReverseTransfer: component !== "platform",
    currency: "usd", idempotencyScope: `${prefix}:${claimId}:${resolution}:${refundAmountCents}`,
  };
  test(`${source} ${component}: lost response recovers one effect and never changes the request key`, async () => {
    const requests = [];
    let refund;
    const refunds = {
      list: async () => ({ data: [refund], has_more: false }),
      retrieve: async id => { assert.equal(id, refund.id); return refund; },
    };
    const now = new Date();
    const resolve = resolver(area, refunds, now);
    const options = {
      createRefund: opts => marketplace.createMarketplaceRefundWithCreator(opts, async (params, request) => {
        requests.push({ params, request });
        refund = { ...params, id: "re_paid", object: "refund", status: "succeeded",
          currency: "usd", created: Math.floor(now.getTime() / 1000) };
        throw new Error("response lost");
      }),
    };
    await assert.rejects(resolve({ ...claim, action: isCase ? "prepared" : "claimed" }, options), /response lost/);
    const replay = { ...claim, action: "replay" };
    const result = await resolve(replay, options);
    assert.equal(result.primaryRefundId, "re_paid");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].request.idempotencyKey, claim.idempotencyScope + ":" + component);
    assert.equal(Boolean(refund.reverse_transfer), ["seller", "full"].includes(component));

    const original = refund;
    for (const metadata of [
      { ...original.metadata, grainline_refund_component: component === "platform" ? "full" : "platform" },
      { ...original.metadata, grainline_refund_claim_generation: "999" },
    ]) {
      refund = { ...original, metadata };
      await assert.rejects(resolve(replay, options), /drifted/);
    }
    refunds.list = async () => ({ data: [] });
    await assert.rejects(resolve(replay, options), /scan/);
    refunds.list = async () => ({ data: [], has_more: false });
    const old = resolver(area, refunds, new Date(now.getTime() - 24 * 3600_000));
    await assert.rejects(old(replay, options), /retry window/);
    assert.equal(requests.length, 1);

    await assert.rejects(resolve(replay, options), /response lost/);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], requests[1]);
  });
}

test("a staff decision to record an existing refund never turns into a new provider request", async () => {
  const now = new Date();
  const claim = {
    action: "replay", source: "SELLER", claimId: "order_refund_claim_fixture", claimGeneration: 1n,
    idempotencyScope: "seller-refund:fixture:FULL:1000", paymentIntentId: "pi_fixture",
    itemsSubtotalCents: 1000, shippingAmountCents: 0, taxAmountCents: 0, currency: "usd",
    canReverseTransfer: true, refundAmountCents: 1000,
  };
  const refund = {
    id: "re_expected", object: "refund", payment_intent: claim.paymentIntentId,
    currency: "usd", amount: 1000, status: "succeeded", created: Math.floor(now.getTime() / 1000),
    metadata: {
      grainline_refund_claim_id: claim.claimId, grainline_refund_claim_generation: "1",
      grainline_refund_claim_source: claim.source, grainline_refund_component: "full",
      grainline_refund_idempotency_scope: claim.idempotencyScope,
    },
  };
  let data = [];
  const resolve = resolver("order", {
    list: async () => ({ data, has_more: false }),
    retrieve: async () => data[0],
  }, now);
  let creates = 0;
  const options = { expectedRefundId: refund.id, createRefund: async () => { creates++; } };
  await assert.rejects(resolve(claim, options), /verified refund/);
  data = [{ ...refund, id: "re_different" }];
  await assert.rejects(resolve(claim, options), /verified refund/);
  data = [refund];
  assert.equal((await resolve(claim, options)).primaryRefundId, refund.id);
  await assert.rejects(resolve({ ...claim, action: "claimed" }, options), /verified refund/);
  assert.equal(creates, 0);
});
