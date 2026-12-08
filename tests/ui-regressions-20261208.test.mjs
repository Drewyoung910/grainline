import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function controlFixture(t, links = false) {
  const originalWindow = globalThis.window;
  globalThis.window = { setTimeout: () => 0 };
  t.after(() => { globalThis.window = originalWindow; });
  const slots = [];
  let cursor = 0;
  const hooks = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], (next) => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
    },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useEffect() {}, useLayoutEffect() {},
  };
  const changes = [];
  const navigations = [];
  const Control = loadWithStubs("src/components/SegmentedControl.tsx", {
    react: hooks,
    "react/jsx-runtime": jsx,
    "next/link": { default: "a" },
    "next/navigation": { useRouter: () => ({ push: (...args) => navigations.push(args) }) },
  }).default;
  const options = [
    { value: "week", label: "7 days", ...(links ? { href: "/fixture?range=week" } : {}) },
    { value: "month", label: "30 days", ...(links ? { href: "/fixture?range=month" } : {}) },
    { value: "all", label: "All time", ...(links ? { href: "/fixture?range=all" } : {}) },
  ];
  cursor = 0;
  const tree = Control({ options, value: "week", label: "Period", onChange: (value) => changes.push(value) });
  const controls = nodes(tree).filter((node) => node.props?.role === "radio" || node.props?.href);
  controls.forEach((node, index) => node.props.ref({
    getBoundingClientRect: () => ({ left: index * 100, width: 100 }), focus() {}, blur() {},
  }));
  let captured = false;
  const target = { setPointerCapture() { captured = true; }, hasPointerCapture: () => captured, releasePointerCapture() { captured = false; } };
  const event = (x, y = 0) => ({ pointerId: 1, button: 0, isPrimary: true, clientX: x, clientY: y, currentTarget: target });
  return { tree, controls, changes, navigations, event, captured: () => captured };
}

test("segmented control previews a horizontal drag but commits only on release", (t) => {
  const f = controlFixture(t);
  assert.equal(typeof f.tree.props.onPointerDown, "function");
  f.tree.props.onPointerDown(f.event(30));
  f.tree.props.onPointerMove(f.event(145));
  assert.deepEqual(f.changes, []);
  assert.equal(f.captured(), true);
  f.tree.props.onPointerUp(f.event(145));
  assert.deepEqual(f.changes, ["month"]);
  assert.equal(f.captured(), false);
  let prevented = false;
  f.tree.props.onClickCapture({ preventDefault() { prevented = true; }, stopPropagation() {} });
  assert.equal(prevented, true, "drag's synthetic click must not choose another option");
});

test("segmented controls leave vertical scrolling and cancelled gestures uncommitted", (t) => {
  const f = controlFixture(t);
  f.tree.props.onPointerDown(f.event(25));
  f.tree.props.onPointerMove(f.event(27, 50));
  f.tree.props.onPointerUp(f.event(160, 60));
  assert.deepEqual(f.changes, []);
  assert.equal(f.captured(), false);
  f.tree.props.onPointerDown(f.event(25));
  f.tree.props.onPointerMove(f.event(145));
  f.tree.props.onPointerCancel(f.event(145));
  f.tree.props.onPointerUp(f.event(145));
  assert.deepEqual(f.changes, []);
});

test("link-mode drag navigates once, on release, while keyboard radio selection remains usable", (t) => {
  const linked = controlFixture(t, true);
  linked.tree.props.onPointerDown(linked.event(25));
  linked.tree.props.onPointerMove(linked.event(240));
  assert.deepEqual(linked.navigations, []);
  linked.tree.props.onPointerUp(linked.event(240));
  assert.equal(linked.navigations.length, 1);
  assert.equal(linked.navigations[0][0], "/fixture?range=all");
  const radio = controlFixture(t);
  radio.tree.props.onKeyDown({ key: "ArrowRight", preventDefault() {} });
  assert.deepEqual(radio.changes, ["month"]);
});

test("recommendations turn stored tag slugs into readable search terms", () => {
  const { popularSearchPresentation } = loadWithStubs("src/lib/searchSuggestionPresentation.ts");
  assert.deepEqual(popularSearchPresentation({ loaded: true, tags: ["white-oak", "dining--table"], fallback: [] }), ["white oak", "dining table"]);
  assert.deepEqual(popularSearchPresentation({ loaded: false, tags: ["stale-tag"], fallback: ["fallback"] }), []);
});

test("message return paths preserve only recognized workspace context", () => {
  const { messageInboxReturnPath, messageInboxActionPath } = loadWithStubs("src/lib/messageInboxNavigation.ts", {
    "./messageCursor.ts": { parseMessageCursor: () => null },
    "./queryParams.ts": { normalizeSearchQueryParameter: (value) => value?.trim() ?? "" },
  });
  assert.equal(messageInboxReturnPath("/messages?workspace=workshop&tab=sent&q=oak"), "/messages?workspace=workshop&tab=sent&q=oak");
  assert.equal(messageInboxReturnPath("/messages?workspace=account"), "/messages?workspace=account");
  assert.equal(messageInboxReturnPath("/messages?workspace=admin"), "/messages");
  assert.equal(messageInboxReturnPath("https://other.test/messages?workspace=workshop"), "/messages");
  assert.equal(messageInboxActionPath("/messages?workspace=workshop", true), "/messages?workspace=workshop&tab=archived");
  assert.equal(messageInboxActionPath("/messages?workspace=account&tab=archived", false), "/messages?workspace=account");
});

test("Workshop navigation has a dedicated updates page and no cross-workspace notification shortcut", () => {
  const { workshopNavGroups, currentWorkspaceHref } = loadWithStubs("src/lib/workspaceNav.ts");
  const groups = workshopNavGroups();
  const items = groups.flatMap((group) => group.items);
  assert.equal(items.find((item) => item.label === "Shop updates")?.href, "/dashboard/updates");
  assert.equal(items.find((item) => item.label === "Messages")?.href, "/messages?workspace=workshop");
  assert.equal(items.some((item) => item.label === "Notifications"), false);
  assert.equal(currentWorkspaceHref("/messages/thread", groups), "/messages?workspace=workshop");
});

test("a cold footer-city request cannot block the root page and its loading boundaries", () => {
  let reads = 0;
  const Root = loadWithStubs("src/app/layout.tsx", {
    "./globals.css": {},
    "react/jsx-runtime": jsx,
    "next/font/google": { Geist: () => ({ variable: "geist" }), Newsreader: () => ({ variable: "newsreader" }) },
    "@/lib/footerMetros": { getFooterMetros: () => { reads += 1; return new Promise(() => {}); } },
  }).default;
  const tree = Root({ children: "page-fixture" });
  assert.equal(typeof tree?.then, "undefined");
  assert.equal(reads, 0, "footer read starts in its own Suspense child, not in the root layout");
});

test("desktop map wheel zoom needs no activation click while touch cooperation is left alone", (t) => {
  const previous = globalThis.window;
  t.after(() => { globalThis.window = previous; });
  let enabled = 0;
  const { guardEmbeddedMapWheel } = loadWithStubs("src/lib/mapWheelGuard.ts");
  // The predecessor's listener API is also present, so its red control
  // fails on zoom remaining disabled, not on an incomplete fixture.
  const container = { addEventListener() {}, removeEventListener() {} };
  const map = { getContainer: () => container, scrollZoom: { enable() { enabled += 1; } } };
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  const release = guardEmbeddedMapWheel(map);
  assert.equal(enabled, 1);
  release();
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  guardEmbeddedMapWheel(map)();
  assert.equal(enabled, 1);
});
