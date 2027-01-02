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

test("both saved notes and label evidence carry a retention warning before entry", () => {
  for (const status of [null, "MANUAL_REVIEW", "RETRY_PENDING"]) {
    const text = render(status);
    const warning = text.indexOf("can replace saved review notes");
    assert.ok(warning >= 0 && warning < text.indexOf("Append internal note"));
    if (text.includes("Carrier void or reconciliation evidence")) {
      assert.ok(warning < text.indexOf("Carrier void or reconciliation evidence"));
    }
    assert.match(text, /only copy of evidence/);
  }
});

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
        if (state.result === "late-pin") throw new Error("Admin PIN required");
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
    "react-dom": { useFormStatus },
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
    const help = find(panel, p => p.href === "/admin/orders");
    return { form, field, help, panel };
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
  return {
    state, send, inspect: commit,
    html() { return renderToStaticMarkup(commit().panel); },
    type(text) { commit().field.ref.current.value = text; },
    submit() { return send(input.value); },
  };
}

for (const name of ["note", "evidence"]) {
  test(name + " cannot accept draft text before the session is known", t => {
    const f = staffDraft(t, name);
    f.state.loaded = false;
    assert.equal(f.inspect().field.disabled, true);
    f.state.loaded = true;
    f.state.session = null;
    assert.equal(f.inspect().field.disabled, true);
    f.state.session = "known";
    assert.equal(f.inspect().field.disabled, false);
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

for (const name of ["note", "evidence"]) {
  test(name + " can wait in this tab while staff check Orders before a first submission", async t => {
    const draft = staffDraft(t, name);
    const content = "Staff only\nOrder #123 桜";
    draft.type(content);
    draft.state.pin = false; // Access expired after typing.
    const { help, field } = draft.inspect();
    assert.ok(help, "offer an access check before submission");
    assert.equal(field["aria-describedby"], "staff-draft-help");
    assert.equal(help.href, "/admin/orders");
    assert.equal(help.target, "_blank");
    assert.equal(help.rel, "noopener noreferrer");
    assert.equal(help.onClick, undefined);
    const guidance = render(null);
    assert.match(guidance, /open Orders in a new tab before submitting/i);
    assert.match(guidance, /return here to submit/);
    assert.deepEqual(draft.state.calls, []);

    const access = loadWithStubs("src/lib/adminPageAccess.ts", {
      "@clerk/nextjs/server": { auth: () => ({ userId: draft.state.viewer, sessionId: draft.state.session }) },
      "@/lib/userIdentityAccess": { userClerkGate: () => ({ id: draft.state.staffId, role: draft.state.role }) },
      "next/headers": { cookies: () => ({ get: () => undefined }) },
      "@/lib/adminPin": { verifyAdminPinCookieValue: () => draft.state.pin },
    });
    const reads = [];
    const orders = loadWithStubs("src/app/admin/orders/page.tsx", {
      "@/lib/adminPageAccess": access,
      "@/components/AdminPinGate": { default: "challenge" },
      "@/lib/queryParams": { parseBoundedPositiveIntParam: (_, fallback) => fallback },
      "@/lib/orderStaffReadAuthority": { readStaffOrderPage: (user, scope) => {
        reads.push([user, scope]);
        return { totalCount: 0, safePage: 1, orders: [] };
      }, readStaffOrderDetail: unused },
    }).default;
    const open = () => orders({ searchParams: Promise.resolve({}) });
    assert.equal((await open()).type, "challenge");
    assert.deepEqual(reads, []);
    assert.equal(draft.inspect().field.ref.current.value, content);
    // Model the normal challenge succeeding in the other tab, without any draft data.
    draft.state.pin = true;
    assert.equal((await open()).type, "div");
    assert.deepEqual(reads, [["staff", "ALL"]]);
    assert.deepEqual(draft.state.calls, []);
    assert.equal(draft.inspect().field.ref.current.value, content);
    assert.equal((await draft.submit()).result.ok, true);
    assert.deepEqual(draft.state.calls, name === "note" ? ["note"] : ["note", "label"]);
    assert.equal(draft.inspect().field.ref.current.value, "");

    // An ignored warning or later expiry still fails closed with no recovery.
    draft.type(content);
    draft.state.pin = false;
    const refusal = await draft.submit();
    assert.match(refusal.result.error, /PIN has expired/);
    draft.state.pin = true;
    assert.equal(draft.inspect().field.ref.current.value, "");
    assert.deepEqual(draft.state.calls, name === "note" ? ["note"] : ["note", "label"]);
  });
}

for (const name of ["note", "evidence"]) {
  test(name + " staff access feedback distinguishes a gate refusal from a later error", async t => {
    const draft = staffDraft(t, name);
    const text = "Private draft 123";
    draft.state.pin = false;
    const stopped = await draft.send(text);
    assert.deepEqual(draft.state.calls, []);
    assert.equal(stopped.text, "");
    assert.equal(stopped.result.restoreFor, undefined);
    assert.equal(stopped.result.checkPin, true);
    const html = draft.html();
    assert.match(html, /role="alert"[^>]*>This submission stopped before saving/);
    assert.match(html, /href="\/admin\/orders" target="_blank" rel="noopener noreferrer"[^>]*>Open Orders to check access/);
    assert.match(html, /draft was cleared/);
    assert.doesNotMatch(html, /Private draft 123/);
    draft.state.pin = true;
    assert.equal(draft.inspect().field.ref.current.value, "");
    assert.deepEqual(draft.state.calls, []);
    draft.state.result = "late-pin";
    const uncertain = await draft.send(text);
    assert.equal(uncertain.text, "");
    assert.equal(uncertain.result.checkPin, undefined);
    assert.equal(uncertain.result.restoreFor, undefined);
    assert.doesNotMatch(draft.html(), /stopped before saving|Open Orders to check access|Private draft 123/);
    assert.deepEqual(draft.state.calls, ["note"]);
    draft.state.result = "updated";
    assert.equal((await draft.send(text)).result.ok, true);
    assert.equal(draft.inspect().field.ref.current.value, "");
    assert.deepEqual(draft.state.calls, name === "note" ? ["note", "note"] : ["note", "note", "label"]);
  });

  test(name + " duplicate press before or during the pending state cannot enqueue a second action", async t => {
    const draft = staffDraft(t, name);
    draft.type("Carrier record, retained");
    const attempt = panel => {
      let prevented = false;
      panel.form.onSubmit({ preventDefault() { prevented = true; } });
      return prevented;
    };
    const initial = draft.inspect();
    assert.equal(attempt(initial), false);
    assert.equal(attempt(initial), true);
    assert.equal(attempt(draft.inspect(true)), true);
    assert.deepEqual(draft.state.calls, []);
  });
}

test("PIN middleware refusal and unknown outcome avoid an instruction to repeat an action", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const server = require("next/server");
  const { createRouteMatcher } = require("@clerk/nextjs/server");
  let checks = 0;
  const gate = loadWithStubs("src/middleware.ts", {
    "@clerk/nextjs/server": { clerkMiddleware: callback => callback, createRouteMatcher },
    "next/server": server,
    "@/lib/requestId": await import("../src/lib/requestId.ts"),
    "@/lib/privateResponse": await import("../src/lib/privateResponse.ts"),
    "@/lib/httpStatus": await import("../src/lib/httpStatus.ts"),
    "@/lib/ensureUser": { ensureUserByClerkId: () => ({ role: "EMPLOYEE" }) },
    "@/lib/accountStateCache": { getCachedAccountStateForMiddleware: async () => ({}) },
    "@/lib/adminPin": { ADMIN_PIN_COOKIE_NAME: "test-pin", verifyAdminPinCookieValue: async () => { checks++; return false; } },
  }).default;
  const response = await gate(async () => ({ userId: "staff", sessionId: "session" }),
    new server.NextRequest("https://fixture.invalid/admin/orders/order", { method: "POST" }));
  assert.equal(checks, 1);
  assert.equal(response.status, 403);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.deepEqual(await response.json(), { error: "Admin PIN required" });
  // Non-action responses such as JSON 403 and an interrupted reply can share this Next error.
  const Boundary = loadWithStubs("src/app/admin/error.tsx", {
    "@/components/icons": { AlertTriangle: () => null },
  }).default;
  const html = renderToStaticMarkup(createElement(Boundary, {
    error: new Error("An unexpected response was received from the server."), retry: unused, reset: unused,
  }));
  assert.match(html, /couldn’t confirm the result/);
  assert.match(html, /Check what was saved before submitting/);
  assert.doesNotMatch(html, /that action was not carried out|try the action again|<form/);
});

for (const name of ["note", "evidence"]) {
  test(name + " unlocks after cancelled dispatch without waiting for an action or rerender", async t => {
    const draft = staffDraft(t, name);
    draft.type("Synthetic private draft");
    const panel = draft.inspect();
    const send = () => {
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      panel.form.onSubmit(event);
      return event;
    };
    const first = send();
    assert.equal(first.defaultPrevented, false);
    first.preventDefault(); // a later submit listener stops React from dispatching
    assert.equal(send().defaultPrevented, true, "still lock a second press in this turn");
    await Promise.resolve();
    assert.equal(send().defaultPrevented, false, "a later explicit press must work without an action response");
    assert.equal(panel.field.ref.current.value, "Synthetic private draft");
    assert.deepEqual(draft.state.calls, []);
  });

  test(name + " repeated identical PIN refusals and a deliberate save never replay the draft", async t => {
    const draft = staffDraft(t, name);
    draft.state.pin = false;
    const original = await draft.send("Synthetic first draft");
    const again = await draft.send("Synthetic second draft");
    assert.equal(original.result.checkPin, true);
    assert.strictEqual(again.result, original.result);
    assert.equal(again.text, "");
    assert.deepEqual(draft.state.calls, []);
    draft.state.pin = true;
    assert.equal(draft.inspect().field.ref.current.value, "");
    assert.equal((await draft.send("New explicit submission")).result.ok, true);
    assert.deepEqual(draft.state.calls, name === "note" ? ["note"] : ["note", "label"]);
  });
}
