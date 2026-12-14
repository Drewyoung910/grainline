import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as context from "../src/lib/dbUserContextState.ts";
import * as errors from "../src/lib/prismaRawSqlError.ts";
import { Prisma } from "@prisma/client";

const seen = "9".repeat(64);
const mutation = loadWithStubs("src/lib/orderStaffMutationAuthority.ts", {
  "@/lib/dbUserContextState": context,
});

function fixture(result, { role = "ADMIN", pin = true } = {}) {
  const writes = [];
  const paths = [];
  const client = {
    async $queryRaw(parts, ...args) {
      writes.push([parts.join("?"), args]);
      return [{ status: result }];
    },
  };
  const actions = loadWithStubs("src/app/admin/actions.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk", sessionId: "session" }) },
    "next/headers": { cookies: async () => ({ get: () => ({ value: "cookie" }) }) },
    "next/cache": { revalidatePath: path => paths.push(path) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/userIdentityAccess": { userClerkGate: async () => ({ id: "actor", role }) },
    "@/lib/adminPin": { verifyAdminPinCookieValue: async () => pin },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => client },
    "@/lib/orderStaffMutationAuthority": mutation,
  });
  return { writes, paths, submit: version => actions.markReviewed("order", version, { ok: false }) };
}

test("only the displayed review version can be submitted through the isolated staff client", async () => {
  for (const role of ["EMPLOYEE", "ADMIN"]) {
    const { writes, paths, submit } = fixture("updated", { role });
    assert.equal((await submit(seen)).ok, true);
    assert.equal(writes.length, 1);
    assert.match(writes[0][0], /grainline_order_staff_mark_reviewed_v2\(/);
    assert.deepEqual(writes[0][1], ["actor", "order", seen]);
    assert.deepEqual(paths, ["/admin/orders/order", "/admin/flagged", "/admin/orders"]);
  }
});

test("old forms, malformed versions and unauthorized submissions cannot write", async () => {
  for (const bad of [undefined, null, "", { ok: true }, [seen], seen + " ", "G".repeat(64)]) {
    const { submit, writes } = fixture("updated");
    assert.equal((await submit(bad)).ok, false);
    assert.equal(writes.length, 0);
  }
  for (const options of [{ role: "USER" }, { pin: false }]) {
    const { submit, writes } = fixture("updated", options);
    assert.equal((await submit(seen)).ok, false);
    assert.equal(writes.length, 0);
  }
});

test("stale and blocked reviews never retry with the latest version", async () => {
  for (const result of ["stale", "unchanged", "unexpected"]) {
    const { submit, paths, writes } = fixture(result);
    const state = await submit(seen);
    assert.equal(state.ok, false);
    if (result === "stale") assert.match(state.error, /changed.*reload/i);
    assert.equal(writes.length, 1);
    assert.deepEqual(paths, []);
  }
});

test("review panel hides the action without a version and keeps the separate refund workflow", () => {
  const bindings = [];
  const Panel = loadWithStubs("src/app/admin/orders/[id]/AdminOrderActions.tsx", {
    "../../actions": { markReviewed: { bind: (...args) => { bindings.push(args); return () => {}; } },
      recordLabelVoided: () => {}, appendNote: () => {} },
    "./refundReconciliationActions": { reconcileAmbiguousOrderRefund: () => {}, inspectClosedRefund: () => {} },
    "react-dom": { useFormStatus: () => ({ pending: false }) },
  }).default;
  const render = (version, inspect = false, claim = version ? null : "ambiguous") => renderToStaticMarkup(React.createElement(Panel, {
    orderId: "order", reviewNeeded: true, reviewVersion: version,
    canReconcileRefundClaim: !!claim, refundClaimState: claim, canInspectClosedRefund: inspect,
  }));
  assert.match(render(seen), /Mark as Reviewed/);
  assert.deepEqual(bindings[0], [null, "order", seen]);
  const blocked = render(null);
  assert.doesNotMatch(blocked, /Mark as Reviewed/);
  assert.match(blocked, /Stripe reconciliation/);
  for (const active of [blocked, render(null, false, "pending")]) {
    assert.match(active, /may issue a refund/);
    assert.doesNotMatch(active, /name="confirmed"|name="confirmationReason"|name="version"/);
    assert.match(active, /Check Stripe without issuing a refund/);
    assert.doesNotMatch(active, /only safe result/);
  }
  assert.match(blocked, /review stays open/i);
  const diagnostic = /Compare test refund with Stripe/;
  assert.doesNotMatch(render(null, false, null), diagnostic);
  assert.doesNotMatch(render(null, true, "pending"), diagnostic);
  assert.doesNotMatch(render(seen, true), diagnostic);
  const closed = render(null, true, null);
  assert.match(closed, diagnostic);
  assert.match(closed, /cannot clear a hold or issue a refund/);
  assert.doesNotMatch(closed, /Mark as Reviewed|Stripe reconciliation/);
});

test("the active claim panel names only the reviewed decision and drops it while checking", () => {
  let pending = false;
  const preview = () => {};
  const proposal = { version: seen, label: "Retry $12.00 refund", explanation: "May send money." };
  const Panel = loadWithStubs("src/app/admin/orders/[id]/AdminOrderActions.tsx", {
    "../../actions": { markReviewed: () => {}, recordLabelVoided: () => {}, appendNote: () => {} },
    "./refundReconciliationActions": { reconcileAmbiguousOrderRefund: preview, inspectClosedRefund: () => {} },
    "react-dom": { useFormStatus: () => ({ pending: false }) },
    react: { ...React, useActionState: (action, initial) => [
      action.name === "bound preview" ? { ok: true, proposal } : initial, () => {}, pending,
    ] },
  }).default;
  const render = () => renderToStaticMarkup(React.createElement(Panel, {
    orderId: "order", reviewNeeded: true, reviewVersion: null, refundClaimState: "ambiguous", canReconcileRefundClaim: true,
  }));
  const checked = render();
  for (const text of [proposal.label, proposal.explanation, 'name="confirmationReason"', 'name="confirmed"', 'name="version"']) {
    assert.ok(checked.includes(text));
  }
  assert.doesNotMatch(checked, /name="reason"|Mark as Reviewed/);
  pending = true;
  assert.doesNotMatch(render(), /Retry|name="confirmed"|name="version"/);
});

test("only an interrupted preview asks for a separate transfer check", () => {
  let interrupted = true;
  const inspect = () => {};
  const Panel = loadWithStubs("src/app/admin/orders/[id]/AdminOrderActions.tsx", {
    "../../actions": { markReviewed: () => {}, recordLabelVoided: () => {}, appendNote: () => {} },
    "./refundReconciliationActions": { reconcileAmbiguousOrderRefund: () => {}, inspectClosedRefund: inspect },
    "react-dom": { useFormStatus: () => ({ pending: false }) },
    react: { ...React, useActionState: (action, initial) => [
      action.name === "bound inspect" ? { ok: true, matchVersion: seen, interrupted } : initial,
      () => {}, false,
    ] },
  }).default;
  const render = () => renderToStaticMarkup(React.createElement(Panel, {
    orderId: "order", reviewNeeded: true, reviewVersion: null, refundClaimState: null, canInspectClosedRefund: true,
  }));
  const held = render();
  assert.match(held, /name="transfers"/);
  assert.match(held, /seller transfer or reversal/);
  assert.doesNotMatch(held, /Mark as Reviewed|process refund claim/);
  interrupted = false;
  assert.match(render(), /Recheck and record match/);
  assert.doesNotMatch(render(), /name="transfers"/);
});

test("detail obtains the version in the same query, and a missing draft can only fall back to reading", async () => {
  const read = loadWithStubs("src/lib/orderStaffReadAuthority.ts", {
    "@prisma/client": { Prisma }, "@/lib/dbUserContextState": context,
    "@/lib/orderStaffReadState": { staffOrderDetailFromRows: rows => rows[0] },
    "@/lib/prismaRawSqlError": errors,
  }).readStaffOrderDetail;
  for (const code of ["", "42883", "42501"]) {
    const calls = [];
    const result = read("actor", "order", { async $queryRaw(query) {
      calls.push(query.text);
      if (calls.length === 1 && code) throw Object.assign(new Error("fixture"), {
        name: "PrismaClientKnownRequestError", code: "P2010", clientVersion: "test", meta: { code },
      });
      return [{ review_version: calls.length === 1 ? seen : null }];
    } });
    if (code === "42501") await assert.rejects(result, /fixture/);
    else assert.equal((await result).review_version, code ? null : seen);
    assert.match(calls[0], /grainline_order_staff_review_version/);
    assert.match(calls[0], /grainline_order_staff_detail_v2/);
    assert.equal(calls.length, code === "42883" ? 2 : 1);
    if (calls[1]) assert.doesNotMatch(calls[1], /grainline_order_staff_review_version/);
  }
});

test("staff package void needs a settled deduction and an available label", () => {
  const Panel = loadWithStubs("src/app/admin/orders/[id]/AdminOrderActions.tsx", {
    "../../actions": { markReviewed: () => {}, recordLabelVoided: () => {}, appendNote: () => {} },
    "./refundReconciliationActions": { reconcileAmbiguousOrderRefund: () => {}, inspectClosedRefund: () => {} },
    "react-dom": { useFormStatus: () => ({ pending: false }) },
    react: { ...React, useActionState: (_, initial) => [initial, () => {}, false] },
  }).default;
  const render = (labelClawbackStatus, packageLabels = [{ id: "parcel", description: "Box 1" }]) =>
    renderToStaticMarkup(React.createElement(Panel, {
      orderId: "order", reviewNeeded: false, reviewVersion: null, refundClaimState: null,
      labelStatus: "PURCHASED", labelClawbackStatus, packageLabels,
    }));
  for (const status of [null, "MANUAL_REVIEW", "RETRY_PENDING", "RETRYING"]) {
    const html = render(status);
    assert.doesNotMatch(html, /name="evidence"/);
    assert.match(html, /postage deduction/i);
  }
  for (const status of ["NOT_REQUIRED", "REVERSED"]) {
    assert.match(render(status), /name="packageId"/);
    assert.doesNotMatch(render(status, []), /name="evidence"/);
  }
  assert.match(render(null, null), /name="evidence"/);
  assert.doesNotMatch(render("RETRY_PENDING", null), /name="evidence"/);
});
