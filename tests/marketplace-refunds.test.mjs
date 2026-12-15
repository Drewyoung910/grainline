import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { createMarketplaceRefundWithCreator, refundIdempotencyKeyBase } =
  await import("../src/lib/marketplaceRefunds.ts");

function baseOpts(overrides = {}) {
  const opts = {
    paymentIntentId: "pi_test",
    resolution: "FULL",
    amountCents: 11_325,
    itemsSubtotalCents: 10_000,
    shippingAmountCents: 500,
    giftWrappingPriceCents: 0,
    taxAmountCents: 825,
    canReverseTransfer: true,
    ...overrides,
  };
  if (!Object.hasOwn(overrides, "idempotencyKeyBase")) {
    opts.idempotencyKeyBase = refundIdempotencyKeyBase({
      scope: "seller-refund",
      id: "order_1",
      resolution: opts.resolution,
      amountCents: opts.amountCents,
    });
  }
  return opts;
}

function response(params, id, status = null) {
  return { id, object: "refund", created: 1_777_046_400, status, metadata: params.metadata, payment_intent: params.payment_intent, amount: params.amount, currency: "usd" };
}

function accountingEvidence(overrides = {}) {
  return {
    buyerRefundAmountCents: 11_325,
    chargeAmountCents: 11_325,
    originalTransferAmountCents: 10_000,
    expectedTransferReversal: true,
    transferReversalId: null,
    transferReversalAmountCents: null,
    platformFundedRefundCents: null,
    ...overrides,
  };
}

describe("marketplace refunds", () => {
  it("uses one full reverse-transfer refund when the original order included tax", async () => {
    const calls = [];
    const result = await createMarketplaceRefundWithCreator(
      baseOpts(),
      async (params, requestOptions) => {
        calls.push({ params, requestOptions });
        return response(params, "re_full");
      },
    );

    assert.deepEqual(result, {
      primaryRefundId: "re_full",
      refundIds: ["re_full"],
      refundStatuses: [null],
      requiresManualFollowUp: true,
      sellerPortionCents: 10_500,
      taxAmountCents: 825,
      accountingEvidence: accountingEvidence(),
      requiresManualTransferReconciliation: false,
      usedPlatformOnly: false,
    });
    assert.deepEqual(calls, [
      {
        params: {
          payment_intent: "pi_test",
          amount: 11_325,
          reverse_transfer: true,
          expand: ["transfer_reversal"],
        },
        requestOptions: {
          idempotencyKey: "seller-refund:order_1:FULL:11325:full",
        },
      },
    ]);
  });

  it("anchors generation-fenced Order refunds to provider-searchable metadata", async () => {
    const calls = [];
    const claimId = "order_refund_claim_8b0d3dbf-58cc-4c38-9c7b-fbc1d35df79d";
    await createMarketplaceRefundWithCreator(
      baseOpts({
        idempotencyKeyBase: `seller-refund:${claimId}:FULL:11325`,
        claimMetadata: {
          claimId,
          claimGeneration: 7n,
          source: "SELLER",
        },
      }),
      async (params, requestOptions) => {
        calls.push({ params, requestOptions });
        return response(params, "re_claim");
      },
    );

    assert.deepEqual(calls[0]?.params.metadata, {
      grainline_refund_claim_id: claimId,
      grainline_refund_claim_generation: "7",
      grainline_refund_claim_source: "SELLER",
      grainline_refund_idempotency_scope:
        `seller-refund:${claimId}:FULL:11325`,
      grainline_refund_component: "full",
    });
    assert.equal(
      calls[0]?.requestOptions.idempotencyKey,
      `seller-refund:${claimId}:FULL:11325:full`,
    );
  });

  it("rejects provider metadata that does not match the fixed claim scope", async () => {
    await assert.rejects(
      () => createMarketplaceRefundWithCreator(
        baseOpts({
          claimMetadata: {
            claimId:
              "order_refund_claim_8b0d3dbf-58cc-4c38-9c7b-fbc1d35df79d",
            claimGeneration: 1n,
            source: "BLOCKED_CHECKOUT",
          },
        }),
        async () => ({ id: "never" }),
      ),
      /provider metadata is inconsistent/,
    );
  });

  it("anchors Case refunds to provider-searchable claim metadata", async () => {
    const calls = [];
    const claimId =
      "case_resolution_claim_8b0d3dbf-58cc-4c38-9c7b-fbc1d35df79d";
    await createMarketplaceRefundWithCreator(
      baseOpts({
        resolution: "REFUND_FULL",
        idempotencyKeyBase:
          `case-resolve:${claimId}:REFUND_FULL:11325`,
        claimMetadata: {
          claimId,
          source: "CASE",
        },
      }),
      async (params, requestOptions) => {
        calls.push({ params, requestOptions });
        return response(params, "re_caseclaim");
      },
    );

    assert.deepEqual(calls[0]?.params.metadata, {
      grainline_refund_claim_id: claimId,
      grainline_refund_claim_generation: "1",
      grainline_refund_claim_source: "CASE",
      grainline_refund_idempotency_scope:
        `case-resolve:${claimId}:REFUND_FULL:11325`,
      grainline_refund_component: "full",
    });
    assert.equal(
      calls[0]?.requestOptions.idempotencyKey,
      `case-resolve:${claimId}:REFUND_FULL:11325:full`,
    );
  });

  it("rejects Case metadata outside the Case idempotency scope", async () => {
    const claimId =
      "case_resolution_claim_8b0d3dbf-58cc-4c38-9c7b-fbc1d35df79d";
    await assert.rejects(
      () => createMarketplaceRefundWithCreator(
        baseOpts({
          claimMetadata: { claimId, source: "CASE" },
        }),
        async () => ({ id: "never" }),
      ),
      /provider metadata is inconsistent/,
    );
  });

  it("includes gift wrapping in the full reverse-transfer refund amount", async () => {
    const calls = [];
    const result = await createMarketplaceRefundWithCreator(
      baseOpts({ amountCents: 11_825, giftWrappingPriceCents: 500 }),
      async (params, requestOptions) => {
        calls.push({ params, requestOptions });
        return response(params, "re_full");
      },
    );

    assert.deepEqual(result, {
      primaryRefundId: "re_full",
      refundIds: ["re_full"],
      refundStatuses: [null],
      requiresManualFollowUp: true,
      sellerPortionCents: 11_000,
      taxAmountCents: 825,
      accountingEvidence: accountingEvidence({
        buyerRefundAmountCents: 11_825,
        chargeAmountCents: 11_825,
        originalTransferAmountCents: 10_500,
      }),
      requiresManualTransferReconciliation: false,
      usedPlatformOnly: false,
    });
    assert.deepEqual(calls, [
      {
        params: {
          payment_intent: "pi_test",
          amount: 11_825,
          reverse_transfer: true,
          expand: ["transfer_reversal"],
        },
        requestOptions: {
          idempotencyKey: "seller-refund:order_1:FULL:11825:full",
        },
      },
    ]);
  });

  it("uses a platform-only refund when the seller transfer cannot be reversed", async () => {
    const calls = [];
    const result = await createMarketplaceRefundWithCreator(
      baseOpts({ canReverseTransfer: false, reason: "requested_by_customer" }),
      async (params, requestOptions) => {
        calls.push({ params, requestOptions });
        return response(params, "re_platform");
      },
    );

    assert.deepEqual(result, {
      primaryRefundId: "re_platform",
      refundIds: ["re_platform"],
      refundStatuses: [null],
      requiresManualFollowUp: true,
      sellerPortionCents: 0,
      taxAmountCents: 825,
      accountingEvidence: accountingEvidence({
        expectedTransferReversal: false,
        platformFundedRefundCents: 11_325,
      }),
      requiresManualTransferReconciliation: true,
      usedPlatformOnly: true,
    });
    assert.deepEqual(calls, [
      {
        params: {
          payment_intent: "pi_test",
          amount: 11_325,
          reason: "requested_by_customer",
        },
        requestOptions: {
          idempotencyKey: "seller-refund:order_1:FULL:11325:platform",
        },
      },
    ]);
  });

  it("does not split partial refunds even when the original order included tax", async () => {
    const calls = [];
    const result = await createMarketplaceRefundWithCreator(
      baseOpts({
        resolution: "PARTIAL",
        amountCents: 1_200,
        reason: "requested_by_customer",
      }),
      async (params, requestOptions) => {
        calls.push({ params, requestOptions });
        return {
          ...response(params, "re_partial"),
          transfer_reversal: {
            id: "trr_partial",
            object: "transfer_reversal",
            amount: 1_060,
            currency: "usd",
          },
        };
      },
    );

    assert.deepEqual(result, {
      primaryRefundId: "re_partial",
      refundIds: ["re_partial"],
      refundStatuses: [null],
      requiresManualFollowUp: true,
      sellerPortionCents: 1_200,
      taxAmountCents: 0,
      accountingEvidence: accountingEvidence({
        buyerRefundAmountCents: 1_200,
        transferReversalId: "trr_partial",
        transferReversalAmountCents: 1_060,
        platformFundedRefundCents: 140,
      }),
      requiresManualTransferReconciliation: false,
      usedPlatformOnly: false,
    });
    assert.deepEqual(calls, [
      {
        params: {
          payment_intent: "pi_test",
          amount: 1_200,
          reverse_transfer: true,
          expand: ["transfer_reversal"],
          reason: "requested_by_customer",
        },
        requestOptions: {
          idempotencyKey: "seller-refund:order_1:PARTIAL:1200:seller",
        },
      },
    ]);
  });

  it("keeps string-only transfer reversal evidence when Stripe does not expand the object", async () => {
    const result = await createMarketplaceRefundWithCreator(
      baseOpts({
        resolution: "PARTIAL",
        amountCents: 1_200,
      }),
      async (params) => {
        return {
          ...response(params, "re_partial"),
          transfer_reversal: "trr_partial",
        };
      },
    );

    assert.deepEqual(result.accountingEvidence, accountingEvidence({
      buyerRefundAmountCents: 1_200,
      transferReversalId: "trr_partial",
    }));
  });

  it("uses a single platform-funded refund without manual seller reconciliation for full tax-only refunds", async () => {
    const calls = [];
    const result = await createMarketplaceRefundWithCreator(
      baseOpts({
        amountCents: 825,
        itemsSubtotalCents: 0,
        shippingAmountCents: 0,
      }),
      async (params, requestOptions) => {
        calls.push({ params, requestOptions });
        return response(params, "re_taxonly");
      },
    );

    assert.deepEqual(result, {
      primaryRefundId: "re_taxonly",
      refundIds: ["re_taxonly"],
      refundStatuses: [null],
      requiresManualFollowUp: true,
      sellerPortionCents: 0,
      taxAmountCents: 825,
      accountingEvidence: accountingEvidence({
        buyerRefundAmountCents: 825,
        chargeAmountCents: 825,
        originalTransferAmountCents: 0,
        expectedTransferReversal: false,
        platformFundedRefundCents: 825,
      }),
      requiresManualTransferReconciliation: false,
      usedPlatformOnly: true,
    });
    assert.deepEqual(calls, [
      {
        params: {
          payment_intent: "pi_test",
          amount: 825,
        },
        requestOptions: {
          idempotencyKey: "seller-refund:order_1:FULL:825:tax-only",
        },
      },
    ]);
  });

  it("rejects zero or negative refund amounts before calling Stripe", async () => {
    let calls = 0;

    await assert.rejects(
      () =>
        createMarketplaceRefundWithCreator(
          baseOpts({
            amountCents: 0,
            idempotencyKeyBase: "seller-refund:order_1:FULL:1",
          }),
          async () => {
            calls += 1;
            return { id: "never" };
          },
        ),
      /Refund amount must be positive/,
    );
    assert.equal(calls, 0);
  });

  it("requires scoped refund idempotency bases that include resolution and amount", async () => {
    assert.equal(
      refundIdempotencyKeyBase({
        scope: "seller-refund",
        id: "order_1",
        resolution: "PARTIAL",
        amountCents: 1200,
      }),
      "seller-refund:order_1:PARTIAL:1200",
    );
    assert.equal(
      refundIdempotencyKeyBase({
        scope: "blocked-checkout-refund",
        id: "cs_test_123",
        resolution: "FULL",
        amountCents: 2400,
      }),
      "blocked-checkout-refund:cs_test_123:FULL:2400",
    );

    await assert.rejects(
      () =>
        createMarketplaceRefundWithCreator(
          baseOpts({ idempotencyKeyBase: "refund:order_1" }),
          async () => ({ id: "never" }),
        ),
      /idempotency key base/,
    );
    await assert.rejects(
      () =>
        createMarketplaceRefundWithCreator(
          baseOpts({
            resolution: "PARTIAL",
            amountCents: 1200,
            idempotencyKeyBase: "seller-refund:order_1:FULL:1200",
          }),
          async () => ({ id: "never" }),
        ),
      /match the refund resolution and amount/,
    );

    assert.throws(
      () =>
        refundIdempotencyKeyBase({
          scope: "case-resolve",
          id: "case/unsafe",
          resolution: "REFUND_FULL",
          amountCents: 825,
        }),
      /unsupported characters/,
    );
  });

  it("rejects refund amounts above the order total before calling Stripe", async () => {
    let calls = 0;

    await assert.rejects(
      () =>
        createMarketplaceRefundWithCreator(
          baseOpts({ amountCents: 11_326 }),
          async () => {
            calls += 1;
            return { id: "never" };
          },
        ),
      /Refund amount exceeds order total/,
    );
    assert.equal(calls, 0);
  });

  it("does not treat immediately failed Stripe refund responses as issued refunds", async () => {
    await assert.rejects(
      () =>
        createMarketplaceRefundWithCreator(baseOpts(), async (params) => {
          return response(params, "re_failed", "failed");
        }),
      /returned failed status/,
    );

    await assert.rejects(
      () =>
        createMarketplaceRefundWithCreator(baseOpts(), async (params) => {
          return response(params, "re_canceled", "canceled");
        }),
      /returned canceled status/,
    );
  });

  it("surfaces pending Stripe refund statuses for manual follow-up without dropping the refund id", async () => {
    const result = await createMarketplaceRefundWithCreator(
      baseOpts(),
      async (params) => {
        return response(params, "re_pending", "pending");
      },
    );

    assert.equal(result.primaryRefundId, "re_pending");
    assert.deepEqual(result.refundStatuses, ["pending"]);
    assert.equal(result.requiresManualFollowUp, true);
  });
});
