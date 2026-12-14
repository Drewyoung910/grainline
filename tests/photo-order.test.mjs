import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const source = (path) => resolve(process.cwd(), path);
const { movedItem, nearestSlot, shiftedIndex } = loadWithStubs(source("src/lib/sortableGrid.ts"));

test("photo sorting: the neighbours' places while dragging match the order after release", () => {
  const list = ["a", "b", "c", "d", "e"];
  for (let from = 0; from < list.length; from += 1) {
    for (let over = 0; over < list.length; over += 1) {
      const after = movedItem(list, from, over);
      list.forEach((item, index) => assert.equal(after[shiftedIndex(index, from, over)], item, `${from} to ${over}`));
    }
  }
  assert.deepEqual(list, ["a", "b", "c", "d", "e"], "the original list is untouched");
  assert.deepEqual(movedItem(list, 1, 9), list, "an impossible place changes nothing");
});

test("photo sorting: the opening is the place closest to the photo in hand", () => {
  const slots = [0, 110, 220].map((left) => ({ left, top: 0, width: 100, height: 125 }));
  assert.equal(nearestSlot(slots, 50, 60), 0);
  assert.equal(nearestSlot(slots, 106, 60), 1);
  assert.equal(nearestSlot(slots, 900, 60), 2);
});

// Execute the hook against controlled pointer events. This checks commit timing
// and cleanup independently of the browser's animation clock.
for (const scenario of ["drop", "cancel", "removed", "reordered"]) {
  test(`photo drag: ${scenario} commits only a current drop, before the next save`, t => {
    const listeners = new Map(), calls = [];
    const events = {
      addEventListener: (type, fn) => listeners.set(type, fn),
      removeEventListener: type => listeners.delete(type),
    };
    const list = {
      ...events, dataset: {}, clientWidth: 300, clientHeight: 100, append() {},
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      querySelectorAll: () => tiles,
    };
    const tiles = [0, 1, 2].map(i => ({
      style: {}, dataset: {}, parentElement: list, offsetLeft: i * 100, offsetTop: 0,
      offsetWidth: 100, offsetHeight: 100, isConnected: true, animate() {},
      getBoundingClientRect: () => ({ x: i * 100, y: 0 }),
      closest(selector) { return selector === "[data-sortable-item]" ? this : null; },
    }));
    const root = { dataset: {} };
    const globals = {
      window: { ...events, matchMedia: () => ({ matches: false }), requestAnimationFrame: () => 1,
        cancelAnimationFrame() {}, getSelection: () => null },
      document: { documentElement: root, createElement: () => ({ style: {}, setAttribute() {}, remove() {} }) },
      HTMLElement: class {}, PointerEvent: class {},
    };
    for (const [name, value] of Object.entries(globals)) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, name);
      Object.defineProperty(globalThis, name, { value, configurable: true });
      t.after(() => { if (previous) Object.defineProperty(globalThis, name, previous); else delete globalThis[name]; });
    }
    const { useSortableGrid } = loadWithStubs(source("src/hooks/useSortableGrid.ts"), {
      react: {
        useState: initial => [initial === null ? list : initial, () => {}],
        useCallback: fn => fn, useRef: current => ({ current }),
        useEffect: fn => { const cleanup = fn(); if (cleanup) t.after(cleanup); },
      },
      "react-dom": { flushSync: fn => fn() },
      "@/lib/sortableGrid": { nearestSlot, shiftedIndex },
    });
    useSortableGrid((from, to) => calls.push([from, to]));
    const event = { button: 0, isPrimary: true, pointerId: 1, target: tiles[0], clientX: 50, clientY: 50 };
    listeners.get("pointerdown")(event);
    listeners.get("pointermove")({ ...event, clientX: 150 });
    assert.equal(root.dataset.sorting, "true");
    assert.deepEqual(calls, []);
    if (scenario === "removed") tiles.pop();
    if (scenario === "reordered") tiles.reverse();
    if (scenario === "cancel") listeners.get("keydown")({ key: "Escape", preventDefault() {}, stopPropagation() {} });
    else listeners.get("pointerup")({ ...event, clientX: 250 });
    assert.deepEqual(calls, scenario === "drop" ? [[0, 2]] : []);
    assert.equal(root.dataset.sorting, undefined);
    assert.equal(listeners.has("pointermove"), false);
    assert.ok(tiles.every(tile => tile.style.translate === ""));
  });
}
