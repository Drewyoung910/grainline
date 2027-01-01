import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as marketplace from "../src/lib/marketplaceRefunds.ts";
import * as errors from "../src/lib/stripeRefundProviderErrors.ts";
import * as scan from "../src/lib/refundProviderScan.ts";

// Deciding "Stripe has no refund yet" allows a new one, so every doubt must stop.
class Stop extends Error {}
const T0 = 1_800_000_000;
const clone = value => structuredClone(value);

const base = (n = 1, extra = {}) => ({ id: "re_" + n, object: "refund", payment_intent: "pi_1", currency: "usd", amount: 1000,
  created: T0, charge: "ch_1", status: "succeeded", transfer_reversal: null, source_transfer_reversal: null, metadata: {}, ...extra });
const ours = { claim: "yes", grainline_refund_claim_id: "claim", grainline_refund_idempotency_scope: "scope", grainline_refund_component: "full" };
function runScan(pages, retrieved, label = "refund") {
  const log = { list: [], retrieve: [], validated: [] };
  const queue = [...pages];
  const client = {
    list: async params => { log.list.push(params); const next = queue.shift(); if (next instanceof Error) throw next; return next; },
    retrieve: async (...args) => { log.retrieve.push(args); return typeof retrieved === "function" ? retrieved() : retrieved; },
  };
  return { log, result: scan.scanRefundProvider({ client, label, claimId: "claim", idempotencyScope: "scope", paymentIntentId: "pi_1", currency: "usd",
    refundAmountCents: 1000, providerAuthorizedAtSeconds: T0, matchesClaim: m => m?.claim === "yes", validateMatch: r => log.validated.push(r), reconciliationError: Stop }) };
}
const page = (data, has_more = false) => ({ data, has_more });

test("only a complete list with nothing suspicious proves there is no refund", async () => {
  const other = base(1, { amount: 400 });
  const older = base(2, { created: T0 - 301 });
  const { log, result } = runScan([page([other], true), page([older])]);
  assert.deepEqual(await result, { scannedPageCount: 2, scannedObjectCount: 2, scannedRefunds: [other, older], retrievedMatch: null });
  assert.deepEqual(log.list, [{ payment_intent: "pi_1", limit: 100 }, { payment_intent: "pi_1", limit: 100, starting_after: "re_1" }]);
  assert.deepEqual(log.retrieve, []);
  // The payment can come back as an object, and Stripe's currency in any case.
  await runScan([page([base(1, { amount: 400, payment_intent: { id: "pi_1" }, currency: "USD" })])]).result;
});

test("an incomplete or endless list stops instead of counting as no refund", async () => {
  const many = Array.from({ length: 101 }, (_, i) => base(i, { amount: 1 }));
  for (const bad of [undefined, {}, page("x"), page(many), { data: [] }, { data: [], has_more: "no" }, page([], true)]) {
    await assert.rejects(runScan([bad]).result, Stop);
  }
  let n = 0;
  const endless = runScan(Array.from({ length: 30 }, () => page([base(++n, { amount: 1 })], true)));
  await assert.rejects(endless.result, /bounded scan/);
  assert.equal(endless.log.list.length, 20);
  // A dropped connection is passed on as it is, so it stays retryable.
  await assert.rejects(runScan([new Error("offline")]).result, error => !(error instanceof Stop) && error.message === "offline");
});

test("malformed, foreign or repeated refunds stop the scan", async () => {
  for (const change of [{ object: "charge" }, { id: 5 }, { id: " " }, { payment_intent: "pi_2" }, { payment_intent: null }, { payment_intent: { id: "pi_2" } },
    { currency: null }, { currency: "cad" }, { amount: 1.5 }, { amount: 0 }, { created: 1.5 }, { created: 0 }]) {
    await assert.rejects(runScan([page([base(1, { amount: 400, ...change })])]).result, /Invalid or repeated/, JSON.stringify(change));
  }
  await assert.rejects(runScan([page([null])]).result, /Invalid or repeated/);
  await assert.rejects(runScan([page([base(1, { amount: 400 })], true), page([base(1, { amount: 400 })])]).result, /Invalid or repeated/);
});

test("a refund that could be ours but is not marked as ours stops everything", async () => {
  for (const metadata of [{ grainline_refund_claim_id: "claim" }, { grainline_refund_idempotency_scope: "scope" }]) {
    await assert.rejects(runScan([page([base(1, { amount: 400, metadata })])]).result, /drifted/);
  }
  for (const created of [T0 - 300, T0, T0 + 86_400]) {
    await assert.rejects(runScan([page([base(1, { created, metadata: null })])], undefined, "Case refund").result, /plausible untagged Case refund/);
  }
});

test("our refund is read again, and may gain details but never change them", async () => {
  const listed = base(1, { metadata: ours, transfer_reversal: { id: "trr_1", amount: 950, currency: "usd" }, source_transfer_reversal: "trr_2" });
  const same = runScan([page([base(9, { amount: 400 }), listed])], clone(listed));
  assert.deepEqual((await same.result).retrievedMatch, listed);
  assert.deepEqual(same.log.retrieve, [["re_1", { expand: ["transfer_reversal"] }]]);
  assert.equal(same.log.validated.length, 2, "checked both when listed and when read again");
  // Newly filled in, or the same reference in its longer form.
  const early = base(1, { metadata: ours, charge: null });
  assert.ok((await runScan([page([early])], { ...clone(listed), metadata: ours }).result).retrievedMatch);
  assert.ok((await runScan([page([base(1, { metadata: ours, transfer_reversal: "trr_1" })])], { ...clone(listed), charge: { id: "ch_1" } }).result).retrievedMatch);
  assert.ok((await runScan([page([base(1, { metadata: ours, charge: { id: "ch_1" } })])], clone(listed)).result).retrievedMatch);

  for (const change of [{ object: "x" }, { id: "re_2" }, { created: T0 + 1 }, { currency: null }, { charge: "ch_2" }, { charge: null }, { charge: { id: "ch_2" } },
    { transfer_reversal: null }, { transfer_reversal: "trr_1" }, { transfer_reversal: { id: "trr_9", amount: 950, currency: "usd" } },
    { transfer_reversal: { id: "trr_1", amount: 949, currency: "usd" } }, { transfer_reversal: { id: "trr_1", amount: 950, currency: "cad" } },
    { source_transfer_reversal: null }, { source_transfer_reversal: "trr_3" }, { metadata: { ...ours, grainline_refund_component: "seller" } }, { metadata: null }]) {
    await assert.rejects(runScan([page([listed])], { ...clone(listed), ...change }).result, /between list and retrieval/, JSON.stringify(change));
  }
  await assert.rejects(runScan([page([listed])], null).result, /between list and retrieval/);
  for (const broken of [{ id: "" }, { id: 7 }]) {
    await assert.rejects(runScan([page([{ ...listed, charge: broken }])], { ...clone(listed), charge: broken }).result, /between list and retrieval/);
  }
  await assert.rejects(runScan([page([listed, { ...clone(listed), id: "re_2" }])], listed).result, /multiple refunds/);
});

// The two real decision makers on top of that scan.
const uuid = "8b0d3dbf-58cc-4c38-9c7b-fbc1d35df79d";
const areas = {
  order: { claim: { claimId: "order_refund_claim_" + uuid, claimGeneration: 3n, source: "SELLER", sourceId: "s", sourceGeneration: null, action: "replay",
    idempotencyScope: `seller-refund:order_refund_claim_${uuid}:FULL:1100` }, tag: ["3", "SELLER"] },
  case: { claim: { claimId: "case_resolution_claim_" + uuid, caseId: "case", orderId: "order", resolution: "REFUND_FULL", status: "PROVIDER_PENDING", action: "replay",
    idempotencyScope: `case-resolve:case_resolution_claim_${uuid}:REFUND_FULL:1100` }, tag: ["1", "CASE"] },
};
const money = { refundAmountCents: 1100, itemsSubtotalCents: 1000, shippingAmountCents: 0, giftWrappingPriceCents: 0, taxAmountCents: 100,
  paymentIntentId: "pi_1", canReverseTransfer: true, currency: "usd" };

function setup(area, { refunds = [], clock, retrieved, claim: change = {} } = {}) {
  const { claim: own, tag } = areas[area];
  const claim = { ...money, ...own, ...change };
  const log = { created: [], recovered: [] };
  const file = `src/lib/${area}RefundProviderReconciliation.ts`;
  const api = loadWithStubs(file, {
    "node:crypto": crypto, "./marketplaceRefunds.ts": marketplace, "./stripeRefundProviderErrors.ts": errors, "./refundProviderScan.ts": scan,
    "@/lib/stripe": { stripe: { refunds: { list: async () => page(refunds), retrieve: async () => retrieved ?? refunds.at(-1) } } },
    "@/lib/db": { prisma: { $queryRaw: async () => clock ?? [{ provider_authorized_at: new Date() }] } },
    "./caseStaffResolutionAuthority.ts": { recoverCaseStaffResolutionProvider: async (_, prepared, recovery) => {
      log.recovered.push(recovery); return { ...prepared, action: "recovered", providerRecoveryAction: recovery.action }; } },
  });
  const options = { createRefund: async opts => { log.created.push(opts); if (log.refuse) throw log.refuse; return { primaryRefundId: "re_new" }; } };
  return { claim, log, api, options, refund: (extra = {}, tags = {}) => ({ ...base(1, { amount: 1100, created: Math.floor(Date.now() / 1000), ...extra }),
    metadata: { grainline_refund_claim_id: claim.claimId, grainline_refund_claim_generation: tag[0], grainline_refund_claim_source: tag[1],
      grainline_refund_idempotency_scope: claim.idempotencyScope, grainline_refund_component: claim.canReverseTransfer ? "full" : "platform", ...tags } }),
  resolve: async () => area === "case" ? (await api.resolveCaseRefundProviderOutcome("staff", claim, options)).providerResult : api.resolveOrderRefundProviderOutcome(claim, options),
  inspect: (more = {}) => api[area === "case" ? "inspectCaseRefundProviderEffect" : "inspectOrderRefundProviderEffect"](claim, { providerAuthorizedAtSeconds: Math.floor(Date.now() / 1000), ...more }) };
}
const held = /reconciliation|drifted|unsupported|evidence|ended|no longer visible|retry window|verified refund/i;
const isHeld = error => /ReconciliationRequired/.test(error.constructor.name) && held.test(error.message);

for (const area of ["order", "case"]) {
  const found = (extra, tags, more = {}) => { const s = setup(area, more); const refund = s.refund(extra, tags); return setup(area, { ...more, refunds: [refund] }); };

  test(`${area}: an existing refund is used as it is, with its reversal details`, async () => {
    for (const [reversal, evidence] of [
      [{ id: "trr_1", amount: 950, currency: "usd" }, { transferReversalId: "trr_1", transferReversalAmountCents: 950 }],
      ["trr_1", { transferReversalId: "trr_1", transferReversalAmountCents: null }], [null, { transferReversalId: null, transferReversalAmountCents: null }],
    ]) for (const status of ["succeeded", "pending", "requires_action", null]) {
      const s = found({ transfer_reversal: reversal, status });
      const result = await s.resolve();
      assert.deepEqual([result.primaryRefundId, result.refundIds, result.refundStatuses, result.accountingEvidence], ["re_1", ["re_1"], [status], evidence]);
      if (area === "case") assert.deepEqual([result.requiresManualFollowUp, result.requiresManualTransferReconciliation], [["pending", "requires_action"].includes(status), false]);
      assert.deepEqual(s.log.created, []);
    }
  });

  test(`${area}: a refund that does not match the claim exactly is held, never repeated`, async () => {
    for (const [extra, tags] of [[{ amount: 1099 }], [{ created: Math.floor(Date.now() / 1000) - 400 }], [{}, { grainline_refund_component: "seller" }],
      [{}, { grainline_refund_claim_generation: "9" }], [{}, { grainline_refund_claim_source: "BLOCKED_CHECKOUT" }],
      [{ amount: 5 }, { grainline_refund_claim_id: "other" }], [{ amount: 5 }, { grainline_refund_idempotency_scope: "other" }], [{ status: "new_status" }]]) {
      const s = found(extra, tags);
      await assert.rejects(s.resolve(), isHeld, JSON.stringify([extra, tags]));
      assert.deepEqual(s.log.created, []);
    }
    // Changed only when read again.
    for (const change of [{ amount: 1099 }, { payment_intent: "pi_2" }, { currency: "cad" }]) {
      const one = setup(area).refund();
      await assert.rejects(setup(area, { refunds: [one], retrieved: { ...clone(one), ...change } }).resolve(), isHeld, JSON.stringify(change));
    }
    const refund = setup(area).refund();
    for (const key of ["grainline_refund_claim_id", "grainline_refund_claim_generation", "grainline_refund_claim_source", "grainline_refund_idempotency_scope"]) {
      const s = setup(area, { refunds: [refund], retrieved: { ...clone(refund), metadata: { ...refund.metadata, [key]: "other" } } });
      await assert.rejects(s.resolve(), isHeld, key);
    }
    const bare = setup(area, { refunds: [refund], retrieved: { ...clone(refund), metadata: null } });
    await assert.rejects(bare.resolve(), isHeld);
  });

  test(`${area}: a failed refund goes to staff, and one that moved money is flagged`, async () => {
    for (const status of ["failed", "canceled"]) {
      assert.equal((await found({ status }).inspect()).disposition, "TERMINAL_NO_EFFECT");
      for (const extra of [{}, { transfer_reversal: "trr_1" }, { source_transfer_reversal: "trr_1" }]) {
        const s = found({ status, ...extra });
        await assert.rejects(s.resolve(), isHeld);
        assert.deepEqual(s.log.created, []);
      }
      for (const extra of [{ transfer_reversal: "trr_1" }, { source_transfer_reversal: "trr_1" }]) await assert.rejects(found({ status, ...extra }).inspect(), isHeld);
    }
  });

  test(`${area}: with no refund at Stripe, one identical request is sent, only within the safe window`, async () => {
    const ago = hours => [{ provider_authorized_at: new Date(Date.now() - hours * 3_600_000) }];
    const s = setup(area, { clock: ago(1) });
    assert.equal((await s.resolve()).primaryRefundId, "re_new");
    assert.deepEqual([s.log.created.length, s.log.created[0].amountCents, s.log.created[0].idempotencyKeyBase, s.log.created[0].claimMetadata.claimId],
      [1, 1100, s.claim.idempotencyScope, s.claim.claimId]);
    // Another refund on this payment, made by hand with no tags, is not ours.
    const beside = setup(area, { refunds: [base(5, { amount: 5, metadata: null })] });
    assert.equal((await beside.resolve()).primaryRefundId, "re_new");
    const late = setup(area, { clock: ago(24) });
    await assert.rejects(late.resolve(), isHeld);
    assert.deepEqual(late.log.created, []);
    for (const clock of [[], [{ provider_authorized_at: null }], [{ provider_authorized_at: new Date(NaN) }], [...ago(1), ...ago(1)]]) {
      const lost = setup(area, { clock });
      await assert.rejects(lost.resolve(), /no longer active/);
      assert.deepEqual(lost.log.created, []);
    }
  });

  test(`${area}: a clear refusal goes to staff, a lost reply stays retryable`, async () => {
    const s = setup(area);
    s.log.refuse = { type: "StripeInvalidRequestError", statusCode: 400 };
    await assert.rejects(s.resolve(), isHeld);
    s.log.refuse = new Error("socket hang up");
    await assert.rejects(s.resolve(), /socket hang up/);
  });

  test(`${area}: the inspection needs a real start time and its fingerprint covers the evidence`, async () => {
    for (const providerAuthorizedAtSeconds of [0, -1, 1.5, NaN, undefined]) await assert.rejects(setup(area).inspect({ providerAuthorizedAtSeconds }), /provider clock/);
    const now = new Date();
    const print = async extra => (await found({ created: T0 * 2, ...extra }).inspect({ now })).providerEvidenceSha256;
    const usual = await print({});
    assert.equal(usual, await print({}));
    assert.match(usual, /^[0-9a-f]{64}$/);
    const prints = [usual];
    for (const extra of [{ status: "pending" }, { transfer_reversal: "trr_1" }, { transfer_reversal: { id: "trr_1", amount: 950, currency: "usd" } },
      { source_transfer_reversal: "trr_1" }, { source_transfer_reversal: { id: "trr_1", amount: 950, currency: "usd" } }, { created: T0 * 2 + 1 }]) prints.push(await print(extra));
    prints.push((await setup(area).inspect({ now })).providerEvidenceSha256);
    assert.equal(new Set(prints).size, prints.length);
  });
}

test("order: a refund staff already verified is confirmed or refused, never created", async () => {
  const refund = setup("order").refund();
  const confirm = (refunds, expectedRefundId, action = "replay") => {
    const s = setup("order", { refunds, claim: { action } });
    return [s, s.api.resolveOrderRefundProviderOutcome(s.claim, { ...s.options, expectedRefundId })];
  };
  assert.equal((await confirm([refund], "re_1")[1]).primaryRefundId, "re_1");
  for (const args of [[[refund], "re_2"], [[], "re_1"], [[refund], "re_1", "claimed"]]) {
    const [s, result] = confirm(...args);
    await assert.rejects(result, isHeld);
    assert.deepEqual(s.log.created, []);
  }
  // A brand-new claim has nothing to look for yet.
  const fresh = setup("order", { refunds: [refund], claim: { action: "claimed" } });
  assert.equal((await fresh.resolve()).primaryRefundId, "re_new");
});

test("case: taking over records why before anything else happens at Stripe", async () => {
  for (const takeover of [{ action: "recovery_required" }, { status: "RECONCILIATION_REQUIRED" }]) {
    const seen = setup("case", { refunds: [setup("case").refund()], claim: takeover });
    assert.equal((await seen.resolve()).primaryRefundId, "re_1");
    assert.deepEqual([seen.log.recovered.map(r => r.action), seen.log.created], [["RECORD_DISCOVERED_EFFECT"], []]);
    assert.match(seen.log.recovered[0].providerEvidenceSha256, /^[0-9a-f]{64}$/);
    const none = setup("case", { claim: takeover });
    assert.equal((await none.resolve()).primaryRefundId, "re_new");
    assert.deepEqual([none.log.recovered.map(r => r.action), none.log.created.length], [["RETRY_EXISTING_SCOPE"], 1]);
  }
  const plain = setup("case", { refunds: [setup("case").refund()] });
  await plain.resolve();
  assert.deepEqual(plain.log.recovered, []);
  // A refund seen before that has vanished must not be sent again.
  const gone = setup("case", { claim: { action: "recovered", providerRecoveryAction: "RECORD_DISCOVERED_EFFECT" } });
  await assert.rejects(gone.resolve(), isHeld);
  assert.deepEqual(gone.log.created, []);
  const again = setup("case", { claim: { action: "recovered", providerRecoveryAction: "RETRY_EXISTING_SCOPE" } });
  assert.equal((await again.resolve()).primaryRefundId, "re_new");
  const first = setup("case", { refunds: [setup("case").refund()], claim: { action: "prepared" } });
  assert.equal((await first.resolve()).primaryRefundId, "re_new");
});

test("case: an incomplete claim or a platform-paid refund is handled for what it is", async () => {
  for (const change of [{ resolution: "DISMISSED" }, { refundAmountCents: null }, { idempotencyScope: null }, { paymentIntentId: null }]) {
    const s = setup("case", { claim: change });
    await assert.rejects(s.resolve(), /incomplete/, JSON.stringify(change));
    await assert.rejects(s.inspect(), /incomplete/);
  }
  const platform = { canReverseTransfer: false };
  const s = setup("case", { refunds: [setup("case", { claim: platform }).refund()], claim: platform });
  assert.equal((await s.resolve()).requiresManualTransferReconciliation, true);
  const scope = areas.case.claim.idempotencyScope.replace("REFUND_FULL:1100", "REFUND_PARTIAL:350");
  const partial = setup("case", { claim: { resolution: "REFUND_PARTIAL", refundAmountCents: 350, idempotencyScope: scope } });
  await partial.resolve();
  assert.deepEqual([partial.log.created[0].resolution, partial.log.created[0].amountCents], ["REFUND_PARTIAL", 350]);
});
