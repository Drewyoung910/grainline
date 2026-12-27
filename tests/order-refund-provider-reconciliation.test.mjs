import assert from "node:assert/strict";
import { describe, it } from "node:test";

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
  it("classifies a complete bounded scan with no exact claim metadata as absent", async () => {
    const fake = client([{
      data: [refund({ id: "re_other", amount: 100, metadata: {} })],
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
            id: "re_unrelated_a",
            amount: 100,
            created: 1_699_000_000,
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
            id: "re_unrelated_b",
            amount: 100,
            created: 1_699_000_000,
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
    const oldResult = await inspectOrderRefundProviderEffect(claim(), {
      client: client([{ data: [oldLegacy], has_more: false }]),
      providerAuthorizedAtSeconds: 1_777_046_000,
    });
    assert.equal(oldResult.disposition, "ABSENT");
  });

  it("paginates by provider cursor and fails closed at the scan bound", async () => {
    const fake = client([
      { data: [refund({ id: "re_page_1", amount: 100, metadata: {} })], has_more: true },
      { data: [], has_more: false },
    ]);
    const result = await inspectOrderRefundProviderEffect(claim(), {
      client: fake,
      providerAuthorizedAtSeconds: 1_777_046_000,
    });
    assert.equal(result.disposition, "ABSENT");
    assert.equal(fake.calls[1].params.starting_after, "re_page_1");

    const endless = client(Array.from({ length: 20 }, (_, index) => ({
      data: [refund({ id: `re_page_${index}`, amount: 100, metadata: {} })],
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
        async createRefund() {
          throw definitive;
        },
      }),
      /definitively rejected the refund request/,
    );

    const transient = new Error("Stripe connection reset");
    await assert.rejects(
      resolveOrderRefundProviderOutcome(claim({ action: "claimed" }), {
        async createRefund() {
          throw transient;
        },
      }),
      (error) => error === transient,
    );
  });
});

describe("Refund evidence integrity", () => {
  const inspect = (pages, retrieved) => inspectOrderRefundProviderEffect(claim(), {
    client: client(pages, retrieved),
    providerAuthorizedAtSeconds: 1_777_046_000,
  });
  const unrelated = refund({ metadata: {}, amount: 100 });
  const one = (row) => [{ data: [row], has_more: false }];

  it("does not infer absence from incomplete pagination", async () => {
    for (const pages of [
      [{ data: [] }],
      [{ data: [], has_more: null }],
      [{ data: [unrelated], has_more: true }, ...one(unrelated)],
      [{ data: Array.from({ length: 101 }, (_, i) => ({ ...unrelated, id: 're_' + i })), has_more: false }],
    ]) {
      await rejectsReconciliationRequired(inspect(pages), /scan/);
    }
  });

  it("does not discard malformed or wrong-payment rows as unrelated", async () => {
    for (const drift of [
      { payment_intent: "pi_another" }, { created: undefined }, { id: "" },
      { amount: null }, { currency: "eur" }, { object: "charge" },
    ]) {
      await rejectsReconciliationRequired(inspect(one({ ...unrelated, ...drift })), /scan/);
    }
  });

  it("ties the retrieved evidence to the exact listed refund, even for terminal outcomes", async () => {
    for (const drift of [
      { id: "re_wrong" }, { id: "re_wrong", status: "failed", transfer_reversal: null },
      { created: undefined }, { created: 1_777_046_401 }, { object: "charge" },
      { metadata: { ...metadata(), grainline_refund_component: "platform" } },
    ]) {
      await rejectsReconciliationRequired(inspect(one(refund()), refund(drift)), /evidence drifted/);
    }
  });

  it("rejects contradictory list evidence even if retrieval looks valid", async () => {
    await rejectsReconciliationRequired(inspect(one(refund({ amount: 100 })), refund()), /evidence drifted/);
  });

  it("does not infer no effect for a failed refund when the listed reversal disappears", async () => {
    await rejectsReconciliationRequired(
      inspect(one(refund({ transfer_reversal: refund().transfer_reversal.id })), refund({ status: "failed", transfer_reversal: null })),
      /evidence drifted/,
    );
  });

  const listed = refund({ charge: "ch_claim" });
  for (const [field, change] of Object.entries({
    id: { transfer_reversal: { ...listed.transfer_reversal, id: "trr_other" } },
    amount: { transfer_reversal: { ...listed.transfer_reversal, amount: 1174 } },
    currency: { transfer_reversal: { ...listed.transfer_reversal, currency: "eur" } },
    charge: { charge: { id: "ch_other" } },
  })) {
    it(`refuses a changed refund or reversal ${field} across retrieval`, async () => {
      await rejectsReconciliationRequired(inspect(one(listed), { ...listed, ...change }), /evidence drifted/);
    });
  }

  it("keeps a known source reversal attached across retrieval", async () => {
    const listed = refund({ transfer_reversal: null, source_transfer_reversal: "trr_source" });
    await rejectsReconciliationRequired(
      inspect(one(listed), { ...listed, source_transfer_reversal: null }), /evidence drifted/,
    );
  });

  it("accepts expansion of the same charge and transfer reversal", async () => {
    const listed = refund({ charge: "ch_claim", transfer_reversal: refund().transfer_reversal.id });
    const result = await inspect(one(listed), refund({ charge: { id: "ch_claim" } }));
    assert.equal(result.disposition, "USABLE_REFUND");
    assert.equal(result.providerResult.accountingEvidence.transferReversalAmountCents, 1175);
  });

  it("permits a pending refund to settle between list and retrieval", async () => {
    const result = await inspect(one(refund({ status: "pending", transfer_reversal: null })),
      refund({ payment_intent: { id: "pi_claim" } }));
    assert.equal(result.disposition, "USABLE_REFUND");
    assert.deepEqual(result.providerResult.refundStatuses, ["succeeded"]);
  });
});
