import assert from "node:assert/strict";
import { describe, it } from "node:test";

const clockClient = {
  $queryRaw: async () => [{ provider_authorized_at: new Date(), creation_allowed: true }],
};

const {
  inspectOrderRefundProviderEffect,
  isOrderRefundProviderReconciliationRequiredError,
  resolveOrderRefundProviderOutcome,
} = await import(
  "../src/lib/orderRefundProviderReconciliation.ts"
);

async function rejectsReconciliationRequired(promise, messagePattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(
      isOrderRefundProviderReconciliationRequiredError(error),
      true,
    );
    assert.match(error.message, messagePattern);
    return true;
  });
}

function claim(overrides = {}) {
  return {
    claimId: "order_refund_claim_8b0d3dbf-58cc-4c38-9c7b-fbc1d35df79d",
    claimGeneration: 3n,
    source: "SELLER",
    sourceId: "seller-user",
    sourceGeneration: null,
    idempotencyScope:
      "seller-refund:order_refund_claim_8b0d3dbf-58cc-4c38-9c7b-fbc1d35df79d:FULL:1325",
    refundAmountCents: 1325,
    currency: "usd",
    paymentIntentId: "pi_claim",
    itemsSubtotalCents: 1000,
    shippingAmountCents: 200,
    giftWrappingPriceCents: 25,
    taxAmountCents: 100,
    canReverseTransfer: true,
    action: "replay",
    ...overrides,
  };
}

function metadata(input = claim()) {
  return {
    grainline_refund_claim_id: input.claimId,
    grainline_refund_claim_generation: input.claimGeneration.toString(),
    grainline_refund_claim_source: input.source,
    grainline_refund_idempotency_scope: input.idempotencyScope,
    grainline_refund_component: "full",
  };
}

function refund(overrides = {}) {
  return {
    id: "re_claim",
    object: "refund",
    balance_transaction: null,
    source_transfer_reversal: null,
    amount: 1325,
    currency: "usd",
    payment_intent: "pi_claim",
    status: "succeeded",
    created: 1_777_046_400,
    metadata: metadata(),
    transfer_reversal: {
      id: "trr_claim",
      object: "transfer_reversal",
      amount: 1175,
      currency: "usd",
    },
    ...overrides,
  };
}

function client(pages, retrieved = refund()) {
  let pageIndex = 0;
  const calls = [];
  return {
    calls,
    async list(params) {
      calls.push({ operation: "list", params });
      return pages[pageIndex++];
    },
    async retrieve(id, params) {
      calls.push({ operation: "retrieve", id, params });
      return retrieved;
    },
  };
}

describe("Order refund provider reconciliation", () => {
  it("binds a second staff check to the evidence without freezing the audit clock", async () => {
    const check = (seconds, match = refund()) => inspectOrderRefundProviderEffect(claim(), {
      client: client([{ data: [match], has_more: false }], match),
      now: new Date(seconds * 1000), providerAuthorizedAtSeconds: 1_777_046_000, forStaffReview: true,
    });
    const first = await check(1_777_046_500);
    const again = await check(1_777_046_560);
    assert.match(first.reviewDigest, /^[a-f0-9]{64}$/);
    assert.equal(first.reviewDigest, again.reviewDigest);
    assert.notEqual(first.providerEvidenceSha256, again.providerEvidenceSha256);
    assert.notEqual(first.reviewDigest, (await check(1_777_046_560, refund({ status: "pending" }))).reviewDigest);
    assert.notEqual(first.reviewDigest, (await check(1_777_046_560, refund({ id: "re_other" }))).reviewDigest);
  });

  it("classifies a complete bounded scan with only a separate clean failure as absent", async () => {
    const fake = client([{
      data: [refund({ id: "re_other", amount: 100, metadata: {}, status: "failed", transfer_reversal: null })],
      has_more: false,
    }]);
    const result = await inspectOrderRefundProviderEffect(claim(), {
      client: fake,
      now: new Date("2026-08-24T12:00:00.000Z"),
      providerAuthorizedAtSeconds: 1_777_046_000,
    });

    assert.equal(result.disposition, "ABSENT");
    assert.equal(result.providerResult, null);
    assert.match(result.providerEvidenceSha256, /^[0-9a-f]{64}$/);
    assert.equal(fake.calls.length, 1);
  });

  it("retrieves and returns one exact usable provider effect", async () => {
    const fake = client([{ data: [refund()], has_more: false }]);
    const result = await inspectOrderRefundProviderEffect(claim(), {
      client: fake,
      now: new Date("2026-08-24T12:00:00.000Z"),
      providerAuthorizedAtSeconds: 1_777_046_000,
    });

    assert.equal(result.disposition, "USABLE_REFUND");
    assert.deepEqual(result.providerResult, {
      primaryRefundId: "re_claim",
      refundIds: ["re_claim"],
      refundStatuses: ["succeeded"],
      accountingEvidence: {
        transferReversalId: "trr_claim",
        transferReversalAmountCents: 1175,
      },
    });
    assert.deepEqual(fake.calls[1], {
      operation: "retrieve",
      id: "re_claim",
      params: { expand: ["transfer_reversal"] },
    });
  });

  it("digests the retrieved status and transfer-reversal evidence, not the list snapshot", async () => {
    const listed = refund({ status: "pending", transfer_reversal: null });
    const first = await inspectOrderRefundProviderEffect(claim(), {
      client: client(
        [{ data: [listed], has_more: false }],
        refund({ status: "succeeded" }),
      ),
      now: new Date("2026-08-24T12:00:00.000Z"),
      providerAuthorizedAtSeconds: 1_777_046_000,
    });
    const second = await inspectOrderRefundProviderEffect(claim(), {
      client: client(
        [{ data: [listed], has_more: false }],
        refund({
          status: "pending",
          transfer_reversal: {
            id: "trr_other",
            object: "transfer_reversal",
            amount: 1100,
            currency: "usd",
          },
        }),
      ),
      now: new Date("2026-08-24T12:00:00.000Z"),
      providerAuthorizedAtSeconds: 1_777_046_000,
    });
    assert.notEqual(
      first.providerEvidenceSha256,
      second.providerEvidenceSha256,
    );
  });

  it("classifies a failed exact refund as terminal no-effect evidence", async () => {
    const exact = refund({ status: "failed", transfer_reversal: null });
    const fake = client([{ data: [exact], has_more: false }], exact);
    const result = await inspectOrderRefundProviderEffect(claim(), {
      client: fake,
      providerAuthorizedAtSeconds: 1_777_046_000,
    });
    assert.equal(result.disposition, "TERMINAL_NO_EFFECT");
    assert.equal(result.providerResult, null);
  });

  it("fails closed when a terminal refund retains Connect reversal evidence", async () => {
    const exact = refund({ status: "failed" });
    await rejectsReconciliationRequired(
      inspectOrderRefundProviderEffect(claim(), {
        client: client([{ data: [exact], has_more: false }], exact),
        providerAuthorizedAtSeconds: 1_777_046_000,
      }),
      /retains transfer-reversal evidence/,
    );
  });

  it("binds absence evidence to every scanned refund identity", async () => {
    const first = await inspectOrderRefundProviderEffect(claim(), {
      providerAuthorizedAtSeconds: 1_700_000_000,
      now: new Date(1_700_000_100_000),
      client: client([{
          data: [refund({
            id: "re_unrelateda",
            amount: 100,
            created: 1_699_000_000,
            status: "failed",
            transfer_reversal: null,
            metadata: {},
          })],
          has_more: false,
      }]),
    });
    const second = await inspectOrderRefundProviderEffect(claim(), {
      providerAuthorizedAtSeconds: 1_700_000_000,
      now: new Date(1_700_000_100_000),
      client: client([{
          data: [refund({
            id: "re_unrelatedb",
            amount: 100,
            created: 1_699_000_000,
            status: "failed",
            transfer_reversal: null,
            metadata: {},
          })],
          has_more: false,
      }]),
    });

    assert.equal(first.disposition, "ABSENT");
    assert.equal(second.disposition, "ABSENT");
    assert.notEqual(
      first.providerEvidenceSha256,
      second.providerEvidenceSha256,
    );
  });

  it("fails closed on duplicate claim metadata or canonical drift", async () => {
    const first = refund();
    await rejectsReconciliationRequired(
      inspectOrderRefundProviderEffect(claim(), {
        client: client([{
          data: [first, refund({ id: "re_duplicate" })],
          has_more: false,
        }]),
        providerAuthorizedAtSeconds: 1_777_046_000,
      }),
      /multiple refunds/,
    );
    await rejectsReconciliationRequired(
      inspectOrderRefundProviderEffect(claim(), {
        client: client(
          [{ data: [first], has_more: false }],
          refund({ amount: 1324 }),
        ),
        providerAuthorizedAtSeconds: 1_777_046_000,
      }),
      /evidence drifted/,
    );
    await rejectsReconciliationRequired(
      inspectOrderRefundProviderEffect(claim(), {
        client: client(
          [{ data: [first], has_more: false }],
          refund({
            metadata: {
              ...metadata(),
              grainline_refund_component: "caller-selected",
            },
          }),
        ),
        providerAuthorizedAtSeconds: 1_777_046_000,
      }),
      /evidence drifted/,
    );
  });

  it("fails closed on a plausible pre-metadata refund in the provider window", async () => {
    const plausibleLegacy = refund({
      id: "re_legacy",
      metadata: {},
      created: 1_777_046_100,
    });
    await rejectsReconciliationRequired(
      inspectOrderRefundProviderEffect(claim(), {
        client: client([{ data: [plausibleLegacy], has_more: false }]),
        providerAuthorizedAtSeconds: 1_777_046_000,
      }),
      /plausible untagged refund/,
    );
    const oldLegacy = refund({
      id: "re_old",
      metadata: {},
      created: 1_777_000_000,
    });
    await rejectsReconciliationRequired(
      inspectOrderRefundProviderEffect(claim(), {
        client: client([{ data: [oldLegacy], has_more: false }]),
        providerAuthorizedAtSeconds: 1_777_046_000,
      }),
      /Another refund/,
    );
  });

  it("paginates by provider cursor and fails closed at the scan bound", async () => {
    const fake = client([
      { data: [refund({ id: "re_page1", amount: 100, metadata: {}, status: "failed", transfer_reversal: null })], has_more: true },
      { data: [refund({ id: "re_page2", amount: 100, metadata: {}, status: "failed", transfer_reversal: null })], has_more: false },
    ]);
    const result = await inspectOrderRefundProviderEffect(claim(), {
      client: fake,
      providerAuthorizedAtSeconds: 1_777_046_000,
    });
    assert.equal(result.disposition, "ABSENT");
    assert.equal(fake.calls[1].params.starting_after, "re_page1");

    const endless = client(Array.from({ length: 20 }, (_, index) => ({
      data: [refund({ id: `re_page${index}`, amount: 100, metadata: {}, status: "failed", transfer_reversal: null })],
      has_more: true,
    })));
    await rejectsReconciliationRequired(
      inspectOrderRefundProviderEffect(claim(), {
        client: endless,
        providerAuthorizedAtSeconds: 1_777_046_000,
      }),
      /exceeded its bounded scan/,
    );
  });

  it("does not convert a transient provider read failure into manual reconciliation", async () => {
    const providerError = new Error("Stripe connection reset");
    const fake = {
      async list() {
        throw providerError;
      },
      async retrieve() {
        throw new Error("retrieve should not run");
      },
    };

    await assert.rejects(
      inspectOrderRefundProviderEffect(claim(), {
        client: fake,
        providerAuthorizedAtSeconds: 1_777_046_000,
      }),
      (error) => {
        assert.equal(error, providerError);
        assert.equal(
          isOrderRefundProviderReconciliationRequiredError(error),
          false,
        );
        return true;
      },
    );
  });

  it("maps a definitive create rejection to reconciliation and preserves transient failures", async () => {
    const definitive = {
      type: "StripeInvalidRequestError",
      statusCode: 400,
    };
    await rejectsReconciliationRequired(
      resolveOrderRefundProviderOutcome(claim({ action: "claimed" }), {
        clockClient,
        async createRefund() {
          throw definitive;
        },
      }),
      /definitively rejected the refund request/,
    );

    const transient = new Error("Stripe connection reset");
    await assert.rejects(
      resolveOrderRefundProviderOutcome(claim({ action: "claimed" }), {
        clockClient,
        async createRefund() {
          throw transient;
        },
      }),
      (error) => error === transient,
    );
  });
});
