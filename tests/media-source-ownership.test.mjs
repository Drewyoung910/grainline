import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.MEDIA_SOURCE_OWNERSHIP_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const jsx = {
  jsx: (type, props, key) => ({ type, props: props ?? {}, key }),
  jsxs: (type, props, key) => ({ type, props: props ?? {}, key }),
};

function dependenciesEqual(left, right) {
  return Boolean(left && right && left.length === right.length
    && left.every((value, index) => Object.is(value, right[index])));
}

// This fixture separates render from effects. React commits a render before it
// runs effects, so a prop-owned image source must already be current in the
// render phase instead of depending on a later effect reset.
function sourceFixture(path, initialProps, modules = {}) {
  const slots = [];
  let cursor = 0;
  let dirty = false;
  let props = initialProps;
  let tree;

  const hooks = {
    useState(initialValue) {
      const index = cursor++;
      if (!(index in slots)) {
        slots[index] = typeof initialValue === "function" ? initialValue() : initialValue;
      }
      return [slots[index], nextValue => {
        const next = typeof nextValue === "function" ? nextValue(slots[index]) : nextValue;
        if (!Object.is(next, slots[index])) {
          slots[index] = next;
          dirty = true;
        }
      }];
    },
    useRef(initialValue) {
      const index = cursor++;
      return slots[index] ??= { current: initialValue };
    },
    useMemo(create, dependencies) {
      const index = cursor++;
      if (!dependenciesEqual(slots[index]?.dependencies, dependencies)) {
        slots[index] = { dependencies, value: create() };
      }
      return slots[index].value;
    },
    useEffect(create, dependencies) {
      const index = cursor++;
      if (!dependenciesEqual(slots[index]?.dependencies, dependencies)) {
        pendingEffects.push({ index, create, previousCleanup: slots[index]?.cleanup, dependencies });
      }
    },
    useImperativeHandle() {},
  };
  hooks.useCallback = (callback, dependencies) => hooks.useMemo(() => callback, dependencies);

  let pendingEffects = [];
  const Component = loadWithStubs(source(path), {
    react: hooks,
    "react/jsx-runtime": jsx,
    ...modules,
  }).default;

  function renderBeforeEffects() {
    for (let turn = 0; turn < 12; turn += 1) {
      cursor = 0;
      dirty = false;
      pendingEffects = [];
      tree = Component(props);
      if (!dirty) return tree;
    }
    assert.fail(`${path} did not settle during render`);
  }

  function settle() {
    for (let turn = 0; turn < 12; turn += 1) {
      renderBeforeEffects();
      const effects = pendingEffects;
      pendingEffects = [];
      for (const effect of effects) {
        effect.previousCleanup?.();
        slots[effect.index] = {
          dependencies: effect.dependencies,
          cleanup: effect.create(),
        };
      }
      if (!dirty) return tree;
    }
    assert.fail(`${path} effects did not settle`);
  }

  settle();
  return {
    tree: () => tree,
    settle,
    replace(nextProps) {
      props = nextProps;
      return renderBeforeEffects();
    },
    close() {
      for (const slot of [...slots].reverse()) slot?.cleanup?.();
    },
  };
}

test("MediaImage never commits a retired or failed source after its source props change", () => {
  const first = "https://images.example/first.jpg";
  const second = "https://images.example/second.jpg";
  const props = {
    src: first,
    fallbackContent: "O",
    fallbackClassName: "avatar-fallback",
    alt: "",
  };
  const fixture = sourceFixture("src/components/MediaImage.tsx", props);

  assert.equal(fixture.tree().props.src, first);
  const retiredError = fixture.tree().props.onError;
  retiredError({});
  fixture.settle();
  assert.equal(fixture.tree().type, "div");

  const replacement = fixture.replace({ ...props, src: second });
  assert.equal(replacement.type, "img");
  assert.equal(replacement.props.src, second);
  retiredError({});
  fixture.settle();
  assert.equal(fixture.tree().type, "img");
  assert.equal(fixture.tree().props.src, second);
  fixture.close();
});

test("CardMediaImage resets optimizer and fallback state before a replacement source can commit", () => {
  const primary = "https://cdn.thegrainline.com/first.jpg";
  const fallback = "https://legacy.example/fallback.jpg";
  const replacement = "https://cdn.thegrainline.com/replacement.jpg";
  const props = {
    src: primary,
    fallbackSrc: fallback,
    alt: "Oak table",
    sizes: "50vw",
    className: "photo",
    fallbackClassName: "photo-fallback",
  };
  const fixture = sourceFixture("src/components/CardMediaImage.tsx", props, {
    "next/image": { default: "next-image" },
  });

  assert.equal(fixture.tree().type, "next-image");
  const retiredOptimizerError = fixture.tree().props.onError;
  retiredOptimizerError();
  fixture.settle();
  assert.equal(fixture.tree().type, "img");
  assert.equal(fixture.tree().props.src, primary);
  fixture.tree().props.onError();
  fixture.settle();
  assert.equal(fixture.tree().props.src, fallback);

  const nextTree = fixture.replace({ ...props, src: replacement, fallbackSrc: null });
  assert.equal(nextTree.type, "next-image");
  assert.equal(nextTree.props.src, replacement);
  retiredOptimizerError();
  fixture.settle();
  assert.equal(fixture.tree().type, "next-image");
  assert.equal(fixture.tree().props.src, replacement);
  fixture.close();
});
