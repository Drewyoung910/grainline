import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as journal from "../src/lib/inventoryStockAttempt.ts";
import * as limits from "../src/lib/stockMutationState.ts";

// Run the control's handlers with persistent hook cells and the real request journal.
function control(t, stockQuantity, reply) {
  const rows = new Map(), requests = [], cells = [];
  const storage = {
    getItem: key => rows.get(key) ?? null,
    setItem: (key, value) => rows.set(key, value),
    removeItem: key => rows.delete(key),
  };
  const old = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { value: storage, configurable: true });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "sessionStorage", old);
    else delete globalThis.sessionStorage;
  });
  t.mock.method(globalThis, "fetch", async (_, options) => {
    requests.push(JSON.parse(options.body));
    if (reply) return reply(requests.at(-1));
    throw Error("Response lost");
  });
  let cursor;
  const hooks = {
    useRef(value) { return cells[cursor++] ??= { current: value }; },
    useState(value) {
      const cell = hooks.useRef(value);
      return [cell.current, next => { cell.current = typeof next === "function" ? next(cell.current) : next; }];
    },
    useEffect(fn, deps) {
      const cell = hooks.useRef(null);
      if (cell.current?.every((previous, index) => previous === deps[index])) return;
      cell.current = deps;
      fn();
    },
  };
  const Control = loadWithStubs("src/components/InventoryQuantityControl.tsx", {
    react: hooks,
    "react-dom": { useFormStatus: () => ({ pending: false }) },
    "next/navigation": { useRouter: () => ({ refresh() {} }) },
    "@/lib/inventoryStockAttempt": journal,
    "@/lib/stockMutationState": limits,
  }).default;
  function render(next = stockQuantity) {
    stockQuantity = next;
    cursor = 0;
    const view = Control({ actorScope: "shop", listing: { id: "item", stockQuantity } });
    const children = view.props.children;
    if (view.props.role === "status") return { status: children };
    const [error, saved] = children;
    const group = children.find(node => node?.props?.role === "group");
    const warning = children.length > 4 ? children[2] : null;
    const save = children.at(-1);
    const [minus, input, plus] = group.props.children;
    return { error, saved, warning, minus: minus.props, input: input.props, plus: plus.props, save: save.props };
  }
  render();

  return { render, storage, requests };
}

test("late refresh after a confirmed save preserves the next adjustment and baseline", async t => {
  const { render, requests } = control(t, 10, attempt =>
    Response.json({ mutationId: attempt.mutationId, currentStockState: { kind: "IN_STOCK", quantity: attempt.quantity } }));
  render().plus.onClick();
  await render().save.onClick();
  render().plus.onClick();
  render(11);
  assert.equal(render().input.value, "12");
  render(9);
  assert.equal(render().input.value, "12");
  await render().save.onClick();
  assert.deepEqual(requests.map(a => [a.expectedQuantity, a.quantity]), [[10, 11], [11, 12]]);
});

test("a server refresh cannot discard an unresolved attempt after storage was cleared", async t => {
  const { render, requests, storage } = control(t, 10);
  render().plus.onClick();
  await render().save.onClick();
  storage.removeItem("grainline-stock:shop:item");
  render(9);
  assert.equal(render().input.disabled, true);
  await render().save.onClick();
  assert.deepEqual(requests, [requests[0], requests[0]]);
});

test("a seller can discard a draft after another sale and adjust from the new count", async t => {
  const { render, requests } = control(t, 10);
  assert.equal(render().save.disabled, true);
  render().plus.onClick();
  render(7);
  const { warning } = render();
  assert.equal(warning.props.children[0].props.role, "status");
  warning.props.children[1].props.onClick();
  assert.equal(render().input.value, "7");
  assert.equal(render().save.disabled, true);
  assert.equal(requests.length, 0);
  render().minus.onClick();
  await render().save.onClick();
  assert.equal(requests[0].expectedQuantity, 7);
  assert.equal(requests[0].quantity, 6);
});

test("a late refresh during another save never reports an acknowledged request as pending", async t => {
  let finish;
  const { render, storage, requests } = control(t, 10, attempt =>
    new Promise(resolve => { finish = () => resolve(Response.json({
      mutationId: attempt.mutationId, currentStockState: { kind: "IN_STOCK", quantity: 14 },
    })); }));
  render().input.onChange({ target: { value: "15" } });
  const pending = render().save.onClick();
  render(9);
  finish();
  await pending;
  render(14);
  assert.equal(requests.length, 1);
  assert.equal(render().input.value, "14");
  assert.equal(render().saved.props.children, "Saved");
  assert.ok(!render().error);
  assert.equal(storage.getItem("grainline-stock:shop:item"), null);
});

test("an acknowledged type change still removes manual stock actions", async t => {
  const { render, storage } = control(t, 10, attempt =>
    Response.json({ mutationId: attempt.mutationId, currentStockState: { kind: "NO_MANUAL_STOCK" } }));
  render().plus.onClick();
  await render().save.onClick();
  assert.match(render().status, /Listing type changed/);
  assert.equal(storage.getItem("grainline-stock:shop:item"), null);
});
