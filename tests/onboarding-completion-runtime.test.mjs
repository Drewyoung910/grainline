import assert from "node:assert/strict";
import * as delivery from "../src/lib/sellerDeliveryReadiness.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function setup({ advanced = 1, completed = true, step = 5, count = 1, chargesEnabled = true, banned = false, settings = { allowLocalPickup: true } } = {}) {
  const calls = [];
  const tx = {
    async $queryRaw(sql, ...values) {
      assert.match(sql.join("?"), /grainline_seller_owner_onboarding_complete/);
      calls.push(values);
      return [{ completed }];
    },
  };
  const owner = loadWithStubs("src/lib/sellerOwnerPrivateAccess.ts");
  const actions = loadWithStubs("src/app/dashboard/onboarding/actions.ts", {
    "@/lib/sellerDeliveryReadiness": delivery,
    "@/lib/sanitize": sanitize,
    "@/lib/sellerProfileText": loadWithStubs("src/lib/sellerProfileText.ts", {
      "./sanitize": sanitize,
    }),
    "@clerk/nextjs/server": { auth: async () => ({ userId: "auth-1" }) },
    "next/navigation": { redirect(path) { throw new Error("redirect:" + path); } },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/userIdentityAccess": { userAccountByClerkId: async () => ({ id: "owner", banned }) },
    "@/lib/dbUserContext": {
      async withDbUserContext(id, run) {
        calls.push(id);
        return run(tx);
      },
    },
    "@/lib/sellerOwnerPrivateAccess": {
      ...owner,
      updateSellerOwnerOnboardingStepOne: async (_, input) => {
        calls.push({ kind: "step-one", input });
      },
      updateSellerOwnerOnboardingStepTwo: async (_, input) => {
        calls.push({ kind: "step-two", input });
      },
      advanceSellerOwnerOnboardingStep: async (_, input) => {
        calls.push(input);
        return { count: advanced };
      },
      sellerOwnerShopSettingsState: async (id, userId) => {
        assert.deepEqual([id, userId], ["seller", "owner"]);
        return settings;
      },
      sellerOwnerOnboardingMutationState: async () => ({
        userId: "owner", id: "seller", onboardingStep: step, chargesEnabled, _count: { listings: count },
      }),
    },
  });
  return { run: () => actions.completeOnboarding("seller"), actions, calls };
}

test("the server derives the owner and writes only on the actor transaction", async () => {
  const { run, calls } = setup();
  await assert.rejects(run(), /redirect:\/dashboard/);
  assert.deepEqual(calls, ["owner", ["owner", "seller"]]);
});

test("a stale completion rejection keeps the seller on setup with recovery guidance", async () => {
  const { run, calls } = setup({ completed: false });
  const result = await run();
  assert.equal(result.ok, false);
  assert.match(result.error, /delivery/i);
  assert.deepEqual(calls, ["owner", ["owner", "seller"]]);
});

test("an invalid completion result is not accepted as success", async () => {
  const { run } = setup({ completed: "true" });
  assert.equal((await run()).ok, false);
});

test("setup cannot skip the account, payment, listing or step checks", async () => {
  for (const pending of [{ banned: true }, { step: 4 }, { count: 0 }, { chargesEnabled: false }]) {
    const { run, calls } = setup(pending);
    assert.equal((await run()).ok, false);
    assert.deepEqual(calls, []);
  }
});

test("a missing or removed delivery method blocks stale completions without a write", async () => {
  for (const settings of [null, { allowLocalPickup: false, shippingFlatRateCents: null }]) {
    const { run, calls } = setup({ settings });
    assert.match((await run()).error, /delivery settings/);
    assert.deepEqual(calls, []);
  }
  const { run } = setup({ settings: { shippingFlatRateCents: 0 } });
  await assert.rejects(run(), /redirect:\/dashboard/);
});

test("setup cannot apply another tab’s profile, shop, progress or completion to the current account", async () => {
  const { actions, calls } = setup();
  for (const id of [undefined, "previous-shop"]) {
    for (const result of [
      await actions.saveStep1(new FormData(), id), await actions.saveStep2(new FormData(), id),
      await actions.advanceStep(4, id), await actions.completeOnboarding(id),
    ]) {
      assert.equal(result.ok, false);
      assert.match(result.error, /shop changed/i);
    }
  }
  assert.deepEqual(calls, []);
});

test("revisiting a saved step never rewinds progress and only the next step can advance", async () => {
  const { actions, calls } = setup({ step: 3 });
  for (const target of [1, 2, 3]) {
    assert.deepEqual(await actions.advanceStep(target, "seller"), { ok: true });
  }
  for (const invalid of [0, -1, 3.5, 5, 6, NaN, "4"]) {
    assert.equal((await actions.advanceStep(invalid, "seller")).ok, false);
  }
  assert.deepEqual(calls, []);

  assert.deepEqual(await actions.advanceStep(4, "seller"), { ok: true });
  assert.deepEqual(calls, [{
    sellerProfileId: "seller",
    userId: "owner",
    expectedStep: 3,
    nextStep: 4,
  }]);

  const conflict = setup({ step: 4, advanced: 0 });
  assert.match((await conflict.actions.advanceStep(5, "seller")).error, /another tab/);
});

test("editing earlier onboarding data locks and restores the later resume point atomically", async () => {
  const profile = setup({ step: 5 });
  const profileData = new FormData();
  profileData.set("displayName", "Later Maker");
  assert.deepEqual(await profile.actions.saveStep1(profileData, "seller"), { ok: true });
  assert.deepEqual(profile.calls, [
    "owner",
    { sellerProfileId: "seller", userId: "owner", expectedStep: 5, nextStep: 5 },
    { kind: "step-one", input: {
      sellerProfileId: "seller",
      userId: "owner",
      displayName: "Later Maker",
      displayNameNormalized: "Later Maker",
      bio: null,
      tagline: null,
      avatarImageUrl: null,
    } },
    { sellerProfileId: "seller", userId: "owner", expectedStep: 2, nextStep: 5 },
  ]);

  const shop = setup({ step: 5 });
  assert.deepEqual(await shop.actions.saveStep2(new FormData(), "seller"), { ok: true });
  assert.equal(shop.calls[0], "owner");
  assert.deepEqual(shop.calls[1], {
    sellerProfileId: "seller", userId: "owner", expectedStep: 5, nextStep: 5,
  });
  assert.equal(shop.calls[2].kind, "step-two");
  assert.deepEqual(shop.calls[3], {
    sellerProfileId: "seller", userId: "owner", expectedStep: 3, nextStep: 5,
  });
});

test("a stale earlier-step save fails before mutating profile data", async () => {
  const { actions, calls } = setup({ step: 5, advanced: 0 });
  const data = new FormData();
  data.set("displayName", "Stale Maker");
  assert.match((await actions.saveStep1(data, "seller")).error, /another tab/);
  assert.deepEqual(calls, [
    "owner",
    { sellerProfileId: "seller", userId: "owner", expectedStep: 5, nextStep: 5 },
  ]);
});

test("shop setup saves both full-length policies through multipart FormData", async () => {
  const f = setup({ step: 2 }), form = new FormData();
  const text = "line\n".repeat(100) + "x".repeat(1497) + "END";
  form.set("returnPolicy", text);
  form.set("shippingPolicy", text);
  form.set("customOrderPolicy", text + "!");
  const submitted = await new Response(form).formData();
  assert.equal(submitted.get("shippingPolicy").length, 2100);
  assert.deepEqual(await f.actions.saveStep2(submitted, "seller"), { ok: true });
  const saved = f.calls.find(row => row.kind === "step-two").input;
  assert.equal(saved.returnPolicy, text);
  assert.equal(saved.shippingPolicy, text);
  assert.equal(Object.hasOwn(saved, "customOrderPolicy"), false);
});

test("step two cannot be invoked directly before the profile step", async () => {
  const { actions, calls } = setup({ step: 1 });
  const result = await actions.saveStep2(new FormData(), "seller");
  assert.equal(result.ok, false);
  assert.match(result.error, /profile step/i);
  assert.deepEqual(calls, []);
});

for (const [name, label] of [["shippingPolicy", "Shipping policy"], ["returnPolicy", "Return policy"]]) {
  test(`Shop setup checks the full ${label.toLowerCase()} before advancing`, async () => {
    const f = setup({ step: 2 }), form = new FormData(), suffix = " Pickup slot 10";
    form.set(name, "Allow ½ day for packing. ".padEnd(2000 - suffix.length, "x") + suffix);
    const result = await f.actions.saveStep2(form, "seller");
    assert.deepEqual(f.calls.filter(row => row.kind === "step-two").map(row => row.input[name].slice(-suffix.length)), []);
    assert.ok(result.error?.includes(label));
    assert.equal(result.ok, false);
    assert.match(result.error, /2,?000/);
    assert.deepEqual(f.calls, []);
    const exact = form.get(name).replace("½", "1");
    form.set(name, exact);
    assert.deepEqual(await f.actions.saveStep2(form, "seller"), { ok: true });
    assert.equal(f.calls.find(row => row.kind === "step-two").input[name], exact);
  });
}

for (const [name, limit] of [["city", 100], ["state", 50]]) {
  test(`setup refuses public ${name} overflow and saves the correction`, async () => {
    const f = setup({ step: 2 }), form = new FormData();
    form.set(name, "½" + "x".repeat(limit - 1));
    const refusal = await f.actions.saveStep2(form, "seller");
    assert.equal(refusal.ok, false);
    assert.match(refusal.error, new RegExp(name, "i"));
    assert.deepEqual(f.calls, []);
    form.set("city", "New York");
    form.set("state", "N.Y.");
    assert.deepEqual(await f.actions.saveStep2(form, "seller"), { ok: true });
    assert.equal(f.calls.find(row => row.kind === "step-two").input.state, "N.Y.");
    form.set("state", "");
    assert.deepEqual(await f.actions.saveStep2(form, "seller"), { ok: true });
    assert.equal(f.calls.findLast(row => row.kind === "step-two").input.state, null);
  });
}

test("saving a returned profile step keeps the full normalized tagline from the first save", async () => {
  const f = setup({ step: 5 });
  const form = new FormData();
  const entered = "x".repeat(96) + "½Oak";
  assert.equal(entered.length, 100);
  form.set("displayName", "Work");
  form.set("tagline", entered);
  assert.equal((await f.actions.saveStep1(form, "seller")).ok, true);
  const saved = f.calls.find(c => c.kind === "step-one").input.tagline;
  assert.equal(saved, "x".repeat(96) + "1⁄2Oak");
  form.set("tagline", saved);
  form.set("bio", "An unrelated edit");
  assert.equal((await f.actions.saveStep1(form, "seller")).ok, true);
  assert.equal(f.calls.filter(c => c.kind === "step-one")[1].input.tagline, saved);
});

test("setup checks the stored tagline boundary before the profile write", async () => {
  const f = setup({ step: 1 });
  const form = new FormData();
  form.set("displayName", "Work");
  form.set("tagline", "½".repeat(21) + "x".repeat(79));
  const denied = await f.actions.saveStep1(form, "seller");
  assert.equal(denied.ok, false);
  assert.match(denied.error, /tagline.*140/i);
  assert.deepEqual(f.calls, []);
  form.set("tagline", "½".repeat(20) + "x".repeat(80));
  assert.equal((await f.actions.saveStep1(form, "seller")).ok, true);
  assert.equal(f.calls.find(c => c.kind === "step-one").input.tagline.length, 140);
});

function summaryVisit(t) {
  const { FormData, HTMLButtonElement } = globalThis;
  globalThis.HTMLButtonElement = class {};
  globalThis.FormData = class extends FormData {
    constructor(fields) { super(); for (const [key, value] of Object.entries(fields)) this.set(key, value); }
  };
  t.after(() => {
    globalThis.FormData = FormData;
    if (HTMLButtonElement === undefined) delete globalThis.HTMLButtonElement;
    else globalThis.HTMLButtonElement = HTMLButtonElement;
  });
  const { actions, calls } = setup({ step: 5 });
  const props = { sellerId: "seller", initialStep: 5, listingCount: 1, hasStripeAccount: true, chargesEnabled: true };
  const slots = [];
  let i;
  const Wizard = loadWithStubs("src/app/dashboard/onboarding/OnboardingWizard.tsx", {
    react: {
      useSyncExternalStore: (_, snapshot) => snapshot(),
      useEffect() {},
      useRef: current => ({ current }),
      useState(initial) {
        const j = i++;
        if (!(j in slots)) slots[j] = initial;
        return [slots[j], value => { slots[j] = typeof value === "function" ? value(slots[j]) : value; }];
      },
    },
    "./actions": actions,
    "@/lib/usStates": { US_STATES: [], normalizeUsState: state => state ?? "" },
    "next/navigation": { useRouter: () => ({}) },
  }).default;
  function nodes(tree) {
    if (Array.isArray(tree)) return tree.flatMap(nodes);
    return tree?.props ? [tree, ...nodes(tree.props.children)] : [];
  }
  function words(tree) {
    if (Array.isArray(tree)) return tree.map(words).join("");
    return tree?.props ? words(tree.props.children) : typeof tree === "string" ? tree : "";
  }
  function render() { i = 0; return nodes(Wizard(props)); }
  return {
    marks(next) {
      Object.assign(props, next);
      return render().filter(n => n.type === "span" && ["✓", "○"].includes(n.props.children)).slice(0, 2).map(n => n.props.children);
    },
    click(label) {
      return render().find(n => n.type === "button" && words(n).trim() === label).props.onClick();
    },
    async save(fields) {
      await render().find(n => n.type === "form").props.onSubmit({ preventDefault() {}, nativeEvent: {}, currentTarget: fields });
      const input = calls.findLast(call => call.kind)?.input;
      assert.ok(input);
      // Merge the normalized fields that the server just wrote, keeping the
      // same wizard mounted as it is on a same-shop path revalidation.
      Object.assign(props, input);
      return input;
    },
  };
}

test("the summary follows same-shop changes returned by a later refresh in either direction", t => {
  const visit = summaryVisit(t);
  assert.deepEqual(visit.marks(), ["○", "○"]);
  assert.deepEqual(visit.marks({ bio: "Woodworker", city: "Tacoma", state: "WA" }), ["✓", "✓"]);
  assert.deepEqual(visit.marks({ bio: null, state: null }), ["○", "○"]);
});

test("a submitted invisible character removed by normalization cannot earn a completion mark", async t => {
  const visit = summaryVisit(t);
  await visit.click("Edit");
  const profile = await visit.save({ displayName: "Shop", bio: "\u200b" });
  assert.equal(profile.bio, null);
  const shop = await visit.save({ city: "\u200b", state: "WA" });
  assert.equal(shop.city, null);
  await visit.click("Continue");
  await visit.click("Continue");
  assert.deepEqual(visit.marks(), ["○", "○"]);
});
