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
    render(Component, props) {
      for (let turn = 0; turn < 30; turn += 1) {
        cursor = 0; changed = false; effects = []; tree = Component(props);
        if (changed) continue;
        for (const effect of effects) effect();
        if (!changed) return tree;
      }
      assert.fail("component did not settle");
    },
    cleanup() { for (const slot of slots) slot?.cleanup?.(); },
  };
}
function galleryFixture(photos = [], saveControl = { type: "save-button", props: {} }) {
  const r = runtime(), locks = []; let currentPhotos = photos;
  const Component = loadWithStubs(source("src/components/ListingGallery.tsx"), {
    react: r.react, "react/jsx-runtime": jsx, "react-dom": { createPortal: tree => tree }, "next/image": { default: "next-image" },
    "@/components/ListingPhotoPlaceholder": { default: "photo-placeholder" }, "@/lib/photoMotion": motion,
    "@/lib/dialogFocus": { useBodyScrollLock: active => locks.push(active), useDialogFocus: () => {}, isPageZoomed: () => false },
    "@/lib/urlValidation": { isFirstPartyMediaUrl: () => false },
    "@/lib/usePhotoViewerMotion": { usePhotoViewerMotion: options => ({ closeViewer: options.onClosed }) },
  }).default;
  return { locks, cleanup: r.cleanup, render: () => r.render(Component, { photos: currentPhotos, title: "Custom oak piece", saveControl }), replace: photos => { currentPhotos = photos; } };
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

for (const action of ["move", "remove"]) {
  test(`a crop finishing after a photo ${action} never replaces the next photo`, () => {
    const r = runtime();
    let move;
    const props = { photos: ["oak", "ash"].map(id => ({ id, url: id, altText: id })) };
    const Grid = loadWithStubs(source("src/components/EditPhotoGrid.tsx"), {
      react: r.react, "react/jsx-runtime": jsx,
      "@/components/ImageRecropButton": { default: "crop" },
      "@/components/PhotoOrderControls": { PhotoRemoveButton: "remove" },
      "@/lib/sortableGrid": loadWithStubs(source("src/lib/sortableGrid.ts")),
      "@/hooks/useSortableGrid": { useSortableGrid: fn => { move = fn; return { move: fn }; } },
    }).default;
    const render = () => nodes(r.render(Grid, props));
    const initial = render();
    const finishCrop = initial.find(node => node.type === "crop").props.onCropped;
    if (action === "move") move(0, 1);
    else initial.find(node => node.type === "remove").props.onRemove(0);
    render();
    // A server refresh can arrive while an upload is in flight.
    props.photos = [{ id: "newer", url: "fresh", altText: "other tab" }];
    render();
    finishCrop("oak-crop");
    const manifest = JSON.parse(render().find(node => node.props.name === "photoManifestJson").props.value);
    assert.deepEqual(manifest.map(p => [p.id, p.url, p.altText]), action === "move"
      ? [["ash", "ash", "ash"], ["oak", "oak-crop", "oak"]]
      : [["ash", "ash", "ash"]]);
    r.cleanup();
  });
}

test("workshop gallery reorders the submitted alt text with the image through a delayed crop", () => {
  const r = runtime();
  const props = { initialUrls: ["oak", "ash"], initialAltTexts: ["Oak cabinet", "Ash bowl"] };
  const Gallery = loadWithStubs(source("src/components/GalleryUploader.tsx"), {
    react: { ...r.react, useId: () => "id" }, "react/jsx-runtime": jsx,
    "@/components/ImageRecropButton": { default: "crop" },
    "@/lib/sortableGrid": loadWithStubs(source("src/lib/sortableGrid.ts")),
    "@/hooks/useSortableGrid": { useSortableGrid: move => ({ move }) },
  }).default;
  const render = () => nodes(r.render(Gallery, props));
  const initial = render();
  const finishCrop = initial.find(node => node.type === "crop").props.onCropped;
  initial.find(node => node.props["aria-label"] === "Move gallery image 1 later").props.onClick();
  render();
  finishCrop("oak-crop");
  const values = name => render().filter(node => node.props.name === name).map(node => node.props.value);
  assert.deepEqual(values("galleryImageUrls"), ["ash", "oak-crop"]);
  assert.deepEqual(values("galleryAltTexts"), ["Ash bowl", "Oak cabinet"]);
  r.cleanup();
});
