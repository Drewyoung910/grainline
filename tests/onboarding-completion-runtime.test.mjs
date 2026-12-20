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
      async withSerializableDbUserContext(id, run) {
        calls.push(`serializable:${id}`);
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
      sellerOwnerShopSettingsStateInContext: async (client, id, userId) => {
        assert.equal(client, tx);
        assert.deepEqual([id, userId], ["seller", "owner"]);
        calls.push({ kind: "settings", id, userId });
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
  assert.deepEqual(calls, [
    "serializable:owner",
    { kind: "settings", id: "seller", userId: "owner" },
    ["owner", "seller"],
  ]);
});

test("a stale completion rejection keeps the seller on setup with recovery guidance", async () => {
  const { run, calls } = setup({ completed: false });
  const result = await run();
  assert.equal(result.ok, false);
  assert.match(result.error, /delivery/i);
  assert.deepEqual(calls, [
    "serializable:owner",
    { kind: "settings", id: "seller", userId: "owner" },
    ["owner", "seller"],
  ]);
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
    assert.deepEqual(calls, [
      "serializable:owner",
      { kind: "settings", id: "seller", userId: "owner" },
    ]);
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

test("step two cannot be invoked directly before the profile step", async () => {
  const { actions, calls } = setup({ step: 1 });
  const result = await actions.saveStep2(new FormData(), "seller");
  assert.equal(result.ok, false);
  assert.match(result.error, /profile step/i);
  assert.deepEqual(calls, []);
});
