import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const sortable = loadWithStubs("src/lib/sortableGrid.ts");
const controls = loadWithStubs("src/components/PhotoOrderControls.tsx");
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (tree.type === controls.PhotoMoveButtons) return nodes(tree.type(tree.props));
  return [tree, ...nodes(tree.props?.children)];
}

// Re-render the real controls at the new index on commit. A moved button
// can regain focus only if it still exists and is enabled.
function keyboardMove(t, gallery, from, control, handoff = false) {
  class Button {
    matches(selector) { return selector === ":disabled" && this.props.disabled; }
    focus() { if (this.isConnected && !this.props.disabled) document.activeElement = this; }
  }
  globalThis.HTMLElement = Button;
  globalThis.document = { body: {} };
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  t.after(() => { delete globalThis.HTMLElement; delete globalThis.document; delete globalThis.window; });
  const actions = [new Button(), new Button(), new Button()];
  const item = {
    id: "moved", isConnected: true, contains: node => actions.includes(node),
    querySelector(selector) {
      assert.equal(selector, "button[data-sortable-move]:enabled");
      return actions.find(b => b.isConnected && !b.props.disabled && b.props["data-sortable-move"] !== undefined);
    },
  };
  let photos = [{ id: "a" }, { id: "b" }, { id: "c" }];
  photos[from] = item;
  const list = { querySelectorAll: () => photos };
  const react = {
    useCallback: fn => fn, useRef: current => ({ current }), useEffect() {}, useLayoutEffect() {},
    useId: () => "fixture", useState: value => [typeof value === "function" ? value() : value, () => {}],
  };
  const { useSortableGrid: mountGrid } = loadWithStubs("src/hooks/useSortableGrid.ts", {
    react: { ...react, useState: value => [value === null ? list : value, () => {}] },
    "react-dom": { flushSync: callback => callback() }, "@/lib/sortableGrid": sortable,
  });
  const nextField = {};
  const { move } = mountGrid((start, end) => {
    photos = sortable.movedItem(photos, start, end);
    render();
    document.activeElement = handoff ? nextField : document.body;
  });
  const Editor = loadWithStubs(gallery ? "src/components/GalleryUploader.tsx" : "src/components/EditPhotoGrid.tsx", {
    react, "@/components/PhotoOrderControls": controls,
    "@/hooks/useSortableGrid": { useSortableGrid: () => ({ move }) },
    "@/components/ActionForm": { useActionFormPending: () => false },
  }).default;
  function render() {
    const ids = photos.map(photo => photo.id);
    const tree = Editor({ initialUrls: ids, photos: ids.map(id => ({ id, url: id })) });
    const card = nodes(tree).filter(n => n.props?.["data-sortable-item"] != null)[photos.indexOf(item)];
    const buttons = nodes(card).filter(n => /^(Move |Make photo )/.test(n.props?.["aria-label"] ?? ""));
    actions.forEach((btn, index) => {
      btn.isConnected = Boolean(buttons[index]);
      btn.props = buttons[index]?.props;
    });
  }
  render();
  actions[control].focus();
  assert.equal(document.activeElement, actions[control]);
  actions[control].props.onClick();
  return [photos.indexOf(item), document.activeElement === nextField ? "other field" : actions.indexOf(document.activeElement)];
}

for (const gallery of [false, true]) {
  const label = gallery ? "the workshop gallery" : "listing photos";
  test("moving to the start of " + label + " focuses the forward arrow", t => {
    assert.deepEqual(keyboardMove(t, gallery, 1, 0), [0, 1]);
  });
  test("moving to the end of " + label + " focuses the back arrow", t => {
    assert.deepEqual(keyboardMove(t, gallery, 1, 1), [2, 0]);
  });
  test("moving within " + label + " keeps focus on the same button", t => {
    assert.deepEqual(keyboardMove(t, gallery, 0, 1), [1, 1]);
  });
}

test("making a photo the cover transfers focus when the Cover button disappears", t => {
  assert.deepEqual(keyboardMove(t, false, 2, 2), [0, 1]);
});

test("a move cannot steal focus back from another field", t => {
  assert.deepEqual(keyboardMove(t, false, 0, 1, true), [1, "other field"]);
});
