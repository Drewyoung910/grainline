import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function setup({ completed = true, step = 5, count = 1, chargesEnabled = true, banned = false } = {}) {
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
      sellerOwnerOnboardingMutationState: async () => ({
        userId: "owner", id: "seller", onboardingStep: step, chargesEnabled, _count: { listings: count },
      }),
    },
  });
  return { run: actions.completeOnboarding, calls };
}

test("the server derives the owner and writes only on the actor transaction", async () => {
  const { run, calls } = setup();
  await assert.rejects(run("someone-else"), /redirect:\/dashboard/);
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
