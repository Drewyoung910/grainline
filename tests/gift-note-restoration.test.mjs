import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import {
  CART_GIFTS_KEY,
  restoreCartGifts,
  saveCartGifts,
} from "../src/lib/cartSessionStorage.ts";

const jsx = {
  jsx: (type, props) => ({ type, props }),
  jsxs: (type, props) => ({ type, props }),
};

function findFirst(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const match = findFirst(child, predicate);
    if (match) return match;
  }
  return null;
}

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

test("gift drafts stay bound to the current account", () => {
  const storage = memoryStorage();
  const drafts = { seller: { giftNote: "Keep this private", giftWrapping: true } };
  saveCartGifts("buyer-a", drafts, storage);
  assert.deepEqual(restoreCartGifts("buyer-a", storage), drafts);
  assert.deepEqual(restoreCartGifts("buyer-b", storage), {});
  assert.equal(storage.getItem(CART_GIFTS_KEY), null);
});

test("an anonymous draft follows the guest cart once and malformed drafts are removed", () => {
  const storage = memoryStorage();
  saveCartGifts(null, {
    seller: { giftNote: "Guest note", giftWrapping: false },
  }, storage);
  assert.deepEqual(restoreCartGifts("buyer-a", storage), {
    seller: { giftNote: "Guest note", giftWrapping: false },
  });
  const claimed = JSON.parse(storage.getItem(CART_GIFTS_KEY));
  assert.equal(claimed.owner, "buyer-a");

  storage.setItem(CART_GIFTS_KEY, JSON.stringify({
    owner: "buyer-a",
    drafts: {
      valid: { giftNote: "Fine", giftWrapping: false, ignored: true },
      long: { giftNote: "x".repeat(201), giftWrapping: false },
      wrong: { giftNote: "No", giftWrapping: "yes" },
    },
  }));
  assert.deepEqual(restoreCartGifts("buyer-a", storage), {
    valid: { giftNote: "Fine", giftWrapping: false },
  });
});

test("a gift draft restored after mount is visible before checkout", () => {
  const state = [];
  let cursor = 0;
  let effects = [];
  const react = {
    useId: () => "gift-note",
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => { state[index] = value; }];
    },
    useEffect(effect) {
      effects.push(effect);
    },
  };
  const GiftNoteSection = loadWithStubs("src/components/GiftNoteSection.tsx", {
    react,
    "react/jsx-runtime": jsx,
    "@/lib/money": { DEFAULT_CURRENCY: "USD", formatCurrencyCents: () => "$0.00" },
    "@/lib/sanitize": { truncateText: (value) => value },
  }).default;
  const render = (giftNote) => {
    cursor = 0;
    effects = [];
    const tree = GiftNoteSection({
      offersGiftWrapping: false,
      giftWrappingPriceCents: null,
      giftNote,
      giftWrapping: false,
      onChange() {},
    });
    const pendingEffects = effects;
    effects = [];
    for (const effect of pendingEffects) effect();
    return tree;
  };
  const giftToggle = (tree) => findFirst(
    tree,
    (node) => node.type === "input" && node.props?.type === "checkbox",
  );

  assert.equal(giftToggle(render(""))?.props.checked, false);
  assert.equal(giftToggle(render("Private restored note"))?.props.checked, false);
  assert.equal(giftToggle(render("Private restored note"))?.props.checked, true);
});

test("opening gift options alone sends no gift request, so label the available choices", () => {
  for (const offersGiftWrapping of [false, true]) {
    let open = false;
    const changes = [];
    const GiftNoteSection = loadWithStubs("src/components/GiftNoteSection.tsx", {
      react: {
        useId: () => "gift",
        useState: () => [open, value => { open = value; }],
        useEffect() {},
      },
      "react/jsx-runtime": jsx,
      "@/lib/money": { DEFAULT_CURRENCY: "USD", formatCurrencyCents: () => "$2.75" },
    }).default;
    const render = () => GiftNoteSection({
      offersGiftWrapping,
      giftWrappingPriceCents: offersGiftWrapping ? 275 : null,
      giftNote: "",
      giftWrapping: false,
      onChange: (...args) => changes.push(args),
    });
    const toggle = findFirst(render(), node => node.type === "label");
    findFirst(toggle, node => node.type === "input").props.onChange({ target: { checked: true } });
    const revealed = render();
    assert.ok(findFirst(revealed, node => node.type === "textarea"));
    assert.deepEqual(changes, []);
    assert.equal(findFirst(toggle, node => node.type === "span").props.children,
      offersGiftWrapping ? "Add a gift note or choose wrapping" : "Add a gift note");
  }
});
