import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import ts from "typescript";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.DISCOVERY_NAV_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const { safeNotificationPath } = loadWithStubs(source("src/lib/notificationLinks.ts"));
const jsx = { jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }) };
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}

test("stored blog-comment notification fragments carry the existing bounded target query", () => {
  assert.equal(safeNotificationPath("/blog/oak#comment-c150"), "/blog/oak?comment=c150#comment-c150");
});
test("comment navigation preserves other query choices and the fragment wins over an obsolete target", () => {
  const result = new URL(safeNotificationPath("/blog/oak?comments=3&sort=old&comment=old#comment-c150"), "https://grainline.local");
  assert.equal(result.searchParams.get("comment"), "c150");
  assert.equal(result.searchParams.get("comments"), "3"); assert.equal(result.searchParams.get("sort"), "old");
  assert.equal(result.hash, "#comment-c150");
});
test("duplicate comment queries collapse to the validated notification target", () => {
  assert.equal(safeNotificationPath("/blog/oak/?comment=wrong&comment=other#comment-c150"), "/blog/oak/?comment=c150#comment-c150");
});
test("ordinary anchors, other routes and invalid comment IDs keep their original meaning", () => {
  for (const path of ["/blog/oak#comments", "/blog/oak#comment-", `/blog/oak#comment-${"a".repeat(65)}`,
    "/blog/oak#comment-a%20b", "/blog/oak/edit#comment-c150", "/account#comment-c150", "/blog#comment-c150"]) {
    assert.equal(safeNotificationPath(path), path);
  }
});
test("the existing external/protocol-relative/backslash refusal stays unchanged", () => {
  for (const path of [null, undefined, "https://example.com/blog/oak#comment-c150", "//example.com/blog/oak#comment-c150", "javascript:alert(1)", "/\\example.com/blog/oak#comment-c150"]) {
    assert.equal(safeNotificationPath(path), null);
  }
});

test("the actual Bell click handler requests an unloaded same-article comment before hash-only navigation can lose it", () => {
  const text = readFileSync(source("src/components/NotificationBell.tsx"), "utf8");
  const file = ts.createSourceFile("NotificationBell.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === "markRead") declaration = node.getText(file);
    ts.forEachChild(node, visit);
  }
  visit(file); assert.ok(declaration, "execute the real mounted Bell action, not a rewritten handler");
  const compiled = ts.transpileModule(`const ${declaration}; return markRead;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  const navigations = []; let closes = 0;
  const markRead = new Function("safeNotificationPath", "activeUserId", "closeDropdown", "router", compiled)(
    safeNotificationPath, "fixture-account", () => { closes += 1; }, { push: href => navigations.push(href) },
  );
  // Already read means this navigation proof has no receipt/write/network path.
  markRead({ id: "notification", read: true, link: "/blog/oak#comment-c150" });
  assert.deepEqual(navigations, ["/blog/oak?comment=c150#comment-c150"]); assert.equal(closes, 1);
});

// Executes real cover state/handlers. The explicit keyed-remount and effect
// ports model React lifecycle; no browser focus, scroll or animation proof.
function coverFixture(initial = "https://images.example/first.jpg", imageStatus = null) {
  let frame = { slots: [], active: true }, cursor = 0, dirty = false, tree, key, locks = 0;
  const effects = [];
  const toasts = [];
  let props = { src: initial, alt: "Workshop", className: "w-full h-64" };
  const same = (a, b) => a && b && a.length === b.length && a.every((item, i) => Object.is(item, b[i]));
  const hooks = {
    useState(initial) {
      const owner = frame, i = cursor++;
      if (!(i in owner.slots)) owner.slots[i] = typeof initial === "function" ? initial() : initial;
      return [owner.slots[i], next => {
        if (!owner.active) return;
        const value = typeof next === "function" ? next(owner.slots[i]) : next;
        if (!Object.is(value, owner.slots[i])) dirty = true;
        owner.slots[i] = value;
      }];
    },
    useRef(initial) { const i = cursor++; return frame.slots[i] ??= { current: initial }; },
    useEffect(fn, deps) {
      const owner = frame, i = cursor++;
      if (!same(owner.slots[i]?.deps, deps)) {
        const cleanup = owner.slots[i]?.cleanup; owner.slots[i] = { deps };
        effects.push(() => { cleanup?.(); owner.slots[i].cleanup = fn(); });
      }
    },
  };
  const retire = () => { frame.active = false; for (const slot of frame.slots) slot?.cleanup?.(); };
  const Cover = loadWithStubs(source("src/components/CoverLightbox.tsx"), {
    react: hooks, "react/jsx-runtime": jsx,
    "@/components/Toast": { useToast: () => ({ toast: (...args) => toasts.push(args) }) },
    "@/lib/dialogFocus": { useDialogFocus() {}, useBodyScrollLock(open) {
      hooks.useEffect(() => { if (!open) return; locks += 1; return () => { locks -= 1; }; }, [open]);
    } },
    "@/lib/usePhotoViewerMotion": { usePhotoViewerMotion: config => ({ closeViewer: () => config.onClosed() }) },
  }).default;
  function render() {
    let turns = 0;
    do {
      assert.ok(turns++ < 12, "cover effects must converge");
      cursor = 0; dirty = false; tree = Cover(props);
      if (typeof tree?.type === "function") {
        if (key !== tree.key) { retire(); frame = { slots: [], active: true }; key = tree.key; cursor = 0; }
        tree = tree.type(tree.props);
      }
      if (imageStatus) {
        for (const node of nodes(tree)) {
          if (node.type === "img" && node.props.ref) {
            node.props.ref.current ??= node.props.src === initial ? imageStatus : { complete: false, naturalWidth: 0 };
          }
        }
      }
      while (effects.length) effects.shift()();
    } while (dirty);
  }
  render();
  return {
    render, tree: () => tree, close: retire, locks: () => locks, toasts,
    change(src, alt = props.alt) { props = { ...props, src, alt }; render(); },
    image: () => nodes(tree).find(node => node.type === "img"),
    open() { nodes(tree).find(node => node.props?.["aria-label"] === "Expand image").props.onClick(); render(); },
    dialog: () => nodes(tree).find(node => node.props?.role === "dialog"),
  };
}

test("a failed cover recovers when the current page receives a replacement image URL", t => {
  const f = coverFixture(); t.after(f.close); f.image().props.onError(); f.render();
  assert.equal(f.image(), undefined); f.change("https://images.example/replacement.jpg");
  assert.equal(f.image()?.props.src, "https://images.example/replacement.jpg");
});
test("replacing an open cover retires its viewer/lock instead of silently swapping the expanded image", t => {
  const f = coverFixture(); t.after(f.close); f.open(); assert.ok(f.dialog()); assert.equal(f.locks(), 1);
  f.change("https://images.example/replacement.jpg"); assert.equal(f.dialog(), undefined); assert.equal(f.locks(), 0);
});
test("a late error from the retired cover cannot hide its replacement", t => {
  const f = coverFixture(); t.after(f.close); const failOld = f.image().props.onError;
  f.change("https://images.example/replacement.jpg"); failOld(); f.render();
  assert.equal(f.image()?.props.src, "https://images.example/replacement.jpg");
});
test("same-source metadata updates preserve an open viewer and ordinary close still releases its lock", t => {
  const f = coverFixture(); t.after(f.close); f.open(); f.change("https://images.example/first.jpg", "Updated title");
  assert.ok(f.dialog()); assert.equal(f.locks(), 1);
  nodes(f.tree()).find(node => node.props?.["aria-label"] === "Close").props.onClick(); f.render();
  assert.equal(f.dialog(), undefined); assert.equal(f.locks(), 0);
});
test("inline cover failures still close the viewer and use its existing fallback", t => {
  const f = coverFixture(); t.after(f.close); f.open();
  f.image().props.onError(); f.render();
  assert.equal(f.dialog(), undefined); assert.equal(f.locks(), 0); assert.match(f.tree().props.className, /bg-gradient/u);
});
test("expanded failure preserves the working cover, releases the viewer and permits an ordinary retry", t => {
  const f = coverFixture(); t.after(f.close); f.open();
  nodes(f.dialog()).find(node => node.type === "img").props.onError(); f.render();
  assert.equal(f.dialog(), undefined); assert.equal(f.locks(), 0);
  assert.equal(f.image()?.props.src, "https://images.example/first.jpg");
  assert.deepEqual(f.toasts, [["Couldn’t open this image. Please try again.", "error"]]);
  f.open(); assert.ok(f.dialog()); assert.equal(f.locks(), 1); assert.equal(f.toasts.length, 1);
  nodes(f.tree()).find(node => node.props?.["aria-label"] === "Close").props.onClick(); f.render();
  assert.equal(f.locks(), 0);
});
test("a cover that failed before hydration becomes its fallback and still accepts a replacement", t => {
  const f = coverFixture("https://images.example/cached-error.jpg", { complete: true, naturalWidth: 0 });
  t.after(f.close); assert.equal(f.image(), undefined);
  f.change("https://images.example/replacement.jpg"); assert.equal(f.image()?.props.src, "https://images.example/replacement.jpg");
});
test("an unfinished image is not mistaken for a cached failure", t => {
  const f = coverFixture("https://images.example/loading.jpg", { complete: false, naturalWidth: 0 });
  t.after(f.close); assert.equal(f.image()?.props.src, "https://images.example/loading.jpg");
});
