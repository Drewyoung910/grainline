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
    const view = Panel({ orderId: "order", reviewNeeded: true, labelStatus: "PURCHASED",
      labelClawbackStatus: "MANUAL_REVIEW", canReconcileRefundClaim: false, refundClaimState: null });
    const form = find(view, p => p.action?.name === "bound recordLabelVoided");
    const field = find(form.children, p => p.name === "evidence");
    if (field.ref) field.ref.current = input;
    for (const fn of effects) fn();
    return { form, field };
  }
  const refused = { ok: false, labelNotesFull: true };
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
