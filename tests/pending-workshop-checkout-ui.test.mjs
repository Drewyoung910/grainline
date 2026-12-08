import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as states from "../src/lib/usStates.ts";

const source = (file) => path.join(process.env.GRAINLINE_PENDING_UI_BASELINE_ROOT || process.cwd(), file);
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
const nodes = (tree) => !tree || typeof tree !== "object" ? [] : Array.isArray(tree)
  ? tree.flatMap(nodes) : [tree, ...nodes(tree.props?.children)];
const flush = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

// Small explicit lifecycle port: actual components and their handlers execute,
// while all network calls below are local promises, never account/provider IO.
function hooks() {
  const slots = [];
  const writes = [];
  let cursor = 0;
  let effects = [];
  const same = (left, right) => left && right && left.length === right.length && left.every((value, i) => Object.is(value, right[i]));
  return {
    writes,
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = { value: typeof initial === "function" ? initial() : initial };
        return [slots[index].value, (next) => {
          slots[index].value = typeof next === "function" ? next(slots[index].value) : next;
          writes.push([index, slots[index].value]);
        }];
      },
      useRef(initial) { return (slots[cursor++] ??= { current: initial }); },
      useId() { const index = cursor++; return slots[index] ??= `pending-fixture-${index}`; },
      useCallback(fn, deps) {
        const index = cursor++;
        if (!same(slots[index]?.deps, deps)) slots[index] = { deps, fn };
        return slots[index].fn;
      },
      useEffect(effect, deps) {
        const index = cursor++;
        const previous = slots[index];
        if (same(previous?.deps, deps)) return;
        const slot = { deps, cleanup: null };
        slots[index] = slot;
        effects.push(() => { previous?.cleanup?.(); slot.cleanup = effect(); });
      },
    },
    render(component, props) {
      cursor = 0;
      effects = [];
      const tree = component(props);
      for (const effect of effects) effect();
      return tree;
    },
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

function fixture(t, file, props, request, modules = {}) {
  const originalFetch = globalThis.fetch;
  const h = hooks();
  const requests = [];
  globalThis.fetch = (url, options = {}) => {
    const entry = { url, ...options };
    requests.push(entry);
    return request(entry);
  };
  const Component = loadWithStubs(source(file), { react: h.react, "react/jsx-runtime": jsx, ...modules }).default;
  t.after(() => { h.unmount(); globalThis.fetch = originalFetch; });
  return { ...h, requests, render: () => h.render(Component, props) };
}
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const stats = (value) => ({ overview: { totalRevenueCents: value, totalOrders: value }, engagement: { totalViews: value, favoritesCount: value } });
const amount = (tree) => nodes(tree).find((node) => node.type === "rolling-amount")?.props.cents;
function workshop(t) {
  const pending = [];
  const f = fixture(t, "src/components/WorkshopStats.tsx", {}, () => {
    const next = deferred(); pending.push(next); return next.promise;
  }, {
    "@/components/SegmentedControl": { default: "segments" },
    "@/components/RollingAmount": { default: "rolling-amount" },
  });
  f.render();
  return { ...f, pending, choose: () => {
    nodes(f.render()).find((node) => node.type === "segments").props.onChange("last7");
    return f.render();
  } };
}

test("an old analytics body cannot replace the newly selected range", async (t) => {
  const f = workshop(t);
  const body = deferred();
  f.pending[0].resolve({ ok: true, status: 200, json: () => body.promise });
  await flush();
  f.choose();
  f.pending[1].resolve(response(stats(700)));
  await flush();
  body.resolve(stats(3000));
  await flush();
  assert.equal(f.requests[0].signal.aborted, true);
  assert.equal(amount(f.render()), 700);
});

test("an obsolete setup response cannot hide the current analytics range", async (t) => {
  const f = workshop(t);
  f.choose();
  f.pending[1].resolve(response(stats(700)));
  await flush();
  f.pending[0].resolve(response({}, 409));
  await flush();
  assert.equal(amount(f.render()), 700);
});

test("range changes expose loading state while keeping the previous totals available", async (t) => {
  const f = workshop(t);
  f.pending[0].resolve(response(stats(3000)));
  await flush();
  f.choose();
  const tree = f.render();
  assert.equal(nodes(tree).find((node) => node.props?.["aria-busy"] !== undefined).props["aria-busy"], true);
  assert.equal(amount(tree), 3000);
  f.pending[1].resolve(response(stats(700)));
  await flush();
  assert.equal(amount(f.render()), 700);
});

test("analytics read errors still expose retry rather than invented zero totals", async (t) => {
  const f = workshop(t);
  f.pending[0].resolve(response({}, 500));
  await flush();
  assert.equal(amount(f.render()), undefined);
  assert.equal(nodes(f.render()).some((node) => node.props?.children === "Try again"), true);
});

// Respect native fieldset inheritance, not just a disabled submit button.
function enabledFields(tree, inherited = false) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap((node) => enabledFields(node, inherited));
  const disabled = inherited || tree.props?.disabled === true;
  return [
    ...(["input", "textarea", "select"].includes(tree.type) && !disabled ? [tree] : []),
    ...enabledFields(tree.props?.children, tree.type === "fieldset" ? disabled : inherited),
  ];
}

function broadcast(t, post) {
  const f = fixture(t, "src/components/BroadcastComposer.tsx", { followerCount: 3 }, (request) => request.method === "POST"
    ? post(request) : Promise.resolve(response({ broadcasts: [], total: 0 })));
  f.render();
  nodes(f.render()).find((node) => node.type === "textarea").props.onChange({ target: { value: "Fixture workshop news" } });
  return { ...f, submit: () => nodes(f.render()).find((node) => node.type === "form").props.onSubmit({ preventDefault() {} }) };
}

test("shop update submission dispatches only once before the pending render", async (t) => {
  const pending = deferred();
  const f = broadcast(t, () => pending.promise);
  const submit = nodes(f.render()).find((node) => node.type === "form").props.onSubmit;
  const first = submit({ preventDefault() {} });
  const second = submit({ preventDefault() {} });
  const count = f.requests.filter((request) => request.method === "POST").length;
  pending.resolve(response({ broadcastId: "fixture-update", recipientCount: 3 }));
  await Promise.all([first, second]);
  assert.equal(count, 1);
});

test("shop update fields wait during sending and recover the same draft after refusal", async (t) => {
  const pending = deferred();
  const f = broadcast(t, () => pending.promise);
  const sending = f.submit();
  const activeFields = enabledFields(f.render()).length;
  pending.resolve(response({ error: "Fixture cooldown" }, 429));
  await sending;
  assert.equal(activeFields, 0, "the message/audience cannot acquire unsent edits that success would erase");
  assert.equal(nodes(f.render()).find((node) => node.type === "textarea").props.value, "Fixture workshop news");
  assert.equal(enabledFields(f.render()).length, 3);
});

test("an unconfirmed shop-update response preserves the draft and never announces posting", async (t) => {
  const f = broadcast(t, async () => response({ recipientCount: 3 }));
  await f.submit();
  const tree = f.render();
  assert.equal(nodes(tree).find((node) => node.type === "textarea").props.value, "Fixture workshop news");
  assert.equal(nodes(tree).find((node) => node.props?.role === "status").props.children, null);
  assert.match(nodes(tree).find((node) => node.props?.role === "alert").props.children, /confirm|check your shop/i);
});

test("a confirmed zero-recipient shop update is posted without promising delivery", async (t) => {
  const f = broadcast(t, async () => response({ broadcastId: "fixture-update", recipientCount: 0 }));
  await f.submit();
  assert.equal(nodes(f.render()).find((node) => node.type === "textarea").props.value, "");
  assert.equal(nodes(f.render()).find((node) => node.props?.role === "status").props.children, "Update posted.");
});

test("the shop-update message has its visible label associated with the field", (t) => {
  const f = broadcast(t, async () => { throw new Error("Unexpected publish"); });
  const tree = f.render();
  const id = nodes(tree).find((node) => node.type === "textarea").props.id;
  assert.ok(id);
  assert.equal(nodes(tree).some((node) => node.type === "label" && node.props.htmlFor === id), true);
});

const address = { name: "Fixture person", line1: "Fixture address", line2: "", city: "Austin", state: "TX", postalCode: "78701", phone: "" };
function shipping(t, put) {
  const confirmations = [];
  let back = 0;
  const f = fixture(t, "src/components/ShippingAddressForm.tsx", {
    isSignedIn: true, initialAddress: address,
    onConfirm: (value) => confirmations.push(value), onBack: () => { back += 1; },
  }, put, { "@/lib/usStates": states });
  f.render();
  return { ...f, confirmations, backCount: () => back,
    submit: () => nodes(f.render()).find((node) => node.type === "form").props.onSubmit({ preventDefault() {} }) };
}

test("address saving dispatches once for two immediate submits", async (t) => {
  const pending = deferred();
  const f = shipping(t, () => pending.promise);
  const submit = nodes(f.render()).find((node) => node.type === "form").props.onSubmit;
  const first = submit({ preventDefault() {} });
  const second = submit({ preventDefault() {} });
  const count = f.requests.length;
  pending.resolve(response({ ok: true }));
  await Promise.all([first, second]);
  assert.equal(count, 1);
  assert.equal(f.confirmations.length, 1);
});

test("pending address fields are locked but Back remains available", async (t) => {
  const pending = deferred();
  const f = shipping(t, () => pending.promise);
  const saving = f.submit();
  const tree = f.render();
  const activeFields = enabledFields(tree).length;
  const back = nodes(tree).find((node) => node.type === "button" && node.props.type === "button");
  back.props.onClick();
  f.unmount();
  pending.resolve(response({ ok: true }));
  await saving;
  assert.equal(activeFields, 0);
  assert.notEqual(back.props.disabled, true);
  assert.equal(f.backCount(), 1);
  assert.deepEqual(f.confirmations, [], "a late save cannot move checkout forward after leaving");
});

test("a refused address save keeps the address and permits a deliberate retry", async (t) => {
  let requests = 0;
  const f = shipping(t, async () => response({}, ++requests === 1 ? 500 : 200));
  await f.submit();
  assert.deepEqual(f.confirmations, []);
  assert.equal(nodes(f.render()).find((node) => node.props?.id === "sa-line1").props.value, address.line1);
  assert.ok(enabledFields(f.render()).length > 0);
  await f.submit();
  assert.deepEqual(f.confirmations, [address]);
});

test("invalid address input still refuses the save before any request", async (t) => {
  const f = shipping(t, async () => { throw new Error("Unexpected save"); });
  nodes(f.render()).find((node) => node.props?.id === "sa-name").props.onChange({ target: { value: "" } });
  await f.submit();
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.confirmations, []);
  assert.equal(nodes(f.render()).find((node) => node.props?.id === "sa-name-error").props.children, "Full name is required");
});
