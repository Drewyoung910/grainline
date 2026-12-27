import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function load(path, ports, fetch) {
  const { outputText } = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  new Function("exports", "require", "fetch", outputText)(exports, name => {
    assert.ok(Object.hasOwn(ports, name), name);
    return ports[name];
  }, fetch);
  return exports;
}

import { sellerOrderActions } from "./helpers/seller-order-actions.mjs";

function panelFixture(reply) {
  let cursor;
  const values = [];
  const calls = { posts: 0, refreshes: 0 };
  const jsx = (type, props) => ({ type, props });
  const Panel = load("src/components/SellerRefundPanel.tsx", {
    "@/components/SellerOrderActions": sellerOrderActions(),
    react: {
      useRef: initial => values[cursor++] ??= { current: initial },
      useState(initial) {
        const i = cursor++;
        if (!(i in values)) values[i] = initial;
        return [values[i], value => { values[i] = value; }];
      },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "next/navigation": { useRouter: () => ({ refresh: () => calls.refreshes++ }) },
    "@/lib/money": { formatCurrencyCents: cents => String(cents) },
  }, async () => { calls.posts++; return reply(); }).default;
  function render(props = {}) {
    cursor = 0;
    return Panel({ orderId: "order", currency: "usd", orderTotalCents: 5000, refundState: "NONE", ...props });
  }
  function nodes(node) {
    if (Array.isArray(node)) return node.flatMap(nodes);
    return node && typeof node === "object" ? [node, ...nodes(node.props.children)] : [node];
  }
  return {
    calls,
    text: props => nodes(render(props)).filter(n => typeof n === "string").join(" "),
    submit: async () => {
      const button = () => nodes(render()).find(n => n?.type === "button");
      button().props.onClick();
      const submit = button().props.onClick;
      await Promise.all([submit(), submit()]);
    },
  };
}

test("seller panel suppresses same-tick duplicates and only reports confirmed success", async () => {
  for (const refundPending of [true, false, undefined]) {
    const p = panelFixture(() => Response.json({ ok: true, orderId: "order", currency: "usd", refundAmountCents: 5000, refundPending }));
    await p.submit();
    assert.deepEqual(p.calls, { posts: 1, refreshes: 1 });
    assert.match(p.text(), refundPending === false ? /Refund recorded/ : refundPending ? /waiting for confirmation/ : /Check the order/);
    assert.match(p.text({ refundState: "AMBIGUOUS" }), /needs review/);
    assert.match(p.text({ providerRefundPending: true }), /Refund confirmation pending/);
    assert.match(p.text({ refundState: "RECORDED" }), /Refund issued/);
  }
});

test("connection loss and malformed responses prompt a status check and refresh the order", async () => {
  for (const reply of [() => { throw new Error("network"); }, () => Response.json({}), () => new Response("")]) {
    const p = panelFixture(reply);
    await p.submit();
    assert.deepEqual(p.calls, { posts: 1, refreshes: 1 });
    assert.match(p.text(), /Check the order/);
    assert.doesNotMatch(p.text(), /issued successfully|Confirm full refund/);
  }
});

test("refund replay leaves an existing email to its worker and sends only after commit", async () => {
  for (const method of ["finalizeSellerOrderRefund", "finalizeBlockedCheckoutOrderRefund"]) {
    const calls = [];
    const tx = {};
    const record = async (_, client) => {
      assert.equal(client, tx);
      return { restoredActiveListingCount: 1, orderId: "order", buyerUserId: "buyer", refundId: "re_fixture", refundAmountCents: 5000 };
    };
    let created = true;
    const api = load("src/lib/orderRefundFinalization.ts", {
      "@sentry/nextjs": { captureException: () => calls.push("cache failure reported") },
      "@/lib/searchCache": {
        revalidateListingSearchCaches: () => { throw new Error("cache unavailable"); },
        revalidateFeaturedMakerCaches: () => {},
      },
      "@/lib/db": { prisma: { $transaction: async work => {
        const result = await work(tx);
        calls.push("commit");
        return result;
      } } },
      "@/lib/email": { renderRefundIssuedEmail: () => ({}) },
      "@/lib/emailOutbox": {
        enqueueEmailOutboxOnce: async (_, client) => {
          assert.equal(client, tx);
          return { job: { id: "job" }, created };
        },
        processEmailOutboxJobById: async id => calls.push(id),
      },
      "@/lib/localRefundEvidence": { localRefundEvidenceEventId: () => "source" },
      "@/lib/notifications": { createNotificationOrThrow: async (_, client) => assert.equal(client, tx) },
      "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { ORDER_PAYMENT: "order" } },
      "@/lib/orderRefundRecordAuthority": { recordSellerOrderRefund: record, recordBlockedCheckoutOrderRefund: record },
      "@/lib/userEmailDeliveryAccess": { userEmailDeliveryRecipient: async () => ({ email: "buyer@example.test" }) },
    });
    const input = { actorUserId: "seller", claim: { currency: "usd" } };
    await api[method](input);
    created = false;
    await api[method](input);
    assert.deepEqual(calls, ["commit", "cache failure reported", "job", "commit", "cache failure reported"]);
  }
});

test("staff recording a verified effect pins the exact refund and never reopens a commit on cache failure", async () => {
  for (const source of ["SELLER", "BLOCKED_CHECKOUT"]) {
    const calls = [];
    const claim = { source, sourceId: "seller", claimId: "claim", claimGeneration: 1n };
    const finalize = async input => {
      assert.equal(input.orderId, "order");
      assert.equal(input.evidence.refundId, "re_verified");
      calls.push("record");
    };
    let wrongOrder = false;
    const action = load("src/app/admin/orders/[id]/refundReconciliationActions.ts", {
      "@clerk/nextjs/server": { auth: async () => ({ userId: "user", sessionId: "session" }) },
      "next/headers": { cookies: async () => new Map() },
      "next/cache": { revalidatePath: () => { throw new Error("cache unavailable"); } },
      "@/lib/db": { prisma: {} },
      "@/lib/userIdentityAccess": { userClerkGate: async () => ({ id: "admin", role: "ADMIN" }) },
      "@/lib/adminPin": { verifyAdminPinCookieValue: async () => true },
      "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
      "@/lib/sanitize": { sanitizeText: value => value },
      "@/lib/serverErrorLogger": { logServerError: (_, context) => calls.push(context.source) },
      "@/lib/prismaRawSqlError": { getPrismaRawSqlState: () => null },
      "@/lib/orderRefundReconciliationAuthority": {
        prepareOrderRefundReconciliation: async () => claim,
        chooseOrderRefundReconciliationAction: () => ({ action: "CONFIRMED_PROVIDER_EFFECT" }),
        reconcileOrderRefundClaim: async () => ({ orderId: wrongOrder ? "other" : "order", reconciliationId: "decision" }),
        markOrderRefundClaimAmbiguous: async () => calls.push("hold"),
        isStaleBlockedCheckoutRefundReconciliation: () => false,
      },
      "@/lib/orderRefundProviderReconciliation": {
        inspectOrderRefundProviderEffect: async () => ({ providerResult: { primaryRefundId: "re_verified" } }),
        resolveOrderRefundProviderOutcome: async (_, options) => {
          calls.push(options.expectedRefundId);
          return { primaryRefundId: options.expectedRefundId };
        },
      },
      "@/lib/orderRefundRecordAuthority": { orderRefundProviderEvidence: value => ({ refundId: value.primaryRefundId }) },
      "@/lib/orderRefundFinalization": {
        finalizeSellerOrderRefund: finalize, finalizeBlockedCheckoutOrderRefund: finalize,
      },
    }).reconcileAmbiguousOrderRefund;
    const form = new FormData();
    form.set("reason", "Review the provider refund and record the outcome.");
    assert.equal((await action("order", null, form)).ok, true);
    assert.deepEqual(calls, ["re_verified", "record", "admin_refund_cache_refresh"]);
    calls.length = 0;
    wrongOrder = true;
    assert.equal((await action("order", null, form)).ok, false);
    assert.deepEqual(calls, ["hold", "admin_order_refund_reconciliation"]);
  }
});
