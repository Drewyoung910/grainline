import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { useFormStatus } from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const unused = () => assert.fail("Rendering an order must not invoke a staff action");
const { default: Actions } = loadWithStubs("src/app/admin/orders/[id]/AdminOrderActions.tsx", {
  "react-dom": { useFormStatus },
  "../../actions": { markReviewed: unused, recordLabelVoided: unused, appendNote: unused },
  "./refundReconciliationActions": { reconcileAmbiguousOrderRefund: unused },
});

function render(labelClawbackStatus, overrides = {}) {
  return renderToStaticMarkup(createElement(Actions, {
    orderId: "order", reviewNeeded: true, labelStatus: "PURCHASED", labelClawbackStatus,
    canReconcileRefundClaim: false, refundClaimState: null, ...overrides,
  })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

for (const status of ["RETRY_PENDING", "RETRYING", "MANUAL_REVIEW"]) {
  test(`label-cost ${status} prevents a review acknowledgement without blocking unrelated actions`, () => {
    const text = render(status, { canReconcileRefundClaim: true, refundClaimState: "ambiguous" });
    assert.doesNotMatch(text, /Mark as Reviewed/);
    assert.match(text, /label cost/i);
    assert.match(text, /Append Note/);
    assert.match(text, /Inspect Stripe and reconcile exact claim/);
    assert.equal(text.includes("Record Label Voided"), status === "MANUAL_REVIEW");
    assert.doesNotMatch(render(status, { labelStatus: "VOIDED" }), /Mark as Reviewed|Record Label Voided/);
  });
}

test("manual label cost review needs purchase evidence even after a carrier void", () => {
  for (const labelStatus of ["PURCHASED", "VOIDED"]) {
    const text = render("MANUAL_REVIEW", { labelStatus });
    assert.match(text, /Shipping label cost needs manual review/);
    assert.match(text, /transfer reversal.*exact label purchase/);
    assert.match(text, /order and amount alone/i);
    assert.match(text, /Do not start a separate deduction/);
    assert.doesNotMatch(text, /Mark as Reviewed|Resolve label-cost reconciliation|Retry deduction/);
  }
});

for (const [status, description] of [
  ["RETRY_PENDING", "Grainline has marked the deduction for retry"],
  ["RETRYING", "The deduction is marked in progress"],
]) {
  test(`label cost ${status} is distinct from manual review`, () => {
    const text = render(status);
    assert.ok(text.includes(description));
    assert.match(text, /Do not start a separate deduction/);
    assert.doesNotMatch(text, /needs manual review|Mark as Reviewed|Record Label Voided/);
  });
}

test("no manual resolution advice follows from an unrelated or absent review", () => {
  for (const status of [null, "REVERSED", "NOT_REQUIRED", "UNKNOWN"]) {
    assert.doesNotMatch(render(status), /exact label purchase|Do not start a separate deduction/);
  }
  assert.doesNotMatch(render("MANUAL_REVIEW", { reviewNeeded: false }), /exact label purchase/);
});

test("ordinary review keeps its own controls and respects the refund permission", () => {
  for (const status of [null, "REVERSED"]) {
    const text = render(status, { refundClaimState: "pending" });
    assert.match(text, /Mark as Reviewed/);
    assert.match(text, /Record Label Voided/);
    assert.doesNotMatch(text, /Inspect Stripe and reconcile exact claim/);
  }
  assert.doesNotMatch(render(null, { reviewNeeded: false }), /Mark as Reviewed/);
});

test("recording a reconciled carrier label does not promise refund eligibility", () => {
  for (const status of [null, "MANUAL_REVIEW"]) {
    const text = render(status);
    assert.match(text, /Record Label Voided/);
    assert.match(text, /Other refund checks still apply/);
    assert.doesNotMatch(text, /removes the app-level refund block/);
  }
});

test("label record distinguishes the Grainline status from a carrier action", () => {
  const text = render("MANUAL_REVIEW");
  assert.match(text, /Grainline records both outcomes as VOIDED/);
  assert.match(text, /does not void postage, settle its cost or issue a refund/);
  assert.match(text, /Record Label Voided in Grainline/);
  assert.doesNotMatch(text, /Mark as Reviewed/);
});

test("a capacity refusal restores only this submission after React clears the field", (t) => {
  function recordLabelVoided() { unused(); }
  const refs = [];
  let next, pending, result, effects;
  const { default: Panel } = loadWithStubs("src/app/admin/orders/[id]/AdminOrderActions.tsx", {
    react: {
      useRef: initial => refs[next++] ??= { current: initial },
      useEffect: action => effects.push(action),
      useActionState: (action, initial) => action.name === "bound recordLabelVoided"
        ? [result, action, pending] : [initial, action, false],
    },
    "@clerk/nextjs": { useAuth: () => ({ isLoaded: true, userId: "first", sessionId: "s" }) },
    "../../actions": { markReviewed: unused, recordLabelVoided, appendNote: unused },
    "./refundReconciliationActions": { reconcileAmbiguousOrderRefund: unused },
  });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { confirm: () => true } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else delete globalThis.window;
  });
  const input = { value: "" };
  function find(node, match) {
    if (Array.isArray(node)) return node.map(child => find(child, match)).find(Boolean);
    if (!node?.props) return null;
    return match(node.props) ? node.props : find(node.props.children, match);
  }
  function commit(state, waiting = false) {
    next = 0;
    effects = [];
    result = state;
    pending = waiting;
    const view = Panel({ orderId: "order", staffId: "staff", staffRole: "EMPLOYEE", reviewNeeded: true, labelStatus: "PURCHASED",
      labelClawbackStatus: "MANUAL_REVIEW", canReconcileRefundClaim: false, refundClaimState: null });
    const form = find(view, p => p.action?.name === "bound recordLabelVoided");
    const field = find(form.children, p => p.name === "evidence");
    if (field.ref) field.ref.current = input;
    for (const fn of effects) fn();
    return { form, field };
  }
  const refused = { ok: false, labelNotesFull: true, restoreFor: { id: "staff", role: "EMPLOYEE" } };
  let state = { ok: false };
  for (const reply of [refused, refused, { ok: false, error: "Unauthorised" }, { ok: true }, refused]) {
    const text = "Carrier receipt\nwith a full reference";
    const { form } = commit(state);
    input.value = text;
    form.onSubmit({ preventDefault: unused });
    const saving = commit(state, true);
    // React may reset uncontrolled controls before new event handlers are installed.
    input.value = "";
    const settled = commit(reply);
    assert.equal(input.value, reply.labelNotesFull ? text : "");
    assert.equal(saving.field.readOnly, true);
    assert.equal(settled.field.readOnly, false);
    input.value = "";
    commit(refused);
    assert.equal(input.value, "");
    state = reply;
  }
});

function staffDraft(t, name) {
  const state = { viewer: "first", session: "s", loaded: true, confirm: true, staffId: "staff", pin: true, calls: [], result: "updated", role: "EMPLOYEE" };
  const pin = loadWithStubs("src/lib/adminPinApi.ts");
  const actions = loadWithStubs("src/app/admin/actions.ts", {
    "@/lib/staffFormText": loadWithStubs("src/lib/staffFormText.ts"),
    "@/lib/textLength": loadWithStubs("src/lib/textLength.ts"),
    "@clerk/nextjs/server": { auth: async () => ({ userId: state.viewer, sessionId: state.session }) },
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    "@/lib/userIdentityAccess": { userClerkGate: async () => ({
      id: state.staffId, role: state.role, banned: state.banned, deletedAt: state.deletedAt,
    }) },
    "@/lib/adminPin": { verifyAdminPinCookieValue: async () => state.pin },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: !state.limited }) },
    "@/lib/adminPinApi": pin,
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => ({ $transaction: callback => callback({}) }) },
    "@/lib/orderStaffMutationAuthority": {
      appendStaffOrderNote: async () => {
        state.calls.push("note");
        if (state.result === "unknown") throw new Error("unconfirmed");
        return name === "note" ? state.result : "updated";
      },
      recordStaffOrderLabelVoided: async () => { state.calls.push("label"); return state.result; },
    },
  });
  const actionName = name === "note" ? "appendNote" : "recordLabelVoided";
  const refs = [];
  let cursor, effects, pending, result = { ok: false };
  const { default: Panel } = loadWithStubs("src/app/admin/orders/[id]/AdminOrderActions.tsx", {
    react: {
      useRef: initial => refs[cursor++] ??= { current: initial },
      useEffect: effect => effects.push(effect),
      useActionState: (action, initial) => action.name === "bound " + actionName
        ? [result, action, pending] : [initial, action, false],
    },
    "@clerk/nextjs": { useAuth: () => ({ isLoaded: state.loaded, userId: state.viewer, sessionId: state.session }) },
    "../../actions": actions,
    "./refundReconciliationActions": { reconcileAmbiguousOrderRefund: unused },
  });
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { confirm: () => state.confirm } });
  t.after(() => old ? Object.defineProperty(globalThis, "window", old) : delete globalThis.window);
  const input = { value: "" };
  function find(node, test) {
    if (Array.isArray(node)) return node.map(child => find(child, test)).find(Boolean);
    if (!node?.props) return null;
    return test(node.props) ? node.props : find(node.props.children, test);
  }
  function commit(waiting = false) {
    cursor = 0;
    effects = [];
    pending = waiting;
    const panel = Panel({ orderId: "order", staffId: "staff", staffRole: "EMPLOYEE", reviewNeeded: true, labelStatus: "PURCHASED",
      labelClawbackStatus: null, canReconcileRefundClaim: false, refundClaimState: null });
    const form = find(panel, p => p.action?.name === "bound " + actionName);
    const field = find(form.children, p => p.name === name);
    field.ref.current = input;
    for (const effect of effects) effect();
    return { form, field };
  }
  async function send(text, change) {
    const { form } = commit();
    input.value = text;
    let cancelled = false;
    form.onSubmit?.({ preventDefault() { cancelled = true; } });
    if (cancelled) return { cancelled, text: input.value };
    const data = new FormData();
    data.set(name, text);
    const saving = commit(true);
    result = await form.action(result, data);
    assert.equal(JSON.stringify(result).includes(text), false);
    input.value = "";
    change?.(state, input, commit);
    const settled = commit();
    return { text: input.value, result, locked: !!saving.field.readOnly, editable: !settled.field.readOnly };
  }
  return { state, send, commit };
}

for (const name of ["note", "evidence"]) {
  test(name + " cannot accept draft text before the session is known", t => {
    const f = staffDraft(t, name);
    f.state.loaded = false;
    assert.equal(f.commit().field.disabled, true);
    f.state.loaded = true;
    f.state.session = null;
    assert.equal(f.commit().field.disabled, true);
    f.state.session = "known";
    assert.equal(f.commit().field.disabled, false);
    assert.deepEqual(f.state.calls, []);
  });

  test(name + " restores a confirmed refusal and clears on success without resubmission", async t => {
    const f = staffDraft(t, name);
    const text = "Original\nprivate staff text";
    f.state.result = name === "note" ? "too_long" : "active_clawback";
    const refused = await f.send(text);
    assert.equal(refused.result.ok, false);
    assert.equal(refused.text, text);
    assert.ok(refused.locked && refused.editable);
    assert.deepEqual(f.state.calls, name === "note" ? ["note"] : ["note", "label"]);
    assert.equal((await f.send(text, (_, input) => { input.value = "new edit"; })).text, "new edit");
    f.state.result = "updated";
    const saved = await f.send(text);
    assert.equal(saved.result.ok, true);
    assert.equal(saved.text, "");
  });

  test(name + " preserves the exact rejected input only after a verified staff check", async t => {
    const f = staffDraft(t, name);
    const text = name === "note" ? "  " : " short ";
    const rejected = await f.send(text);
    assert.equal(rejected.text, text);
    assert.equal(rejected.result.ok, false);
    const long = "A".repeat(name === "note" ? 2001 : 1001);
    assert.equal((await f.send(long)).text, long);
    assert.deepEqual(f.state.calls, []);
    if (name === "evidence") {
      f.state.result = "not_purchased";
      const record = "Carrier reference";
      assert.equal((await f.send(record)).text, record);
    }
  });

  test(name + " never restores after loss of access, changed staff or an uncertain write", async t => {
    const f = staffDraft(t, name);
    const text = "Private record";
    f.state.result = "too_long";
    f.state.pin = false;
    const expired = await f.send(text);
    assert.match(expired.result.error, /PIN has expired/);
    assert.equal(expired.text, "");
    assert.equal(expired.result.restoreFor, undefined);
    f.state.pin = true;
    f.state.role = "USER";
    assert.equal((await f.send(text)).text, "");
    f.state.role = "EMPLOYEE";
    for (const gate of ["limited", "banned", "deletedAt"]) {
      f.state[gate] = true;
      assert.equal((await f.send(text)).text, "");
      f.state[gate] = false;
    }
    assert.deepEqual(f.state.calls, []);
    f.state.role = "ADMIN";
    assert.equal((await f.send(text)).text, "");
    f.state.role = "EMPLOYEE";
    f.state.staffId = "other";
    assert.equal((await f.send(text)).text, "");
    f.state.staffId = "staff";
    assert.equal((await f.send(text, s => { s.viewer = "other"; })).text, "");
    f.state.viewer = "first";
    assert.equal((await f.send(text, s => { s.session = "new-session"; })).text, "");
    assert.equal((await f.send(text, s => { s.loaded = false; })).text, "");
    f.state.loaded = true;
    assert.equal((await f.send(text, (s, _, render) => {
      s.viewer = null;
      render(true);
      s.viewer = "first";
    })).text, "");
    for (const result of ["missing", "unknown"]) {
      f.state.result = result;
      assert.equal((await f.send(text)).text, "");
    }
  });
}

test("canceling the carrier confirmation keeps the draft and requires a fresh submission", async t => {
  const fixture = staffDraft(t, "evidence");
  const text = "Carrier reference 253";
  fixture.state.confirm = false;
  assert.deepEqual(await fixture.send(text), { cancelled: true, text });
  assert.deepEqual(fixture.state.calls, []);
  fixture.state.confirm = true;
  assert.equal((await fixture.send(text)).result.ok, true);
  assert.deepEqual(fixture.state.calls, ["note", "label"]);
});
