import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as states from "../src/lib/usStates.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import * as packageInput from "../src/lib/listingPackageInput.ts";
import * as settingsInput from "../src/lib/sellerShopSettingsInput.ts";
import * as delivery from "../src/lib/sellerDeliveryReadiness.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const shipping = "/dashboard/seller?section=shipping&from=setup";
function nodes(node) {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  return [node, ...nodes(node.props?.children)];
}

function wizard(t, { ready = false, step = 2, state = null, saved = {} } = {}) {
  const { FormData, HTMLButtonElement } = globalThis;
  t.after(() => Object.assign(globalThis, { FormData, HTMLButtonElement }));
  class Button {}
  globalThis.HTMLButtonElement = Button;
  globalThis.FormData = class extends FormData {
    constructor(fields) { super(); for (const [key, value] of Object.entries(fields)) this.set(key, value); }
  };
  const events = [], slots = [];
  let i, resolve, reject;
  const Wizard = loadWithStubs("src/app/dashboard/onboarding/OnboardingWizard.tsx", {
    react: {
      useSyncExternalStore: (_, snapshot) => snapshot(),
      useEffect() {},
      useRef(current) { return slots[i++] ??= { current }; },
      useState(initial) {
        const j = i++;
        if (!(j in slots)) slots[j] = initial;
        return [slots[j], next => { slots[j] = typeof next === "function" ? next(slots[j]) : next; }];
      },
    },
    "next/navigation": { useRouter: () => ({ push: path => events.push(path) }) },
    "@/lib/usStates": states,
    "./actions": {
      saveStep1: async (_, sellerId) => { events.push(["profile save", sellerId]); return { ok: true }; },
      advanceStep: async (step, sellerId) => {
        events.push([step === 2 ? "profile skip" : "skip shop", sellerId]);
        return { ok: true };
      },
      saveStep2: (data, sellerId) => {
        events.push([sellerId, data.get("returnPolicy"), data.get("shippingPolicy")]);
        return new Promise((ok, fail) => { resolve = ok; reject = fail; });
      },
    },
  }).default;
  const view = () => {
    i = 0;
    const tree = nodes(Wizard({ sellerId: "shop", initialStep: step, deliveryReady: ready, listingCount: 0, state, ...saved }));
    return {
      tree, form: tree.find(n => n.type === "form"),
      delivery: tree.find(n => n.props.value === "shipping" || n.props.href?.includes("section=shipping")),
    };
  };
  return {
    events, view, resolve: result => resolve(result), reject: () => reject(new Error("lost response")),
    submit(delivery = true) {
      const current = view();
      const control = delivery ? current.delivery : current.tree.find(n => n.props.type === "submit");
      if (control.props.href) {
        events.push(control.props.href);
        return;
      }
      return current.form.props.onSubmit({
        preventDefault() {}, currentTarget: { returnPolicy: "Ask first", shippingPolicy: "Ships Monday" },
        nativeEvent: { submitter: Object.assign(new Button(), control.props) },
      });
    },
  };
}

for (const via of ["profile save", "profile skip"]) {
  test(`shop Back restores only unsaved edits after ${via}`, async t => {
    const saved = { city: "Austin", yearsInBusiness: 9, returnPolicy: "Saved", acceptsCustomOrders: true };
    const f = wizard(t, { state: "N.Y.", saved });
    const current = f.view();
    const fields = { city: "Ithaca", state: "NY", yearsInBusiness: "0", returnPolicy: "", shippingPolicy: "Ship\non Fridays" };
    mountShop(current, fields);
    current.tree.find(n => n.props.children === "← Back").props.onClick();
    assert.deepEqual(f.events, []);
    const profile = f.view();
    assert.equal(profile.tree.some(n => n.props.name === "city"), false);
    if (via === "profile save") {
      await profile.form.props.onSubmit({ preventDefault() {}, currentTarget: { displayName: "My shop" } });
    } else {
      await profile.tree.find(n => n.props.children === "Skip for now").props.onClick();
    }
    assert.deepEqual(f.events, [[via, "shop"]]);
    const returned = f.view();
    const field = name => returned.tree.find(n => n.props.name === name).props;
    for (const [name, value] of Object.entries(fields)) assert.equal(field(name).defaultValue, value, name);
    assert.equal(field("acceptsCustomOrders").defaultChecked, false);
    if (via === "profile save") {
      const done = returned.form.props.onSubmit({ preventDefault() {}, currentTarget: fields, nativeEvent: {} });
      Object.assign(saved, fields, { yearsInBusiness: 0, acceptsCustomOrders: false });
      f.resolve({ ok: true });
      await done;
      assert.deepEqual(f.events[1], ["shop", "", fields.shippingPolicy]);
    } else {
      await returned.tree.find(n => n.props.children === "Skip for now").props.onClick();
      assert.equal(f.events.length, 2);
      assert.deepEqual(f.events[1], ["skip shop", "shop"]);
    }
    f.view().tree.find(n => n.props.children === "← Back").props.onClick();
    assert.equal(f.view().tree.find(n => n.props.name === "city").props.defaultValue, saved.city);
  });
}

test("returning from Profile uses newer shop details after a refresh", async t => {
  const saved = { city: "Austin" };
  const f = wizard(t, { state: "Texas", saved });
  const shop = f.view();
  mountShop(shop, { city: "Ithaca", state: "NY", acceptsCustomOrders: "on" });
  shop.tree.find(n => n.props.children === "← Back").props.onClick();
  saved.city = "Dallas";
  await f.view().tree.find(n => n.props.children === "Skip for now").props.onClick();
  assert.equal(f.view().tree.find(n => n.props.name === "city").props.defaultValue, "Dallas");
  assert.equal(f.view().tree.find(n => n.props.name === "state").props.defaultValue, "NY");
  const alert = f.view().tree.find(n => n.props.role === "alert");
  assert.match(renderToStaticMarkup(alert), /Ithaca/);
  assert.equal(f.view().tree.find(n => n.props.name === "acceptsCustomOrders").props.defaultChecked, true);
});

test("a refused shop policy can be corrected after Back without sending it to Profile", async t => {
  const f = wizard(t, { state: "N.Y.", saved: { acceptsCustomOrders: false } });
  const pending = f.submit(false);
  f.resolve({ ok: false, error: "Shorten the policy." });
  await pending;
  const shop = f.view();
  assert.ok(shop.tree.some(n => n.props.role === "alert"));
  mountShop(shop, {
    state: "N.Y.", shippingPolicy: "Ships Monday", returnPolicy: "Ask", acceptsCustomOrders: "on",
  });
  shop.tree.find(n => n.props.children === "← Back").props.onClick();
  const profile = f.view();
  assert.equal(profile.tree.some(n => n.props.role === "alert"), false);
  await profile.tree.find(n => n.props.children === "Skip for now").props.onClick();
  const field = name => f.view().tree.find(n => n.props.name === name).props;
  assert.equal(field("state").defaultValue, "N.Y.");
  assert.equal(field("returnPolicy").defaultValue, "Ask");
  assert.equal(field("acceptsCustomOrders").defaultChecked, true);
  assert.deepEqual(f.events, [["shop", "Ask first", "Ships Monday"], ["profile skip", "shop"]]);
});

function mountShop(view, values) {
  const ref = view.form.props.ref;
  if (typeof ref === "function") ref(values);
  else if (ref) ref.current = values;
}

for (const when of ["on Shop", "on Profile"]) {
  test(`shop refresh ${when} combines untouched saved fields with local edits`, async t => {
    const saved = { city: "Austin", state: "Texas", shippingPolicy: "Friday", returnPolicy: "Ask", acceptsCustomOrders: true };
    const f = wizard(t, { saved });
    const form = { city: "Austin", state: "TX", yearsInBusiness: "0", returnPolicy: "", shippingPolicy: "Friday" };
    let shop = f.view();
    mountShop(shop, form);
    const refresh = () => Object.assign(saved, { city: "Dallas", state: "Ohio", shippingPolicy: "Monday" });
    if (when === "on Shop") {
      refresh();
      shop = f.view();
      mountShop(shop, form);
    }
    shop.tree.find(n => n.props.children === "← Back").props.onClick();
    if (when === "on Profile") refresh();
    await f.view().tree.find(n => n.props.children === "Skip for now").props.onClick();
    const returned = f.view();
    const field = key => returned.tree.find(n => n.props.name === key).props;
    assert.equal(field("city").defaultValue, "Dallas");
    assert.equal(field("state").defaultValue, "OH");
    assert.equal(field("shippingPolicy").defaultValue, "Monday");
    assert.equal(field("returnPolicy").defaultValue, "");
    assert.equal(field("yearsInBusiness").defaultValue, "0");
    assert.equal(field("acceptsCustomOrders").defaultChecked, false);
    assert.deepEqual(f.events, [["profile skip", "shop"]]);
  });
}

test("a second Back retains conflicting text until the maker chooses a new value", async t => {
  const saved = { city: "Austin", returnPolicy: "Ask" };
  const f = wizard(t, { saved });
  async function cycle(city, update) {
    const view = f.view();
    mountShop(view, { city, returnPolicy: "Edited" });
    view.tree.find(n => n.props.children === "← Back").props.onClick();
    if (update) saved.city = "Dallas";
    await f.view().tree.find(n => n.props.children === "Skip for now").props.onClick();
    const returned = f.view();
    assert.equal(returned.tree.find(n => n.props.name === "returnPolicy").props.defaultValue, "Edited");
    return returned;
  }
  await cycle("Ithaca", true);
  const repeated = await cycle("Dallas");
  assert.equal(repeated.tree.find(n => n.props.name === "city").props.defaultValue, "Dallas");
  const alert = repeated.tree.find(n => n.props.role === "alert");
  assert.ok(alert, "earlier edit must still be visible");
  assert.match(renderToStaticMarkup(alert), /Ithaca/);
  const chosen = await cycle("Tyler");
  assert.equal(chosen.tree.find(n => n.props.name === "city").props.defaultValue, "Tyler");
  assert.equal(chosen.tree.some(n => n.props.role === "alert"), false);
});

for (const shipping of [false, true]) {
  test(`shop review precedes a stale submit with shipping = ${shipping}`, async t => {
    const saved = { city: "Austin", state: "Texas", shippingPolicy: "Local", returnPolicy: "Ask" };
    const f = wizard(t, { saved });
    const fields = { city: "Ithaca", state: "TX", shippingPolicy: "Local", returnPolicy: "", yearsInBusiness: "0" };
    mountShop(f.view(), fields);
    Object.assign(saved, { city: "Portland", state: "California", shippingPolicy: "Remote" });
    const stale = f.view();
    mountShop(stale, fields);
    const submit = (view, values) => view.form.props.onSubmit({
      preventDefault() {}, currentTarget: values,
      nativeEvent: shipping ? { submitter: Object.assign(new HTMLButtonElement(), view.delivery.props) } : {},
    });
    const first = submit(stale, fields);
    assert.deepEqual(f.events, [], "the old shop values must not be sent");
    await first;
    const checked = f.view();
    assert.notEqual(checked.form.key, stale.form.key);
    const field = name => checked.tree.find(n => n.props.name === name).props.defaultValue;
    assert.equal(field("city"), "Portland");
    assert.equal(field("state"), "CA");
    assert.equal(field("shippingPolicy"), "Remote");
    assert.equal(field("returnPolicy"), "");
    assert.equal(field("yearsInBusiness"), "0");
    const alerts = checked.tree.filter(n => n.props.role === "alert").map(n => renderToStaticMarkup(n)).join(" ");
    assert.match(alerts, /Ithaca/);
    const reviewed = { ...fields, city: "Portland", state: "CA", shippingPolicy: "Remote" };
    mountShop(checked, reviewed);
    const retry = submit(checked, reviewed);
    assert.deepEqual(f.events, [["shop", "", "Remote"]]);
    f.resolve({ ok: true });
    await retry;
    assert.equal(f.events.length, shipping ? 2 : 1);
    if (shipping) assert.equal(f.events[1], "/dashboard/seller?section=shipping&from=setup");
  });
}

for (const via of ["Back", "Save"]) {
  test(`shop ${via} retains a pending edit if the saved conflict is undone during review`, async t => {
    const saved = { city: "Austin", returnPolicy: "Ask", shippingPolicy: "Local" };
    const f = wizard(t, { saved });
    const submit = (view, values) => view.form.props.onSubmit({
      preventDefault() {}, currentTarget: values, nativeEvent: {},
    });
    const edits = { city: "Ithaca", returnPolicy: "", shippingPolicy: "Local" };
    mountShop(f.view(), edits);
    saved.city = "Dallas";
    await submit(f.view(), edits);
    const review = f.view();
    assert.equal(review.tree.find(n => n.props.name === "city").props.defaultValue, "Dallas");
    const alerts = view => view.tree.filter(n => n.props.role === "alert").map(n => renderToStaticMarkup(n)).join(" ");
    assert.match(alerts(review), /Ithaca/);

    // The mounted form still shows Dallas. A second refresh undoes the outside change.
    const fields = { ...edits, city: "Dallas" };
    mountShop(review, fields);
    Object.assign(saved, { city: "Austin", shippingPolicy: "Remote" });
    const refreshed = f.view();
    mountShop(refreshed, fields);
    if (via === "Back") {
      refreshed.tree.find(n => n.props.children === "← Back").props.onClick();
      await f.view().tree.find(n => n.props.children === "Skip for now").props.onClick();
    } else {
      await submit(refreshed, fields);
    }
    assert.deepEqual(f.events, via === "Back" ? [["profile skip", "shop"]] : []);
    const returned = f.view();
    const value = name => returned.tree.find(n => n.props.name === name).props.defaultValue;
    assert.match(alerts(returned), /Ithaca/);
    assert.equal(value("city"), "Austin");
    assert.equal(value("returnPolicy"), "");
    assert.equal(value("shippingPolicy"), "Remote");
  });
}

test("a returned draft never follows a different shop", async t => {
  const saved = { sellerId: "shop-a", city: "Austin" };
  const f = wizard(t, { saved });
  const shop = f.view();
  mountShop(shop, { city: "Ithaca" });
  shop.tree.find(n => n.props.children === "← Back").props.onClick();
  saved.sellerId = "shop-b";
  await f.view().tree.find(n => n.props.children === "Skip for now").props.onClick();
  const current = f.view();
  assert.equal(current.tree.find(n => n.props.name === "city").props.defaultValue, "Austin");
  assert.equal(current.tree.some(n => n.props.role === "alert"), false);
  assert.deepEqual(f.events, [["profile skip", "shop-b"]]);
});

test("opening delivery settings from setup waits for this shop's policy save", async t => {
  const f = wizard(t), done = f.submit();
  assert.deepEqual(f.events, [["shop", "Ask first", "Ships Monday"]]);
  const pending = f.view();
  assert.equal(pending.delivery.props.disabled, true);
  assert.equal(pending.tree.find(n => n.props.name === "shippingPolicy").props.disabled, true);
  assert.equal(pending.tree.find(n => n.props.children === "← Back").props.disabled, true);
  await f.submit();
  assert.equal(f.events.length, 1);
  f.resolve({ ok: true });
  await done;
  assert.equal(f.events[1], shipping);
});

test("reviewing a missing origin with a backup still saves shop edits before leaving", async t => {
  const f = wizard(t, { ready: true, saved: { reviewPackages: true, needsLiveRateOrigin: true } });
  assert.equal(f.view().delivery?.props.children, "Save and review delivery options");
  const done = f.submit();
  assert.deepEqual(f.events, [["shop", "Ask first", "Ships Monday"]]);
  f.resolve({ ok: false, error: "Shorten the policy." });
  await done;
  assert.equal(f.events.length, 1);
  const retry = f.submit();
  f.resolve({ ok: true });
  await retry;
  assert.deepEqual(f.events.slice(1), [["shop", "Ask first", "Ships Monday"], shipping]);
});

for (const refusal of ["refused", "uncertain"]) {
  test(`setup keeps shop edits available when the save is ${refusal}`, async t => {
    const f = wizard(t), done = f.submit();
    assert.deepEqual(f.events, [["shop", "Ask first", "Ships Monday"]]);
    if (refusal === "refused") f.resolve({ ok: false, error: "Shorten the policy." });
    else f.reject();
    await done;
    const { form, delivery, tree } = f.view();
    assert.ok(form);
    assert.equal(delivery.props.disabled, false);
    assert.equal(f.events.length, 1);
    assert.match(tree.find(n => n.props.role === "alert").props.children, /shorten|confirm/i);
  });
}

for (const ready of [true, false]) {
  test(`the first submit button continues setup with delivery ready = ${ready}`, async t => {
    const f = wizard(t, { ready }), done = f.submit(false);
    assert.equal(Boolean(f.view().delivery), !ready);
    f.resolve({ ok: true });
    await done;
    assert.equal(f.events.length, 1);
    assert.equal(f.view().form, undefined);
  });
}

test("the setup summary links to shipping with a fixed return to setup", t => {
  assert.equal(wizard(t, { step: 5 }).view().delivery.props.href, shipping);
});

test("only a successful setup-originated settings save returns to setup", async () => {
  const events = [], seller = { id: "shop", userId: "maker" };
  const Page = loadWithStubs("src/app/dashboard/seller/page.tsx", {
    "@/lib/sellerDeliveryReadiness": delivery,
    "@clerk/nextjs/server": { auth: () => ({ userId: "clerk" }) },
    "@/lib/ensureSeller": { ensureSeller: () => ({ seller }), existingSellerForEdit: () => seller },
    "@/lib/ensureUser": { ensureUser: () => ({ id: "maker" }) },
    "@/lib/listingOwnerAccess": { listingOwnerCounts: async () => ({ draftCount: 0 }) },
    "@/lib/listingPackageInput": packageInput, "@/lib/sellerShopSettingsInput": settingsInput,
    "@/lib/sellerProfileText": loadWithStubs("src/lib/sellerProfileText.ts", { "./sanitize": sanitize }),
    "@/lib/dbUserContext": { withDbUserContext: (actor, fn) => fn({ actor }) },
    "@/lib/sellerOwnerPrivateAccess": {
      sellerOwnerShopSettingsState: () => ({}),
      updateSellerOwnerShopSettings: () => events.push("write"),
      updateSellerOwnerMetroAssignment() {},
    },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "next/navigation": { redirect: path => { throw new Error("redirect:" + path); } },
    "next/cache": { revalidatePath: path => events.push(path) },
  }).default;
  const render = async from => nodes(await Page({ searchParams: Promise.resolve({ section: "shipping", from }) }));
  const origin = await render("setup"), form = origin.find(n => n.props.action);
  const tabs = tree => tree.find(n => n.props.label === "Shop settings section").props.options;
  for (const tab of tabs(origin)) {
    assert.equal(tab.href, `/dashboard/seller?section=${tab.value}&from=setup`);
  }
  assert.ok(origin.some(n => n.props.href === "/dashboard/onboarding"));
  const data = new FormData();
  data.set("expectedSellerId", origin.find(n => n.props.name === "expectedSellerId").props.value);
  data.set("from", origin.find(n => n.props.name === "from").props.value);
  data.set("shippingFlatRate", "bogus");
  assert.equal((await form.props.action(null, data)).ok, false);
  assert.deepEqual(events, []);
  data.set("shippingFlatRate", "7");
  await assert.rejects(form.props.action(null, data), /redirect:\/dashboard\/onboarding/);
  assert.deepEqual(events, ["write", "/seller/shop", "/dashboard/seller", "/dashboard/onboarding"]);
  const normal = await render("elsewhere");
  for (const tab of tabs(normal)) assert.equal(tab.href, `/dashboard/seller?section=${tab.value}`);
  assert.equal(normal.some(n => n.props.name === "from"), false);
  data.delete("from");
  assert.deepEqual(await normal.find(n => n.props.action).props.action(null, data), { ok: true });
});

for (const [state, expected] of [["N.Y.", "N.Y."], ["New York", "NY"], [null, ""]]) {
  test(`setup preserves the current public state (${state}) without extending the shipping list`, t => {
    const select = wizard(t, { state }).view().tree.find(n => n.props.name === "state");
    const html = renderToStaticMarkup(select);
    assert.equal(select.props.defaultValue, expected);
    assert.ok(html.includes(`value="${expected}" selected=""`));
    assert.equal(html.includes('value="N.Y."'), state === "N.Y.");
    assert.ok(html.includes('value=""'));
    assert.equal(states.normalizeUsState("N.Y."), "");
  });
}

test("return policy has a persistent explanation that distinguishes damage from a normal return", t => {
  const fields = wizard(t).view().tree;
  const policy = fields.find(node => node.type === "textarea" && node.props.name === "returnPolicy");
  assert.ok(policy);
  const hintId = policy.props["aria-describedby"];
  assert.ok(hintId);
  const hint = fields.find(node => node.props.id === hintId);
  assert.ok(hint);
  assert.match(hint.props.children, /returns/i);
  assert.match(hint.props.children, /damage/i);
  assert.match(hint.props.children, /case/i);
  assert.doesNotMatch(policy.props.placeholder ?? "", /\d+ days/i);
});
