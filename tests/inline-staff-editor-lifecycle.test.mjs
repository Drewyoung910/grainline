import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.INLINE_STAFF_SOURCE_ROOT ?? process.cwd();
const jsx = { jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }) };
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function text(tree) {
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  if (Array.isArray(tree)) return tree.map(text).join("");
  return tree && typeof tree === "object" ? text(tree.props?.children) : "";
}
const cases = [
  { name: "Remove", path: "src/components/admin/DeleteListingButton.tsx", export: "DeleteListingButton", props: { listingId: "listing", reviewedAt: "version" }, trigger: "Remove listing", close: "Cancel", field: "remove-reason-listing" },
  { name: "Resolve", path: "src/components/admin/ResolveReportButton.tsx", export: "ResolveReportButton", props: { reportId: "report" }, trigger: "Resolve", close: "Cancel", field: "resolve-report-report" },
  { name: "Email", path: "src/components/admin/AdminEmailForm.tsx", export: "AdminEmailForm", props: { defaultTo: "person@example.invalid", defaultSubject: "Original subject", defaultBody: "Original message" }, trigger: "Send email", close: "Close email form", field: "-to-email" },
];

// Actual components, explicit React commit/ref/focus-removal and clock ports.
// Disabled controls cannot edit/focus; removing a focused owner drops to body.
// This does not execute staff APIs, send mail or certify browser/AT behavior.
function fixture(t, config = cases[2], extraProps = {}) {
  const originals = Object.fromEntries(["document", "fetch", "setTimeout", "clearTimeout"].map(key => [key, globalThis[key]]));
  const slots = [], requests = [], timers = new Map(), toasts = [], focusCalls = [];
  let cursor = 0, dirty = false, effects = [], tree, dom = new Map(), elementByNode = new Map(), serial = 0, now = 0, refreshes = 0;
  const makeElement = (key, parent = null) => ({ key, parent, disabled: false, isConnected: true,
    contains(target) { for (let el = target; el; el = el.parent) if (el === this) return true; return false; },
    focus(options) { if (this.isConnected && !this.disabled) { document.activeElement = this; focusCalls.push({ key, options }); } },
  });
  const body = makeElement("body"), outside = makeElement("outside");
  globalThis.document = { body, activeElement: outside };
  globalThis.fetch = (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject }));
  globalThis.setTimeout = (callback, delay) => { const id = ++serial; timers.set(id, { callback, due: now + delay }); return id; };
  globalThis.clearTimeout = id => timers.delete(id);
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const hooks = {
    useState(initial) {
      const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], value => { const next = typeof value === "function" ? value(slots[index]) : value;
        if (!Object.is(next, slots[index])) { slots[index] = next; dirty = true; } }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useId() { const index = cursor++; return slots[index] ??= `staff-editor-${index}`; },
    useLayoutEffect(create, deps) {
      const index = cursor++, previous = slots[index];
      if (!same(previous?.deps, deps)) effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: create() }; });
    },
  };
  hooks.useEffect = hooks.useLayoutEffect;
  const Component = loadWithStubs(resolve(root, config.path), {
    react: hooks, "react/jsx-runtime": jsx,
    "next/navigation": { useRouter: () => ({ refresh: () => { refreshes += 1; } }) },
    "@/components/Toast": { useToast: () => ({ toast: (...args) => toasts.push(args) }) },
    "@/components/icons": { X: "close-icon" },
    "@/lib/apiError": loadWithStubs(resolve("src/lib/apiError.ts")),
  })[config.export];
  function commit() {
    const next = new Map(), nextByNode = new Map();
    function visit(node, path = "root", parent = null) {
      if (Array.isArray(node)) { node.forEach((child, index) => visit(child, `${path}/${index}`, parent)); return; }
      if (!node || typeof node !== "object") return;
      const key = `${path}:${node.type}:${node.key ?? ""}`, element = dom.get(key) ?? makeElement(key, parent);
      element.parent = parent; element.disabled = !!node.props?.disabled; element.isConnected = true;
      next.set(key, element); nextByNode.set(node, element);
      visit(node.props?.children, `${path}/children`, element);
    }
    visit(tree);
    for (const [key, element] of dom) if (!next.has(key)) { element.isConnected = false; if (element.contains(document.activeElement)) document.activeElement = body; }
    // Updating a natively disabled active control can also release its focus.
    if (document.activeElement.disabled) document.activeElement = body;
    for (const node of elementByNode.keys()) if (node.props?.ref && !nextByNode.has(node)) node.props.ref.current = null;
    for (const [node, element] of nextByNode) if (node.props?.ref) node.props.ref.current = element;
    dom = next; elementByNode = nextByNode;
  }
  const props = { ...config.props, ...extraProps };
  let unmounted = false;
  const unmount = () => { if (unmounted) return; unmounted = true;
    for (const slot of [...slots].reverse()) slot?.cleanup?.();
    for (const node of elementByNode.keys()) if (node.props?.ref) node.props.ref.current = null;
  };
  const f = {
    requests, timers, toasts, focusCalls, outside,
    render() {
      for (let turn = 0; turn < 15; turn += 1) {
        cursor = 0; dirty = false; effects = []; tree = Component(props);
        if (dirty) continue; commit(); effects.forEach(effect => effect()); if (!dirty) return tree;
      }
      assert.fail("inline editor did not settle");
    },
    tree: () => tree, refreshes: () => refreshes, active: () => document.activeElement, unmount,
    element: node => elementByNode.get(node),
    field(suffix = config.field) { return nodes(tree).find(node => ["input", "textarea"].includes(node.type) && node.props.id?.endsWith(suffix)); },
    button(label) { const node = nodes(tree).find(node => node.type === "button" && (text(node) === label || node.props["aria-label"] === label)); assert.ok(node, label); return node; },
    focus(node) { elementByNode.get(node).focus(); },
    focusOutside() { outside.focus(); },
    click(label, { focus = true } = {}) { const node = f.button(label); if (node.props.disabled) return false; if (focus) f.focus(node); node.props.onClick(); f.render(); return true; },
    edit(suffix, value) { const node = f.field(suffix); assert.ok(node, suffix); if (node.props.disabled || node.props.readOnly) return false;
      f.focus(node); node.props.onChange({ target: { value } }); f.render(); return true; },
    submit() { const form = nodes(tree).find(node => node.type === "form"); assert.ok(form); void form.props.onSubmit({ preventDefault() {} }); f.render(); },
    async answer({ ok = true, data = { ok: true }, network = false, status = ok ? 200 : 503, redirected = false, html } = {}) {
      const request = requests.at(-1); assert.ok(request); if (network) request.reject(new Error("Controlled transport failure"));
      else {
        const response = html ? new Response(html) : Response.json(data, { status });
        if (redirected) Object.defineProperty(response, "redirected", { value: true });
        request.resolve(response);
      }
      await new Promise(resolve => setImmediate(resolve)); if (!unmounted) f.render();
    },
    advance(ms) { const target = now + ms; for (;;) { const next = [...timers].filter(([, timer]) => timer.due <= target).sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) break; now = next[1].due; timers.delete(next[0]); next[1].callback(); f.render(); } now = target; },
  };
  t.after(() => { unmount(); assert.equal(timers.size, 0, "unmount clears owned close timers");
    for (const [key, value] of Object.entries(originals)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; } });
  f.render(); return f;
}

for (const config of cases) {
  test(`${config.name}: explicit open focuses its first editable field; keyboard close restores the trigger`, t => {
    const f = fixture(t, config); f.click(config.trigger);
    const field = f.field(); assert.ok(field);
    assert.equal(f.active(), f.element(field));
    f.click(config.close); assert.equal(f.active().key, "root:button:");
    f.click(config.trigger);
    assert.match(f.active().key, /input|textarea/);
    assert.deepEqual(f.focusCalls.at(-1).options, { preventScroll: true });
    assert.equal(f.requests.length, 0);
  });
  test(`${config.name}: pointer close does not steal focus already outside the editor`, t => {
    const f = fixture(t, config); f.click(config.trigger); f.focusOutside(); f.click(config.close, { focus: false });
    assert.equal(f.active(), f.outside); assert.equal(f.requests.length, 0);
  });
}
for (const extra of [{ defaultOpen: true }, { userId: "user" }, { lockRecipient: true }]) {
  test(`email initial focus respects ${Object.keys(extra)[0]}`, t => {
    const f = fixture(t, cases[2], extra);
    if (extra.defaultOpen) assert.equal(f.active(), f.outside);
    else { f.click("Send email"); assert.match(f.active().key, /input/); assert.equal(f.field("-subject").props.ref.current, f.active()); }
  });
}
test("email serializes same-turn submits and prevents closing/editing its captured in-flight draft", async t => {
  const f = fixture(t); f.click("Send email"); const form = f.tree();
  void form.props.onSubmit({ preventDefault() {} }); void form.props.onSubmit({ preventDefault() {} }); f.render();
  const count = f.requests.length, canEdit = f.edit("-body", "A newer draft"), canClose = f.click("Close email form");
  for (const request of f.requests) request.resolve({ ok: true, status: 200, json: async () => ({}) });
  await new Promise(resolve => setImmediate(resolve)); f.render();
  assert.equal(count, 1); assert.equal(canEdit, false); assert.equal(canClose, false);
  assert.deepEqual(JSON.parse(f.requests[0].options.body), { email: "person@example.invalid", subject: "Original subject", body: "Original message" });
});
test("email success locks the sent snapshot and rejects resubmission until it closes", async t => {
  const f = fixture(t); f.click("Send email"); f.submit(); await f.answer();
  const form = f.tree(); void form.props.onSubmit({ preventDefault() {} });
  const editable = f.edit("-subject", "Next draft");
  // Settle an accidental second attempt in the old-source control too.
  if (f.requests[1]) { f.requests[1].resolve({ ok: true, json: async () => ({}) }); await new Promise(resolve => setImmediate(resolve)); f.render(); }
  assert.equal(f.requests.length, 1); assert.equal(editable, false);
  assert.equal(f.button("Send through Grainline").props.disabled, true);
  f.advance(1500); assert.equal(f.tree().type, "button");
});
test("closing a successful email cancels the old timer before a new draft is opened", async t => {
  const f = fixture(t); f.click("Send email"); f.submit(); await f.answer();
  f.click("Close email form"); f.click("Send email"); f.edit("-subject", "Next subject"); f.edit("-body", "Next message");
  f.advance(1500); assert.equal(f.tree().type, "form");
  assert.equal(f.field("-subject").props.value, "Next subject"); assert.equal(f.field("-body").props.value, "Next message");
  assert.equal(f.requests.length, 1);
});
test("automatic email success close does not take focus from an outside control", async t => {
  const f = fixture(t); f.click("Send email"); f.submit(); await f.answer(); f.focusOutside(); f.advance(1500);
  assert.equal(f.tree().type, "button"); assert.equal(f.active(), f.outside);
});
for (const response of [{ status: 409, data: { error: "Try later" } }, { network: true }]) {
  test(`email ${response.network ? "transport" : "refusal"} failure preserves draft and permits deliberate retry`, async t => {
    const f = fixture(t); f.click("Send email"); f.edit("-body", "Keep this draft"); f.submit(); await f.answer(response);
    assert.equal(f.field("-body").props.value, "Keep this draft"); assert.equal(!!f.field("-body").props.disabled, false);
    if (!response.network) {
      assert.match(text(f.tree()), /Try later/);
      assert.doesNotMatch(text(f.tree()), /may already/);
    }
    f.submit(); await f.answer(); assert.equal(f.requests.length, 2);
  });
}
for (const [reason, response] of Object.entries({
  network: { network: true }, upstream: { status: 503, data: { error: "Try later" } }, timeout: { status: 408 },
  login: { html: "<html>Sign in</html>" }, redirect: { redirected: true },
  empty: { data: {} }, malformed: { data: { ok: "true" } },
})) {
  test("an unconfirmed email keeps its warning and draft until manual retry after " + reason, async t => {
    const f = fixture(t); f.click("Send email"); f.edit("-body", "Keep this draft"); f.submit();
    await f.answer(response);
    f.advance(1500);
    assert.equal(f.tree().type, "form");
    assert.match(text(f.tree()), /may already/);
    f.click("Close email form"); f.click("Send email");
    assert.equal(f.field("-body").props.value, "Keep this draft");
    assert.ok(f.edit("-body", "After review"));
    assert.match(text(f.tree()), /may already/);
    assert.equal(f.requests.length, 1);
    const retry = f.button("Send again through Grainline");
    assert.equal(retry.props.disabled, false);
    assert.equal(retry.props["aria-describedby"], nodes(f.tree()).find(n => n.props?.role === "status").props.id);
    f.submit(); await f.answer();
    assert.equal(f.requests.length, 2);
    assert.equal(JSON.parse(f.requests[1].options.body).body, "After review");
    assert.match(text(f.tree()), /Accepted for sending/);
    assert.doesNotMatch(text(f.tree()), /may already/);
  });
}
test("a support reply avoids offering a second send while pending or accepted", async t => {
  const f = fixture(t, cases[2], { lockRecipient: true }); f.click("Send email");
  const hasMailto = () => nodes(f.tree()).some(node => node.props?.href?.startsWith("mailto:"));
  assert.ok(hasMailto());
  f.submit(); assert.equal(hasMailto(), false);
  await f.answer(); assert.equal(hasMailto(), false);
});
test("manual email close retains an unsent draft and clears no external state", t => {
  const f = fixture(t); f.click("Send email"); f.edit("-body", "Unsent draft"); f.click("Close email form"); f.click("Send email");
  assert.equal(f.field("-body").props.value, "Unsent draft"); assert.equal(f.requests.length, 0);
});
test("external-reply-only email mode never starts an application send", t => {
  const f = fixture(t, cases[2], { allowServerSend: false }); f.click("Send email"); f.submit();
  assert.equal(f.requests.length, 0); assert.equal(nodes(f.tree()).some(node => node.type === "a" && node.props.href.startsWith("mailto:")), true);
});
test("a late successful email response cannot install a timer after its editor unmounted", async t => {
  const f = fixture(t); f.click("Send email"); f.submit(); f.unmount(); await f.answer();
  assert.equal(f.timers.size, 0); assert.equal(f.requests.length, 1);
});

for (const data of [{}, { ok: false }, { ok: "true" }]) {
  test("an unconfirmed report response retains both fields " + JSON.stringify(data), async t => {
    const f = fixture(t, cases[1]);
    f.click("Resolve");
    f.edit(cases[1].field, "Decision");
    f.edit("resolve-report-internal-report", "Staff draft");
    f.click("Resolve");
    await f.answer({ data });
    assert.equal(f.toasts.at(-1)?.[1], "error");
    assert.equal(f.field(cases[1].field).props.value, "Decision");
    assert.equal(f.field("resolve-report-internal-report").props.value, "Staff draft");
    assert.equal(f.refreshes(), 0);
    assert.equal(f.requests.length, 1);
  });
}

test("a confirmed report stays resolved while the refreshed queue still includes its row", async t => {
  const f = fixture(t, cases[1]);
  f.click("Resolve");
  f.edit(cases[1].field, "Explained to both parties");
  f.edit("resolve-report-internal-report", "Internal only");
  f.click("Resolve");
  await f.answer({ data: { ok: true } });
  assert.equal(f.refreshes(), 1);
  assert.deepEqual(f.toasts.at(-1), ["Report resolved.", "success"]);
  for (let i = 0; i < 2; i++) {
    f.render();
    assert.equal(text(f.tree()), "Resolved");
    assert.equal(f.tree().props.role, "status");
    assert.equal(nodes(f.tree()).some(node => node.type === "button" || node.type === "textarea"), false);
  }
  assert.equal(f.requests.length, 1);
});

test("a failed report resolution keeps its draft and remains editable until confirmed", async t => {
  const f = fixture(t, cases[1]);
  f.click("Resolve");
  f.edit(cases[1].field, "Explanation");
  f.edit("resolve-report-internal-report", "Internal only");
  f.click("Resolve");
  await f.answer({ ok: false, data: { error: "Try later" } });
  assert.equal(f.refreshes(), 0);
  assert.equal(f.field(cases[1].field).props.value, "Explanation");
  assert.equal(f.field("resolve-report-internal-report").props.value, "Internal only");
  assert.equal(f.edit(cases[1].field, "Edited before retry"), true);
  f.click("Resolve");
  f.focusOutside();
  await f.answer({ data: { ok: true } });
  assert.equal(f.active(), f.outside);
  assert.equal(f.refreshes(), 1);
  assert.equal(text(f.tree()), "Resolved");
  assert.equal(f.requests.length, 2);
});
