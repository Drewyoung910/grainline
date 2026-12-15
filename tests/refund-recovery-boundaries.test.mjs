import * as staffForm from "../src/lib/staffFormText.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as lengths from "../src/lib/textLength.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import * as pin from "../src/lib/adminPin.ts";
import * as money from "../src/lib/money.ts";
import * as crypto from "node:crypto";
import * as scanProvider from "../src/lib/refundProviderScan.ts";
import * as errors from "../src/lib/stripeRefundProviderErrors.ts";
import * as orders from "../src/lib/orderRefundProviderReconciliation.ts";
import * as cases from "../src/lib/caseRefundProviderReconciliation.ts";
import * as marketplace from "../src/lib/marketplaceRefunds.ts";
import * as decisions from "../src/lib/orderRefundReconciliationState.ts";

import * as sqlErrors from "../src/lib/prismaRawSqlError.ts";

const clockClient = {
  $queryRaw: async () => [{ provider_authorized_at: new Date(), creation_allowed: true }],
};
const clock = 1_777_046_000;

function fixture(source) {
  const isCase = source === "CASE";
  const scope = isCase ? "case-resolve" : source === "SELLER" ? "seller-refund" : "blocked-checkout-refund";
  const claimId = (isCase ? "case_resolution" : "order_refund") + "_claim_8b0d3dbf-58cc-4c38-9c7b-fbc1d35df79d";
  const resolution = isCase ? "REFUND_PARTIAL" : "FULL";
  const amount = isCase ? 500 : 1200;
  const claim = {
    claimId, source, claimGeneration: 1n, resolution, sourceId: "maker",
    action: "replay", paymentIntentId: "pi_test", currency: "usd", refundAmountCents: amount,
    itemsSubtotalCents: 1200, shippingAmountCents: 0, giftWrappingPriceCents: 0,
    taxAmountCents: 0, canReverseTransfer: true, providerAuthorizedAtSeconds: clock,
    idempotencyScope: `${scope}:${claimId}:${resolution}:${amount}`,
  };
  const refund = {
    id: "re_good", object: "refund", amount, created: clock + 10,
    currency: "usd", payment_intent: claim.paymentIntentId, status: "pending",
    balance_transaction: null, transfer_reversal: null, source_transfer_reversal: null,
    metadata: {
      grainline_refund_claim_id: claimId,
      grainline_refund_claim_source: source,
      grainline_refund_claim_generation: "1",
      grainline_refund_idempotency_scope: claim.idempotencyScope,
      grainline_refund_component: isCase ? "seller" : "full",
    },
  };
  const inspect = isCase ? cases.inspectCaseRefundProviderEffect : orders.inspectOrderRefundProviderEffect;
  const required = isCase ? cases.isCaseRefundProviderReconciliationRequiredError : orders.isOrderRefundProviderReconciliationRequiredError;
  function scan(pages, retrieved = refund) {
    return inspect(claim, {
      providerAuthorizedAtSeconds: clock,
      forStaffReview: true,
      now: new Date((clock + 26 * 3600) * 1000),
      client: {
        list: async () => pages.shift(),
        retrieve: async id => {
          assert.equal(id, refund.id);
          return retrieved;
        },
      },
    });
  }
  return { claim, refund, scan, required };
}

for (const source of ["SELLER", "CASE"]) {
  describe(source + " refund evidence", () => {
    const { claim, refund, scan, required } = fixture(source);
    const other = { ...refund, id: "re_other", status: "failed", amount: 10, metadata: {} };
    const last = row => ({ data: [row], has_more: false });
    for (const [problem, pages] of [
      ["unknown end of scan", [{ data: [] }]],
      ["repeated cursor row", [{ data: [other], has_more: true }, last(other)]],
      ["wrong payment", [last({ ...other, payment_intent: "pi_else" })]],
      ["unrecordable ID", [last({ ...other, id: "re_bad_id" })]],
      ["promised page disappeared", [{ data: [other], has_more: true }, { data: [], has_more: false }]],
      ["unknown end after page one", [{ data: [other], has_more: true }, { data: [] }]],
      ["missing timestamp", [last({ ...refund, metadata: {}, created: undefined })]],
      ["contradictory tagged amount", [last({ ...refund, amount: 1 })]],
      ["broken claim generation", [last({ ...other, metadata: { ...refund.metadata, grainline_refund_claim_generation: "3" } })]],
    ]) {
      it("stops before retry or release on " + problem, async () => {
        await assert.rejects(scan([...pages]), required);
      });
    }
    for (const [problem, changes] of [
      ["other refund ID", { id: "re_other" }],
      ["changed creation time", { created: refund.created + 1 }],
      ["different funding component", { metadata: { ...refund.metadata, grainline_refund_component: "platform" } }],
    ]) {
      it("refuses a retrieved " + problem, async () => {
        await assert.rejects(scan([last(refund)], { ...refund, ...changes }), required);
      });
    }
    it("refuses out-of-range or mismatched reversal evidence", async () => {
      for (const reversal of [
        { id: "trr_one", amount: -1, currency: "usd" },
        { id: "trr_one", amount: refund.amount + 1, currency: "usd" },
        { id: "trr_one", amount: 10, currency: "eur" },
        { id: "trr_one", amount: 10, currency: "usd", source_refund: "re_another" },
      ]) {
        await assert.rejects(scan([last(refund)], { ...refund, transfer_reversal: reversal }), required);
      }
    });
    it("does not lose an earlier reversal on a later failed refund", async () => {
      for (const key of ["transfer_reversal", "source_transfer_reversal"]) {
        await assert.rejects(scan([last({ ...refund, [key]: "trr_seen" })], { ...refund, status: "failed" }), required);
      }
    });
    for (const [name, first, second] of [
      ["a changed charge", { charge: "ch_a" }, { charge: "ch_b" }],
      ["a failed refund after apparent success", { status: "succeeded" }, { status: "failed" }],
      ["a canceled refund after apparent success", { status: "succeeded" }, { status: "canceled" }],
      ["success after failure", { status: "failed" }, { status: "succeeded" }],
      ["a failure credit on a pending refund", {}, { failure_balance_transaction: "txn_failure" }],
      ["a disappeared failure credit", { status: "failed", failure_balance_transaction: "txn_failed" }, { status: "failed" }],
      ["a returned balance on a failed refund", { status: "failed" }, { status: "failed", failure_balance_transaction: "txn_failed" }],
      ["a dispute failure", {}, { status: "failed", failure_reason: "charge_for_pending_refund_disputed" }],
      ["a destination-side reversal", {}, { source_transfer_reversal: "trr_destination" }],
      ["an unsupported listing status", { status: "mystery" }, { status: "succeeded" }],
    ]) {
      it("keeps " + name + " under review", async () => {
        await assert.rejects(scan([last({ ...refund, ...first })], { ...refund, ...second }), required);
      });
    }

    it("accepts a later status and expanded transfer on the same refund", async () => {
      const result = await scan([{ data: [other], has_more: true }, last(refund)], {
        ...refund, payment_intent: { id: claim.paymentIntentId }, status: "succeeded",
        transfer_reversal: { id: "trr_one", amount: 400, currency: "usd", source_refund: { id: refund.id } },
      });
      assert.equal(result.disposition, "USABLE_REFUND");
      assert.deepEqual(result.providerResult.refundStatuses, ["succeeded"]);
      assert.equal(result.providerResult.accountingEvidence.transferReversalAmountCents, 400);
    });

    it("rejects the wrong funding component even when both snapshots agree", async () => {
      const wrong = { ...refund, metadata: { ...refund.metadata, grainline_refund_component: "platform" } };
      await assert.rejects(scan([last(wrong)], wrong), required);
    });

    it("retains a valid platform-only refund without a seller reversal", async () => {
      const platform = fixture(source);
      platform.claim.canReverseTransfer = false;
      const row = { ...platform.refund, metadata: { ...platform.refund.metadata, grainline_refund_component: "platform" } };
      const result = await platform.scan([last(row)], row);
      assert.equal(result.disposition, "USABLE_REFUND");
      if (source === "CASE") assert.equal(result.providerResult.requiresManualTransferReconciliation, true);
    });

    it("keeps unconfirmed refunds in follow-up on create and replay", async () => {
      const opts = { ...claim, amountCents: claim.refundAmountCents, idempotencyKeyBase: claim.idempotencyScope };
      for (const status of ["pending", "requires_action", null, "succeeded"]) {
        const row = { ...refund, status };
        const fresh = await marketplace.createMarketplaceRefundWithCreator(opts, async () => row);
        const replay = await scan([last(row)], row);
        assert.equal(fresh.requiresManualFollowUp, status !== "succeeded");
        assert.deepEqual(replay.providerResult.refundStatuses, [status]);
        if (source === "CASE") assert.equal(replay.providerResult.requiresManualFollowUp, fresh.requiresManualFollowUp);
      }
    });

    it("refuses a mismatched financial result on creation", async () => {
      const opts = { ...claim, amountCents: claim.refundAmountCents, idempotencyKeyBase: claim.idempotencyScope };
      for (const changes of [
        { id: "re_bad_id" }, { amount: 1 }, { payment_intent: "pi_wrong" },
        { failure_balance_transaction: "txn_failure" }, { source_transfer_reversal: "trr_wrong" },
        { transfer_reversal: { id: "trr_one", currency: "usd", amount: refund.amount + 1 } },
      ]) {
        await assert.rejects(marketplace.createMarketplaceRefundWithCreator(
          opts, async () => ({ ...refund, ...changes }),
        ), /inconsistent|invalid|requires balance/i);
      }
    });

    it("requires positive, fresh authority immediately before a refund request", async () => {
      const fresh = { ...claim, action: source === "CASE" ? "prepared" : "claimed", status: "PROVIDER_PENDING" };
      for (const row of [
        { provider_authorized_at: new Date(), creation_allowed: false },
        { provider_authorized_at: new Date(), creation_allowed: null },
        { provider_authorized_at: new Date(), creation_allowed: "true" },
        { provider_authorized_at: new Date() },
        { provider_authorized_at: new Date(Date.now() - 23 * 3600_000), creation_allowed: true },
      ]) {
        let called = false;
        const options = { clockClient: { $queryRaw: async () => [row] }, createRefund: () => { called = true; } };
        await assert.rejects(source === "CASE"
          ? cases.resolveCaseRefundProviderOutcome("staff", fresh, options)
          : orders.resolveOrderRefundProviderOutcome(fresh, options), required);
        assert.equal(called, false);
      }
    });

    it("routes a terminal or unsupported response to staff on the first attempt", async () => {
      const fresh = { ...claim, action: source === "CASE" ? "prepared" : "claimed", status: "PROVIDER_PENDING" };
      for (const status of ["failed", "canceled", "unknown"]) {
        const options = { clockClient, createRefund: opts => marketplace.createMarketplaceRefundWithCreator(
          opts, async () => ({ ...refund, status }),
        ) };
        await assert.rejects(source === "CASE"
          ? cases.resolveCaseRefundProviderOutcome("staff", fresh, options)
          : orders.resolveOrderRefundProviderOutcome(fresh, options), required);
      }
    });
  });
}

for (const source of ["SELLER", "BLOCKED_CHECKOUT"]) {
  for (const mode of ["record", "amount conflict", "retry", "release", "wait", "missing evidence", "late notice",
    "overlap", "lost decision response", "replay", "failed retry", "superseded", "commit proof offline", "commit confirmed",
    "release race", "inspection offline", "contradictory inspection", "refresh failed", "invalid evidence",
    "partial before release", "partial after decision", "lost hold response"]) {
    it(`${source} admin ${mode} uses only its authorized provider operation`, async () => {
      const { claim, refund, scan } = fixture(source);
      Object.assign(claim, { orderId: "order", state: "RECONCILIATION_REQUIRED" });
      const inspection = await scan([{ data: ["record", "amount conflict", "invalid evidence", "missing evidence"].includes(mode) ? [refund] : [], has_more: false }]);
      const external = { ...refund, id: "re_external", amount: 300, status: "succeeded", metadata: {} };
      if (["retry", "late notice", "replay", "overlap", "failed retry", "superseded", "commit proof offline",
        "commit confirmed", "lost decision response", "partial after decision", "lost hold response"].includes(mode)) {
        inspection.inspectedAtSeconds = clock + 60;
      }
      if (mode === "wait") inspection.inspectedAtSeconds = clock + 24 * 3600;
      if (mode === "missing evidence") inspection.providerResult = null;
      const calls = [];
      const finalize = async input => {
        calls.push(input.evidence.primaryRefundId);
        if (mode === "amount conflict") throw Object.assign(new Error("amount changed"), {
          name: "PrismaClientKnownRequestError", clientVersion: "fixture", code: "P2010", meta: { code: "G1301" },
        });
        if (mode === "commit confirmed") throw new Error("finalization reply lost");
        return { restoredActiveListingCount: 0 };
      };
      // Run the retry logic against a second, empty page. Even a still-valid
      // idempotency scope must not authorize a create on the record path.
      const replay = loadWithStubs("src/lib/orderRefundProviderReconciliation.ts", {
        "node:crypto": crypto,
        "./stripeRefundProviderErrors.ts": errors,
        "./refundProviderScan.ts": scanProvider,
        "./marketplaceRefunds.ts": {
          ...marketplace,
          createMarketplaceRefund: options => marketplace.createMarketplaceRefundWithCreator(
            options, async (_, request) => {
              calls.push(request.idempotencyKey);
              return { ...refund, id: "re_second" };
            },
          ),
        },
        "@/lib/db": { prisma: {
          $queryRaw: async (_sql, creating, claimId, scope, decision) => {
            const ticket = "3fa6eddd-4c76-41a2-8498-5c06ed1be5df";
            if (_sql.join("").includes("grainline_refund_inspection_begin")) {
              assert.deepEqual([creating, claimId], [claim.claimId, claim.idempotencyScope]);
              return [{ ticket }];
            }
            if (_sql.join("").includes("grainline_refund_inspection_finish")) {
              assert.deepEqual([creating, claimId, scope], [claim.claimId, claim.idempotencyScope, ticket]);
              if (!decision) return [{ finished: true }];
              if (mode === "lost hold response" && !calls.includes("lost response")) {
                calls.push("lost response");
                throw new Error("lost hold response");
              }
              calls.push("conflict");
              return [{ finished: true }];
            }
            if (creating) {
              calls.push([claimId, scope, decision]);
              if (mode === "superseded") return [{ provider_authorized_at: new Date(), creation_allowed: false }];
            }
            return clockClient.$queryRaw();
          },
        } },
        "@/lib/stripe": { stripe: { refunds: {
          list: async () => {
            calls.push("second scan");
            if (["failed retry", "commit proof offline"].includes(mode)) throw new Error("response lost after authorization");
            return { data: ["partial after decision", "lost hold response"].includes(mode) ? [external] : [], has_more: false };
          },
        } } },
      });
      let sessionId = "session";
      let verified = true;
      let role = "ADMIN";
      let charged = 1200;
      let held = mode === "record";
      let preparations = 0;
      const action = loadWithStubs("src/app/admin/orders/[id]/refundReconciliationActions.ts", {
        "@/lib/adminPinApi": { adminPinExpiredActionState: () => null },
        "node:crypto": crypto,
        "@/lib/money": money,
        "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => ({}) },
        "@/lib/orderStaffReadAuthority": { readStaffOrderDetail: () => ({
          id: "order", paidAt: new Date(), currency: "usd", itemsSubtotalCents: 1200,
          shippingAmountCents: 0, taxAmountCents: 0, giftWrappingPriceCents: 0,
          chargedTotalCents: charged, refundClaimState: "AMBIGUOUS",
          reviewNeeded: true, refundDecisionHeld: held, reviewReason: held ? "Check dispute" : "Check claim",
        }) },
        "next/cache": { revalidatePath: () => {
          if (mode === "commit confirmed") calls.push("refresh after commit");
          if (mode === "refresh failed" || mode === "commit confirmed") throw new Error("cache offline");
        } },
        "@clerk/nextjs/server": { auth: async () => ({ userId: "staff", sessionId }) },
        "next/headers": { cookies: async () => ({ get: () => ({ value: "pin" }) }) },
        "@/lib/adminPin": { ...pin, verifyAdminPinCookieValue: () => verified },
        "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
        "@/lib/sanitize": sanitize,
        "@/lib/staffFormText": staffForm,
        "@/lib/textLength": lengths,
        "@/lib/userIdentityAccess": { userClerkGate: () => ({ role, id: "admin" }) },
        "@/lib/prismaRawSqlError": sqlErrors,
        "@/lib/orderRefundReconciliationAuthority": {
          ...decisions,
          prepareOrderRefundReconciliation: () => { preparations++; return claim; },
          reconcileOrderRefundClaim: input => {
            if (mode === "lost decision response") throw new Error("decision response lost");
            if (["late notice", "overlap", "release race"].includes(mode)) {
              throw Object.assign(new Error("local evidence"), { name: "PrismaClientKnownRequestError",
                clientVersion: "fixture", code: "P2010", meta: { code: ({ "late notice": "G1301", overlap: "G1302", "release race": "40001" })[mode] } });
            }
            calls.push(input.action);
            return { reconciliationId: "reconciliation", action: mode === "replay" ? "replay" : ({
              CONFIRMED_PROVIDER_EFFECT: "provider_effect_authorized", RETRY_EXISTING_SCOPE: "retry_authorized",
              CONFIRMED_NO_PROVIDER_EFFECT: "released_no_provider_effect",
            })[input.action] };
          },
          markOrderRefundClaimAmbiguous: () => calls.push("held"),
          orderRefundReconciliationCommitted: () => {
            calls.push("check commitment");
            if (mode === "commit proof offline") throw new Error("read unavailable");
            return mode === "commit confirmed";
          },
        },
        "@/lib/orderRefundProviderReconciliation": {
          isOrderRefundProviderReconciliationRequiredError: replay.isOrderRefundProviderReconciliationRequiredError,
          inspectOrderRefundProviderEffect: () => {
            if (mode === "partial before release") {
              return replay.inspectOrderRefundProviderEffect(claim, {
                conflictClient: { $queryRaw: async sql => {
                  if (sql.join("").includes("grainline_refund_inspection_begin")) {
                    return [{ ticket: "3fa6eddd-4c76-41a2-8498-5c06ed1be5df" }];
                  }
                  assert.match(sql.join(""), /grainline_refund_inspection_finish/);
                  calls.push("conflict");
                  return [{ finished: true }];
                } },
                providerAuthorizedAtSeconds: clock, now: new Date((clock + 26 * 3600) * 1000),
                client: { list: async () => ({ data: [external], has_more: false }) },
              });
            }
            if (mode === "inspection offline") throw new Error("connection interrupted");
            if (mode === "contradictory inspection") {
              throw new replay.OrderRefundProviderReconciliationRequiredError("multiple refunds");
            }
            return inspection;
          },
          resolveOrderRefundProviderOutcome: replay.resolveOrderRefundProviderOutcome,
        },
        "@/lib/orderRefundRecordAuthority": { orderRefundProviderEvidence: value => {
          if (mode === "invalid evidence") throw new TypeError("Malformed provider evidence");
          return value;
        } },
        "@/lib/orderRefundFinalization": {
          finalizeSellerOrderRefund: finalize,
          finalizeBlockedCheckoutOrderRefund: finalize,
        },
      });
      const data = new FormData();
      data.set("reason", "Verify the original payment");
      data.set("action", "RETRY_EXISTING_SCOPE");
      // A reason or a browser-supplied action alone must never authorize money movement.
      const check = await action.reconcileAmbiguousOrderRefund("order", null, data);
      let result = check;
      if (check.proposal) {
        assert.deepEqual(calls, []);
        assert.doesNotMatch(JSON.stringify(check), /pi_test|re_good|order_refund_claim_|maker/);
        data.set("version", check.proposal.version);
        data.delete("reason");
        data.set("confirmationReason", "Verify the original payment");
        data.set("confirmed", "yes");
        if (mode === "record") assert.match(check.proposal.explanation, /pending/);
        if (mode === "release") {
          held = true;
          assert.match((await action.reconcileAmbiguousOrderRefund("order", check, data)).error, /on hold/);
          assert.deepEqual(calls, []);
          held = false;
        }
        if (mode === "retry") {
          const refuse = async () => {
            const response = await action.reconcileAmbiguousOrderRefund("order", check, data);
            assert.equal(response.ok, false);
            assert.equal(response.proposal, undefined);
            assert.deepEqual(calls, []);
          };
          const original = check.proposal.version;
          data.delete("confirmed");
          await refuse();
          data.set("confirmed", "yes");
          data.append("version", original);
          await refuse();
          data.set("version", `${Date.now() - 310_000}${original.slice(13)}`);
          await refuse();
          data.set("version", original.slice(0, 14) + "A".repeat(43));
          await refuse();
          data.set("version", original);
          data.delete("confirmationReason");
          data.set("reason", "Legacy reason field");
          await refuse();
          data.delete("reason");
          const prior = preparations;
          for (const invalid of ["📦".repeat(5), "<i>short</i>", "Carrier\0confirmation", "x".repeat(1001),
            new File(["Verify the charge"], "charge.txt")]) {
            data.set("confirmationReason", invalid);
            await refuse();
          }
          data.set("confirmationReason", "Verify the original payment");
          data.append("confirmationReason", "Other decision");
          await refuse();
          assert.equal(preparations, prior);
          data.set("confirmationReason", "Verify the original payment");
          sessionId = "other";
          await refuse();
          sessionId = "session";
          verified = false;
          await refuse();
          verified = true;
          role = "BUYER";
          await refuse();
          role = "ADMIN";
          held = true;
          await refuse();
          held = false;
          charged = 1300;
          await refuse();
          charged = null;
          await refuse();
          const historical = await action.reconcileAmbiguousOrderRefund("order", null, new FormData());
          assert.match(historical.proposal.explanation, /calculated/);
          charged = 1200;
          claim.claimGeneration++;
          await refuse();
          claim.claimGeneration--;
          const originalDigest = inspection.reviewDigest;
          inspection.reviewDigest = "b".repeat(64);
          await refuse();
          inspection.reviewDigest = originalDigest;
          // Even unchanged evidence must not let a retry become a release.
          inspection.inspectedAtSeconds = clock + 26 * 3600;
          await refuse();
          inspection.inspectedAtSeconds = clock + 120;
        }
        result = await action.reconcileAmbiguousOrderRefund("order", null, data);
      } else if (["record", "retry", "release"].includes(mode)) {
        assert.deepEqual(calls, [], "checking Stripe must not process a claim");
        assert.fail("Missing decision preview");
      }
      assert.deepEqual(calls, {
        record: ["CONFIRMED_PROVIDER_EFFECT", "re_good"],
        "amount conflict": ["CONFIRMED_PROVIDER_EFFECT", "re_good"],
        retry: ["RETRY_EXISTING_SCOPE", "second scan", [claim.claimId, claim.idempotencyScope, "reconciliation"], claim.idempotencyScope + ":full", "re_second"],
        release: ["CONFIRMED_NO_PROVIDER_EFFECT"],
        wait: [],
        "missing evidence": ["held", "check commitment"],
        "invalid evidence": ["held", "check commitment"],
        "late notice": [],
        "inspection offline": [],
        "contradictory inspection": ["held", "check commitment"],
        "partial before release": ["conflict", "held", "check commitment"],
        "lost hold response": ["RETRY_EXISTING_SCOPE", "second scan", "lost response", "conflict", "check commitment"],
        "partial after decision": ["RETRY_EXISTING_SCOPE", "second scan", "conflict", "check commitment"],
        overlap: [],
        "lost decision response": [],
        "release race": [],
        "refresh failed": ["CONFIRMED_NO_PROVIDER_EFFECT"],
        replay: ["RETRY_EXISTING_SCOPE"],
        "failed retry": ["RETRY_EXISTING_SCOPE", "second scan", "check commitment"],
        "commit proof offline": ["RETRY_EXISTING_SCOPE", "second scan", "check commitment"],
        "commit confirmed": ["RETRY_EXISTING_SCOPE", "second scan", [claim.claimId, claim.idempotencyScope, "reconciliation"],
          claim.idempotencyScope + ":full", "re_second", "re_second", "check commitment", "refresh after commit"],
        superseded: ["RETRY_EXISTING_SCOPE", "second scan", [claim.claimId, claim.idempotencyScope, "reconciliation"], "check commitment"],
      }[mode]);
      assert.equal(result.ok, ["record", "retry", "release", "refresh failed", "commit confirmed"].includes(mode));
      if (["partial before release", "partial after decision", "contradictory inspection", "lost hold response"].includes(mode)) {
        assert.match(result.error, /do not retry/i);
        assert.match(result.error, /Stripe/);
        assert.doesNotMatch(result.error, /re_external|pi_test/);
      }
      if (mode === "inspection offline") assert.match(result.error, /inspect/i);
      if (mode === "late notice" || mode === "amount conflict") assert.match(result.error, /Payment evidence changed.*Do not retry or release/);
      if (["overlap", "replay", "lost decision response", "release race"].includes(mode)) {
        assert.match(result.error, /refresh/i);
      }
    });
  }
}

it("binds a staff decision to the exact order and a scalar result before retry", async () => {
  const { reconcileOrderRefundClaim } = loadWithStubs("src/lib/orderRefundReconciliationAuthority.ts", {
    "@/lib/orderRefundReconciliationState": decisions,
  });
  const { claim } = fixture("SELLER");
  const input = {
    actorUserId: "admin", claim: { ...claim, orderId: "order" },
    action: "RETRY_EXISTING_SCOPE", reason: "Inspect the original payment.",
    inspection: { disposition: "ABSENT", inspectedAtSeconds: clock + 1, providerEvidenceSha256: "a".repeat(64) },
  };
  const run = changes => reconcileOrderRefundClaim(input, { $queryRaw: async () => [{ result: {
    reconciliationId: "decision", orderId: "order", claimId: claim.claimId, claimGeneration: 1,
    status: input.action, action: "retry_authorized", ...changes,
  } }] });
  assert.equal((await run({})).action, "retry_authorized");
  await assert.rejects(run({ action: ["retry_authorized"] }), /action drifted/);
  await assert.rejects(run({ orderId: "another" }), /Order identity/);
});
