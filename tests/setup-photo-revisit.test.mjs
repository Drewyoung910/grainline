import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return tree?.props ? [tree, ...nodes(tree.props.children)] : [];
}
function storage(t) {
  const previous = globalThis.window;
  const values = new Map();
  globalThis.window = { sessionStorage: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  } };
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  return values;
}

// Mount the real uploader once per visit. Preserve only the tab storage.
// Upload completions use synthetic URLs and never contact an image service.
function visit(initialUrl = null, shop = "shop-a") {
  const slots = [];
  let i, effects, dirty, tree;
  const Uploader = loadWithStubs("src/components/ProfileAvatarUploader.tsx", {
    react: {
      useState(initial) {
        const j = i++;
        if (!(j in slots)) slots[j] = initial;
        return [slots[j], value => { if (slots[j] !== value) dirty = true; slots[j] = value; }];
      },
      useRef(initial) { return slots[i++] ??= { current: initial }; },
      useEffect(effect, deps) {
        const j = i++;
        if (!slots[j] || deps.some((value, k) => slots[j][k] !== value)) effects.push(effect);
        slots[j] = deps;
      },
    },
    "@/components/R2UploadButton": { default: "upload" },
    "@/lib/uploadedFileUrl": { uploadedFileUrl: file => file.url },
  }).default;
  function render() {
    for (let n = 0; n < 8; n++) {
      i = 0; dirty = false; effects = [];
      tree = nodes(Uploader({ initialUrl, storageKey: shop ? "grainline:onboarding:avatarImageUrl:" + shop : undefined }));
      for (const effect of effects) effect();
      if (!dirty) return;
    }
    assert.fail("avatar did not settle");
  }
  render();
  return {
    value: () => tree.find(node => node.props.name === "avatarImageUrl").props.value,
    upload(url) { tree.find(node => node.type === "upload").props.onClientUploadComplete([{ url }]); render(); },
    restorePrevious() { tree.find(node => node.type === "button" && node.props.children === "Use earlier upload").props.onClick(); render(); },
    remove() { tree.find(node => node.type === "button" && node.props.children === "Remove").props.onClick(); render(); },
  };
}

const original = "https://images.invalid/original", draft = "https://images.invalid/draft";

test("opening setup and leaving without editing cannot resurrect a photo later removed in Profile", t => {
  storage(t);
  assert.equal(visit(original).value(), original);
  assert.equal(visit(null).value(), "");
});

test("removing a replacement draft never turns the original saved image into a new draft", t => {
  storage(t);
  const photo = visit(original);
  photo.upload(draft);
  photo.remove();
  assert.equal(photo.value(), original);
  assert.equal(visit(null).value(), "");
});

test("interrupted replacement follows the same saved image and never a changed or removed one", t => {
  storage(t);
  visit(original).upload(draft);
  assert.equal(visit(original).value(), draft);
  assert.equal(visit(null).value(), "");
  visit(original).upload(draft);
  assert.equal(visit("https://images.invalid/changed").value(), "https://images.invalid/changed");
});

test("a genuine unsaved first upload is scoped to this shop, survives a revisit and can be removed", t => {
  storage(t);
  visit().upload(draft);
  assert.equal(visit(null, "shop-b").value(), "");
  const resumed = visit();
  assert.equal(resumed.value(), draft);
  resumed.remove();
  assert.equal(visit().value(), "");
});

test("the ordinary Profile control never persists drafts", t => {
  const values = storage(t);
  visit(original, null).upload(draft);
  assert.equal(values.size, 0);
});

test("an older untyped URL needs an explicit choice before it can be submitted", t => {
  const values = storage(t);
  values.set("grainline:onboarding:avatarImageUrl:shop-a", original);
  const resumed = visit();
  assert.equal(resumed.value(), "");
  resumed.restorePrevious();
  assert.equal(resumed.value(), original);
  resumed.remove();
  assert.equal(visit().value(), "");
});

test("storage failure never prevents editing or submitting the current photo", t => {
  storage(t);
  Object.defineProperty(globalThis.window, "sessionStorage", { get() { throw new Error("unavailable"); } });
  const photo = visit(original);
  photo.upload(draft);
  assert.equal(photo.value(), draft);
  photo.remove();
  assert.equal(photo.value(), original);
});

test("an empty saved draft cannot erase the shop's current photo on revisit", t => {
  const values = storage(t);
  values.set("grainline:onboarding:avatarImageUrl:shop-a", JSON.stringify({ base: original, url: "" }));
  assert.equal(visit(original).value(), original);
});
