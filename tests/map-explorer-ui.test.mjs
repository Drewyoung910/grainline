import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import * as textNormalization from "../src/lib/textNormalization.ts";
import * as locationDisplay from "../src/lib/locationDisplay.ts";
import * as usStates from "../src/lib/usStates.ts";
import * as mapCards from "../src/lib/makerMapCards.ts";
import * as publicPaths from "../src/lib/publicPaths.ts";
import * as mapPoints from "../src/lib/makerMapPoints.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const explorer = readFileSync("src/components/MakersMapExplorer.tsx", "utf8");

test("the shop row returns to its first card after the new order has rendered", () => {
  assert.match(explorer, /useLayoutEffect\(\(\) => \{\s*listRef\.current\?\.scrollTo\(\{ top: 0, left: 0, behavior: "instant" \}\);\s*updateFade\(\);\s*\}, \[visibleIds, query, updateFade\]\)/);
  const callback = explorer.slice(explorer.indexOf("const onVisiblePointsChange"), explorer.indexOf("React.useLayoutEffect"));
  assert.doesNotMatch(callback, /scrollTo\(/);
});

function fixture() {
  const slots = [];
  const layouts = [];
  const moves = [];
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
    useLayoutEffect(effect, deps) {
      const i = cursor++;
      if (!slots[i] || deps.some((item, j) => !Object.is(item, slots[i][j]))) layouts.push(effect);
      slots[i] = deps;
    },
    useRef: current => ({ current }),
  };
  const Explorer = loadWithStubs("src/components/MakersMapExplorer.tsx", {
    "next/link": { default: "a" },
    "@/lib/publicPaths": publicPaths,
    "@/lib/textNormalization": textNormalization,
    "@/lib/locationDisplay": locationDisplay,
    "@/lib/usStates": usStates,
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
    const list = tree.find(el => el.type === "ul");
    const cards = tree.filter(el => el.props.point);
    if (list) list.props.ref.current = {
      scrollTo(options) {
        if (options.left || options.top) moves.push(["scroll", options]);
      },
      toggleAttribute() {},
      children: cards.map((card, index) => ({
        querySelector(selector) {
          const row = card.type(card.props);
          const link = nodes(row).find(el => el.type === selector);
          if (!link) return null;
          return {
            offsetLeft: index * 276,
            offsetTop: index * 208,
            focus(options) {
              moves.push(["focus", link.props.href, options]);
              row.props.onFocus();
            },
          };
        },
      })),
    };
    for (const effect of layouts.splice(0)) effect();
    return {
      map: tree.find(el => el.type === "map-fixture").props,
      input: tree.find(el => el.type === "input" && el.props.type === "search")?.props,
      show: tree.find(el => el.type === "button" && el.props.children !== "Show more" && el.props.children !== "Clear filter")?.props,
      clear: tree.find(el => el.type === "button" && el.props.children === "Clear filter")?.props,
      hint: tree.find(el => el.type === "p")?.props.children?.filter?.(x => typeof x === "string").join(" ") ?? "",
      label: tree.find(el => el.type === "h2").props.children,
      list,
      more: tree.find(el => el.props.children === "Show more"),
      cards,
    };
  }
  return { render, ids, points, moves, nodes };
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

test("search keeps the map source and finds a shop beyond the current viewport on request", () => {
  const { render, ids, points } = fixture();
  points[0] = { ...points[0], name: "Oak & Iron", city: "San José", state: "CA" };
  points[26] = { ...points[26], name: "Oak Trail", city: "Madison", state: "WI" };
  const report = render().map.onVisiblePointsChange;
  report(ids.slice(1));
  render().more.props.onClick();
  const item = render().cards[25];
  item.type(item.props).props.onFocus();
  assert.equal(render().map.highlightedId, ids[26]);
  const search = value => render().input.onChange({ currentTarget: { value } });
  search("   oak AND ir   san Jose  ");
  const found = render();
  assert.equal(found.map.points, points);
  assert.equal(found.map.highlightedId, null);
  assert.equal(found.cards.length, 0);
  assert.equal(found.label, "No matches in view");
  assert.ok(!found.map.fitRequest);
  found.show.onClick();
  const fit = render().map.fitRequest;
  assert.deepEqual(fit, [points[0]]);
  report([ids[26], ids[0], ids[5]]);
  assert.deepEqual(render().cards.map(el => el.props.point.id), [ids[0]]);
  assert.equal(render().show, undefined);
  search("oak");
  assert.equal(render().map.fitRequest, fit);
  assert.deepEqual(render().cards.map(el => el.props.point.id), [ids[26], ids[0]]);
  report(null);
  assert.equal(render().label, "2 matches");
  search("shop not on map");
  assert.equal(render().label, "No matches on this map");
  assert.equal(render().show, undefined);
  search("");
  assert.equal(render().cards.length, 24);
  assert.equal(render().map.points, points);
});

test("a missing shop explains the map scope and clearing restores the filtered region and input focus", () => {
  const { render, ids, points } = fixture();
  points[7] = { ...points[7], name: "Copper Tree", craft: "glassblowing" };
  const area = { lat: 30, lng: -110 };
  const search = value => render(area).input.onChange({ currentTarget: { value } });
  const report = render(area).map.onVisiblePointsChange;
  report([ids[4]]);
  search("Copper Tree");
  const outside = render(area);
  assert.equal(outside.label, "No matches in view");
  assert.equal(outside.clear, undefined);
  assert.doesNotMatch(outside.hint, /craft/);
  outside.show.onClick();
  const fit = render(area).map.fitRequest;
  assert.deepEqual(fit, [points[7]]);
  report([ids[7], ids[4]]);
  search("glassblowing");
  const empty = render(area);
  assert.equal(empty.label, "No matches on this map");
  assert.equal(empty.cards.length, 0);
  assert.equal(empty.show, undefined);
  assert.match(empty.hint, /shop name, city or state/);
  assert.match(empty.hint, /cannot filter by craft/);
  assert.equal(empty.clear.type, "button");
  assert.equal(empty.clear.disabled, undefined);
  assert.equal(empty.clear.tabIndex, undefined);
  const focused = [];
  empty.input.ref.current = { focus: opts => focused.push(opts) };
  empty.clear.onClick({ detail: 0 });
  const restored = render(area);
  assert.deepEqual(focused, [{ preventScroll: true }]);
  assert.equal(restored.input.value, "");
  assert.equal(restored.clear, undefined);
  assert.equal(restored.label, "2 shops in view");
  assert.deepEqual(restored.cards.map(el => el.props.point.id), [ids[7], ids[4]]);
  // The hook fixture recomputes the sorted array. Every pin must keep its identity and position.
  assert.equal(restored.map.points.length, empty.map.points.length);
  restored.map.points.forEach((point, i) => assert.equal(point, empty.map.points[i]));
  assert.equal(restored.map.fitRequest, fit);
  assert.equal(restored.map.initialCenter, area);
  assert.equal(restored.map.initialZoom, 4);
  assert.equal(restored.map.highlightedId, null);
});

test("clearing a miss with no visible pins preserves bounds and the map fallback", () => {
  const { render } = fixture();
  const report = render().map.onVisiblePointsChange;
  report([]);
  const search = value => render().input.onChange({ currentTarget: { value } });
  assert.equal(render().clear, undefined);
  search("unknown");
  assert.ok(render().clear);
  render().clear.onClick();
  assert.equal(render().label, "No shops in view");
  assert.equal(render().clear, undefined);
  assert.equal(render().cards.length, 0);
  assert.equal(render().map.fitRequest, null);
  report(null);
  search("unknown");
  render().clear.onClick();
  assert.equal(render().label, "Shops on this map");
  assert.equal(render().cards.length, 24);
});

test("search uses public map fields only and resets paging while keeping the map fallback usable", () => {
  const { render, points, ids } = fixture();
  points[8] = { ...points[8], name: "Carver’s Shop", city: "Portland", state: "Maine" };
  points[9] = { ...points[9], name: "東京工房", city: null, state: null };
  points[10] = { ...points[10], id: "hidden-key", privateName: "not-public" };
  const search = value => {
    render().input.onChange({ currentTarget: { value } });
    return render().cards.map(el => el.props.point.id);
  };
  assert.deepEqual(search("carvers port"), [ids[8]]);
  assert.deepEqual(search("portland, ME"), [ids[8]]);
  assert.deepEqual(search("carvers and"), []);
  assert.deepEqual(search("東京"), [ids[9]]);
  assert.deepEqual(search("hidden-key"), []);
  assert.deepEqual(search("not-public"), []);
  assert.deepEqual(search("null"), []);
  assert.equal(search("shop").length, 24);
  render().more.props.onClick();
  assert.equal(render().cards.length, 48);
  assert.equal(search("sho").length, 24);
  render().map.onVisiblePointsChange([]);
  assert.equal(render().input.value, "sho");
  render().map.onVisiblePointsChange(null);
  assert.equal(render().cards.length, 24);
});

for (const query of ["texas", "Austin, Texas"]) {
  test("state names find public TX points for " + query, () => {
    const { render, points, ids } = fixture();
    Object.assign(points[0], { city: "Austin", state: "TX" });
    Object.assign(points[1], { city: "Austin", state: "MN" });
    Object.assign(points[2], { city: "Dallas", state: " tx " });
    const search = value => render().input.onChange({ currentTarget: { value } });
    const matches = () => render().cards.map(card => card.props.point.id);
    const expected = query === "texas" ? [ids[0], ids[2]] : [ids[0]];
    search(query.replace(/texas/i, "TX"));
    assert.deepEqual(matches(), expected);
    search(query);
    assert.deepEqual(matches(), expected);
    render().map.onVisiblePointsChange([ids[1], "unknown"]);
    assert.equal(render().label, "No matches in view");
    assert.equal(render().map.points, points);
    assert.equal(render().map.fitRequest, null);
    render().show.onClick();
    assert.deepEqual(render().map.fitRequest.map(p => p.id), expected);
  });
}

test("multiword state searches preserve codes, unknown regions and ordinary city filtering", () => {
  const { render, points, ids } = fixture();
  Object.assign(points[0], { city: "Albany", state: "nY" });
  Object.assign(points[1], { city: "Albany", state: "OR" });
  Object.assign(points[2], { city: "Albany", state: "CA" });
  Object.assign(points[3], { city: "Montréal", state: "Québec" });
  const search = value => {
    render().input.onChange({ currentTarget: { value } });
    return render().cards.map(card => card.props.point.id);
  };
  assert.deepEqual(search("albany, NEW york"), [ids[0]]);
  assert.deepEqual(search("Albany OR"), [ids[1]]);
  assert.deepEqual(search("Montreal Quebec"), [ids[3]]);
  assert.deepEqual(search("albany"), ids.slice(0, 3));
});

test("state prefixes start at three letters and preserve shop and craft text", () => {
  const { render, points, ids } = fixture();
  Object.assign(points[0], { city: "Austin", state: "TX" });
  Object.assign(points[1], { city: "Austin", state: "MN" });
  Object.assign(points[2], { city: "Dallas", state: " Texas " });
  Object.assign(points[3], { name: "Textile Workshop", state: "ME" });
  const search = value => {
    render().input.onChange({ currentTarget: { value } });
    return render().cards.map(card => card.props.point.id);
  };
  assert.deepEqual(search("Tex"), [ids[0], ids[2], ids[3]]);
  assert.deepEqual(search("Austin, teX"), [ids[0]]);
  assert.deepEqual(search("te"), [ids[3]]);
  assert.deepEqual(search("exa"), []);
  assert.deepEqual(search("xtile"), [ids[3]]);
  assert.equal(render().map.points, points);
  assert.equal(render().map.fitRequest, null);
});

test("multiword state prefixes match each word independently", () => {
  const { render, points, ids } = fixture();
  Object.assign(points[0], { state: "nY" });
  Object.assign(points[1], { state: "New Mexico" });
  Object.assign(points[2], { state: "NC" });
  Object.assign(points[3], { state: "South Carolina" });
  const search = value => {
    render().input.onChange({ currentTarget: { value } });
    return render().cards.map(card => card.props.point.id);
  };
  assert.deepEqual(search("new yor"), [ids[0]]);
  assert.deepEqual(search("New, Mex"), [ids[1]]);
  assert.deepEqual(search("Nor Car"), [ids[2]]);
  assert.deepEqual(search("carol"), [ids[2], ids[3]]);
  assert.deepEqual(search("new car"), []);
});

test("state codes cannot match the middle or end of a shop or city word", () => {
  const { render, points, ids } = fixture();
  Object.assign(points[0], { city: "Austin", state: "TX" });
  Object.assign(points[1], { state: "Indiana" });
  Object.assign(points[2], { name: "Made in Bloom", state: "OR" });
  Object.assign(points[3], { city: "Portland", state: "ME" });
  const search = value => {
    render().input.onChange({ currentTarget: { value } });
    return render().cards.map(card => card.props.point.id);
  };
  assert.deepEqual(search("IN"), [ids[1], ids[2]]);
  assert.deepEqual(search("or"), [ids[2]]);
  assert.deepEqual(search("TX"), [ids[0]]);
  assert.deepEqual(search("x"), []);
  assert.deepEqual(search("tin"), [ids[0]]);
});

test("a state code does not interrupt typing the start of a shop or city name", () => {
  const { render, points, ids } = fixture();
  Object.assign(points[0], { name: "Maple Workshop", city: "Madison", state: "WI" });
  Object.assign(points[1], { name: "Inkwell", city: "Vancouver", state: "WA" });
  Object.assign(points[2], { city: "Austin", state: "TX" });
  Object.assign(points[3], { city: "Boston", state: "MA" });
  const search = value => {
    render().input.onChange({ currentTarget: { value } });
    return render().cards.map(card => card.props.point.id);
  };
  assert.deepEqual(search("ma"), [ids[0], ids[3]]);
  assert.deepEqual(search("maple ma"), [ids[0]]);
  assert.deepEqual(search("va"), [ids[1]]);
  assert.deepEqual(search("in"), [ids[1]]);
});

test("late maker details cannot displace the focused control in the desktop list", () => {
  for (const tagline of [undefined, null, "Handmade", "Handmade furniture and woodwork ".repeat(3)]) {
    const { render, nodes } = fixture();
    const card = render().cards[0];
    const { cache, point } = card.props;
    // A shop without a public city or state may still have a guild label.
    if (tagline !== undefined) cache.set(point.id, { ...point, tagline, guildLevel: "GUILD_MEMBER" });
    const row = nodes(card.type(card.props));
    const place = row.find(node => node.props.className?.includes("lg:min-h-[1lh]"));
    const description = row.find(node => node.props.className?.includes("line-clamp-2"));
    assert.equal(place?.props.children, tagline === undefined ? "" : "Guild Member");
    assert.equal(description?.props.children, tagline);
    assert.ok(description.props.className.includes("lg:min-h-[2lh]"));
    for (const slot of [place, description]) assert.ok(slot.props.className.includes("max-lg:empty:hidden"));
  }
});

test("the mobile shop row has a final scroll stop for Show more", () => {
  const { render } = fixture();
  const { list, more } = render();
  const buttonItem = list.props.children.at(-1);
  assert.equal(buttonItem.props.children, more);
  assert.match(buttonItem.props.className, /\bsnap-end\b/);
  // Reusing a moving snap target can pull the list past the focused card at scrollend.
  more.props.onClick();
  const nextButtonItem = render().list.props.children.at(-1);
  assert.notEqual(nextButtonItem.key, buttonItem.key, "each batch needs its own snap target");
});

for (const [query, fallback] of [["carvers and co", false], ["san jose", true]]) {
  test("Show more focuses the first added shop for " + query, () => {
    const { render, points, ids, moves } = fixture();
    points.forEach((point, i) => {
      if (i % 26) Object.assign(point, { name: "Carver’s & Co " + i, city: "San José" });
    });
    const report = render().map.onVisiblePointsChange;
    const order = fallback ? ids : ids.toReversed();
    if (!fallback) report(order);
    const search = value => render().input.onChange({ currentTarget: { value } });
    search(query);
    const matching = order.filter(id => Number(id) % 26);
    assert.equal(render().label, "50 matches");
    assert.deepEqual(moves, []);
    for (const start of [24, 48]) {
      render().more.props.onClick();
      const expanded = render();
      assert.deepEqual(expanded.cards.map(el => el.props.point.id), matching.slice(0, start + 24));
      const id = matching[start];
      const href = publicPaths.publicSellerPath(id, points[id].name);
      report(fallback ? null : [...order]);
      assert.equal(render().map.highlightedId, id);
      assert.deepEqual(moves.splice(0), [
        ["focus", href, { preventScroll: true }],
        ["scroll", { left: start * 276, top: start * 208, behavior: "instant" }],
      ]);
    }
    assert.equal(render().more, undefined);
    search("carver");
    assert.equal(render().cards.length, 24);
    assert.equal(render().map.highlightedId, null);
    report(ids.slice(0, 2));
    assert.equal(render().cards.length, 1);
    assert.equal(render().map.fitRequest, null);
    assert.deepEqual(moves, []);
  });
}

test("typing And keeps maker and city prefixes in view without fitting the map", () => {
  const { render, points, ids } = fixture();
  Object.assign(points[0], { name: "André Studio" });
  Object.assign(points[1], { city: "Andover" });
  Object.assign(points[2], { name: "Sandstone", city: "Portland" });
  Object.assign(points[3], { name: "Andersen Wood" });
  render().map.onVisiblePointsChange([ids[1], ids[2], ids[0]]);
  const search = value => {
    render().input.onChange({ currentTarget: { value } });
    const next = render();
    assert.equal(next.map.points, points);
    assert.equal(next.map.fitRequest, null);
    return next.cards.map(card => card.props.point.id);
  };
  assert.deepEqual(search("An"), [ids[1], ids[2], ids[0]]);
  assert.deepEqual(search("And"), [ids[1], ids[0]]);
  assert.deepEqual(search("Andr"), [ids[0]]);
  assert.deepEqual(search("Andre"), [ids[0]]);
  assert.deepEqual(search("Anders"), []);
  assert.equal(render().label, "No matches in view");
  render().show.onClick();
  assert.deepEqual(render().map.fitRequest, [points[3]]);
});

test("a literal ampersand or completed and still requires a whole word", () => {
  const { render, points, ids } = fixture();
  Object.assign(points[0], { name: "Oak & Iron" });
  Object.assign(points[1], { name: "Oak Anderson Iron" });
  Object.assign(points[2], { name: "Oak", city: "Portland" });
  const search = value => {
    render().input.onChange({ currentTarget: { value } });
    return render().cards.map(card => card.props.point.id);
  };
  assert.deepEqual(search("oak &"), [ids[0]]);
  assert.deepEqual(search("oak AND"), [ids[0], ids[1]]);
  assert.deepEqual(search("oak and "), [ids[0]]);
  assert.deepEqual(search("oak and,"), [ids[0]]);
  assert.deepEqual(search("oak and iron"), [ids[0]]);
  assert.deepEqual(search("oak & iron"), [ids[0]]);
  assert.deepEqual(search("oak anders"), [ids[1]]);
});

for (const [script, display, lookup] of [
  ["Persian", "خانه\u200Cچوب", "خانهچوب"],
  ["Indic", "अक्\u200Dषर", "अक्षर"],
]) {
  test("map finds the same " + script + " shop name with or without its joiner", () => {
    const { render, points, ids, nodes } = fixture();
    const spaced = display.replace(/[\u200C\u200D]/u, " ");
    Object.assign(points[0], { name: display, city: "Salem", state: "OR" });
    Object.assign(points[1], { name: lookup + " Studio", city: "Salem", state: "MA" });
    Object.assign(points[2], { name: spaced + " Works" });
    Object.assign(points[3], { name: "Second Street", privateName: lookup });
    const search = value => {
      render().input.onChange({ currentTarget: { value } });
      const next = render();
      assert.equal(next.input.value, value);
      assert.equal(next.map.points, points);
      assert.equal(next.map.fitRequest, null);
      return next.cards.map(card => card.props.point.id);
    };
    assert.deepEqual(search(lookup), ids.slice(0, 2));
    assert.deepEqual(search(display), ids.slice(0, 2));
    assert.deepEqual(search(spaced), ids.slice(0, 3));
    const report = render().map.onVisiblePointsChange;
    report([ids[1], ids[2], ids[3]]);
    assert.deepEqual(search(lookup + " OR"), []);
    assert.equal(render().label, "No matches in view");
    render().show.onClick();
    assert.deepEqual(render().map.fitRequest, [points[0]]);
    report([ids[1], ids[0]]);
    const [card] = render().cards;
    const row = card.type(card.props);
    assert.ok(nodes(row).some(el => el.props.children === display));
    assert.equal(nodes(row).find(el => el.type === "a").props.href, publicPaths.publicSellerPath(ids[0], display));
    row.props.onFocus();
    assert.equal(render().map.highlightedId, ids[0]);
  });
}

for (const [typed, stored] of [
  ["Ｏａｋ ＆ Ｉｒｏｎ", "Oak & Iron"],
  ["Oﬃce Woodworks", "Office Woodworks"],
]) {
  test("map finds the stored shop spelling from " + typed, () => {
    const { render, ids, points } = fixture();
    Object.assign(points[0], { name: stored, city: "San José", state: "CA" });
    Object.assign(points[1], { name: "Oak Anderson Iron", privateName: stored, tagline: stored });
    const search = value => {
      render().input.onChange({ currentTarget: { value } });
      const next = render();
      assert.equal(next.input.value, value);
      assert.equal(next.map.points, points);
      assert.equal(next.map.fitRequest, null);
      return next.cards.map(card => card.props.point.id);
    };
    assert.deepEqual(search(stored), [ids[0]]);
    assert.deepEqual(search(typed), [ids[0]]);
    assert.deepEqual(search(typed + " san jose ＣＡ"), [ids[0]]);
    assert.deepEqual(search(typed + " OR"), []);
    render().map.onVisiblePointsChange(ids.slice(1));
    assert.deepEqual(search(typed), []);
    assert.equal(render().label, "No matches in view");
    render().show.onClick();
    assert.deepEqual(render().map.fitRequest, [points[0]]);
  });
}

test("a public shop symbol is a search term, even without letters", () => {
  const { render, points, ids } = fixture();
  Object.assign(points[0], { name: "🪵 Boards", city: "San José", state: "CA" });
  Object.assign(points[1], { name: "🎨 Boards", city: "San José", state: "CA" });
  Object.assign(points[2], { name: "Boards", privateName: "🪵", tagline: "🪵" });
  Object.assign(points[3], { name: "🪵 Workshop", state: "OR" });
  const search = value => {
    render().input.onChange({ currentTarget: { value } });
    const next = render();
    assert.equal(next.input.value, value);
    assert.equal(next.map.points, points);
    assert.equal(next.map.fitRequest, null);
    return next.cards.map(card => card.props.point.id);
  };
  assert.deepEqual(search("Boards"), ids.slice(0, 3));
  assert.deepEqual(search("🪵"), [ids[0], ids[3]]);
  assert.deepEqual(search("🪵 Boards"), [ids[0]]);
  assert.deepEqual(search("🪵 san jose CA"), [ids[0]]);
  assert.deepEqual(search("🪚"), []);
  assert.equal(render().label, "No matches on this map");
  assert.equal(search("").length, 24);
  render().map.onVisiblePointsChange(ids.slice(1));
  assert.deepEqual(search("🪵 Boards"), []);
  assert.equal(render().label, "No matches in view");
  render().show.onClick();
  assert.deepEqual(render().map.fitRequest, [points[0]]);
});

test("pasted maker names keep a tool symbol across presentation styles", () => {
  const { render, points, ids } = fixture();
  Object.assign(points[0], { name: "🛠️André" });
  Object.assign(points[1], { name: "André" });
  Object.assign(points[2], { name: "👩‍🔧 Studio" });
  Object.assign(points[3], { name: "👩 Studio 🔧" });
  const search = value => {
    render().input.onChange({ currentTarget: { value } });
    return render().cards.map(row => row.props.point.id);
  };
  assert.deepEqual(search("🛠️André"), [ids[0]]);
  assert.deepEqual(search("🛠 Andre"), [ids[0]]);
  assert.deepEqual(search("And"), ids.slice(0, 2));
  assert.deepEqual(search("👩‍🔧"), [ids[2]]);
});

test("a flag or joined symbol filters shop names independently of the state", () => {
  const { render, points, ids } = fixture();
  Object.assign(points[0], { name: "🇺🇸 Studio", state: "CA" });
  Object.assign(points[1], { name: "🇨🇦 Studio", state: "OR" });
  Object.assign(points[2], { name: "👩🏽‍🔧 Studio", state: "CA" });
  Object.assign(points[3], { name: "👩‍🔧 Studio", state: "CA" });
  const search = value => {
    render().input.onChange({ currentTarget: { value } });
    return render().cards.map(row => row.props.point.id);
  };
  assert.deepEqual(search("🇨🇦"), [ids[1]]);
  assert.deepEqual(search("🇨🇦 CA"), []);
  assert.deepEqual(search("🇨🇦 OR"), [ids[1]]);
  assert.deepEqual(search("👩🏽‍🔧"), [ids[2]]);
  assert.deepEqual(search("👩‍🔧"), [ids[3]]);
});

for (const [kind, typed] of [
  ["soft hyphen", "Pi\u00ADne Studio"],
  ["zero-width space", "Pi\u200Bne Studio"],
  ["direction mark", "Pi\u200Ene Studio"],
]) {
  test("pasted shop name keeps a " + kind + " from becoming a state filter", () => {
    const { render, points, ids } = fixture();
    Object.assign(points[0], { name: "Pine Studio", city: "Salem", state: "OR" });
    Object.assign(points[1], { name: "Pi Studio", city: "York", state: "NE" });
    Object.assign(points[2], { name: "Workshop", privateName: "Pine Studio", tagline: "Pine Studio" });
    const search = value => {
      render().input.onChange({ currentTarget: { value } });
      const next = render();
      assert.equal(next.input.value, value);
      assert.equal(next.map.points, points);
      assert.equal(next.map.fitRequest, null);
      return next.cards.map(card => card.props.point.id);
    };
    assert.deepEqual(search("Pine Studio"), [ids[0]]);
    assert.deepEqual(search("Pi ne Studio"), [ids[1]]);
    assert.deepEqual(search(typed), [ids[0]]);
    assert.deepEqual(search(typed + " Salem OR"), [ids[0]]);
    assert.deepEqual(search(typed + " NE"), []);
    render().map.onVisiblePointsChange([ids[1]]);
    assert.deepEqual(search(typed), []);
    assert.equal(render().label, "No matches in view");
    render().show.onClick();
    assert.deepEqual(render().map.fitRequest, [points[0]]);
  });
}

test("a trailing invisible mark keeps a maker prefix live and preserves real boundaries", () => {
  const { render, points, ids } = fixture();
  Object.assign(points[0], { name: "André" });
  Object.assign(points[1], { name: "Oak & Elm" });
  const search = value => {
    render().input.onChange({ currentTarget: { value } });
    return render().cards.map(card => card.props.point.id);
  };
  assert.deepEqual(search("And\u2060"), ids.slice(0, 2));
  assert.deepEqual(search("And\u2060 "), [ids[1]]);
  assert.deepEqual(search("&"), [ids[1]]);
  assert.equal(search("").length, 24);
});

test("a pasted public point and city still match their visible spelling", () => {
  const { render, points, ids } = fixture();
  Object.assign(points[0], { name: "Pi\u200Bne Studio", city: "Sal\u00ADem", state: "OR" });
  Object.assign(points[1], { name: "Pi ne Studio", city: "Salem", state: "OR" });
  render().input.onChange({ currentTarget: { value: "Pine Studio Salem OR" } });
  assert.deepEqual(render().cards.map(row => row.props.point.id), [ids[0]]);
});
