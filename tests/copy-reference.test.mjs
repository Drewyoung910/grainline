import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");

afterEach(() => {
  if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
  else delete globalThis.navigator;
});

function renderCopy(setResult) {
  const CopyReference = loadWithStubs("src/components/CopyReference.tsx", {
    react: { useState: () => [null, setResult] },
  }).default;
  return CopyReference({ value: "order_full_id", label: "full order ID" });
}

describe("copyable references", () => {
  it("confirms only after the clipboard write succeeds", async () => {
    const writes = [];
    const states = [];
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { writeText: async (value) => writes.push(value) } },
    });
    const tree = renderCopy((value) => states.push(value));

    await tree.props.children[0].props.onClick();

    assert.equal(tree.props.children[0].props.type, "button");
    assert.deepEqual(writes, ["order_full_id"]);
    assert.deepEqual(states, [{ value: "order_full_id", copied: true }]);
  });

  it("records a manual-copy fallback when clipboard access fails", async () => {
    const states = [];
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { writeText: async () => { throw new Error("denied"); } } },
    });
    const tree = renderCopy((value) => states.push(value));

    await tree.props.children[0].props.onClick();

    assert.deepEqual(states, [{ value: "order_full_id", copied: false }]);
  });

  it("makes the complete fallback ID selectable by keyboard without retrying the clipboard", async () => {
    const value = "cmMapleFurnitureCustomFinish00000007";
    let writes = 0;
    let result = null;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { writeText: async () => { writes++; throw new Error("denied"); } } },
    });
    const Copy = loadWithStubs("src/components/CopyReference.tsx", {
      react: { useState: () => [result, next => { result = next; }] },
    }).default;
    const render = id => Copy({ value: id, label: "commission request ID" }).props.children;
    await render(value)[0].props.onClick();
    const field = render(value)[1].props.children.props.children.find(child => child?.props);
    assert.equal(field.props.tabIndex, 0);
    assert.equal(field.props.role, "textbox");
    assert.equal(field.props["aria-readonly"], "true");
    assert.equal(field.props["aria-label"], "commission request ID");
    assert.equal(field.props.children, value);
    const selected = [];
    const element = { ownerDocument: { getSelection: () => ({ selectAllChildren: node => selected.push(node) }) } };
    field.props.onFocus({ currentTarget: element });
    assert.deepEqual(selected, [element]);
    assert.equal(writes, 1);
    assert.equal(render("another")[1].props.children, false);
  });

  it("offers the exact full reference on buyer, seller, and support receipts", () => {
    const buyer = readFileSync("src/app/dashboard/orders/[id]/page.tsx", "utf8");
    const seller = readFileSync("src/app/dashboard/sales/[orderId]/page.tsx", "utf8");
    const support = readFileSync("src/components/SupportRequestForm.tsx", "utf8");
    for (const source of [buyer, seller]) {
      assert.match(source, /<CopyReference value=\{order\.id\} label="full order ID" \/>/);
    }
    assert.match(support, /<CopyReference value=\{receipt\.requestId\} label="request ID" \/>/);
  });
});
