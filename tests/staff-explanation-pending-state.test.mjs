import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.STAFF_EXPLANATION_SOURCE_ROOT ?? process.cwd();
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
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
  { name: "Reject listing", path: "src/components/ReviewListingButtons.tsx", export: "ReviewListingButtons", open: "Reject", submit: "Confirm reject", method: "PATCH", url: "/api/admin/listings/listing/review", fields: ["reject-reason-listing"], body: { action: "reject", reason: "Original explanation", reviewedAt: "version-witness" } },
  { name: "Remove listing", path: "src/components/admin/DeleteListingButton.tsx", export: "DeleteListingButton", open: "Remove listing", submit: "Confirm removal", method: "DELETE", url: "/api/admin/listings/listing", fields: ["remove-reason-listing"], body: { reason: "Original explanation", reviewedAt: "version-witness" } },
  { name: "Resolve report", path: "src/components/admin/ResolveReportButton.tsx", export: "ResolveReportButton", open: "Resolve", submit: "Resolve", method: "POST", url: "/api/admin/reports/report/resolve", fields: ["resolve-report-report", "resolve-report-internal-report"], body: { participantRationale: "Original explanation", internalNote: "Private staff context" } },
];

// Execute each real component, controlled fields and request/response handlers.
// The field-edit port respects the emitted native disabled attribute; it does
// not claim physical browser focus, real moderation or server authorization.
function fixture(t, config) {
  const slots = [], requests = [], toasts = []; let cursor = 0, tree, refreshes = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject }));
  t.after(() => { globalThis.fetch = previousFetch; });
  const Component = loadWithStubs(resolve(root, config.path), {
    // Focus/DOM commit acceptance is separate; retain explicit ref/effect ports.
    react: { useId: () => "staff-explanation-panel", useLayoutEffect() {}, useRef(initial) {
      const index = cursor++; return slots[index] ??= { current: initial };
    }, useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
    } },
    "react/jsx-runtime": jsx,
    "next/navigation": { useRouter: () => ({ refresh: () => { refreshes += 1; } }) },
    "@/components/Toast": { useToast: () => ({ toast: (...args) => toasts.push(args) }) },
  })[config.export];
  const props = { listingId: "listing", reviewedAt: "version-witness", reportId: "report" };
  function render(next) { Object.assign(props, next); cursor = 0; tree = Component({ ...props }); return tree; }
  function button(label) {
    const found = nodes(tree).find(node => node.type === "button" && text(node) === label);
    assert.ok(found, `the actual ${label} button must be present`); return found;
  }
  const field = id => nodes(tree).find(node => node.type === "textarea" && node.props.id === id);
  const edit = (id, value) => {
    const input = field(id); assert.ok(input, `the actual ${id} field must be present`);
    if (input.props.disabled) return false;
    input.props.onChange({ target: { value } }); render(); return true;
  };
  render(); button(config.open).props.onClick(); render();
  edit(config.fields[0], "Original explanation");
  if (config.fields[1]) edit(config.fields[1], "Private staff context");
  return {
    tree: () => tree, render, field, edit, button, requests, toasts, refreshes: () => refreshes,
    submit() {
      const submitter = button(config.submit); assert.equal(!!submitter.props.disabled, false);
      if (submitter.props.onClick) void submitter.props.onClick();
      else nodes(tree).find(node => node.type === "form").props.onSubmit({ preventDefault() {} });
      render();
    },
    async respond({ ok = true, data = config.name === "Resolve report" ? { ok: true } : {}, network = false } = {}) {
      const request = requests.at(-1); assert.ok(request);
      if (network) request.reject(new Error("fixture transport failure"));
      else request.resolve({ ok, json: async () => data });
      await new Promise(resolve => setImmediate(resolve)); render();
    },
  };
}

for (const config of cases) {
  test(`${config.name}: every explanation field is locked while its captured request is pending`, async t => {
    const f = fixture(t, config);
    assert.ok(config.fields.every(id => !f.field(id).props.disabled));
    f.submit(); assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].url, config.url); assert.equal(f.requests[0].options.method, config.method);
    assert.deepEqual(JSON.parse(f.requests[0].options.body), config.body);
    for (const id of config.fields) {
      assert.equal(f.field(id).props.disabled, true, "a newer edit must not appear to belong to the in-flight decision");
      assert.equal(f.edit(id, "A correction that cannot be sent yet"), false);
    }
    assert.equal(f.button("Cancel").props.disabled, true);
    await f.respond(); assert.equal(f.refreshes(), 1);
    assert.ok(config.fields.every(id => !f.field(id)), "success closes the submitted editor");
  });
  test(`${config.name}: a structured refusal unlocks the complete draft for correction and retry`, async t => {
    const f = fixture(t, config); f.submit(); await f.respond({ ok: false, data: { error: "The reviewed version changed." } });
    assert.equal(f.refreshes(), 0); assert.deepEqual(f.toasts.at(-1), ["The reviewed version changed.", "error"]);
    for (const id of config.fields) assert.equal(!!f.field(id).props.disabled, false);
    assert.equal(f.field(config.fields[0]).props.value, "Original explanation");
    if (config.fields[1]) assert.equal(f.field(config.fields[1]).props.value, "Private staff context");
    assert.equal(f.edit(config.fields[0], "Corrected explanation"), true);
    if (config.fields[1]) f.edit(config.fields[1], "Corrected private context");
    f.submit();
    const body = JSON.parse(f.requests[1].options.body);
    assert.equal(body.reason ?? body.participantRationale, "Corrected explanation");
    if (config.fields[1]) assert.equal(body.internalNote, "Corrected private context");
    await f.respond(); assert.equal(f.refreshes(), 1);
  });
  test(`${config.name}: a transport failure keeps its draft and restores editing/cancel`, async t => {
    const f = fixture(t, config); f.submit(); await f.respond({ network: true });
    assert.equal(f.refreshes(), 0); assert.equal(f.toasts.at(-1)[1], "error");
    assert.equal(f.field(config.fields[0]).props.value, "Original explanation");
    for (const id of config.fields) assert.equal(!!f.field(id).props.disabled, false);
    assert.equal(f.button("Cancel").props.disabled, false);
    f.button("Cancel").props.onClick(); f.render();
    assert.ok(config.fields.every(id => !f.field(id)));
    f.button(config.open).props.onClick(); f.render();
    assert.ok(config.fields.every(id => f.field(id).props.value === ""));
    assert.equal(f.requests.length, 1);
  });
  test(`${config.name}: an empty explanation remains visibly non-submittable`, t => {
    const f = fixture(t, config); f.edit(config.fields[0], "   ");
    assert.equal(f.button(config.submit).props.disabled, true); assert.equal(f.requests.length, 0);
  });
}
for (const [data, message, kind] of [
  [{ skipped: true, reason: "Listing is already approved." }, "Listing is already approved.", "info"],
  [{ warning: "Decision saved; the custom-order follow-up needs attention." }, "Decision saved; the custom-order follow-up needs attention.", "error"],
]) {
  test(`listing review retains its ${kind} follow-up instead of replacing it with generic success`, async t => {
    const f = fixture(t, cases[0]); f.submit(); await f.respond({ data });
    assert.deepEqual(f.toasts.at(-1), [message, kind]); assert.equal(f.refreshes(), 1);
  });
}

for (const config of cases.slice(0, 2)) {
  test(`${config.name}: refreshing the same row never attaches an old reason to a new listing version`, async t => {
    const f = fixture(t, config);
    f.render({ reviewedAt: "new-version" });
    assert.equal(f.field(config.fields[0]).props.value, "Original explanation");
    assert.equal(f.button(config.submit).props.disabled, true);
    assert.match(text(f.tree()), /listing changed/i);
    // Even a form submit event that bypasses the button cannot send it.
    nodes(f.tree()).find(node => node.type === "form").props.onSubmit({ preventDefault() {} });
    assert.equal(f.requests.length, 0);
    f.button("Cancel").props.onClick(); f.render();
    f.button(config.open).props.onClick(); f.render();
    assert.equal(f.edit(config.fields[0], "Current explanation"), true);
    f.submit();
    assert.deepEqual(JSON.parse(f.requests[0].options.body), {
      ...config.body, reason: "Current explanation", reviewedAt: "new-version",
    });
    await f.respond();
  });

  test(`${config.name}: failed submission plus refreshed props preserves the prior draft without enabling a stale retry`, async t => {
    const f = fixture(t, config);
    f.render({ reviewedAt: "version-witness" });
    f.submit();
    f.render({ reviewedAt: "new-version" });
    assert.deepEqual(JSON.parse(f.requests[0].options.body), config.body);
    await f.respond({ ok: false, data: { error: "Review the updated listing" } });
    assert.equal(f.field(config.fields[0]).props.value, "Original explanation");
    assert.equal(f.button(config.submit).props.disabled, true);
    assert.equal(f.button("Cancel").props.disabled, false);
    assert.equal(f.requests.length, 1);
  });
}

test("collapsing a rejection draft cannot rebind it to a different review version", t => {
  const f = fixture(t, cases[0]);
  f.button("Reject").props.onClick(); f.render();
  f.render({ reviewedAt: "new-version" });
  f.button("Reject").props.onClick(); f.render();
  assert.equal(f.field(cases[0].fields[0]).props.value, "Original explanation");
  assert.equal(f.button("Confirm reject").props.disabled, true);
  assert.equal(f.requests.length, 0);
});
