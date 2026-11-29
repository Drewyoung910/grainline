import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const path = "src/lib/accountDeletionSideEffects.ts";
const require = createRequire(import.meta.url);

test("a new deletion step is due at once, whatever this server's clock says", async () => {
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const exports = {};
  vm.runInNewContext(javascript, {
    exports,
    require: () => stub(),
  }, { filename: path });

  const created = [];
  await exports.enqueueAccountDeletionLocalAnonymizeSideEffect({
    accountDeletionSideEffect: {
      create: async ({ data }) => created.push(data),
      findUnique: async () => ({ id: "effect" }),
    },
  }, "user");

  assert.equal(created.length, 1);
  assert.equal(created[0].nextAttemptAt, null);
});

function stripeRejectFixture({ admin }) {
  const userId = admin ? "user-admin" : "user-member";
  const state = {
    guardCalls: 0,
    stripeRejects: 0,
    reconciliationClears: 0,
    failures: 0,
    completions: 0,
  };
  const sideEffectClient = {
    accountDeletionSideEffect: {
      findUnique: async ({ where }) => {
        assert.equal(where.dedupKey, `account-delete:local:${userId}`);
        return {
          id: "local-effect",
          userId,
          kind: "LOCAL_ANONYMIZE",
          dedupKey: `account-delete:local:${userId}`,
          payload: {},
          status: "PROCESSING",
          claimGeneration: 7n,
          claimToken: "00000000-0000-4000-8000-000000000007",
        };
      },
    },
    $queryRaw: async (strings) => {
      const sql = strings.join(" ");
      if (sql.includes("grainline_account_deletion_side_effect_claim")) {
        return [{
          action: "process",
          side_effect_id: "stripe-effect",
          user_id: userId,
          effect_kind: "STRIPE_REJECT",
          effect_payload: {
            stripeAccountId: admin ? "acct_admin" : "acct_member",
            stripeAccountVersion: "v1",
            stripeControllerType: "standard",
          },
          attempt_count: 1,
          claim_generation: 3n,
          claim_token: "00000000-0000-4000-8000-000000000003",
        }];
      }
      if (sql.includes("grainline_account_deletion_side_effect_fail")) {
        state.failures += 1;
        return [{ result: "failed" }];
      }
      if (sql.includes("grainline_account_deletion_side_effect_complete")) {
        state.completions += 1;
        return [{ result: "completed" }];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    crypto: require("crypto"),
    "@prisma/client": require("@prisma/client"),
    "@sentry/nextjs": { captureException: () => undefined, captureMessage: () => undefined },
    "@/lib/db": { prisma: {} },
    "@/lib/stripe": {
      stripe: { accounts: { reject: async () => { state.stripeRejects += 1; } } },
    },
    "@/lib/accountDeletionSideEffectDb": {
      getAccountDeletionSideEffectClient: () => sideEffectClient,
    },
    "@/lib/accountDeletionAdminGuard": {
      assertAccountDeletionUserNotAdmin: async () => {
        state.guardCalls += 1;
        if (admin) throw new Error("Admin accounts can't be deleted here.");
      },
    },
    "@/lib/userAccountDeletionAccess": {
      getUserAccountDeletionPreflight: async () => ({
        userId,
        clerkId: admin ? "clerk_admin" : "clerk_member",
        deletedAt: null,
      }),
    },
    "@/lib/sellerAccountDeletionPrivateAccess": {
      clearSellerAccountDeletionReconciliation: async () => {
        state.reconciliationClears += 1;
        return true;
      },
    },
  };
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports,
    console,
    TextEncoder,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: path });

  return { exports, state };
}

test("a queued STRIPE_REJECT for a current ADMIN fails before provider or local mutation", async () => {
  const { exports, state } = stripeRejectFixture({ admin: true });

  assert.equal(await exports.processAccountDeletionSideEffect("stripe-effect"), false);
  assert.equal(state.guardCalls, 1);
  assert.equal(state.stripeRejects, 0);
  assert.equal(state.reconciliationClears, 0);
  assert.equal(state.failures, 1);
  assert.equal(state.completions, 0);
});

test("a queued STRIPE_REJECT for a current member preserves the provider workflow", async () => {
  const { exports, state } = stripeRejectFixture({ admin: false });

  assert.equal(await exports.processAccountDeletionSideEffect("stripe-effect"), true);
  assert.equal(state.guardCalls, 1);
  assert.equal(state.stripeRejects, 1);
  assert.equal(state.reconciliationClears, 1);
  assert.equal(state.failures, 0);
  assert.equal(state.completions, 1);
});
