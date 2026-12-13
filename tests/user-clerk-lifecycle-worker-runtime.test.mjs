import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const path = "src/lib/userClerkLifecycleSync.ts";

function fixture({ definitiveProviderFailure = false, completionFails = false, failureWriteFails = false, secondSucceeds = false, done = false, successful = false } = {}) {
  const state = {
    providerCalls: 0,
    failureWrites: 0,
    completions: 0,
    captures: [],
  };
  const providerError = Object.assign(new Error("provider failed"), {
    definitiveProviderFailure,
    status: definitiveProviderFailure ? 400 : undefined,
  });
  const sql = (strings, ...values) => ({ strings, values });
  const client = {
    async $queryRaw(query) {
      const source = query.strings.join("");
      if (source.includes("grainline_user_clerk_lifecycle_claim")) {
        if (done) return [{ action: "done", desiredGeneration: 2n }];
        return [{
          action: "process",
          userId: state.providerCalls ? "next" : "user",
          clerkId: state.providerCalls ? "clerk_next" : "clerk_user",
          desiredBanned: true,
          desiredGeneration: 1n,
          sourceAuditLogId: "audit",
          attemptCount: 1,
          claimToken: "00000000-0000-4000-8000-000000000001",
        }];
      }
      if (source.includes("grainline_user_clerk_lifecycle_complete")) {
        state.completions += 1;
        if (completionFails) throw Object.assign(new Error("completion database unavailable"), {
          definitiveProviderFailure: true, status: 400,
        });
        return [{ result: "completed" }];
      }
      if (source.includes("grainline_user_clerk_lifecycle_fail")) {
        state.failureWrites += 1;
        if (failureWriteFails) throw new Error("failure recording interrupted");
        return [{ result: "failed" }];
      }
      throw new Error("unexpected lifecycle query");
    },
  };
  const dependencies = {
    "@sentry/nextjs": {
      captureException: (error, context) => state.captures.push({ error, context }),
    },
    "@clerk/nextjs/errors": {
      isClerkAPIResponseError: (error) => error?.definitiveProviderFailure === true,
    },
    "@prisma/client": { Prisma: { sql } },
    "@/lib/clerkUserLifecycle": {
      banClerkUserAndRevokeSessions: async () => {
        state.providerCalls += 1;
        if (definitiveProviderFailure) throw providerError;
        return { revokedSessionCount: 0 };
      },
      unbanClerkUser: async () => {},
    },
    "@/lib/emailOutboxSanitize": {
      sanitizeEmailOutboxError: (error) => String(error),
    },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => client },
  };
  if (!definitiveProviderFailure && !completionFails && !successful) {
    dependencies["@/lib/clerkUserLifecycle"].banClerkUserAndRevokeSessions = async () => {
      state.providerCalls += 1;
      if (secondSucceeds && state.providerCalls === 2) return { revokedSessionCount: 0 };
      throw providerError;
    };
  }
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports,
    require: (name) => dependencies[name],
    Error,
    Object,
    RegExp,
    Set,
    String,
    TypeError,
    RangeError,
    Promise,
  }, { filename: path });
  return { exports, state };
}

test("an ambiguous provider failure retains the exact lifecycle claim", async () => {
  const { exports, state } = fixture();
  const result = await exports.processUserClerkLifecycleSyncBatch({
    take: 1,
    targetUserId: "user",
  });
  assert.deepEqual({ ...result }, {
    checked: 1,
    completed: 0,
    superseded: 0,
    failed: 1,
    idleAction: "unavailable",
  });
  assert.equal(state.providerCalls, 1);
  assert.equal(state.failureWrites, 0);
  assert.equal(state.captures[0].context.extra.claimHeldForReview, true);
});

test("a definite Clerk 4xx rejection uses bounded retry", async () => {
  const { exports, state } = fixture({ definitiveProviderFailure: true });
  assert.equal(
    exports.isDefinitiveUserClerkLifecycleProviderRejection(
      Object.assign(new Error("validation"), {
        definitiveProviderFailure: true,
        status: 422,
      }),
    ),
    true,
  );
  for (const status of [408, 500]) {
    assert.equal(
      exports.isDefinitiveUserClerkLifecycleProviderRejection(
        Object.assign(new Error("ambiguous"), {
          definitiveProviderFailure: true,
          status,
        }),
      ),
      false,
    );
  }
  const result = await exports.processUserClerkLifecycleSyncBatch({
    take: 1,
    targetUserId: "user",
  });
  assert.equal(result.failed, 1);
  assert.equal(result.idleAction, null);
  assert.equal(state.failureWrites, 1);
  assert.equal(state.captures[0].context.extra.claimHeldForReview, false);
});

test("provider success followed by uncertain database completion retains the claim", async () => {
  const { exports, state } = fixture({ completionFails: true });
  const result = await exports.processUserClerkLifecycleSyncBatch({
    take: 1,
    targetUserId: "user",
  });
  assert.equal(result.failed, 1);
  assert.equal(result.idleAction, "unavailable");
  assert.equal(state.providerCalls, 1);
  assert.equal(state.completions, 1);
  assert.equal(state.failureWrites, 0);
  assert.equal(state.captures[0].context.extra.claimHeldForReview, true);
});

test("one uncertain response does not stop an unrelated account in the cron", async () => {
  const { exports, state } = fixture({ secondSucceeds: true });
  const result = await exports.processUserClerkLifecycleSyncBatch({ take: 2 });
  assert.equal(result.checked, 2);
  assert.equal(result.failed, 1);
  assert.equal(result.completed, 1);
  assert.equal(state.failureWrites, 0);
});

test("consecutive ambiguous failures halt a wider outage before exhausting the queue", async () => {
  const { exports, state } = fixture();
  const result = await exports.processUserClerkLifecycleSyncBatch({ take: 10 });
  assert.equal(result.checked, 2);
  assert.equal(result.failed, 2);
  assert.equal(state.failureWrites, 0);
});

test("a failed retry write never promises another attempt", async () => {
  const { exports, state } = fixture({ definitiveProviderFailure: true, failureWriteFails: true });
  const result = await exports.processUserClerkLifecycleSyncBatch({ take: 1, targetUserId: "user" });
  assert.equal(result.failed, 1);
  assert.equal(result.idleAction, "unavailable");
  assert.equal(state.failureWrites, 1);
  assert.ok(state.captures.some(({ context }) => context.extra.claimHeldForReview));
});

test("unban retry binds the acting staff and target in the request-only authority", async () => {
  const { exports } = fixture();
  let calls = 0;
  const input = { actorId: "admin2", targetId: "customer" };
  const client = {
    async $queryRaw(query) {
      calls++;
      assert.match(query.strings.join(""), /public\.grainline_user_clerk_lifecycle_unban_convergence_enqueue\(/);
      assert.deepEqual([...query.values], ["admin2", "customer"]);
      return [{ generation: 5n }];
    }
  };
  assert.equal(await exports.enqueueUnbanConvergence(client, input), 5n);
  await assert.rejects(exports.enqueueUnbanConvergence(client, { ...input, actorId: input.targetId }), RangeError);
  assert.equal(calls, 1);
  for (const rows of [[], [{ generation: 0n }], [{ generation: 2 }], [{ generation: 1n }, { generation: 2n }]]) {
    await assert.rejects(exports.enqueueUnbanConvergence({ $queryRaw: async () => rows }, input), TypeError);
  }
});

test("another generation cannot confirm the initiating action, even after a concurrent drain", async () => {
  for (const done of [true, false]) {
    for (const same of [true, false]) {
      const { exports, state } = fixture({ done, successful: true });
      const result = await exports.processUserClerkLifecycleSyncBatch({
        take: 1, targetUserId: "user", expectedGeneration: same ? (done ? 2n : 1n) : 7n,
      });
      assert.equal(result.completed > 0 || result.idleAction === "done", same);
      assert.equal(result.superseded, same ? 0 : 1);
      assert.equal(state.providerCalls, done ? 0 : 1);
      assert.equal(state.completions, done ? 0 : 1);
    }
  }
});

test("a failure processing someone else's newer generation is not attributed to this request", async () => {
  const { exports, state } = fixture({ definitiveProviderFailure: true });
  const result = await exports.processUserClerkLifecycleSyncBatch({
    take: 1, targetUserId: "user", expectedGeneration: 2n,
  });
  assert.equal(result.failed, 0);
  assert.equal(result.superseded, 1);
  assert.equal(state.failureWrites, 1);
  await assert.rejects(exports.processUserClerkLifecycleSyncBatch({ expectedGeneration: 2n }), RangeError);
});
