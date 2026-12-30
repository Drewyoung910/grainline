import assert from "node:assert/strict";
import { after, before } from "node:test";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.LISTING_MEDIA_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const jsx = { Fragment: "fragment", jsx: (type, props, key) => ({ type, key, props }), jsxs: (type, props, key) => ({ type, key, props }) };
const motion = loadWithStubs(source("src/lib/photoMotion.ts"));
const paths = loadWithStubs(source("src/lib/publicPaths.ts"));
const originalWindow = globalThis.window, originalDocument = globalThis.document;
const listeners = new Map(); let activeDialog = null;
before(() => {
  globalThis.window = { Image: class {}, addEventListener: (kind, fn) => listeners.set(fn, kind), removeEventListener: (_kind, fn) => listeners.delete(fn) };
  globalThis.document = { body: {}, querySelector: () => activeDialog };
});
after(() => { globalThis.window = originalWindow; globalThis.document = originalDocument; });
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function text(tree) {
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  if (Array.isArray(tree)) return tree.map(text).join("");
  return tree && typeof tree === "object" ? text(tree.props?.children) : "";
}
// Real component hooks/handlers with explicit effect/commit and DOM-like ports,
// not native React scheduling, browser layout, focus or image/network acceptance.
function runtime() {
  const slots = []; let cursor = 0, changed = false, effects = [], tree;
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], value => { const next = typeof value === "function" ? value(slots[index]) : value; if (!Object.is(slots[index], next)) { slots[index] = next; changed = true; } }];
    },
    useRef(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
    useMemo(create, deps) {
      const index = cursor++, previous = slots[index];
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) slots[index] = { value: create(), deps };
      return slots[index].value;
    },
    useEffect(create, deps) {
      const index = cursor++, previous = slots[index];
      if (!previous || !deps || deps.some((value, i) => !Object.is(value, previous.deps?.[i]))) effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: create() }; });
    },
  };
  react.useLayoutEffect = react.useEffect;
  react.useCallback = (fn, deps) => react.useMemo(() => fn, deps);
  return {
    react,
    render(Component, props, commit) {
      for (let turn = 0; turn < 30; turn += 1) {
        cursor = 0; changed = false; effects = []; tree = Component(props);
        if (changed) continue;
        commit?.(tree);
        for (const effect of effects) effect();
        if (!changed) return tree;
      }
      assert.fail("component did not settle");
    },
    cleanup() { for (const slot of slots) slot?.cleanup?.(); },
  };
}
function galleryFixture(photos = [], saveControl = { type: "save-button", props: {} }, { commit, isPageZoomed = () => false } = {}) {
  const r = runtime(), locks = []; let currentPhotos = photos;
  const Component = loadWithStubs(source("src/components/ListingGallery.tsx"), {
    react: r.react, "react/jsx-runtime": jsx, "react-dom": { createPortal: tree => tree }, "next/image": { default: "next-image" },
    "@/components/ListingPhotoPlaceholder": { default: "photo-placeholder" }, "@/lib/photoMotion": motion,
    "@/lib/dialogFocus": { useBodyScrollLock: active => locks.push(active), useDialogFocus: () => {}, isPageZoomed },
    "@/lib/usePhotoNavigation": loadWithStubs(source("src/lib/usePhotoNavigation.ts"), { react: r.react, "@/lib/dialogFocus": { isPageZoomed } }),
    "@/lib/urlValidation": { isFirstPartyMediaUrl: () => false },
    "@/lib/usePhotoViewerMotion": { usePhotoViewerMotion: options => ({ closeViewer: options.onClosed }) },
  }).default;
  return { locks, cleanup: r.cleanup, render: () => r.render(Component, { photos: currentPhotos, title: "Custom oak piece", saveControl }, commit), replace: photos => { currentPhotos = photos; } };
}
for (const saveControl of [null, { type: "save-button", props: { listingId: "custom" } }]) {
  test(`photo-less gallery: ${saveControl ? "buyer" : "owner"} gets a real reserved frame, not a detached save control`, () => {
    const f = galleryFixture([], saveControl), tree = f.render();
    assert.equal(tree?.type, "div", "keep a real gallery frame even without photos");
    assert.match(tree.props.className, /relative/);
    for (const token of motion.LISTING_GALLERY_FRAME_HEIGHT.split(" ")) assert.ok(tree.props.className.split(" ").includes(token));
    assert.ok(nodes(tree).some(node => node.type === "photo-placeholder"));
    assert.equal(nodes(tree).some(node => node.props?.role === "button" || node.type === "next-image"), false);
    assert.equal(nodes(tree).some(node => node.type === "save-button"), Boolean(saveControl));
    assert.equal(f.locks.at(-1), false); f.cleanup();
  });
}
test("photo-less gallery: adding, removing and restoring photos preserves usable rendering", () => {
  const f = galleryFixture(); assert.ok(nodes(f.render()).some(node => node.type === "photo-placeholder"));
  f.replace([{ id: "oak", url: "https://legacy.example/oak.jpg" }]);
  let tree = f.render(); assert.equal(nodes(tree).find(node => node.props?.["data-active-photo"] === "true").props.src, "https://legacy.example/oak.jpg");
  nodes(tree).find(node => node.props?.role === "button").props.onClick(); tree = f.render();
  assert.equal(f.locks.at(-1), true);
  f.replace([]); tree = f.render();
  assert.ok(nodes(tree).some(node => node.type === "photo-placeholder")); assert.equal(f.locks.at(-1), false);
  assert.equal(nodes(tree).some(node => node.props?.role === "dialog"), false);
  f.replace([{ id: "ash", url: "https://legacy.example/ash.jpg" }]); tree = f.render();
  assert.equal(nodes(tree).find(node => node.props?.["data-active-photo"] === "true").props.src, "https://legacy.example/ash.jpg"); f.cleanup();
});
test("photo placeholder: uses the existing decorative camera and honest noninteractive copy", () => {
  const Component = loadWithStubs(resolve("src/components/ListingPhotoPlaceholder.tsx"), { "react/jsx-runtime": jsx, "@/components/icons": { Camera: "camera-icon" } }).default;
  const tree = Component({ className: "h-full w-full" });
  assert.equal(text(tree), "Photo unavailable"); assert.match(tree.props.className, /h-full w-full/);
  assert.equal(nodes(tree).find(node => node.type === "camera-icon").props["aria-hidden"], "true");
  assert.equal(nodes(tree).some(node => node.type === "button" || node.type === "a" || node.props?.onClick), false);
});

function cardFixture(photoUrl, secondPhotoUrl = null) {
  const r = runtime();
  const Component = loadWithStubs(source("src/components/ListingCard.tsx"), {
    react: r.react, "react/jsx-runtime": jsx, "next/link": { default: "a" }, "@/lib/publicPaths": paths,
    "@/components/CardMediaImage": { default: "card-media" }, "@/components/ListingPhotoPlaceholder": { default: "photo-placeholder" },
    "@/components/FavoriteButton": { default: "save-button" }, "@/lib/locationDisplay": { formatCityState: () => "Austin, TX" },
    "@/lib/photoMotion": { isPlainClick: () => false },
  }).default;
  return { cleanup: r.cleanup, render: () => r.render(Component, { listing: { id: "custom", title: "Custom oak piece", photoUrl, secondPhotoUrl, priceCents: 10000, currency: "USD", status: "ACTIVE", listingType: "MADE_TO_ORDER", seller: { id: "maker", displayName: "Oak maker" } } }) };
}
test("photo-less card: no favicon request, with stable listing link and favorite controls", () => {
  const f = cardFixture(null), tree = f.render(), media = nodes(tree).find(node => node.type === "card-media");
  assert.equal(media.props.src, null, "the favicon is not a product photograph");
  assert.equal(media.props.fallbackContent?.type, "photo-placeholder");
  assert.ok(nodes(tree).some(node => node.type === "a" && node.props.href === paths.publicListingPath("custom", "Custom oak piece")));
  assert.equal(nodes(tree).filter(node => node.type === "save-button").length, 1); f.cleanup();
});
test("photo-less card: an available secondary photo becomes primary, without a duplicate hover layer", () => {
  const f = cardFixture(null, "https://legacy.example/second.jpg"); let tree = f.render();
  assert.equal(nodes(tree).find(node => node.type === "card-media").props.src, "https://legacy.example/second.jpg");
  nodes(tree).find(node => node.props?.onPointerEnter).props.onPointerEnter({ pointerType: "mouse" }); tree = f.render();
  assert.equal(nodes(tree).filter(node => node.type === "card-media").length, 1); f.cleanup();
});
test("ordinary card: primary/hover photos and their existing request policy are unchanged", () => {
  const f = cardFixture("https://legacy.example/first.jpg", "https://legacy.example/second.jpg"); let tree = f.render();
  assert.equal(nodes(tree).find(node => node.type === "card-media").props.src, "https://legacy.example/first.jpg");
  const enter = nodes(tree).find(node => node.props?.onPointerEnter).props.onPointerEnter;
  enter({ pointerType: "touch" }); tree = f.render(); assert.equal(nodes(tree).filter(node => node.type === "card-media").length, 1);
  enter({ pointerType: "mouse" }); tree = f.render(); assert.equal(nodes(tree).filter(node => node.type === "card-media").length, 2);
  assert.equal(nodes(tree).filter(node => node.type === "card-media")[1].props.fallbackContent, undefined); f.cleanup();
});
function mediaFixture(initial = {}) {
  const r = runtime(); let props = { alt: "Custom oak piece", sizes: "50vw", className: "photo", fallbackClassName: "empty-photo", fallbackContent: { type: "photo-placeholder", props: {} }, ...initial };
  const Component = loadWithStubs(source("src/components/CardMediaImage.tsx"), { react: r.react, "react/jsx-runtime": jsx, "next/image": { default: "next-image" } }).default;
  return { cleanup: r.cleanup, render: () => r.render(Component, props), replace: update => { props = { ...props, ...update }; } };
}
test("card media: absent sources render the supplied empty state without an image request", () => {
  const f = mediaFixture({ src: null }), tree = f.render();
  assert.equal(tree.type, "div"); assert.equal(tree.props.children?.type, "photo-placeholder"); assert.equal(tree.props["aria-hidden"], "true"); f.cleanup();
});
test("card media: optimizer/raw/secondary failures reach the same empty state, then recover on source replacement", () => {
  let failures = 0;
  const f = mediaFixture({ src: "https://cdn.thegrainline.com/first.jpg", fallbackSrc: "https://legacy.example/second.jpg", onError: () => { failures += 1; } });
  let tree = f.render(); assert.equal(tree.type, "next-image");
  tree.props.onError(); tree = f.render(); assert.equal(tree.type, "img");
  tree.props.onError(); tree = f.render(); assert.equal(tree.props.src, "https://legacy.example/second.jpg");
  tree.props.onError(); tree = f.render(); assert.equal(tree.props.children?.type, "photo-placeholder"); assert.equal(failures, 1);
  f.replace({ src: "https://cdn.thegrainline.com/replacement.jpg", fallbackSrc: null }); tree = f.render();
  assert.equal(tree.type, "next-image"); assert.equal(tree.props.src, "https://cdn.thegrainline.com/replacement.jpg"); f.cleanup();
});

test("existing crop guard: a late file read cannot open under the actual Alt editor, and deliberate retry still works", async () => {
  const gridRuntime = runtime(), cropRuntime = runtime(); let gridTree, cropTree, resolveFile;
  const props = { photos: [{ id: "oak", url: "https://legacy.example/oak.jpg", originalUrl: "https://legacy.example/original.jpg", altText: null }] };
  const Grid = loadWithStubs(source("src/components/EditPhotoGrid.tsx"), {
    react: gridRuntime.react, "react/jsx-runtime": jsx, "@/components/ImageRecropButton": { default: "crop-control" },
    "@/lib/dialogFocus": { useBodyScrollLock: () => {}, useDialogFocus: () => {} }, "@/lib/formDraftChange": { notifyFormDraftChange: () => {} },
    "@/hooks/useSortableGrid": { useSortableGrid: () => ({ listRef: { current: null }, move: () => {}, announcement: "" }) },
  }).default;
  gridTree = gridRuntime.render(Grid, props);
  const cropProps = nodes(gridTree).find(node => node.type === "crop-control").props;
  const Crop = loadWithStubs(source("src/components/ImageRecropButton.tsx"), {
    react: cropRuntime.react, "react/jsx-runtime": jsx, "@/components/ImageCropModal": { default: "crop-modal" },
    "@/hooks/useR2Upload": { useR2Upload: () => ({ startUpload: async () => [], isUploading: false, progress: 0 }) },
    "@/lib/imageFileFromUrl": { fileFromUrl: () => new Promise(resolve => { resolveFile = resolve; }) },
  }).default;
  try {
    cropTree = cropRuntime.render(Crop, cropProps);
    const pending = nodes(cropTree).find(node => node.type === "button").props.onClick();
    nodes(gridTree).find(node => node.props?.["aria-label"] === "Edit alt text for photo 1").props.onClick(); gridTree = gridRuntime.render(Grid, props);
    activeDialog = nodes(gridTree).find(node => node.props?.role === "dialog"); assert.ok(activeDialog);
    resolveFile({ name: "original.jpg" }); await pending; cropTree = cropRuntime.render(Crop, cropProps);
    assert.equal(nodes(cropTree).some(node => node.type === "crop-modal"), false);
    assert.match(text(cropTree), /Close the open editor/);
    nodes(gridTree).find(node => node.type === "button" && text(node) === "Done").props.onClick(); gridTree = gridRuntime.render(Grid, props);
    activeDialog = nodes(gridTree).find(node => node.props?.role === "dialog") ?? null;
    const retry = nodes(cropTree).find(node => node.type === "button").props.onClick(); resolveFile({ name: "original.jpg" }); await retry;
    cropTree = cropRuntime.render(Crop, cropProps); assert.ok(nodes(cropTree).some(node => node.type === "crop-modal"));
  } finally { activeDialog = null; gridRuntime.cleanup(); cropRuntime.cleanup(); }
});
test("gallery thumbnail arrows move keyboard focus along with the selection", t => {
  const f = galleryFixture(Array.from({ length: 8 }, (_, i) => ({ id: String(i), url: "/photo-" + i })));
  t.after(f.cleanup);
  const buttons = () => nodes(f.render()).filter(n => n.props?.["aria-label"]?.startsWith("View photo "));
  const focus = [];
  buttons().forEach(({ props }, i) => props.ref({ focus: options => focus.push([i, options]) }));
  function press(i, key, extras = {}) {
    const event = { key, ...extras, preventDefault() { this.defaultPrevented = true; } };
    buttons()[i].props.onKeyDown?.(event);
    return !!event.defaultPrevented;
  }
  assert.equal(press(0, "ArrowRight", { altKey: true }), false);
  buttons()[2].props.onClick();
  assert.deepEqual(focus, []);
  for (const [from, key, to] of [[0, "ArrowLeft", 7], [7, "ArrowRight", 0], [0, "ArrowRight", 1]]) {
    assert.equal(press(from, key), true);
    assert.deepEqual(focus.pop(), [to, { preventScroll: true }]);
    assert.equal(buttons()[to].props["aria-current"], "true");
    assert.equal(press(to, "Enter"), false);
    buttons()[to].props.onClick();
    assert.equal(buttons()[to].props["aria-current"], "true");
    assert.deepEqual(focus, []);
  }
});

test("listing and lightbox keep pinches, scrolling and shortcuts separate from photo navigation", t => {
  const photos = ["a", "b", "c"].map(id => ({ id, url: "/" + id }));
  const moves = new Map();
  let zoomed = false;
  const f = galleryFixture(photos, undefined, {
    isPageZoomed: () => zoomed,
    commit(tree) {
      for (const { props } of nodes(tree)) {
        if (!props?.onTouchStart || props.ref.current) continue;
        const role = props.role;
        props.ref.current = {
          addEventListener(type, fn, options) {
            assert.equal(type, "touchmove");
            assert.equal(options.passive, false);
            moves.set(role, fn);
          },
          removeEventListener(type, fn) {
            assert.equal(type, "touchmove");
            assert.equal(moves.get(role), fn);
            moves.delete(role);
          },
        };
      }
    },
  });
  t.after(f.cleanup);
  const get = label => nodes(f.render()).find(n => n.props?.["aria-label"] === label)?.props;
  const photo = () => nodes(f.render()).find(n => n.props?.["data-active-photo"] === "true").props.src;
  const main = () => get("Open Custom oak piece photo gallery");
  const dialog = () => get("Image lightbox");
  const finger = (x, y = 40, identifier = 1) => ({ clientX: x, clientY: y, identifier });
  const start = (p, ...touches) => p.onTouchStart({ touches, targetTouches: touches });
  const end = (p, touch, ...touches) => p.onTouchEnd({ touches, changedTouches: [touch] });
  function drag(p, ...touches) {
    let locked = false;
    moves.get(p.role)({ touches, cancelable: true, preventDefault() { locked = true; } });
    return locked;
  }
  function pinch(p) {
    const first = finger(200), second = finger(240, 40, 2), last = finger(100);
    start(p, first);
    start(p, first, second);
    assert.equal(drag(p, last, second), false);
    end(p, second, last);
    end(p, last);
    return photo();
  }
  const observed = { mainPinch: pinch(main()) };
  get("View photo 1").onClick();
  start(main(), finger(200));
  assert.equal(drag(main(), finger(180, 130)), false);
  end(main(), finger(110, 140));
  assert.equal(photo(), "/a");
  start(main(), finger(200));
  assert.equal(drag(main(), finger(150)), true);
  assert.equal(drag(main(), finger(150, 110)), true);
  end(main(), finger(150));
  assert.equal(photo(), "/b");
  main().onClick();
  assert.equal(dialog(), undefined);
  start(main(), finger(150));
  end(main(), finger(150));
  main().onClick();
  assert.ok(dialog());
  observed.dialogPinch = pinch(dialog());
  function arrow(extra) {
    const before = photo();
    for (const [fn, type] of listeners) if (type === "keydown") fn({ key: "ArrowRight", preventDefault() {}, ...extra });
    return photo() !== before;
  }
  observed.modified = arrow({ altKey: true });
  observed.consumed = arrow({ defaultPrevented: true });
  observed.composing = arrow({ isComposing: true });
  assert.deepEqual(observed, { mainPinch: "/a", dialogPinch: "/b", modified: false, consumed: false, composing: false });
  assert.equal(arrow({}), true);
  assert.equal(photo(), "/c");
  start(dialog(), finger(200));
  zoomed = true;
  assert.equal(drag(dialog(), finger(100)), false);
  zoomed = false;
  end(dialog(), finger(100));
  assert.equal(photo(), "/c");
  start(dialog(), finger(200));
  end(dialog(), finger(150));
  assert.equal(photo(), "/c");
  start(dialog(), finger(200));
  assert.equal(drag(dialog(), finger(149)), true);
  end(dialog(), finger(149));
  assert.equal(photo(), "/a");
  get("Close").onClick();
  assert.equal(dialog(), undefined);
  assert.deepEqual([...moves.keys()], ["button"]);
  assert.equal(arrow({ shiftKey: true }), false);
  assert.equal(arrow({ isComposing: true }), false);
  get("View photo 1").onKeyDown({ key: "ArrowRight", shiftKey: true, preventDefault: assert.fail });
  assert.equal(photo(), "/a");
});

function editGridFixture(t) {
  const grid = runtime(), crop = runtime();
  t.after(grid.cleanup);
  t.after(crop.cleanup);
  let release, changes = 0;
  const upload = new Promise(resolve => { release = resolve; });
  const Grid = loadWithStubs(source("src/components/EditPhotoGrid.tsx"), {
    react: grid.react, "react/jsx-runtime": jsx,
    "@/components/ImageRecropButton": { default: "crop-control" },
    "@/hooks/useSortableGrid": { useSortableGrid: move => ({ move }) },
    "@/lib/sortableGrid": loadWithStubs(source("src/lib/sortableGrid.ts")),
    "@/lib/formDraftChange": { notifyFormDraftChange: () => { changes++; } },
  }).default;
  const Crop = loadWithStubs(source("src/components/ImageRecropButton.tsx"), {
    react: crop.react, "react/jsx-runtime": jsx,
    "@/components/ImageCropModal": { default: "crop-modal" },
    "@/hooks/useR2Upload": { useR2Upload: () => ({ startUpload: () => upload, isUploading: false }) },
    "@/lib/imageFileFromUrl": { fileFromUrl: async url => ({ url }) },
    "@/lib/uploadedFileUrl": loadWithStubs(source("src/lib/uploadedFileUrl.ts")),
  }).default;
  const photo = id => ({ id, url: "/" + id, originalUrl: "/" + id + "-original", altText: id });
  const cover = photo("cover"), oak = photo("oak"), pine = photo("pine");
  function render(photos) {
    const tree = nodes(grid.render(Grid, { photos }));
    // Follow the crop control in the same keyed tile even when its position changes.
    const tile = nodes(tree.find(n => n.type === "li" && n.key === oak.id));
    const control = tile.find(n => n.type === "crop-control");
    if (!control) crop.cleanup();
    const cropTree = control ? nodes(crop.render(Crop, control.props)) : [];
    return {
      changes,
      manifest: JSON.parse(tree.find(n => n.props?.name === "photoManifestJson").props.value),
      openCrop: cropTree.find(n => n.type === "button")?.props.onClick,
      modal: cropTree.find(n => n.type === "crop-modal")?.props,
      openAlt: tile.find(n => n.props?.title === "Edit alt text")?.props.onClick,
      caption: tree.find(n => n.type === "textarea")?.props,
    };
  }
  return { render, cover, oak, pine, finish: () => release([{ url: "/cropped-oak" }]) };
}

for (const scenario of ["normal", "legacy original", "reorder before confirmation", "reorder during upload", "removed", "replaced"]) {
  test(`a pending crop belongs only to its original photo: ${scenario}`, async t => {
    const { render, cover, oak, pine, finish } = editGridFixture(t);
    if (scenario === "legacy original") oak.originalUrl = null;
    const initial = [cover, oak, pine];
    const refreshed = scenario === "normal" || scenario === "legacy original" ? initial
      : scenario === "removed" ? [cover, pine]
      : scenario === "replaced" ? [cover, { ...oak, url: "/new-oak" }, pine]
      : [cover, pine, oak];
    await render(initial).openCrop();
    const { modal } = render(scenario === "reorder before confirmation" ? refreshed : initial);
    assert.equal(modal.file.url, oak.originalUrl ?? oak.url);
    const pending = modal.onConfirm(new Blob(["crop"], { type: "image/jpeg" }));
    render(refreshed);
    finish();
    await pending;
    const { manifest, changes } = render(refreshed);
    assert.deepEqual(manifest, refreshed.map((photo, sortOrder) => ({
      ...photo, sortOrder, originalUrl: photo.originalUrl ?? photo.url,
      url: photo === oak ? "/cropped-oak" : photo.url,
    })));
    assert.equal(changes, refreshed.includes(oak) ? 1 : 0);
  });
}

test("an alt-only refresh updates untouched captions without resetting a crop or an intentional blank", async t => {
  const { render, cover, oak, pine, finish } = editGridFixture(t);
  const initial = [{ ...cover, altText: null }, oak, pine];
  await render(initial).openCrop();
  const pending = render(initial).modal.onConfirm(new Blob(["crop"], { type: "image/jpeg" }));
  finish();
  await pending;
  render(initial).openAlt();

  const refreshed = initial.map(p => ({ ...p, altText: "Fresh " + p.id }));
  const first = render(refreshed);
  assert.deepEqual([first.caption.value, first.manifest.map(p => p.altText)],
    ["Fresh oak", ["Fresh cover", "Fresh oak", "Fresh pine"]]);
  assert.equal(first.changes, 1);

  first.caption.onChange({ target: { value: "" } });
  const second = render([{ ...cover, altText: "Grain" }, oak, { ...pine, altText: null }]);
  assert.equal(second.caption.value, "");
  assert.deepEqual(second.manifest.map(p => [p.url, p.altText]),
    [["/cover", "Grain"], ["/cropped-oak", ""], ["/pine", ""]]);
  assert.equal(second.changes, 2);

  render([cover, pine]);
  assert.equal(render(refreshed).manifest[1].altText, "Fresh oak");
});

test("the open Alt editor follows its photo through reordering and closes on removal", t => {
  const { render, cover, oak, pine } = editGridFixture(t);
  const initial = [cover, oak, pine], reordered = [cover, pine, oak];
  render(initial).openAlt();
  render(initial).caption.onChange({ target: { value: "Oak draft" } });
  const { caption } = render(reordered);
  assert.equal(caption["aria-label"], "Alt text for photo 3");
  assert.equal(caption.value, "Oak draft");
  caption.onChange({ target: { value: "Oak grain" } });
  assert.deepEqual(render(reordered).manifest.map(p => [p.id, p.altText]), [
    ["cover", "cover"], ["pine", "pine"], ["oak", "Oak grain"],
  ]);
  render(initial);
  assert.equal(render([cover, pine]).caption, undefined);
  assert.equal(render(initial).caption, undefined);
});

for (const component of ["PhotoManager", "EditPhotoGrid"]) {
  function editor(t) {
    const grid = runtime();
    t.after(grid.cleanup);
    let saving = false, changes = 0;
    const Grid = loadWithStubs(source(`src/components/${component}.tsx`), {
      react: grid.react, "react/jsx-runtime": jsx,
      "@/components/ActionForm": { useActionFormPending: () => saving },
      "@/components/R2UploadButton": { default: "file-picker" },
      "@/components/ImageRecropButton": { default: "crop-control" },
      "@/lib/uploadedFileUrl": loadWithStubs(source("src/lib/uploadedFileUrl.ts")),
      "@/lib/sortableGrid": loadWithStubs(source("src/lib/sortableGrid.ts")),
      "@/hooks/useSortableGrid": { useSortableGrid: move => ({ move }) },
      "@/lib/formDraftChange": { notifyFormDraftChange: () => { changes++; } },
    }).default;
    const photos = ["oak", "pine"].map(id => ({ id, url: "/" + id, originalUrl: null, altText: "" }));
    function render() {
      const tree = nodes(grid.render(Grid, { photos }));
      const hidden = Object.fromEntries(tree.filter(n => n.props?.type === "hidden").map(n => [n.props.name, JSON.parse(n.props.value)]));
      return {
        changes, hidden,
        urls: hidden.imageUrlsJson ?? hidden.photoManifestJson.map(p => p.url),
        list: tree.find(n => n.type === "ul")?.props,
        picker: tree.find(n => n.type === "file-picker")?.props,
        crop: tree.find(n => n.type === "crop-control")?.props,
        remove: tree.find(n => n.props?.onRemove)?.props,
        cover: tree.find(n => n.props?.["aria-label"] === "Make photo 2 the cover photo")?.props,
        alt: tree.find(n => n.props?.["aria-label"] === "Edit alt text for photo 1")?.props,
        caption: tree.find(n => n.type === "textarea")?.props,
        done: tree.find(n => n.type === "button" && text(n) === "Done")?.props,
        status: tree.filter(n => n.props?.role === "status").map(text).join(" "),
      };
    }
    if (component === "PhotoManager") render().picker.onClientUploadComplete(photos);
    return { render, pending(value) { saving = value; return render(); } };
  }

  if (component === "PhotoManager") {
    test("a new listing keeps a delayed crop with its original and caption after a cover change", t => {
      const f = editor(t);
      const crop = f.render().crop;
      f.render().alt.onClick();
      f.render().caption.onChange({ target: { value: "Oak grain" } });
      f.render().done.onClick();
      f.render().cover.onClick();
      crop.onCropped("/oak-crop");
      const sent = f.render().hidden;
      assert.deepEqual(sent, {
        imageUrlsJson: ["/pine", "/oak-crop"],
        imageOriginalUrlsJson: ["/pine", "/oak"],
        imageAltTextsJson: ["", "Oak grain"],
      });
      assert.deepEqual(f.pending(true).hidden, sent);
      assert.deepEqual(f.pending(false).hidden, sent);
    });

    test("a new listing ignores crops for removed or replaced photos even after another upload of the same URL", t => {
      const f = editor(t);
      const first = f.render();
      first.remove.onRemove(0);
      f.render().picker.onClientUploadComplete([{ url: "/oak" }]);
      f.render().cover.onClick();
      const fresh = f.render();
      first.crop.onCropped("/deleted");
      assert.deepEqual(f.render().hidden, fresh.hidden);
      assert.equal(f.render().changes, fresh.changes);
      fresh.crop.onCropped("/current");
      const current = f.render();
      fresh.crop.onCropped("/outdated");
      assert.deepEqual(f.render().urls, ["/current", "/pine"]);
      assert.equal(f.render().changes, current.changes);
    });

    test("a new listing keeps the caption editor on a moved photo and closes it on removal", t => {
      const f = editor(t);
      const { alt, cover } = f.render();
      alt.onClick();
      const input = f.render().caption;
      input.onChange({ target: { value: "Oak grain" } });
      cover.onClick();
      assert.equal(f.render().caption["aria-label"], "Alt text for photo 2");
      assert.equal(f.render().caption.value, "Oak grain");
      input.onChange({ target: { value: "" } });
      assert.deepEqual(f.render().hidden.imageAltTextsJson, ["", ""]);
      f.render().remove.onRemove(1);
      assert.equal(f.render().caption, undefined);
      f.render().picker.onClientUploadComplete([{ url: "/oak" }]);
      assert.equal(f.render().caption, undefined);
    });
  }

  test(`${component}: redirecting save pauses photo controls and refusal restores the same draft`, t => {
    const f = editor(t);
    f.render().cover.onClick();
    const sent = f.render();
    assert.deepEqual(sent.urls, ["/pine", "/oak"]);
    const saving = f.pending(true);
    assert.equal(saving.list.inert, true, "keep keyboard and pointer off the photo controls");
    assert.match(saving.status, /saving.*photo/i);
    assert.equal(saving.picker, undefined);
    assert.equal(saving.crop, undefined, "a late file read must not open a crop dialog");
    assert.deepEqual(saving.hidden, sent.hidden);
    const retry = f.pending(false);
    assert.deepEqual(retry.hidden, sent.hidden);
    assert.ok(!retry.list.inert && retry.picker && retry.crop);
    retry.cover.onClick();
    assert.deepEqual(f.render().urls, ["/oak", "/pine"]);
  });

  test(`${component}: late photo and drag callbacks cannot revise a submitted manifest`, t => {
    const f = editor(t);
    f.render().alt.onClick();
    const caption = f.render().caption;
    caption.onChange({ target: { value: "Oak grain" } });
    f.render().done.onClick();
    const sent = f.render();
    f.pending(true);
    sent.picker.onClientUploadComplete([{ url: "/late" }]);
    sent.crop.onCropped("/late-crop");
    caption.onChange({ target: { value: "Later caption" } });
    sent.cover.onClick();
    const saving = f.render();
    assert.deepEqual(saving.hidden, sent.hidden);
    assert.equal(saving.changes, sent.changes);
    const retry = f.pending(false);
    retry.alt.onClick();
    assert.equal(f.render().caption.value, "Oak grain");
    f.render().done.onClick();
    retry.picker.onClientUploadComplete([{ url: "/retry" }]);
    assert.deepEqual(f.render().urls, ["/oak", "/pine", "/retry"]);
  });
}
