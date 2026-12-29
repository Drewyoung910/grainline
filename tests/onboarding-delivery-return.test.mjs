import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as states from "../src/lib/usStates.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import * as packageInput from "../src/lib/listingPackageInput.ts";
import * as settingsInput from "../src/lib/sellerShopSettingsInput.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const shipping = "/dashboard/seller?section=shipping&from=setup";
function nodes(node) {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  return [node, ...nodes(node.props?.children)];
}

function wizard(t, { ready = false, step = 2, state = null } = {}) {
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
      useRef: current => ({ current }),
      useState(initial) {
        const j = i++;
        if (!(j in slots)) slots[j] = initial;
        return [slots[j], next => { slots[j] = typeof next === "function" ? next(slots[j]) : next; }];
      },
    },
    "next/navigation": { useRouter: () => ({ push: path => events.push(path) }) },
    "@/lib/usStates": states,
    "./actions": {
      saveStep2: (data, sellerId) => {
        events.push([sellerId, data.get("returnPolicy"), data.get("shippingPolicy")]);
        return new Promise((ok, fail) => { resolve = ok; reject = fail; });
      },
    },
  }).default;
  const view = () => {
    i = 0;
    const tree = nodes(Wizard({ sellerId: "shop", initialStep: step, deliveryReady: ready, listingCount: 0, state }));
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
