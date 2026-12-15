import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as decisions from "../src/lib/orderRefundReconciliationState.ts";

const amount = 12999;
const now = 1_800_000_000;
const discovered = {
  primaryRefundId: "re_known", refundIds: ["re_known"], refundStatuses: ["succeeded"],
  accountingEvidence: { transferReversalId: null, transferReversalAmountCents: null },
};

async function act(source, disposition, age, result, { failFirstSave = false } = {}) {
  const claim = { source, sourceId: "maker", action: "replay", refundAmountCents: amount,
    providerAuthorizedAtSeconds: now - age };
  const inspection = { disposition, inspectedAtSeconds: now, providerResult: result };
  const calls = [];
  const finalize = async ({ evidence, reconciliationId }) => {
    assert.equal(reconciliationId, source === "SELLER" ? undefined : "decision");
    calls.push("save " + evidence.refundId);
    if (failFirstSave && calls.filter(c => c.startsWith("save ")).length === 1) throw new Error("lost reply");
    return { restoredActiveListingCount: 0 };
  };
  const { reconcileAmbiguousOrderRefund } = loadWithStubs("src/app/admin/orders/[id]/refundReconciliationActions.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "staff", sessionId: "session" }) },
    "next/headers": { cookies: async () => ({ get: () => ({ value: "pin" }) }) },
    "@/lib/adminPin": { verifyAdminPinCookieValue: async () => true },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/userIdentityAccess": { userClerkGate: async () => ({ role: "ADMIN", id: "admin" }) },
    "@/lib/sanitize": { sanitizeText: text => text },
    "@/lib/orderRefundReconciliationAuthority": {
      ...decisions,
      prepareOrderRefundReconciliation: async () => claim,
      reconcileOrderRefundClaim: async input => {
        assert.equal(input.inspection, inspection);
        calls.push(input.action);
        return { reconciliationId: "decision" };
      },
      markOrderRefundClaimAmbiguous: async () => calls.push("hold"),
    },
    "@/lib/orderRefundProviderReconciliation": {
      inspectOrderRefundProviderEffect: async () => inspection,
      // A second lookup might be empty. This path can initiate a new refund.
      resolveOrderRefundProviderOutcome: async () => {
        calls.push("retry");
        return { ...discovered, primaryRefundId: "re_retry", refundIds: ["re_retry"] };
      },
    },
    "@/lib/orderRefundRecordAuthority": loadWithStubs("src/lib/orderRefundRecordAuthority.ts"),
    "@/lib/orderRefundFinalization": { finalizeSellerOrderRefund: finalize, finalizeBlockedCheckoutOrderRefund: finalize },
  });
  const data = new FormData();
  data.set("reason", "Verify previously reported refund.");
  const response = await reconcileAmbiguousOrderRefund("order", {}, data);
  return { ok: response.ok, calls };
}

for (const source of ["SELLER", "BLOCKED_CHECKOUT"]) {
  test(source + " records only the verified refund, even after losing a save reply", async () => {
    for (const age of [30, 26 * 3600]) {
      assert.deepEqual(await act(source, "USABLE_REFUND", age, discovered, { failFirstSave: true }), {
        ok: true, calls: ["CONFIRMED_PROVIDER_EFFECT", "save re_known", "save re_known"],
      });
    }
  });
  test(source + " retries only when authorized and never creates during release", async () => {
    assert.deepEqual(await act(source, "ABSENT", 30, null), {
      ok: true, calls: ["RETRY_EXISTING_SCOPE", "retry", "save re_retry"],
    });
    assert.deepEqual(await act(source, "ABSENT", 26 * 3600, null), {
      ok: true, calls: ["CONFIRMED_NO_PROVIDER_EFFECT"],
    });
    assert.deepEqual(await act(source, "ABSENT", 24 * 3600, null), { ok: false, calls: [] });
  });
  test(source + " rejects a decision inconsistent with the inspected receipt before recording it", async () => {
    for (const [disposition, result] of [
      ["USABLE_REFUND", null], ["USABLE_REFUND", { ...discovered, refundIds: [] }], ["ABSENT", discovered],
    ]) {
      assert.deepEqual(await act(source, disposition, 30, result), { ok: false, calls: ["hold"] });
    }
  });
}
