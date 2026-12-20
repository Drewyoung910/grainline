import assert from "node:assert/strict";
import * as delivery from "../src/lib/sellerDeliveryReadiness.ts";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function setup({ completed = true, step = 5, count = 1, chargesEnabled = true, banned = false, settings = { allowLocalPickup: true } } = {}) {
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
