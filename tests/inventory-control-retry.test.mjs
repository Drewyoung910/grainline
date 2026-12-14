import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as journal from "../src/lib/inventoryStockAttempt.ts";
import * as limits from "../src/lib/stockMutationState.ts";

// Run the control's handlers with persistent hook cells and the real request journal.
function control(t, stockQuantity) {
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
    throw Error("Response lost");
  });
  let cursor, mounted = false;
  const hooks = {
    useRef(value) { return cells[cursor++] ??= { current: value }; },
    useState(value) {
      const cell = hooks.useRef(value);
      return [cell.current, next => { cell.current = typeof next === "function" ? next(cell.current) : next; }];
    },
    useEffect(fn) { if (!mounted) fn(); },
  };
  const Control = loadWithStubs("src/components/InventoryQuantityControl.tsx", {
    react: hooks,
    "react-dom": { useFormStatus: () => ({ pending: false }) },
    "next/navigation": { useRouter: () => ({ refresh() {} }) },
    "@/lib/inventoryStockAttempt": journal,
    "@/lib/stockMutationState": limits,
  }).default;
  function render() {
    cursor = 0;
    const view = Control({ actorScope: "shop", listing: { id: "item", stockQuantity } });
    const [, , group, save] = view.props.children;
    const [minus, input, plus] = group.props.children;
    return { minus: minus.props, input: input.props, plus: plus.props, save: save.props };
  }
  render();
  mounted = true;
  return { render, storage, requests };
}

test("stock retry keeps its original id after another view acknowledges the save", async t => {
  const { render, storage, requests } = control(t, 10);
  render().plus.onClick();
  await render().save.onClick();
  const [first] = requests;
  assert.equal(first.quantity, 11);
  assert.equal(first.expectedQuantity, 10);
  assert.equal(render().input.disabled, true);
  journal.acknowledgeInventoryStockAttempt(storage, "grainline-stock:shop:item", first.mutationId,
    { mutationId: first.mutationId, stockQuantity: 11 });
  await render().save.onClick();
  assert.deepEqual(requests, [first, first]);
});

test("stock controls respect both bounds and never turn invalid input into a small quantity", t => {
  const { render } = control(t, 0);
  render().minus.onClick();
  assert.equal(render().input.value, "0");
  for (const value of ["1000000", "1.5", "-8", ""]) {
    render().input.onChange({ target: { value } });
    assert.equal(render().plus["aria-disabled"], true);
    render().plus.onClick();
    assert.equal(render().input.value, value);
  }
});

test("a stale stock retry cannot submit a different pending change with the same target", async t => {
  const { render, storage, requests } = control(t, 10);
  render().plus.onClick();
  await render().save.onClick();
  const key = "grainline-stock:shop:item";
  storage.removeItem(key);
  const next = journal.prepareInventoryStockAttempt(storage, key, 11, 9);
  await render().save.onClick();
  assert.equal(requests.length, 1);
  assert.deepEqual(journal.readInventoryStockAttempt(storage, key), next);
});
