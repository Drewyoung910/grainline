import assert from "node:assert/strict";
import test from "node:test";
import { createElement, useActionState, useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as policy from "../src/lib/orderRefundReconciliationState.ts";

const unexpected = () => assert.fail("A no-effect release must not start another refund");

async function reconcile(source, disposition, ageHours = 25) {
  const calls = [];
  const claim = { source, claimId: "claim", claimGeneration: 3n, providerAuthorizedAtSeconds: 1798156800 };
  const action = loadWithStubs("src/app/admin/orders/[id]/refundReconciliationActions.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "user", sessionId: "session" }) },
    "next/headers": { cookies: async () => new Map() },
    "@/lib/userIdentityAccess": { userClerkGate: async () => ({ id: "admin", role: "ADMIN" }) },
    "@/lib/adminPin": { verifyAdminPinCookieValue: async () => true },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/sanitize": { sanitizeText: value => value },
    "@/lib/orderRefundReconciliationAuthority": {
      ...policy,
      prepareOrderRefundReconciliation: async () => claim,
      reconcileOrderRefundClaim: async input => {
        calls.push(input.action);
        return { orderId: "order", reconciliationId: "decision" };
      },
    },
    "@/lib/orderRefundProviderReconciliation": {
      inspectOrderRefundProviderEffect: async () => ({
        disposition, inspectedAtSeconds: claim.providerAuthorizedAtSeconds + ageHours * 3600,
      }),
      resolveOrderRefundProviderOutcome: unexpected,
    },
    "@/lib/orderRefundFinalization": {
      finalizeSellerOrderRefund: unexpected, finalizeBlockedCheckoutOrderRefund: unexpected,
    },
  }).reconcileAmbiguousOrderRefund;
  const form = new FormData();
  form.set("reason", "Verify the outcome of this payment.");
  const result = await action("order", null, form);
  assert.deepEqual(calls, ageHours < 25 ? [] : ["CONFIRMED_NO_PROVIDER_EFFECT"]);
  return result;
}

function render(result, activeClaim, reviewNeeded = true) {
  function reconcileAmbiguousOrderRefund() { unexpected(); }
  const { default: Actions } = loadWithStubs("src/app/admin/orders/[id]/AdminOrderActions.tsx", {
    react: {
      useEffect, useRef,
      useActionState: (action, initial) => useActionState(action,
        action.name === "bound reconcileAmbiguousOrderRefund" ? result : initial),
    },
    "react-dom": { useFormStatus },
    "../../actions": { markReviewed: unexpected, recordLabelVoided: unexpected, appendNote: unexpected },
    "./refundReconciliationActions": { reconcileAmbiguousOrderRefund },
  });
  return renderToStaticMarkup(createElement(Actions, {
    orderId: "order", reviewNeeded, labelStatus: null, labelClawbackStatus: null,
    canReconcileRefundClaim: activeClaim, refundClaimState: activeClaim ? "ambiguous" : null,
  }));
}

for (const disposition of ["TERMINAL_NO_EFFECT", "ABSENT"]) {
  test("blocked checkout " + disposition + " release keeps the warning when the claim form disappears", async () => {
    const result = await reconcile("BLOCKED_CHECKOUT", disposition);
    assert.equal(result.ok, true);
    for (const active of [false, true]) {
      const html = render(result, active);
      assert.match(html, /role="status"[^>]*>[^<]*did not refund the buyer/);
      assert.match(html, /may retry/);
      assert.match(html, /before marking this order reviewed/);
      assert.doesNotMatch(html, /Saved\./);
      assert.equal(html.includes("Inspect Stripe and reconcile exact claim"), active);
    }
    assert.doesNotMatch(render(result, false, false), /did not refund the buyer/);
  });
}

test("seller releases and a blocked checkout still in the waiting period keep their own notices", async () => {
  const seller = render(await reconcile("SELLER", "ABSENT"), true);
  assert.match(seller, /exact claim was released/);
  const waiting = render(await reconcile("BLOCKED_CHECKOUT", "TERMINAL_NO_EFFECT", 24), true);
  assert.match(waiting, /Try again after/);
  assert.doesNotMatch(seller + waiting, /did not refund the buyer/);
});
