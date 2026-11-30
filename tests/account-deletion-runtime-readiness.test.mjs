import assert from "node:assert/strict";
import test from "node:test";
import {
  ACCOUNT_DELETION_APPLICATION_FUNCTIONS,
  ACCOUNT_DELETION_RUNTIME_FUNCTIONS,
  ACCOUNT_DELETION_RUNTIME_SOURCE_SHA256,
  ACCOUNT_DELETION_RUNTIME_SOURCE_SHA256S,
  collectAccountDeletionActivationReadinessIssues,
  collectAccountDeletionApplicationReadinessIssues,
  collectAccountDeletionRuntimeReadinessIssues,
  verifyAccountDeletionRuntimeReadiness,
} from "../scripts/account-deletion-runtime-readiness.mjs";
import {
  verifyPrivateTablePreparationSource,
} from "../scripts/private-table-preparation-catalog.mjs";
import {
  verifyPrivateTableRlsActivationSource,
} from "../scripts/private-table-rls-activation-catalog.mjs";

const RUNTIME_URL = "postgresql://grainline_app_runtime:runtime-password@ep-plain-river-aaqg8gj4-pooler.westus3.azure.neon.tech:5432/neondb?sslmode=verify-full&channel_binding=require";
const productionEnv = Object.freeze({
  VERCEL: "1",
  VERCEL_ENV: "production",
  DATABASE_URL: RUNTIME_URL,
  ORDER_STAFF_READ_DATABASE_URL: RUNTIME_URL.replace(
    "grainline_app_runtime:runtime-password",
    "grainline_staff_read_runtime:staff-password",
  ),
  ACCOUNT_DELETION_DATABASE_URL: RUNTIME_URL.replace(
    "grainline_app_runtime:runtime-password",
    "grainline_account_deletion_runtime:account-deletion-password",
  ),
  RUNTIME_DB_ROLE: "grainline_app_runtime",
});

const adminAuditPreparation = verifyPrivateTablePreparationSource(
  "admin_audit_log_v1",
  process.cwd(),
);
const adminAuditActivation = verifyPrivateTableRlsActivationSource(
  "admin_audit_log_v1",
  process.cwd(),
);
const adminAuditSourceByIdentity = new Map(
  adminAuditPreparation.release.functions.map((entry) => [
    `${entry.name}(${entry.arguments})`,
    adminAuditPreparation.functionSources.get(entry.name),
  ]),
);
adminAuditSourceByIdentity.set(
  "grainline_account_deletion_side_effect_complete(text,bigint,uuid)",
  adminAuditActivation.inPlacePredecessorSources.get(
    "grainline_account_deletion_side_effect_complete",
  ),
);
const adminAuditActiveSourceByIdentity = new Map(
  adminAuditActivation.release.functionChanges.inPlaceReplacements.flatMap((entry) => {
    const catalogIdentity = `${entry.name}(${entry.arguments})`;
    const runtimeIdentity = ACCOUNT_DELETION_RUNTIME_FUNCTIONS.find((identity) => (
      identity.replaceAll(", ", ",") === catalogIdentity.replaceAll(", ", ",")
    ));
    return runtimeIdentity === undefined
      ? []
      : [[runtimeIdentity, adminAuditActivation.activeFunctionSources.get(entry.name)]];
  }),
);

function readyRows(overrides = {}, sourceGeneration = "preparation") {
  return ACCOUNT_DELETION_RUNTIME_FUNCTIONS.map((functionIdentity) => ({
    function_identity: functionIdentity,
    current_user_name: "grainline_account_deletion_runtime",
    session_user_name: "grainline_account_deletion_runtime",
    database_name: "neondb",
    read_only: true,
    role_restricted: true,
    schema_usage: true,
    schema_create: false,
    table_authority_supported: true,
    function_exists: true,
    function_execute: true,
    source: (
      sourceGeneration === "activated"
        ? adminAuditActiveSourceByIdentity.get(functionIdentity)
        : undefined
    ) ?? adminAuditSourceByIdentity.get(functionIdentity) ?? null,
    ...overrides,
  }));
}

function readyApplicationRows(overrides = {}) {
  return ACCOUNT_DELETION_APPLICATION_FUNCTIONS.map((functionIdentity) => ({
    function_identity: functionIdentity,
    current_user_name: "grainline_app_runtime",
    session_user_name: "grainline_app_runtime",
    database_name: "neondb",
    read_only: true,
    function_exists: true,
    function_execute: true,
    ...overrides,
  }));
}

const readyActivationRow = Object.freeze({
  rls_enabled: true,
  rls_forced: false,
  worker_policy_legacy_exact: true,
  worker_policy_hardened_exact: false,
  worker_acl_crud_exact: true,
  worker_acl_sid_exact: false,
  worker_column_acl_absent: true,
});

const hardenedActivationRow = Object.freeze({
  rls_enabled: true,
  rls_forced: true,
  worker_policy_legacy_exact: false,
  worker_policy_hardened_exact: true,
  worker_acl_crud_exact: false,
  worker_acl_sid_exact: true,
  worker_column_acl_absent: true,
});

test("readiness validator requires exact prepared worker authority", () => {
  assert.deepEqual(collectAccountDeletionRuntimeReadinessIssues(readyRows()), []);
  const issues = collectAccountDeletionRuntimeReadinessIssues([
    ...readyRows({ function_execute: false }).slice(0, 2),
  ]).join("\n");
  assert.match(issues, /missing required function/);
  assert.match(issues, /function inventory is not exact/);
  assert.match(issues, /lacks effective EXECUTE/);
});

test("readiness validator pins the account-deletion audit authority bodies", () => {
  assert.deepEqual(
    Object.keys(ACCOUNT_DELETION_RUNTIME_SOURCE_SHA256).sort(),
    [
      "grainline_account_deletion_side_effect_complete(text,bigint,uuid)",
      "grainline_admin_audit_account_deletion_legacy_redaction_apply(text, bigint, uuid, text)",
      "grainline_admin_audit_account_deletion_redaction_apply(text, bigint, uuid, text)",
    ],
  );
  const rows = readyRows();
  const identity = Object.keys(ACCOUNT_DELETION_RUNTIME_SOURCE_SHA256)[0];
  const index = rows.findIndex((row) => row.function_identity === identity);
  rows[index] = { ...rows[index], source: "drifted" };
  assert.match(
    collectAccountDeletionRuntimeReadinessIssues(rows).join("\n"),
    /body drifted/u,
  );
  assert.deepEqual(
    collectAccountDeletionRuntimeReadinessIssues(
      readyRows(),
      { sourceGeneration: "preparation" },
    ),
    [],
  );
  assert.deepEqual(
    collectAccountDeletionRuntimeReadinessIssues(
      readyRows({}, "activated"),
      { sourceGeneration: "activated" },
    ),
    [],
  );
  assert.match(
    collectAccountDeletionRuntimeReadinessIssues(
      readyRows({}, "activated"),
      { sourceGeneration: "preparation" },
    ).join("\n"),
    /body drifted/u,
  );
  assert.match(
    collectAccountDeletionRuntimeReadinessIssues(
      readyRows(),
      { sourceGeneration: "activated" },
    ).join("\n"),
    /body drifted/u,
  );
  const activeRows = readyRows({}, "activated");
  const activeIndex = activeRows.findIndex(
    (row) => ACCOUNT_DELETION_RUNTIME_SOURCE_SHA256S[row.function_identity]?.length > 1,
  );
  activeRows[activeIndex] = { ...activeRows[activeIndex], source: "drifted active body" };
  assert.match(
    collectAccountDeletionRuntimeReadinessIssues(
      activeRows,
      { sourceGeneration: "activated" },
    ).join("\n"),
    /body drifted/u,
  );
});

test("readiness validator requires the regular-runtime media enqueue authority", () => {
  assert.deepEqual(
    collectAccountDeletionApplicationReadinessIssues(readyApplicationRows()),
    [],
  );
  const issues = collectAccountDeletionApplicationReadinessIssues([
    ...readyApplicationRows({ function_execute: false }),
  ]).join("\n");
  assert.match(issues, /lacks effective EXECUTE/u);
  assert.match(
    collectAccountDeletionApplicationReadinessIssues([]).join("\n"),
    /missing required application function/u,
  );
});

test("readiness validator requires enabled RLS and the exact worker policy", () => {
  assert.deepEqual(
    collectAccountDeletionActivationReadinessIssues(readyActivationRow),
    [],
  );
  assert.deepEqual(
    collectAccountDeletionActivationReadinessIssues(hardenedActivationRow),
    [],
  );
  assert.match(
    collectAccountDeletionActivationReadinessIssues({
      ...hardenedActivationRow,
      rls_forced: false,
    }).join("\n"),
    /worker policy drifted/u,
  );
  assert.match(
    collectAccountDeletionActivationReadinessIssues({
      ...readyActivationRow,
      rls_enabled: false,
      worker_policy_legacy_exact: false,
    }).join("\n"),
    /RLS is not enabled[\s\S]*worker policy drifted/u,
  );
});

test("readiness gate skips non-production builds without connecting", async () => {
  let constructed = false;
  class NeverClient {
    constructor() { constructed = true; }
  }
  assert.deepEqual(
    await verifyAccountDeletionRuntimeReadiness({
      env: { VERCEL: "1", VERCEL_ENV: "preview" },
      ClientImpl: NeverClient,
    }),
    { enforced: false, environment: "preview" },
  );
  assert.equal(constructed, false);
});

test("production readiness accepts the sealed activated worker generation read-only", async () => {
  const calls = [];
  class FixtureClient {
    constructor(config) {
      assert.equal(config.enableChannelBinding, true);
      assert.equal(config.ssl.rejectUnauthorized, true);
      assert.doesNotMatch(config.application_name, /password/u);
      this.application = config.application_name.includes("application");
    }
    async connect() { calls.push(this.application ? "application-connect" : "worker-connect"); }
    async query(sql, values) {
      calls.push(`${this.application ? "application" : "worker"}:${sql}`);
      if (/WITH expected/u.test(sql)) {
        if (this.application) {
          assert.deepEqual(values, [ACCOUNT_DELETION_APPLICATION_FUNCTIONS]);
          return { rows: readyApplicationRows() };
        }
        assert.deepEqual(values, [ACCOUNT_DELETION_RUNTIME_FUNCTIONS]);
        assert.doesNotMatch(sql, /FROM public\."AccountDeletionSideEffect"/u);
        return { rows: readyRows({}, "activated") };
      }
      if (/class\.relrowsecurity AS rls_enabled/u.test(sql)) {
        assert.equal(values.length, 2);
        return { rows: [hardenedActivationRow] };
      }
      if (this.application
        && /SELECT 1 FROM public\."AccountDeletionSideEffect" LIMIT 1/u.test(sql)) {
        const error = new Error("permission denied");
        error.code = "42501";
        throw error;
      }
      return { rows: [] };
    }
    async end() { calls.push(this.application ? "application-end" : "worker-end"); }
  }
  const result = await verifyAccountDeletionRuntimeReadiness({
    env: productionEnv,
    ClientImpl: FixtureClient,
  });
  assert.deepEqual(result, {
    enforced: true,
    environment: "production",
    role: "grainline_account_deletion_runtime",
    preparedFunctionCount: ACCOUNT_DELETION_RUNTIME_FUNCTIONS.length,
    applicationFunctionCount: 1,
    rlsEnabled: true,
    rlsForced: true,
    workerPolicyExercised: true,
    applicationDirectReadDenied: true,
    readOnly: true,
  });
  assert.ok(calls.some((call) => /worker:BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u.test(call)));
  assert.ok(calls.some((call) => /application:BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u.test(call)));
  assert.ok(calls.some((call) => /worker:SELECT 1 FROM public\."AccountDeletionSideEffect" LIMIT 1/u.test(call)));
  assert.ok(calls.some((call) => /application:SELECT 1 FROM public\."AccountDeletionSideEffect" LIMIT 1/u.test(call)));
  assert.ok(calls.some((call) => /application:ROLLBACK TO SAVEPOINT account_deletion_direct_denial/u.test(call)));
  assert.deepEqual(calls.slice(-2), ["application-end", "worker-end"]);
});

test("production readiness fails closed without exposing provider detail", async () => {
  class FixtureClient {
    constructor(config) { this.application = config.application_name.includes("application"); }
    async connect() {}
    async query(sql) {
      if (/WITH expected/u.test(sql)) {
        return {
          rows: this.application
            ? readyApplicationRows()
            : readyRows({ table_authority_supported: false }),
        };
      }
      if (/class\.relrowsecurity AS rls_enabled/u.test(sql)) {
        return { rows: [readyActivationRow] };
      }
      return { rows: [] };
    }
    async end() {}
  }
  await assert.rejects(
    verifyAccountDeletionRuntimeReadiness({ env: productionEnv, ClientImpl: FixtureClient }),
    /preparation is absent or authority drifted/u,
  );
});

test("production readiness fails closed when the media enqueue RPC is absent", async () => {
  class FixtureClient {
    constructor(config) { this.application = config.application_name.includes("application"); }
    async connect() {}
    async query(sql) {
      if (/WITH expected/u.test(sql)) {
        return { rows: this.application ? [] : readyRows() };
      }
      if (/class\.relrowsecurity AS rls_enabled/u.test(sql)) {
        return { rows: [readyActivationRow] };
      }
      return { rows: [] };
    }
    async end() {}
  }
  await assert.rejects(
    verifyAccountDeletionRuntimeReadiness({ env: productionEnv, ClientImpl: FixtureClient }),
    /preparation is absent or authority drifted/u,
  );
});
