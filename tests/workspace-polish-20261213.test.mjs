import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const source = (path) => resolve(process.cwd(), path);
const limits = loadWithStubs(source("src/lib/sellerProfileLimits.ts"));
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

// The real draft reader and saver, with the database operations as ports.
function drafts({ stored = [], hidden = [], limitReached = false, refuse = () => false } = {}) {
  const calls = [];
  const featured = new Set(stored);
  const loaded = loadWithStubs(source("src/lib/sellerProfileDrafts.ts"), {
    "@/lib/sellerProfileLimits": limits,
    "@/lib/sanitize": { sanitizeText: (value) => value.trim(), sanitizeRichText: (value) => value.trim() },
    "@/lib/sellerFaqAccess": {
      createOwnerSellerFaq: async (tx, question, answer) => { calls.push(["add", question, answer]); return { resultStatus: limitReached ? "LIMIT_REACHED" : "OK" }; },
      removeOwnerSellerFaq: async (tx, id) => { calls.push(["remove", id]); return 1; },
    },
    "@/lib/sellerOwnerPrivateAccess": {
      toggleSellerOwnerFeaturedListing: async (tx, { listingId }) => {
        calls.push(["toggle", listingId]);
        // The owner function removes ineligible pieces before counting slots.
        const removing = featured.has(listingId);
        if (refuse(listingId) || (!removing && [...featured].filter((id) => !hidden.includes(id)).length >= 6)) {
          return { applied: false, featured: false };
        }
        for (const id of hidden) featured.delete(id);
        if (removing) featured.delete(listingId);
        else featured.add(listingId);
        return { applied: true, featured: featured.has(listingId) };
      },
    },
  });
  const form = ({ faq, before, chosen = [] }) => {
    const data = new FormData();
    if (faq) data.set("faqChangesJson", JSON.stringify(faq));
    if (before) data.set("featuredListingIdsBefore", JSON.stringify(before));
    for (const id of chosen) data.append("featuredListingIds", id);
    return data;
  };
  return {
    ...loaded, calls, featured, form,
    save: (read, savedFaqs = []) => loaded.saveSellerProfileDrafts({}, {
      sellerProfileId: "seller", drafts: read.drafts, saved: { faqs: savedFaqs, featuredListingIds: stored },
    }),
  };
}

test("shop profile: a form without draft fields (an older tab) changes no FAQ or featured listing", () => {
  const f = drafts();
  const read = f.readSellerProfileDrafts(f.form({}));
  assert.equal(read.ok, true);
  assert.equal(f.hasSellerProfileDrafts(read.drafts), false);
});

test("shop profile: saving sends only what changed, so another window's picks survive", async () => {
  const f = drafts({ stored: ["kept", "dropped", "from-another-window"] });
  const read = f.readSellerProfileDrafts(f.form({ before: ["kept", "dropped"], chosen: ["kept", "new"] }));
  await f.save(read);
  assert.deepEqual(f.calls, [["toggle", "dropped"], ["toggle", "new"]]);
  assert.deepEqual([...f.featured], ["kept", "from-another-window", "new"]);
});

test("shop profile: a listing already in the wanted state is never toggled back", async () => {
  const f = drafts({ stored: ["already"] });
  await f.save(f.readSellerProfileDrafts(f.form({ before: ["gone"], chosen: ["already"] })));
  assert.deepEqual(f.calls, []);
  assert.deepEqual([...f.featured], ["already"]);
});

test("shop profile: a featured piece the maker can't see makes room, never one they chose", async () => {
  const f = drafts({ stored: ["a", "b", "c", "d", "hidden-1", "hidden-2"], hidden: ["hidden-1", "hidden-2"] });
  await f.save(f.readSellerProfileDrafts(f.form({ before: ["a", "b", "c", "d"], chosen: ["a", "b", "c", "d", "e"] })));
  assert.deepEqual([...f.featured], ["a", "b", "c", "d", "e"]);
  assert.deepEqual(f.calls, [["toggle", "e"]]);
});

test("refreshing profile frees unavailable draft slots and keeps the other featured choices", () => {
  const Picker = loadWithStubs(source("src/components/ListingPicker.tsx")).default;
  let chosen, changed, pending = false;
  const Editor = loadWithStubs(source("src/components/FeaturedListingEditor.tsx"), {
    react: {
      useRef: (current) => ({ current }),
      useState: (initial) => [chosen ??= initial, (update) => {
        chosen = typeof update === "function" ? update(chosen) : update;
        changed = true;
      }],
    },
    "react-dom": { useFormStatus: () => ({ pending }) },
    "@/components/ListingPicker": { default: Picker }, "@/lib/sellerProfileLimits": limits,
  }).default;
  const ids = ["a", "b", "c", "d", "e", "f", "g"];
  function view(available = ids) {
    const listings = available.map((id) => ({ id, title: id }));
    let children, passes = 0;
    do {
      assert.ok(++passes < 4, "a refresh settles");
      changed = false;
      children = Editor({ listings, featuredIds: ["a"] }).props.children;
    } while (changed);
    const [before, count, picker] = children;
    assert.equal(before.props.value, '["a"]', "refresh leaves the saved baseline intact");
    const boxes = Picker(picker.props).props.children.map((tile) => tile.props.children.props.children[0].props);
    return { count: count.props.children.join(""), boxes: Object.fromEntries(boxes.map((box) => [box.value, box])) };
  }
  for (const id of ids.slice(1, 6)) view().boxes[id].onChange({ target: { checked: true } });
  assert.equal(view().boxes.g.disabled, true);
  const refreshed = view(ids.filter((id) => id !== "b"));
  assert.equal(refreshed.count, "5 of 6 chosen");
  assert.equal(refreshed.boxes.g.disabled, false);
  refreshed.boxes.g.onChange({ target: { checked: true } });
  const back = view();
  assert.deepEqual(Object.values(back.boxes).filter((box) => box.checked).map((box) => box.value), ["a", "c", "d", "e", "f", "g"]);
  assert.equal(back.boxes.b.disabled, true, "a relisted piece stays unselected");
  pending = true;
  assert.ok(Object.values(view().boxes).every((box) => box.disabled));
});

test("shop profile: editing another field during a save preserves the featured draft", () => {
  const Picker = loadWithStubs(source("src/components/ListingPicker.tsx")).default;
  const listings = ["a", "b", "c", "d"].map((id) => ({ id, title: id }));
  const featuredIds = ["c", "a"];
  let pending = false;
  let chosen = featuredIds;
  const Editor = loadWithStubs(source("src/components/FeaturedListingEditor.tsx"), {
    react: { useRef: (current) => ({ current }), useState: () => [chosen, (update) => { chosen = update(chosen); }] },
    "react-dom": { useFormStatus: () => ({ pending }) },
    "@/components/ListingPicker": { default: Picker }, "@/lib/sellerProfileLimits": limits,
  }).default;

  function snapshot() {
    const fields = Editor({ listings, featuredIds }).props.children.flat();
    const picker = fields.find((node) => node?.type === Picker);
    const boxes = Picker(picker.props).props.children.map((tile) => tile.props.children.props.children[0]);
    const form = new FormData();
    for (const node of [...fields, ...boxes]) {
      if (node?.type !== "input") continue;
      const { name, value, type, disabled, checked } = node.props;
      if (name && !disabled && (type !== "checkbox" || checked)) form.append(name, value);
    }
    return { form, onToggle: picker.props.onToggle };
  }

  const { onToggle } = snapshot();
  onToggle("c", false);
  onToggle("b", true);
  const submitted = snapshot().form;
  assert.deepEqual(submitted.getAll("featuredListingIds"), ["a", "b"]);
  pending = true;
  const draft = snapshot().form;
  assert.deepEqual([...draft], [...submitted], "the pending draft keeps the same selection in picker order");
  const parsed = drafts().readSellerProfileDrafts(draft);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.drafts.listingsToUnfeature, ["c"]);
  assert.deepEqual(parsed.drafts.listingsToFeature, ["b"]);
});

test("shop profile: another tab taking the last slot cannot silently lose its pick", async () => {
  const before = ["a", "b", "c", "d", "e"];
  const stored = [...before, "other-tab"];
  const f = drafts({ stored });
  await assert.rejects(f.save(f.readSellerProfileDrafts(f.form({ before, chosen: [...before, "mine"] }))),
    (error) => error instanceof f.SellerProfileDraftRefusal);
  assert.deepEqual([...f.featured], stored);
  assert.deepEqual(f.calls, [["toggle", "mine"]]);
});

test("shop profile: reject non-text content and collapse identical FAQ drafts after cleaning", async () => {
  const f = drafts();
  const read = (add) => f.readSellerProfileDrafts(f.form({ faq: { add, remove: [] } }));
  assert.equal(read([{ question: {}, answer: "A" }]).ok, false);
  assert.equal(read([{ question: "Q", answer: ["A"] }]).ok, false);
  await f.save(read([{ question: "Q", answer: "A" }, { question: " Q ", answer: "A" }]));
  assert.deepEqual(f.calls, [["add", "Q", "A"]]);
});

test("shop profile: a refused draft throws, so the whole save rolls back", async () => {
  const full = drafts({ limitReached: true });
  const faq = full.readSellerProfileDrafts(full.form({ faq: { add: [{ question: "Q", answer: "A" }], remove: [] } }));
  await assert.rejects(full.save(faq), (error) => error instanceof full.SellerProfileDraftRefusal && /up to 20 FAQs/.test(error.message));
  const f = drafts({ refuse: () => true });
  await assert.rejects(
    f.save(f.readSellerProfileDrafts(f.form({ before: [], chosen: ["sold"] }))),
    (error) => error instanceof f.SellerProfileDraftRefusal,
  );
});

test("shop profile: repeating a save whose answer was lost doesn't add the FAQ twice", async () => {
  const f = drafts();
  const read = f.readSellerProfileDrafts(f.form({ faq: { add: [{ question: "Q", answer: "A" }], remove: ["old"] } }));
  await f.save(read, [{ id: "saved", question: "Q", answer: "A" }]);
  assert.deepEqual(f.calls, [["remove", "old"]]);
});

test("shop profile: too many picks and altered fields are refused before any write", () => {
  const f = drafts();
  const seven = Array.from({ length: 7 }, (_, index) => `listing-${index}`);
  assert.match(f.readSellerProfileDrafts(f.form({ before: [], chosen: seven })).error, /up to 6 listings/);
  assert.equal(f.readSellerProfileDrafts(f.form({ before: [], chosen: ["not an id"] })).ok, false);
  assert.equal(f.readSellerProfileDrafts(f.form({ faq: { add: "x", remove: [] } })).ok, false);
  assert.equal(f.readSellerProfileDrafts(f.form({ faq: { add: [], remove: Array(21).fill("a") } })).ok, false);
  const broken = new FormData();
  broken.set("faqChangesJson", "{");
  assert.equal(f.readSellerProfileDrafts(broken).ok, false);
  assert.deepEqual(f.calls, []);
});

test("sliders: a link option can't start the browser's own drag, which cancelled the slide", () => {
  const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
  const react = {
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useRef: (initial) => ({ current: initial }), useEffect() {}, useLayoutEffect() {},
  };
  const SegmentedControl = loadWithStubs(source("src/components/SegmentedControl.tsx"), {
    react, "react/jsx-runtime": jsx, "next/link": { default: "a" }, "next/navigation": { useRouter: () => ({}) },
  }).default;
  const tree = SegmentedControl({ label: "Filter", value: "all", options: [{ value: "all", label: "All", href: "/a" }, { value: "sold", label: "Sold", href: "/b" }] });
  const links = [tree.props.children].flat(2).filter((node) => node?.type === "a");
  assert.equal(links.length, 2);
  assert.ok(links.every((link) => link.props.draggable === false));
  let prevented = false;
  tree.props.onDragStart({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
});

test("Workshop: orders to fulfill show the first piece, and keep the icon when it has no photo", () => {
  const { workshopAttentionRows } = loadWithStubs(source("src/lib/workshopQueue.ts"));
  const base = { ordersToShip: 1, orderNames: ["Keepsake box"], unreadMessages: 0, underReview: 0, rejected: 0, lowStock: [] };
  const photo = workshopAttentionRows({ ...base, orderImageUrl: "https://cdn.example/box.jpg" }).find((row) => row.key === "orders");
  assert.equal(photo.imageUrl, "https://cdn.example/box.jpg");
  const none = workshopAttentionRows(base).find((row) => row.key === "orders");
  assert.equal(none.imageUrl, null);
  assert.equal(none.icon, "truck");
});

test("drag commits before an immediate Save, and a changed list cannot move a different photo", (t) => {
  const listeners = new Map();
  const events = {
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
  };
  const page = { dataset: {} };
  globalThis.document = { documentElement: page, createElement: () => ({ style: {}, setAttribute() {}, remove() {} }) };
  globalThis.window = {
    ...events, innerHeight: 800, setTimeout: () => 1, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    getSelection: () => null, matchMedia: () => ({ matches: false }),
  };
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  const list = { ...events, clientWidth: 200, clientHeight: 100, dataset: {}, append() {},
    getBoundingClientRect: () => ({ left: 0, top: 200 }), querySelectorAll: () => [...photos] };
  const photo = (id) => ({
    id, parentElement: list, style: {}, dataset: {}, offsetWidth: 100, offsetHeight: 100,
    get offsetLeft() { return 100 * photos.indexOf(this); }, offsetTop: 0,
    closest(selector) { return selector === "[data-sortable-item]" ? this : null; },
    getBoundingClientRect() { return { left: this.offsetLeft, top: 200 }; },
  });
  let photos = [photo("a"), photo("b")];
  const { useSortableGrid } = loadWithStubs(source("src/hooks/useSortableGrid.ts"), {
    react: { useState: (v) => [v === null ? list : v, () => {}], useCallback: (fn) => fn,
      useEffect: (fn) => { const clean = fn(); if (clean) t.after(clean); }, useRef: (current) => ({ current }) },
    "react-dom": { flushSync: (fn) => fn() },
    "@/lib/sortableGrid": { nearestSlot, shiftedIndex },
  });
  useSortableGrid((from, to) => { photos = movedItem(photos, from, to); });
  function drag() {
    listeners.get("pointerdown")({ button: 0, isPrimary: true, pointerId: 1, target: photos[0], clientX: 50, clientY: 250 });
    listeners.get("pointermove")({ pointerId: 1, clientX: 150, clientY: 250 });
  }
  drag();
  listeners.get("pointerup")({ pointerId: 1 });
  assert.deepEqual(photos.map((p) => p.id), ["b", "a"]);
  assert.equal(page.dataset.sorting, undefined);
  drag();
  photos[0] = photo("c");
  listeners.get("pointerup")({ pointerId: 1 });
  assert.deepEqual(photos.map((p) => p.id), ["c", "a"]);
});

test("stock controls respect bounds and retry the original attempt even after journal clearance", async (t) => {
  const stock = await import("../src/lib/inventoryStockAttempt.ts");
  const values = new Map();
  const attempts = [];
  const savedFetch = globalThis.fetch;
  globalThis.sessionStorage = { getItem: (k) => values.get(k) ?? null, setItem: (k,v) => values.set(k,v), removeItem: (k) => values.delete(k) };
  globalThis.fetch = async (_, { body }) => { attempts.push(JSON.parse(body)); throw new Error("lost response"); };
  t.after(() => { delete globalThis.sessionStorage; globalThis.fetch = savedFetch; });
  let cursor = 0;
  const hooks = [];
  function useState(initial) {
    const i = cursor++;
    if (!(i in hooks)) hooks[i] = initial;
    return [hooks[i], (v) => { hooks[i] = v; }];
  }
  const Control = loadWithStubs(source("src/components/InventoryQuantityControl.tsx"), {
    react: { useState, useRef: (current) => useState({ current })[0], useEffect: (fn) => { if (!hooks[cursor++]) { hooks[cursor - 1] = true; fn(); } } },
    "react-dom": { useFormStatus: () => ({ pending: false }) }, "next/navigation": { useRouter: () => ({}) },
    "@/lib/inventoryStockAttempt": stock, "@/lib/stockMutationState": await import("../src/lib/stockMutationState.ts"),
  }).default;
  function render() {
    cursor = 0;
    const children = Control({ actorScope: "shop", listing: { id: "item", stockQuantity: 10 } }).props.children;
    const [minus, input, plus] = children.find((node) => node?.props?.role === "group").props.children;
    const error = children.find((node) => node?.props?.role === "alert")?.props.children;
    return { minus: minus.props, input: input.props, plus: plus.props, error, save: children.at(-1).props.onClick };
  }
  render();
  const stepped = [];
  for (const value of ["", "1.5", "1000000"]) {
    render().input.onChange({ target: { value } });
    render().plus.onClick();
    stepped.push(render().input.value);
  }
  render().input.onChange({ target: { value: "11" } });
  await render().save();
  assert.equal(render().input.disabled, true);
  values.clear();
  await render().save();
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.deepEqual(stepped, ["", "1.5", "1000000"]);

  // A second view acknowledged 10 -> 11 and later requested 13 -> 11.
  // The older Retry has the same target, but its original delta was +1, not -2.
  const key = "grainline-stock:shop:item";
  stock.acknowledgeInventoryStockAttempt(sessionStorage, key, attempts[0].mutationId, {
    mutationId: attempts[0].mutationId, currentStockState: { kind: "IN_STOCK", quantity: 13 },
  });
  const newer = stock.prepareInventoryStockAttempt(sessionStorage, key, 11, 13);
  for (const other of [
    newer,
    { ...attempts[0], mutationId: newer.mutationId },
    { ...attempts[0], expectedQuantity: 13 },
    { ...attempts[0], issuedAt: attempts[0].issuedAt + 1 },
    { ...attempts[0], quantity: 12 },
  ]) {
    values.set(key, JSON.stringify(other));
    await render().save();
    assert.equal(attempts.length, 2);
    assert.deepEqual(stock.readInventoryStockAttempt(sessionStorage, key), other);
    assert.match(render().error, /Reload/);
    assert.equal(render().input.disabled, true);
  }
  values.clear();
  await render().save();
  assert.equal(attempts.length, 3);
  assert.deepEqual(attempts[2], attempts[0]);
});
