import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import * as mapCards from "../src/lib/makerMapCards.ts";
import * as mapPoints from "../src/lib/makerMapPoints.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const explorer = readFileSync("src/components/MakersMapExplorer.tsx", "utf8");

test("the shop row returns to its first card after the new order has rendered", () => {
  assert.match(explorer, /useLayoutEffect\(\(\) => \{\s*listRef\.current\?\.scrollTo\(\{ top: 0, left: 0, behavior: "instant" \}\);\s*updateFade\(\);\s*\}, \[visibleIds, updateFade\]\)/);
  const callback = explorer.slice(explorer.indexOf("const onVisiblePointsChange"), explorer.indexOf("React.useLayoutEffect"));
  assert.doesNotMatch(callback, /scrollTo\(/);
});

function fixture() {
  const slots = [];
  let cursor = 0;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], next => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
    },
    useCallback: fn => fn,
    useMemo: fn => fn(),
    useEffect() {},
    useLayoutEffect() {},
    useRef: current => ({ current }),
  };
  const Explorer = loadWithStubs("src/components/MakersMapExplorer.tsx", {
    "@/lib/makerMapCards": mapCards,
    "@/lib/makerMapPoints": mapPoints,
    react, "@/components/AllSellersMap": { default: "map-fixture" },
  }).default;
  const points = Array.from({ length: 52 }, (_, i) => ({
    id: String(i), name: `Shop ${i}`, lat: 30, lng: -120 + i,
  }));
  const ids = points.map(p => p.id);
  const nodes = el => Array.isArray(el) ? el.flatMap(nodes)
    : el?.props ? [el, ...nodes(el.props.children)] : [];
  function render(initialCenter = null) {
    cursor = 0;
    const tree = nodes(Explorer({ points, initialCenter, initialZoom: 4 }));
    return {
      map: tree.find(el => el.type === "map-fixture").props,
      label: tree.find(el => el.type === "h2").props.children,
      list: tree.find(el => el.type === "ul"),
      more: tree.find(el => el.props.children === "Show more"),
      cards: tree.filter(el => el.props.point),
    };
  }
  return { render, ids, points };
}

test("map pins follow the latest card interaction and return to a still-focused or hovered shop", () => {
  const { render, ids } = fixture();
  const report = render().map.onVisiblePointsChange;
  report(ids);
  const [first, second] = render().cards.map(card => card.type(card.props).props);
  const highlight = () => render().map.highlightedId;
  first.onFocus();
  second.onMouseEnter();
  assert.equal(highlight(), ids[1]);
  second.onMouseLeave();
  assert.equal(highlight(), ids[0]);
  first.onMouseEnter();
  first.onMouseLeave();
  assert.equal(highlight(), ids[0]);
  first.onBlur();
  assert.equal(highlight(), null);
  second.onMouseEnter();
  first.onFocus();
  assert.equal(highlight(), ids[0]);
  report([...ids]);
  first.onBlur();
  assert.equal(highlight(), ids[1]);
  first.onFocus();
  report([...ids].reverse());
  first.onBlur();
  assert.equal(highlight(), null);
});

test("repeat bounds keep more shops and focus, while reordering shows the first page", () => {
  const { render, ids, points } = fixture();
  const nearby = render({ lat: 30, lng: -70 });
  assert.equal(nearby.cards[0].props.point.id, "50");
  assert.equal(nearby.map.points[0].id, "50");
  assert.equal(nearby.map.points.length, points.length);
  assert.equal(points[0].id, "0");
  const report = render().map.onVisiblePointsChange;
  report(ids);
  render().more.props.onClick();
  const expanded = render();
  assert.ok(expanded.map.cardCache instanceof Map);
  assert.equal(expanded.cards[0].props.cache, expanded.map.cardCache);
  assert.equal(expanded.cards.length, 48);
  expanded.cards[26].type(expanded.cards[26].props).props.onFocus();
  report([...ids]);
  const same = render();
  assert.equal(same.cards.length, 48);
  assert.equal(same.map.highlightedId, ids[26]);
  report([...ids].reverse());
  const moved = render();
  assert.equal(moved.cards.length, 24);
  assert.equal(moved.cards[0].props.point.id, ids.at(-1));
  assert.equal(moved.map.highlightedId, null);
  report([]);
  assert.equal(render().cards.length, 0);
  assert.equal(render().label, "No shops in view");
  report(null);
  assert.equal(render().label, "Shops on this map");
  assert.equal(render().cards.length, 24);
  render().more.props.onClick();
  report(null);
  assert.equal(render().cards.length, 48);
  assert.match(render().list.props.className, /maker-list-fade scrollbar-hidden relative/);
  report(ids.slice(0, 1));
  assert.equal(render().more, undefined);
});
