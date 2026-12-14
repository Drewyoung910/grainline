import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { packageSwitches } from "../src/lib/packageStage.mjs";

import {
  privateTablePreparationReleaseIds,
  verifyPrivateTablePreparationSource,
} from "../scripts/private-table-preparation-catalog.mjs";
import {
  PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS,
  collectPrivateTableRuntimeReadinessIssues,
  privateTableRuntimeReadinessMigrationOverride,
  verifyPackageReadiness,
  verifyPrivateTableRuntimeReadiness,
} from "../scripts/private-table-preparation-runtime-readiness.mjs";
import {
  verifyPrivateTableRlsActivationSource,
} from "../scripts/private-table-rls-activation-catalog.mjs";

const RUNTIME_URL = "postgresql://grainline_app_runtime:runtime-password@ep-plain-river-aaqg8gj4-pooler.westus3.azure.neon.tech:5432/neondb?sslmode=verify-full&channel_binding=require";
const STAFF_URL = RUNTIME_URL.replace(
  "grainline_app_runtime:runtime-password",
  "grainline_staff_read_runtime:staff-password",
);
const productionEnv = Object.freeze({
  VERCEL: "1",
  VERCEL_ENV: "production",
  DATABASE_URL: RUNTIME_URL,
  ORDER_STAFF_READ_DATABASE_URL: STAFF_URL,
  RUNTIME_DB_ROLE: "grainline_app_runtime",
});

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

const sourceByIdentity = new Map(
  [
    "owner_social_verification_v1",
    "block_report_seller_faq_v1",
    "listing_domain_v1",
    "admin_audit_log_v1",
  ]
    .flatMap((selection) => privateTablePreparationReleaseIds(selection))
    .flatMap((releaseId) => {
      const verified = verifyPrivateTablePreparationSource(
        releaseId,
        process.cwd(),
        privateTableRuntimeReadinessMigrationOverride(releaseId),
      );
      return verified.release.functions.map((entry) => [
        `${entry.name}(${entry.arguments})`,
        verified.functionSources.get(entry.name),
      ]);
    }),
);
const deliverySql = readFileSync(join(
  process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR ?? "prisma/migrations",
  "20261212030000_correct_seller_delivery_readiness", "migration.sql",
), "utf8");
const deliveryState = "grainline_seller_owner_delivery_state(text)";
const completion = "grainline_seller_owner_onboarding_complete(text,text)";
for (const identity of [deliveryState, completion, "grainline_seller_owner_onboarding_state(text)"]) {
  const name = identity.split("(")[0];
  sourceByIdentity.set(identity, deliverySql.split("$" + name + "$")[1]);
}
const adminAuditActivation = verifyPrivateTableRlsActivationSource(
  "admin_audit_log_v1",
  process.cwd(),
);
const activatedSourceByIdentity = new Map(
  adminAuditActivation.release.functionChanges.inPlaceReplacements
    .filter((entry) => PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.some(
      (expected) => expected.identity === `${entry.name}(${entry.arguments})`,
    ))
    .map((entry) => [
      `${entry.name}(${entry.arguments})`,
      adminAuditActivation.activeFunctionSources.get(entry.name),
    ]),
);

function readyRows(expectedFunctions, expectedRole, sourceOverrides = new Map()) {
  return expectedFunctions.map((entry) => ({
    function_identity: entry.identity,
    current_user_name: expectedRole,
    session_user_name: expectedRole,
    database_name: "neondb",
    read_only: true,
    function_exists: true,
    function_execute: true,
    source: sourceOverrides.get(entry.identity) ?? sourceByIdentity.get(entry.identity),
  }));
}

test("private-table readiness catalog covers the exact reviewed preparation batch", () => {
  assert.ok(PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.length > 0);
  assert.equal(
    new Set(PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.map((entry) => entry.identity)).size,
    PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.length,
  );
  for (const entry of PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS) {
    assert.equal(sha256(sourceByIdentity.get(entry.identity)), entry.sourceSha256);
    assert.ok(["runtime", "staff"].includes(entry.executeRole));
  }
});

test("featured eligibility correction is accepted only with its reviewed body", () => {
  const identity = "grainline_seller_owner_featured_listing_toggle(text, text)";
  const expected = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter(entry => entry.identity === identity);
  assert.equal(expected.length, 1);
  const sql = readFileSync("prisma/migrations/20261201010000_correct_seller_featured_listing_eligibility/migration.sql", "utf8");
  const body = sql.split("$grainline_seller_owner_featured_listing_toggle$")[1];
  const role = "grainline_app_runtime";
  const rows = readyRows(expected, role, new Map([[identity, body]]));
  assert.deepEqual(collectPrivateTableRuntimeReadinessIssues(rows, expected, role), []);
  rows[0].source += " ";
  assert.deepEqual(collectPrivateTableRuntimeReadinessIssues(rows, expected, role), [`${identity} body drifted`]);
});

test("delivery consumers require both the owner read and the corrected completion body", () => {
  const role = "grainline_app_runtime";
  const expected = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter(
    (entry) => [deliveryState, completion].includes(entry.identity) && entry.executeRole === "runtime",
  );
  assert.equal(expected.length, 2);
  const rows = readyRows(expected, role, new Map([[completion, "predecessor"]]));
  rows.find(row => row.function_identity === deliveryState).function_exists = false;
  const issues = collectPrivateTableRuntimeReadinessIssues(rows, expected, role);
  assert.ok(issues.includes(deliveryState + " is absent or not executable"));
  assert.ok(issues.includes(completion + " body drifted"));
});

test("readiness issue collector rejects missing, wrong-role and drifted functions", () => {
  const expected = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter(
    (entry) => entry.executeRole === "runtime",
  );
  assert.deepEqual(
    collectPrivateTableRuntimeReadinessIssues(
      readyRows(expected, "grainline_app_runtime"),
      expected,
      "grainline_app_runtime",
    ),
    [],
  );
  const issues = collectPrivateTableRuntimeReadinessIssues(
    readyRows(expected.slice(1), "wrong_role").map((row, index) => (
      index === 0 ? { ...row, source: "drifted" } : row
    )),
    expected,
    "grainline_app_runtime",
  ).join("\n");
  assert.match(issues, /inventory is not exact/u);
  assert.match(issues, /database identity drifted/u);
  assert.match(issues, /body drifted/u);
  assert.match(issues, /missing required function/u);
});

test("readiness issue collector accepts only sealed activated AdminAuditLog bodies", () => {
  const expected = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter(
    (entry) => entry.executeRole === "runtime",
  );
  const activatedRows = readyRows(
    expected,
    "grainline_app_runtime",
    activatedSourceByIdentity,
  );
  assert.deepEqual(
    collectPrivateTableRuntimeReadinessIssues(
      activatedRows,
      expected,
      "grainline_app_runtime",
    ),
    [],
    "coherent activated sources were rejected",
  );

  for (const [identity, activatedSource] of activatedSourceByIdentity) {
    const rows = readyRows(
      expected,
      "grainline_app_runtime",
      activatedSourceByIdentity,
    );
    const index = rows.findIndex((row) => row.function_identity === identity);
    assert.notEqual(index, -1, `${identity} runtime readiness fixture is absent`);
    rows[index] = { ...rows[index], source: `${activatedSource}\n-- drift` };
    assert.match(
      collectPrivateTableRuntimeReadinessIssues(
        rows,
        expected,
        "grainline_app_runtime",
      ).join("\n"),
      /body drifted/u,
    );
  }
  const mixedRows = readyRows(expected, "grainline_app_runtime");
  const [activatedIdentity, activatedSource] = activatedSourceByIdentity.entries().next().value;
  const mixedIndex = mixedRows.findIndex(
    (row) => row.function_identity === activatedIdentity,
  );
  mixedRows[mixedIndex] = { ...mixedRows[mixedIndex], source: activatedSource };
  assert.match(
    collectPrivateTableRuntimeReadinessIssues(
      mixedRows,
      expected,
      "grainline_app_runtime",
    ).join("\n"),
    /body generation is not coherent/u,
  );
});

test("readiness gate skips non-production builds without connecting", async () => {
  let constructed = false;
  class NeverClient {
    constructor() { constructed = true; }
  }
  assert.deepEqual(
    await verifyPrivateTableRuntimeReadiness({
      env: { VERCEL: "1", VERCEL_ENV: "preview" },
      ClientImpl: NeverClient,
    }),
    { enforced: false, environment: "preview" },
  );
  assert.equal(constructed, false);
});

test("draft-only staff controls cannot ship enabled", async () => {
  for (const [name, value] of Object.entries({
    ADMIN_MARKETPLACE_COHORT_ENABLED: "true", ADMIN_REFUND_WORKLOAD_ENABLED: "true",
    ADMIN_REFUND_COMPARISON: "test", POSTAGE_REHEARSAL: "1",
  })) {
    await assert.rejects(verifyPrivateTableRuntimeReadiness({
      env: { ...productionEnv, [name]: value },
      ClientImpl: class { constructor() { assert.fail("connected before checking drafts"); } },
    }), /draft-only staff tools/);
  }
});

test("production readiness accepts sealed activated runtime bodies read-only", async () => {
  let repairedCart = true;
  let packageReady = true;
  const calls = [];
  class FixtureClient {
    constructor(config) {
      assert.equal(config.enableChannelBinding, true);
      assert.equal(config.ssl.rejectUnauthorized, true);
      this.staff = config.application_name.includes("staff");
    }
    async connect() { calls.push(this.staff ? "staff-connect" : "runtime-connect"); }
    async query(sql, values) {
      calls.push(`${this.staff ? "staff" : "runtime"}:${sql}`);
      if (sql.includes("grainline_package_seed")) {
        assert.deepEqual(values, ["neondb_owner"]);
        return { rows: [{ ready: packageReady }] };
      }
      if (sql.includes("grainline_stripe_checkout_order_create")) {
        assert.deepEqual(values, ["neondb_owner"]);
        return { rows: [{ digest: repairedCart
          ? "ec5ec2a2a11c92db22648d1a3fbf8bae5fe04b5c113596a6a49eddbf4cd78742"
          : "10593d084718b4a5d33c12ce17c5d49bab65602d9ed547747c5a6c47e27add69" }] };
      }
      if (sql.includes("grainline_refund_inspection_begin")) {
        assert.deepEqual(values, ["neondb_owner", null]);
        return { rows: [{ ready: true }] };
      }
      if (/WITH expected/u.test(sql)) {
        const role = this.staff
          ? "grainline_staff_read_runtime"
          : "grainline_app_runtime";
        const expected = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter(
          (entry) => entry.executeRole === (this.staff ? "staff" : "runtime"),
        );
        assert.deepEqual(values, [expected.map((entry) => entry.identity)]);
        return {
          rows: readyRows(expected, role, activatedSourceByIdentity),
        };
      }
      return { rows: [] };
    }
    async end() { calls.push(this.staff ? "staff-end" : "runtime-end"); }
  }
  const runtimeCount = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter(
    (entry) => entry.executeRole === "runtime",
  ).length;
  const staffCount = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.length - runtimeCount;
  assert.deepEqual(
    await verifyPrivateTableRuntimeReadiness({
      env: productionEnv,
      ClientImpl: FixtureClient,
    }),
    {
      enforced: true,
      environment: "production",
      releaseSelections: [
        "owner_social_verification_v1",
        "block_report_seller_faq_v1",
        "listing_domain_v1",
        "admin_audit_log_v1",
      ],
      runtimeFunctionCount: runtimeCount,
      staffFunctionCount: staffCount,
      readOnly: true,
    },
  );
  assert.ok(calls.some((call) => call.includes("runtime:BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")));
  assert.ok(calls.some((call) => call.includes("staff:BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")));
  assert.equal(calls.filter(call => call.includes("grainline_refund_inspection_begin")).length, 2);
  assert.deepEqual(calls.slice(-2), ["staff:COMMIT", "staff-end"]);
  assert.equal(calls.filter(call => call.includes("grainline_stripe_checkout_order_create")).length, 2);
  assert.equal(calls.filter(call => call.includes("grainline_package_seed")).length, 2);
  packageReady = false;
  await assert.rejects(verifyPrivateTableRuntimeReadiness({
    env: productionEnv, ClientImpl: FixtureClient,
  }), /readiness gate stopped/);
  assert.deepEqual(calls.slice(-2), ["runtime:ROLLBACK", "runtime-end"]);
  packageReady = true;
  repairedCart = false;
  await assert.rejects(verifyPrivateTableRuntimeReadiness({
    env: productionEnv, ClientImpl: FixtureClient,
  }), /readiness gate stopped/);
  assert.deepEqual(calls.slice(-2), ["runtime:ROLLBACK", "runtime-end"]);
});

test("production readiness fails closed when a reviewed function is absent", async () => {
  class FixtureClient {
    constructor(config) { this.staff = config.application_name.includes("staff"); }
    async connect() {}
    async query(sql) {
      if (/WITH expected/u.test(sql)) return { rows: [] };
      return { rows: [] };
    }
    async end() {}
  }
  await assert.rejects(
    verifyPrivateTableRuntimeReadiness({
      env: productionEnv,
      ClientImpl: FixtureClient,
    }),
    /preparation is absent or authority drifted/u,
  );
});

test("the shipping stage controls feature availability", () => {
  assert.throws(() => packageSwitches("unknown"), /Unknown shipping release stage/);
  for (const stage of ["legacy", "prepared", "active", "paused"]) {
    const switches = packageSwitches(stage);
    assert.equal(switches.PACKAGE_FULFILLMENT, stage !== "legacy");
    assert.equal(switches.PER_UNIT_SHIPPING, stage === "active");
    assert.equal(switches.PACKAGE_QUOTES_PAUSED, stage === "paused");
  }
});

test("package inspection needs exactly one positive result", async () => {
  for (const rows of [[], [{ ready: false }], [{ ready: null }], [{ ready: true }, { ready: true }]]) {
    await assert.rejects(verifyPackageReadiness({ query: async () => ({ rows }) }, "ci"),
      /readiness gate stopped/);
  }
});
