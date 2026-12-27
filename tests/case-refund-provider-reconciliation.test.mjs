import assert from "node:assert/strict";
import { describe, it } from "node:test";

const {
  inspectCaseRefundProviderEffect,
  isCaseRefundProviderReconciliationRequiredError,
  resolveCaseRefundProviderOutcome,
} = await import("../src/lib/caseRefundProviderReconciliation.ts");

const claimId =
  "case_resolution_claim_8b0d3dbf-58cc-4c38-9c7b-fbc1d35df79d";

function prepared(overrides = {}) {
  return {
    claimId,
    caseId: "case_1",
    orderId: "order_1",
    buyerUserId: "buyer_1",
    sellerUserId: "seller_1",
    resolution: "REFUND_FULL",
    refundAmountCents: 1325,
    currency: "usd",
    stockRestorePlan: [],
    status: "RECONCILIATION_REQUIRED",
    idempotencyScope:
      `case-resolve:${claimId}:REFUND_FULL:1325`,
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

function metadata(input = prepared()) {
  return {
    grainline_refund_claim_id: input.claimId,
    grainline_refund_claim_generation: "1",
    grainline_refund_claim_source: "CASE",
    grainline_refund_idempotency_scope: input.idempotencyScope,
    grainline_refund_component: "full",
  };
}

function refund(overrides = {}) {
  return {
    id: "re_case_claim",
    object: "refund",
    amount: 1325,
    currency: "usd",
    payment_intent: "pi_claim",
    status: "succeeded",
    created: 1_777_046_400,
    metadata: metadata(),
    transfer_reversal: {
      id: "trr_case_claim",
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

async function rejectsReconciliationRequired(promise, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(
      isCaseRefundProviderReconciliationRequiredError(error),
      true,
    );
    assert.match(error.message, pattern);
    return true;
  });
}

describe("Case refund provider reconciliation", () => {
  it("classifies a complete scan with no exact claim metadata as absent", async () => {
    const fake = client([{
      data: [refund({ id: "re_other", amount: 100, metadata: {} })],
      has_more: false,
    }]);
    const result = await inspectCaseRefundProviderEffect(prepared(), {
      client: fake,
      now: new Date("2026-08-24T12:00:00.000Z"),
      providerAuthorizedAtSeconds: 1_777_046_000,
    });
    assert.equal(result.disposition, "ABSENT");
    assert.equal(result.providerResult, null);
    assert.match(result.providerEvidenceSha256, /^[0-9a-f]{64}$/);
  });

  it("retrieves one exact usable Case refund", async () => {
    const fake = client([{ data: [refund()], has_more: false }]);
    const result = await inspectCaseRefundProviderEffect(prepared(), {
      client: fake,
      providerAuthorizedAtSeconds: 1_777_046_000,
    });
    assert.equal(result.disposition, "USABLE_REFUND");
    assert.deepEqual(result.providerResult, {
      primaryRefundId: "re_case_claim",
      refundIds: ["re_case_claim"],
      refundStatuses: ["succeeded"],
      accountingEvidence: {
        transferReversalId: "trr_case_claim",
        transferReversalAmountCents: 1175,
      },
      requiresManualTransferReconciliation: false,
      requiresManualFollowUp: false,
    });
    assert.deepEqual(fake.calls[1], {
      operation: "retrieve",
      id: "re_case_claim",
      params: { expand: ["transfer_reversal"] },
    });
  });

  it("does not create an unfinishable seller-wide reconciliation hold for a partial seller refund", async () => {
    const partial = prepared({
      resolution: "REFUND_PARTIAL",
      refundAmountCents: 500,
      idempotencyScope: `case-resolve:${claimId}:REFUND_PARTIAL:500`,
    });
    const partialRefund = refund({
      amount: 500,
      metadata: {
        ...metadata(partial),
        grainline_refund_component: "seller",
      },
      transfer_reversal: {
        id: "trr_partial",
        object: "transfer_reversal",
        amount: 0,
        currency: "usd",
      },
    });
    const result = await inspectCaseRefundProviderEffect(partial, {
      client: client([{ data: [partialRefund], has_more: false }], partialRefund),
      providerAuthorizedAtSeconds: 1_777_046_000,
    });
    assert.equal(result.disposition, "USABLE_REFUND");
    assert.equal(result.providerResult.requiresManualTransferReconciliation, false);
    assert.equal(result.providerResult.accountingEvidence.transferReversalAmountCents, 0);
  });

  it("fails closed on duplicate, drifted, or plausible untagged evidence", async () => {
    await rejectsReconciliationRequired(
      inspectCaseRefundProviderEffect(prepared(), {
        client: client([{
          data: [refund(), refund({ id: "re_duplicate" })],
          has_more: false,
        }]),
        providerAuthorizedAtSeconds: 1_777_046_000,
      }),
      /multiple refunds/,
    );
    await rejectsReconciliationRequired(
      inspectCaseRefundProviderEffect(prepared(), {
        client: client(
          [{ data: [refund()], has_more: false }],
          refund({ amount: 1324 }),
        ),
        providerAuthorizedAtSeconds: 1_777_046_000,
      }),
      /evidence drifted/,
    );
    await rejectsReconciliationRequired(
      inspectCaseRefundProviderEffect(prepared(), {
        client: client([{
          data: [refund({ id: "re_legacy", metadata: {} })],
          has_more: false,
        }]),
        providerAuthorizedAtSeconds: 1_777_046_000,
      }),
      /plausible untagged Case refund/,
    );
  });

  it("classifies terminal no-effect and rejects terminal reversal evidence", async () => {
    const terminal = refund({ status: "failed", transfer_reversal: null });
    const result = await inspectCaseRefundProviderEffect(prepared(), {
      client: client([{ data: [terminal], has_more: false }], terminal),
      providerAuthorizedAtSeconds: 1_777_046_000,
    });
    assert.equal(result.disposition, "TERMINAL_NO_EFFECT");

    const terminalWithReversal = refund({ status: "failed" });
    await rejectsReconciliationRequired(
      inspectCaseRefundProviderEffect(prepared(), {
        client: client(
          [{ data: [terminalWithReversal], has_more: false }],
          terminalWithReversal,
        ),
        providerAuthorizedAtSeconds: 1_777_046_000,
      }),
      /retains transfer-reversal evidence/,
    );
  });

  it("paginates by cursor and preserves raw provider failures", async () => {
    const fake = client([
      {
        data: [refund({ id: "re_page_1", amount: 100, metadata: {} })],
        has_more: true,
      },
      { data: [], has_more: false },
    ]);
    const result = await inspectCaseRefundProviderEffect(prepared(), {
      client: fake,
      providerAuthorizedAtSeconds: 1_777_046_000,
    });
    assert.equal(result.disposition, "ABSENT");
    assert.equal(fake.calls[1].params.starting_after, "re_page_1");

    const providerError = new Error("Stripe connection reset");
    await assert.rejects(
      inspectCaseRefundProviderEffect(prepared(), {
        client: {
          async list() {
            throw providerError;
          },
          async retrieve() {
            throw new Error("retrieve should not run");
          },
        },
        providerAuthorizedAtSeconds: 1_777_046_000,
      }),
      (error) => {
        assert.equal(error, providerError);
        assert.equal(
          isCaseRefundProviderReconciliationRequiredError(error),
          false,
        );
        return true;
      },
    );
  });

  it("maps a definitive create rejection to reconciliation and preserves transient failures", async () => {
    const definitive = {
      type: "StripeCardError",
      statusCode: 402,
    };
    await rejectsReconciliationRequired(
      resolveCaseRefundProviderOutcome(
        "staff_1",
        prepared({ action: "prepared", status: "PROVIDER_PENDING" }),
        {
          async createRefund() {
            throw definitive;
          },
        },
      ),
      /definitively rejected the Case refund request/,
    );

    const transient = new Error("Stripe connection reset");
    await assert.rejects(
      resolveCaseRefundProviderOutcome(
        "staff_1",
        prepared({ action: "prepared", status: "PROVIDER_PENDING" }),
        {
          async createRefund() {
            throw transient;
          },
        },
      ),
      (error) => error === transient,
    );
  });
});

describe("Refund evidence integrity", () => {
  const inspect = (pages, retrieved) => inspectCaseRefundProviderEffect(prepared(), {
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
