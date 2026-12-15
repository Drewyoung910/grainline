import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import yaml from "js-yaml";
import { collectReviewedPendingMigrationIssues } from "../scripts/assert-reviewed-pending-migrations.mjs";
import {
  USER_CLERK_LIFECYCLE_APPLIED_PREDECESSOR,
  USER_CLERK_LIFECYCLE_EARLIER_PENDING,
  USER_CLERK_LIFECYCLE_MIGRATION,
  USER_CLERK_LIFECYCLE_MIGRATION_SHA256,
  assertUserClerkLifecycleCatalog,
  classifyUserClerkLifecycleState,
  userClerkLifecycleTargetRows,
  reviewedUserClerkLifecycleSource,
  userClerkLifecycleExpectedPending,
} from "../scripts/user-clerk-lifecycle-production-inspect.mjs";

// CI moves the migration aside while historical release guards run.
const source = reviewedUserClerkLifecycleSource(
  process.cwd(),
  process.env.USER_CLERK_LIFECYCLE_SYNC_MIGRATION_PATH?.trim() || undefined,
);
const workflowSource = readFileSync(
  ".github/workflows/user-clerk-lifecycle-preparation-production.yml",
  "utf8",
);
const workflow = yaml.load(workflowSource, { schema: yaml.JSON_SCHEMA });
const job = workflow.jobs.apply;
const steps = job.steps;
const named = (name) => steps.find((step) => step.name === name);
const index = (name) => steps.findIndex((step) => step.name === name);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const requiredWorkflowPaths = [
  "ci",
  "account-deletion-worker-bootstrap-proof",
  "conversation-message-force-proof",
  "notification-rls-ephemeral-proof",
  "order-staff-bootstrap-proof",
  "order-paid-repair-lock-proof",
  "order-account-deletion-concurrency-proof",
].map((name) => `.github/workflows/${name}.yml`);
const reviewedSha = "a".repeat(40);
const reviewedRun = {
  id: 12,
  path: requiredWorkflowPaths[0],
  head_sha: reviewedSha,
  head_branch: "main",
  event: "push",
  status: "completed",
  conclusion: "success",
};

function bindingFixture({
  branchSha = reviewedSha,
  ci = {},
  runs,
  value = "12",
  inputSha = reviewedSha,
} = {}) {
  const exactRuns = requiredWorkflowPaths.map((workflowPath, offset) => ({
    ...reviewedRun,
    id: reviewedRun.id + offset,
    path: workflowPath,
  }));
  return [
    {
      rest: {
        repos: {
          getBranch: async () => ({ data: { commit: { sha: branchSha } } }),
        },
        actions: {
          getWorkflowRun: async () => ({ data: { ...reviewedRun, ...ci } }),
          listWorkflowRunsForRepo: Symbol("listWorkflowRunsForRepo"),
        },
      },
      paginate: async () => runs ?? exactRuns,
    },
    { sha: reviewedSha, repo: { owner: "Drewyoung910", repo: "grainline" } },
    { env: {
      REVIEWED_RELEASE_COMMIT: inputSha,
      REVIEWED_MAIN_CI_RUN_ID: value,
    } },
  ];
}

test("source and pending scope are exact and keep unrelated candidates pending", () => {
  assert.equal(source.functions.length, 7);
  assert.deepEqual(userClerkLifecycleExpectedPending("pending"), [
    ...USER_CLERK_LIFECYCLE_EARLIER_PENDING,
    USER_CLERK_LIFECYCLE_MIGRATION,
  ]);
  assert.deepEqual(
    userClerkLifecycleExpectedPending("applied_unrecorded"),
    userClerkLifecycleExpectedPending("pending"),
  );
  assert.deepEqual(
    userClerkLifecycleExpectedPending("applied"),
    USER_CLERK_LIFECYCLE_EARLIER_PENDING,
  );
});

test("runs after the direct-message repair instead of pinning it pending", () => {
  assert.equal(USER_CLERK_LIFECYCLE_APPLIED_PREDECESSOR, "20261201020000_enqueue_direct_message_email_outbox");
  assert.equal(USER_CLERK_LIFECYCLE_EARLIER_PENDING.includes(USER_CLERK_LIFECYCLE_APPLIED_PREDECESSOR), false);
  assert.deepEqual(USER_CLERK_LIFECYCLE_EARLIER_PENDING, [
    "20261130010000_correct_pending_order_case_eligibility",
    "20261201010000_correct_seller_featured_listing_eligibility",
    "20261202010000_prepare_order_seller_payout_ledger",
  ]);
});

test("both inspections require the exact applied peers and untouched held set", () => {
  const peer = USER_CLERK_LIFECYCLE_APPLIED_PREDECESSOR;
  const checksum = "a".repeat(64);
  const artifacts = [
    { name: peer, checksum },
    { name: USER_CLERK_LIFECYCLE_MIGRATION, checksum: USER_CLERK_LIFECYCLE_MIGRATION_SHA256 },
    ...USER_CLERK_LIFECYCLE_EARLIER_PENDING.map((name) => ({ name, checksum })),
  ];
  const applied = { migration_name: peer, checksum, rolled_back_at: null,
    finished_at: new Date(), applied_steps_count: 1 };
  const target = { ...applied, migration_name: USER_CLERK_LIFECYCLE_MIGRATION,
    checksum: USER_CLERK_LIFECYCLE_MIGRATION_SHA256, applied_steps_count: 0 };
  const retired = { migration_name: "obsolete", finished_at: null,
    rolled_back_at: new Date(), applied_steps_count: 0 };
  for (const current of [[], [target]]) {
    const check = (...others) => userClerkLifecycleTargetRows([...others, ...current], artifacts);
    assert.deepEqual(check(applied, retired), current);
    assert.throws(() => check());
    assert.throws(() => check(applied, applied));
    assert.throws(() => check({ ...applied, checksum: "b".repeat(64) }));
    assert.throws(() => check(applied, { ...retired, applied_steps_count: 1 }));
    assert.throws(() => check(applied, { ...applied, migration_name: "unknown" }));
    for (const held of USER_CLERK_LIFECYCLE_EARLIER_PENDING) {
      assert.throws(() => check(applied, { ...applied, migration_name: held }), /held migration changed/u);
    }
  }
});

test("restart state accepts only absent, exact unrecorded, or exact zero-step ledger", () => {
  assert.equal(classifyUserClerkLifecycleState({ ledgerRows: [], catalogPresent: false }), "pending");
  assert.equal(classifyUserClerkLifecycleState({ ledgerRows: [], catalogPresent: true }), "applied_unrecorded");
  const applied = {
    migration_name: USER_CLERK_LIFECYCLE_MIGRATION,
    checksum: USER_CLERK_LIFECYCLE_MIGRATION_SHA256,
    finished_at: new Date("2026-12-09T00:00:00Z"),
    rolled_back_at: null,
    applied_steps_count: 0,
  };
  assert.equal(
    classifyUserClerkLifecycleState({ ledgerRows: [applied], catalogPresent: true }),
    "applied",
  );
  // A restart reuses the shared pending-set guard *after* classification.
  const pendingIssues = (rows) => collectReviewedPendingMigrationIssues({
    directoryNames: userClerkLifecycleExpectedPending("pending"),
    rows,
    expectedPending: userClerkLifecycleExpectedPending("applied"),
  });
  assert.deepEqual(pendingIssues([applied]), []);
  assert.ok(pendingIssues([applied, applied]).length);
  for (const patch of [
    { checksum: "0".repeat(64) }, { finished_at: null }, { rolled_back_at: new Date() },
  ]) assert.ok(pendingIssues([{ ...applied, ...patch }]).length);
  for (const patch of [
    { checksum: "0".repeat(64) },
    { finished_at: null },
    { rolled_back_at: new Date() },
    { applied_steps_count: 1 },
    { applied_steps_count: null },
  ]) {
    assert.throws(() => classifyUserClerkLifecycleState({
      ledgerRows: [{ ...applied, ...patch }],
      catalogPresent: true,
    }));
  }
  assert.throws(() => classifyUserClerkLifecycleState({
    ledgerRows: [applied],
    catalogPresent: false,
  }));
  assert.throws(() => classifyUserClerkLifecycleState({
    ledgerRows: [applied, applied],
    catalogPresent: true,
  }));
});

function exactCatalog() {
  return {
    table: {
      owner: "neondb_owner",
      relkind: "r",
      rlsEnabled: true,
      rlsForced: true,
      policyCount: 0,
      triggerCount: 0,
      invalidAclCount: 0,
      publicSelect: false,
      publicInsert: false,
      publicUpdate: false,
      publicDelete: false,
      runtimeSelect: false,
      runtimeInsert: false,
      runtimeUpdate: false,
      runtimeDelete: false,
      staffSelect: false,
      staffInsert: false,
      staffUpdate: false,
      staffDelete: false,
    },
    columns: [
      ["userId", "character varying", "NO", 191, null],
      ["desiredBanned", "boolean", "NO", null, null],
      ["desiredGeneration", "bigint", "NO", null, "1"],
      ["appliedGeneration", "bigint", "NO", null, "0"],
      ["appliedBanned", "boolean", "YES", null, null],
      ["sourceAuditLogId", "character varying", "NO", 191, null],
      ["claimGeneration", "bigint", "YES", null, null],
      ["claimDesiredBanned", "boolean", "YES", null, null],
      ["claimSourceAuditLogId", "character varying", "YES", 191, null],
      ["claimToken", "uuid", "YES", null, null],
      ["attemptCount", "integer", "NO", null, "0"],
      ["processingStartedAt", "timestamp without time zone", "YES", 3, null],
      ["nextAttemptAt", "timestamp without time zone", "YES", 3, null],
      ["appliedAt", "timestamp without time zone", "YES", 3, null],
      ["lastError", "character varying", "YES", 1000, null],
      ["createdAt", "timestamp without time zone", "NO", 3, "CURRENT_TIMESTAMP"],
      ["updatedAt", "timestamp without time zone", "NO", 3, "CURRENT_TIMESTAMP"],
    ],
    constraints: [
      ["UserClerkLifecycleSync_applied_check", 'CHECK (((("appliedGeneration" = 0) AND ("appliedBanned" IS NULL) AND ("appliedAt" IS NULL)) OR (("appliedGeneration" >= 1) AND ("appliedBanned" IS NOT NULL) AND ("appliedAt" IS NOT NULL))))'],
      ["UserClerkLifecycleSync_claim_check", 'CHECK (((("claimGeneration" IS NULL) AND ("claimDesiredBanned" IS NULL) AND ("claimSourceAuditLogId" IS NULL) AND ("claimToken" IS NULL) AND ("processingStartedAt" IS NULL)) OR (("claimGeneration" IS NOT NULL) AND (("claimGeneration" >= 1) AND ("claimGeneration" <= "desiredGeneration")) AND ("claimDesiredBanned" IS NOT NULL) AND ("claimSourceAuditLogId" IS NOT NULL) AND ("claimToken" IS NOT NULL) AND ("processingStartedAt" IS NOT NULL))))'],
      ["UserClerkLifecycleSync_generation_check", 'CHECK ((("desiredGeneration" >= 1) AND (("appliedGeneration" >= 0) AND ("appliedGeneration" <= "desiredGeneration")) AND ("attemptCount" >= 0)))'],
      ["UserClerkLifecycleSync_pkey", 'PRIMARY KEY ("userId")'],
      ["UserClerkLifecycleSync_userId_fkey", 'FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE'],
    ],
    indexes: [
      ["UserClerkLifecycleSync_pending_idx", false, false, ["nextAttemptAt", "desiredGeneration", "appliedGeneration"], true],
      ["UserClerkLifecycleSync_pkey", true, true, ["userId"], true],
      ["UserClerkLifecycleSync_processingStartedAt_idx", false, false, ["processingStartedAt"], true],
      ["UserClerkLifecycleSync_sourceAuditLogId_idx", false, false, ["sourceAuditLogId"], true],
    ],
    functions: source.functions.map((entry) => ({
      signature: entry.signature,
      sourceSha256: entry.sourceSha256,
      owner: "neondb_owner",
      language: "plpgsql",
      kind: "f",
      securityDefiner: true,
      volatility: entry.volatility,
      parallelSafety: "u",
      leakproof: false,
      config: ["search_path=pg_catalog"],
      publicExecute: false,
      runtimeExecute: entry.role === "runtime",
      staffExecute: entry.role === "staff",
      invalidAclCount: 0,
    })),
  };
}

test("catalog pins the born-private table and exact role-separated routines", () => {
  const catalog = exactCatalog();
  assert.doesNotThrow(() => assertUserClerkLifecycleCatalog(catalog, source));
  for (const mutate of [
    (value) => { value.table.rlsForced = false; },
    (value) => { value.table.runtimeSelect = true; },
    (value) => { value.columns.pop(); },
    (value) => { value.columns[2][4] = "0"; },
    (value) => { value.constraints[1][1] = "CHECK (true)"; },
    (value) => { value.indexes[0][4] = false; },
    (value) => { value.indexes[0][3].pop(); },
    (value) => { value.functions[0].sourceSha256 = "0".repeat(64); },
    (value) => { value.functions[0].staffExecute = true; },
    // functions[1] is the runtime unban-convergence enqueue; [2] is staff-only repair.
    (value) => { value.functions[1].staffExecute = true; },
    (value) => { value.functions[2].runtimeExecute = true; },
  ]) {
    const changed = structuredClone(catalog);
    mutate(changed);
    assert.throws(() => assertUserClerkLifecycleCatalog(changed, source));
  }
});

test("workflow is manual, exact-main, Production-bound and action-pinned", () => {
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.equal(job.environment, "Production");
  assert.equal(workflow.concurrency.group, "production-database-migrations");
  assert.equal(workflow.concurrency["cancel-in-progress"], false);
  assert.deepEqual(workflow.permissions, { actions: "read", contents: "read" });
  for (const guard of [
    "github.repository == 'Drewyoung910/grainline'",
    "github.ref == 'refs/heads/main'",
    "github.event_name == 'workflow_dispatch'",
    "github.run_attempt == 1",
    "inputs.confirmation == 'apply-reviewed-user-clerk-lifecycle-preparation'",
  ]) assert.ok(job.if.includes(guard));
  for (const step of steps.filter((step) => step.uses)) {
    assert.match(step.uses, /@[0-9a-f]{40}$/u);
  }
  assert.equal(steps[0].with["persist-credentials"], false);
  assert.equal(named("Retain sanitized release evidence").if, "always()");
});

test("workflow binding executes only for exact successful main evidence", async () => {
  const binding = new AsyncFunction(
    "github",
    "context",
    "process",
    named("Bind release to exact main and every exact-main push workflow").with.script,
  );
  await binding(...bindingFixture());
  for (const options of [
    { branchSha: "b".repeat(40) },
    { ci: { head_sha: "b".repeat(40) } },
    { ci: { head_branch: "other" } },
    { ci: { event: "pull_request" } },
    { ci: { path: ".github/workflows/other.yml" } },
    { ci: { status: "in_progress" } },
    { ci: { conclusion: "failure" } },
    { value: "9007199254740992" },
    { value: "012" },
    { inputSha: "bad" },
  ]) await assert.rejects(binding(...bindingFixture(options)));

  const exactRuns = requiredWorkflowPaths.map((workflowPath, offset) => ({
    ...reviewedRun,
    id: reviewedRun.id + offset,
    path: workflowPath,
  }));
  for (const missing of requiredWorkflowPaths) {
    await assert.rejects(binding(...bindingFixture({
      runs: exactRuns.filter((item) => item.path !== missing),
    })));
  }
  await assert.rejects(binding(...bindingFixture({
    runs: [...exactRuns, { ...exactRuns[1], id: 99, conclusion: "failure" }],
  })));
  await binding(...bindingFixture({
    runs: [{ ...exactRuns[1], id: 1, conclusion: "failure" }, ...exactRuns],
  }));

  const reconfirm = new AsyncFunction(
    "github",
    "context",
    "process",
    named("Reconfirm exact main at the owner-write boundary").with.script,
  );
  const github = {
    rest: {
      repos: {
        getBranch: async () => ({ data: { commit: { sha: reviewedSha } } }),
      },
    },
  };
  const context = { sha: reviewedSha, repo: { owner: "Drewyoung910", repo: "grainline" } };
  await reconfirm(github, context, { env: { REVIEWED_RELEASE_COMMIT: reviewedSha } });
  await assert.rejects(reconfirm(
    github,
    context,
    { env: { REVIEWED_RELEASE_COMMIT: "b".repeat(40) } },
  ));
});

test("grant audit sees only installed sources and restores the checkout even on failure", () => {
  const dir = mkdtempSync(join(tmpdir(), "grainline-clerk-audit-"));
  const audit = named("Audit installed runtime grants").run;
  const script = audit.split("<<'NODE'\n")[1].split("\nNODE")[0];
  const peers = USER_CLERK_LIFECYCLE_EARLIER_PENDING;
  const installed = [USER_CLERK_LIFECYCLE_MIGRATION, USER_CLERK_LIFECYCLE_APPLIED_PREDECESSOR].sort();
  const tree = join(dir, "prisma", "migrations");
  try {
    mkdirSync(join(dir, "scripts"));
    for (const name of [...peers, ...installed]) mkdirSync(join(tree, name), { recursive: true });
    writeFileSync(join(dir, "scripts/user-clerk-lifecycle-production-inspect.mjs"),
      `export const USER_CLERK_LIFECYCLE_EARLIER_PENDING = ${JSON.stringify(peers)};`);
    writeFileSync(join(dir, "scripts/audit-runtime-db-grants.mjs"), `
      import assert from "node:assert/strict";
      import { readdirSync } from "node:fs";
      assert.deepEqual(process.argv.slice(2), ["--require-direct-url"]);
      assert.deepEqual(readdirSync("prisma/migrations").sort(), ${JSON.stringify(installed)});
      console.log("checked");
      if (process.env.FAIL) process.exitCode = 1;
    `);
    function run(fail) {
      return execFileSync(process.execPath, ["--input-type=module", "-"], {
        cwd: dir, input: script, encoding: "utf8", stdio: "pipe", env: { FAIL: fail },
      });
    }
    assert.equal(run("").trim(), "checked");
    assert.throws(() => run("1"), (error) => error.status !== 0 && error.stdout.trim() === "checked");
    assert.deepEqual(readdirSync(tree).sort(), [...peers, ...installed].sort());
    assert.deepEqual(readdirSync(join(dir, "prisma")), ["migrations"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow changes only the sealed target through restart-safe psql and resolve", () => {
  const verify = named("Verify sealed migration and release tests").run;
  assert.ok(verify.includes(
    `${USER_CLERK_LIFECYCLE_MIGRATION_SHA256}  prisma/migrations/${USER_CLERK_LIFECYCLE_MIGRATION}/migration.sql`,
  ));
  const apply = named("Apply only the reviewed dormant ledger");
  const record = named("Record the committed ledger in Prisma migration history");
  assert.equal(apply.if, "steps.preflight.outputs.state == 'pending'");
  assert.match(apply.run, /psql "\$DIRECT_URL"/u);
  assert.match(apply.run, /--single-transaction/u);
  assert.match(apply.run, /--set=ON_ERROR_STOP=on/u);
  assert.match(apply.run, new RegExp(`${USER_CLERK_LIFECYCLE_MIGRATION}/migration\\.sql`, "u"));
  assert.match(record.run, new RegExp(`migrate resolve --applied ${USER_CLERK_LIFECYCLE_MIGRATION}`, "u"));
  assert.doesNotMatch(workflowSource, /prisma migrate deploy|DROP TABLE|DROP FUNCTION/u);
  for (const before of [
    "Bind release to exact main and every exact-main push workflow",
    "Verify sealed migration and release tests",
    "Verify owner connection boundary",
    "Inspect exact restart-safe predecessor",
    "Require only the three reviewed peers and target pending",
    "Reconfirm exact main at the owner-write boundary",
  ]) assert.ok(index(before) < index(apply.name));
  assert.ok(index(record.name) > index(apply.name));
  assert.ok(index("Audit installed runtime grants") > index(record.name));
  assert.ok(index("Verify exact table, function, ledger and pending-peer state")
    > index("Audit installed runtime grants"));
});
