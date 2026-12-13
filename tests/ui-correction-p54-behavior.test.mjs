import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const jsx = {
  Fragment: Symbol("Fragment"),
  jsx: (type, props) => ({ type, props }),
  jsxs: (type, props) => ({ type, props }),
};
function load(path, ports = {}, globals = {}) {
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const compiledModule = { exports: {} };
  new Function("require", "module", "exports", ...Object.keys(globals), code)(
    (name) => {
      if (name === "react/jsx-runtime") return jsx;
      assert.ok(Object.hasOwn(ports, name), `unmapped import: ${name}`);
      return ports[name];
    }, compiledModule, compiledModule.exports, ...Object.values(globals),
  );
  return compiledModule.exports;
}
const concurrency = await import("../src/lib/concurrency.ts");
const checkoutState = load("src/lib/checkoutSuccessState.ts", {
  "./concurrency.ts": concurrency,
});
const draftState = load("src/lib/formDraftChange.ts");
const tagState = await import("../src/lib/tags.ts");
const variantState = await import("../src/lib/variantEditorState.ts");
function nodes(tree) {
  if (tree == null || typeof tree === "boolean") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (typeof tree !== "object") return [tree];
  return [tree, ...nodes(tree.props?.children)];
}
function text(tree) { return nodes(tree).filter((node) => typeof node !== "object").join(" "); }

// Execute the actual page, not a duplicate receipt algorithm. All ports are
// no-network fixtures: receipt authority deliberately knows buyer, not group.
async function receiptFixture(status) {
  const reads = [];
  const retrieves = [];
  let returnUrl;
  const orders = {
    cs_primary: { id: "primary", currency: "usd", itemsSubtotalCents: 10000, items: [] },
    cs_other: { id: "older", currency: "usd", itemsSubtotalCents: 50000, items: [] },
  };
  const Page = load("src/app/checkout/success/page.tsx", {
    "next/link": { __esModule: true, default: "a" },
    "next/navigation": { redirect: (url) => { throw new Error(`redirect:${url}`); } },
    "node:timers/promises": { setTimeout: async () => {} },
    "@/lib/stripe": { stripe: { checkout: { sessions: { retrieve: async (id) => {
      retrieves.push(id);
      if (id !== "cs_primary" && status === "unknown") throw new Error("controlled lookup failure");
      return { payment_status: "paid", metadata: { buyerId: status === "other-buyer" && id !== "cs_primary" ? "another-buyer" : "buyer", checkoutGroupId: id === "cs_primary" || status === "same" ? "current" : "older" } };
    } } } } },
    "@/components/LocalDate": { __esModule: true, default: "date" },
    "./CartCountRefresh": { __esModule: true, default: "cart-refresh" },
    "./ProcessingRefresh": { __esModule: true, default: "processing-refresh" },
    "@/lib/pageAuth": { ensureUserForPage: async (url) => { returnUrl = url; return { id: "buyer" }; } },
    "@/lib/checkoutSuccessState": checkoutState,
    "@/lib/publicPaths": { publicListingPath: () => "/listing/fixture" },
    "@/lib/money": { DEFAULT_CURRENCY: "usd", formatCurrencyCents: (cents) => `CENTS:${cents}` },
    "@/lib/orderTotals": { orderTotalCents: (order) => order.itemsSubtotalCents },
    "@/lib/orderCheckoutReceiptAuthority": { readBuyerCheckoutReceipts: async (buyer, ids) => {
      assert.equal(buyer, "buyer");
      reads.push([...ids]);
      return ids.map((id) => orders[id]).filter(Boolean);
    } },
    "@/lib/ratelimit": {
      checkoutReceiptRatelimit: {},
      safeRateLimitOpen: async () => ({ success: status !== "limited", reset: Date.now() + 60_000 }),
    },
  }).default;
  const tree = await Page({ searchParams: Promise.resolve({ session_id: "cs_primary", session_ids: "cs_other" }) });
  return { reads, retrieves, returnUrl, text: text(tree), tree };
}
test("unknown checkout sessions never count older buyer-owned orders as this purchase", async () => {
  const result = await receiptFixture("unknown");
  assert.deepEqual(result.reads, [["cs_primary"]]);
  assert.match(result.text, /CENTS:10000/);
  assert.doesNotMatch(result.text, /CENTS:60000/);
  assert.match(result.text, /couldn’t confirm\s+another checkout session/);
  assert.ok(nodes(result.tree).some((node) => node.type === "processing-refresh"));
  assert.match(result.returnUrl, /session_ids=cs_other/);
});
test("checkout retains confirmed same-group receipts and rejects other groups or buyers", async () => {
  const same = await receiptFixture("same");
  assert.deepEqual(same.reads, [["cs_primary", "cs_other"]]);
  assert.match(same.text, /CENTS:60000/);
  for (const status of ["foreign", "other-buyer"]) {
    const result = await receiptFixture(status);
    assert.deepEqual(result.reads, [["cs_primary"]]);
    assert.doesNotMatch(result.text, /CENTS:60000|couldn’t confirm/);
  }
});
test("a spent receipt budget never fans URL-controlled ids out to Stripe", async () => {
  const result = await receiptFixture("limited");
  assert.deepEqual(result.retrieves, ["cs_primary"]);
  assert.deepEqual(result.reads, [["cs_primary"]]);
  assert.match(result.text, /couldn’t confirm\s+another checkout session/);
});

// Small explicit hook/DOM ports isolate ActionForm's effects. Actual Next
// form reset / Server Action integration is additionally checked in browser.
function hooks() {
  const slots = [];
  let cursor = 0;
  let effects = [];
  const react = {
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], (value) => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
    },
    useCallback(callback) { cursor++; return callback; },
    useId() { cursor++; return "fixture-id"; },
    useEffect(create, deps) {
      const i = cursor++;
      const old = slots[i];
      if (!old || !deps || deps.some((dep, index) => !Object.is(dep, old.deps?.[index]))) {
        effects.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: create() }; });
      }
    },
  };
  return { react, begin() { cursor = 0; effects = []; }, commit() { effects.forEach((effect) => effect()); } };
}
class Input {
  constructor(name, value, type = "text") { Object.assign(this, { name, value, type, checked: false }); }
}
class Select {}
function actionFixture() {
  const runtime = hooks();
  const form = new EventTarget();
  form.id = "fixture";
  const city = new Input("city", "Submitted");
  const title = new Input("title", "Same");
  const revision = new Input("revision", "r1", "hidden");
  const optedIn = new Input("optedIn", "on", "checkbox");
  optedIn.checked = true;
  const fields = [city, title, revision, optedIn];
  form.querySelectorAll = () => fields;
  class FormDataPort {
    constructor() { this.values = fields.filter((f) => f.type !== "checkbox" || f.checked).map((f) => [f.name, f.value]); }
    entries() { return this.values.values(); }
  }
  let result = { ok: false };
  const events = [], toasts = [];
  let guard;
  let tree;
  const timers = [];
  let pending = false;
  const ActionForm = load("src/components/ActionForm.tsx", {
    "next/navigation": {},
    react: { ...runtime.react, createContext: () => ({ Provider: "provider" }), useActionState: () => [result, () => {}, pending] },
    "react-dom": { useFormStatus: () => ({ pending: false }) },
    "@/components/Toast": { emitToast: message => toasts.push(message) },
    "@/hooks/useUnsavedChangesGuard": { useUnsavedChangesGuard: (options) => { guard = options; return { armHistoryGuard() {} }; } },
    "@/lib/formDraftChange": draftState,
  }, {
    HTMLInputElement: Input, HTMLSelectElement: Select, FormData: FormDataPort,
    window: { setTimeout: (callback) => timers.push(callback) },
    document: { dispatchEvent(event) { events.push(event); }, body: {}, activeElement: {} },
  }).default;
  function render(props = {}, notice) {
    runtime.begin();
    tree = ActionForm({ action: async () => result, preserveOnError: true, warnOnUnsavedChanges: true, ...props });
    nodes(tree).find((node) => node.type === "form").props.ref.current = form;
    const status = nodes(tree).find((node) => node.props?.role === "status");
    if (status?.props.ref) status.props.ref.current = notice;
    runtime.commit();
  }
  render();
  return {
    city, title, revision, optedIn, events, toasts, render,
    get dirty() { return guard.isDirty(); },
    pending(value) { pending = value; render(); },
    busy(busy) { form.dispatchEvent(new CustomEvent("grainline:upload-busy", { detail: { id: "photo", busy } })); },
    trySave() {
      let allowed = true;
      nodes(tree).find(node => node.type === "form").props.onSubmitCapture({
        currentTarget: form, preventDefault() { allowed = false; }, stopPropagation() {},
      });
      return allowed;
    },
    submit() { nodes(tree).find((node) => node.type === "form").props.onSubmitCapture({ currentTarget: form }); },
    edited() { form.dispatchEvent(new Event(draftState.FORM_DRAFT_CHANGE_EVENT)); while (timers.length) timers.shift()(); },
    complete(next) { result = next; render(); },
  };
}
test("an edit during a pending action cannot submit the form again until settlement", () => {
  const f = actionFixture();
  assert.equal(f.trySave(), true);
  f.pending(true);
  f.edited();
  assert.equal(f.trySave(), false);
  f.pending(false);
  assert.equal(f.trySave(), true);
});

test("changing form identity or confirmation text cannot replay a previous success", () => {
  const f = actionFixture();
  f.submit();
  f.complete({ ok: true });
  f.edited();
  f.render({ id: "next-form", successToast: null });
  f.render({ id: "next-form", successToast: "Updated" });
  assert.deepEqual(f.events.map(event => event.type), ["actionform:ok"]);
  assert.deepEqual(f.toasts, ["Saved"]);
  assert.equal(f.dirty, true);
  f.submit();
  f.complete({ ok: true });
  assert.equal(f.events.length, 2);
  assert.equal(f.dirty, false);
});

test("successful saves retain newer plain-field edits, not stale hidden server revisions", () => {
  const f = actionFixture();
  f.submit();
  f.city.value = "Boston newer";
  f.optedIn.checked = false;
  f.edited();
  // Explicitly model React's native reset and the server's fresh defaults.
  f.city.value = "Submitted";
  f.title.value = "Fresh server title";
  f.optedIn.checked = true;
  f.revision.value = "r2";
  f.complete({ ok: true });
  assert.equal(f.city.value, "Boston newer");
  assert.equal(f.optedIn.checked, false);
  assert.equal(f.title.value, "Fresh server title");
  assert.equal(f.revision.value, "r2");
  assert.equal(f.dirty, true);
});
test("refused saves keep the latest signaled draft; a successful unchanged submission clears dirty state", () => {
  const f = actionFixture();
  f.edited();
  f.submit();
  f.city.value = "Newer";
  f.edited();
  f.city.value = "Submitted";
  f.complete({ ok: false, error: "Controlled refusal" });
  assert.equal(f.city.value, "Newer");
  assert.equal(f.dirty, true);
  f.submit();
  f.complete({ ok: true });
  assert.equal(f.dirty, false);
});

test("tag-only removal and variant-only removal signal meaningful draft changes", () => {
  for (const kind of ["tag", "variant"]) {
    const runtime = hooks();
    let signals = 0;
    const component = kind === "tag" ? "TagsInput" : "VariantEditor";
    const Component = load(`src/components/${component}.tsx`, {
      react: runtime.react,
      "@/lib/tags": tagState,
      "@/lib/variantEditorState": variantState,
      "@/lib/formDraftChange": { notifyFormDraftChange: () => { signals++; } },
    }).default;
    const props = kind === "tag" ? { initial: ["walnut", "handmade"] } : { initialGroups: [{ name: "Size", options: [{ label: "Small", priceAdjustCents: 0, inStock: true }] }] };
    runtime.begin();
    let tree = Component(props);
    assert.equal(signals, 0, "mounting is not a user edit");
    const remove = nodes(tree).find((node) => node.type === "button" && (node.props["aria-label"] === "Remove walnut" || node.props.title === "Remove group"));
    assert.ok(remove, `missing ${kind} remove button`);
    remove.props.onClick();
    runtime.begin();
    tree = Component(props);
    assert.equal(signals, 1);
    const hidden = nodes(tree).find((node) => node.type === "input" && node.props.type === "hidden");
    assert.equal(hidden.props.value, kind === "tag" ? '["handmade"]' : "[]");
  }
});

test("a refresh drops unavailable choices from price, cart and checkout together", () => {
  const runtime = hooks();
  const checkout = () => null;
  const cart = () => null;
  const selector = () => null;
  const prices = () => null;
  const money = { DEFAULT_CURRENCY: "usd", formatCurrencyCents: String };
  const panel = load("src/components/ListingPurchasePanel.tsx", {
    react: { ...runtime.react, useMemo: (make) => make() },
    "next/navigation": { useSearchParams: () => new URLSearchParams("variant_options=oak,raw") },
    "./VariantSelector": selector,
    "./BuyNowButton": checkout,
    "./AddToCartButton": cart,
    "./NotifyMeButton": {}, "./RollingAmount": prices, "./icons": {},
    "@/lib/publicPaths": { publicListingPath: () => "/listing/bench" },
    "@/lib/internalReturnUrl": { signUpPathForRedirect: path => path },
    "@/lib/money": money,
    "@/lib/listingVariantSelection": load("src/lib/listingVariantSelection.ts"),
  }).default;
  const option = (id, priceAdjustCents, inStock = true) => ({ id, label: id, priceAdjustCents, inStock });
  const material = { id: "wood", name: "Wood", options: [option("oak", 500), option("pine", 100)] };
  const finish = { id: "finish", name: "Finish", options: [option("raw", 0)] };
  function render(variantGroups) {
    runtime.begin();
    const parts = nodes(panel({
      listingId: "bench", basePriceCents: 20000, canBuy: true, newCheckoutEnabled: true,
      userId: "buyer", sellerAcceptingNewOrders: true, variantGroups,
    }));
    const props = component => parts.find(n => n.type === component)?.props;
    const purchase = props(checkout), add = props(cart);
    assert.deepEqual(purchase.selectedVariantOptionIds, add.selectedVariantOptionIds);
    assert.equal(purchase.priceCents, add.anonymousSnapshot.priceCents);
    assert.equal(props(prices).cents, purchase.priceCents);
    return { purchase, add, choices: props(selector) };
  }
  assert.equal(render([material, finish]).purchase.priceCents, 20500);
  const updated = { ...material, options: [option("oak", 500, false), option("pine", 100)] };
  const stale = render([updated, finish]);
  assert.equal(stale.purchase.priceCents, 20000);
  assert.equal(stale.purchase.variantSelectionComplete, false);
  assert.deepEqual(stale.add.selectedVariantOptionIds, ["raw"]);
  assert.deepEqual(stale.add.anonymousSnapshot.variantLabels, ["Finish: raw"]);
  assert.equal(render([material, finish]).purchase.variantSelectionComplete, false, "no silent reselection on restock");
  stale.choices.onSelectionChange("wood", "pine");
  const ready = render([updated, finish]);
  assert.equal(ready.purchase.variantSelectionComplete, true);
  assert.equal(ready.purchase.priceCents, 20100);
  assert.deepEqual(ready.add.selectedVariantOptionIds, ["pine", "raw"]);
  assert.deepEqual(render([updated]).purchase.selectedVariantOptionIds, ["pine"]);
  assert.deepEqual(render([]).add.selectedVariantOptionIds, []);
  assert.equal(render([updated]).purchase.variantSelectionComplete, false);
});

for (const autoOpen of [false, true]) {
  test(`open checkout keeps the chosen option and price until close (autoOpen ${autoOpen})`, () => {
    const runtime = hooks();
    const Button = load("src/components/BuyNowButton.tsx", {
      react: runtime.react,
      "next/dynamic": () => "dialog",
      "@clerk/nextjs": { useUser: () => ({}) },
      "@/lib/internalReturnUrl": {},
      "@/lib/money": { DEFAULT_CURRENCY: "usd" },
    }).default;
    function render(priceCents, selectedVariantOptionIds) {
      runtime.begin();
      const tree = nodes(Button({
        signedIn: true, listingId: "bench", autoOpen, priceCents,
        selectedVariantOptionIds, offersGiftWrapping: true,
        giftWrappingPriceCents: priceCents === 5000 ? 300 : 900,
      }));
      runtime.commit();
      return type => tree.find(n => n.type === type)?.props;
    }
    const start = render(5000, ["oak"]);
    assert.equal(start("dialog"), undefined);
    if (!autoOpen) start("button").onClick();
    const live = render(8000, ["ash"])("dialog");
    assert.deepEqual(live.selectedVariantOptionIds, ["oak"]);
    assert.equal(live.priceCents, 5000);
    assert.equal(live.giftWrappingPriceCents, 300);
    assert.equal(live.isOpen, true);
    live.onClose();
    const closed = render(8000, ["ash"]);
    assert.equal(closed("dialog").isOpen, false, "keep the component mounted for cleanup");
    closed("button").onClick();
    const reopened = render(8000, ["ash"])("dialog");
    assert.equal(reopened.priceCents, 8000);
    assert.deepEqual(reopened.selectedVariantOptionIds, ["ash"]);
  });
}

test("the first upload warning and repeated save attempts bring the warning back into view", () => {
  const f = actionFixture();
  const notice = { scrollIntoView() { this.seen++; }, seen: 0 };
  f.busy(true);
  assert.equal(f.trySave(), false);
  f.render({}, notice);
  assert.ok(notice.seen > 0);
  const seen = notice.seen;
  assert.equal(f.trySave(), false);
  assert.ok(notice.seen > seen);
  f.busy(false);
  f.render();
  assert.equal(f.trySave(), true);
});
