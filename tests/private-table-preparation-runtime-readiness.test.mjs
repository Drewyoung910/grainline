import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  privateTablePreparationReleaseIds,
  verifyPrivateTablePreparationSource,
} from "../scripts/private-table-preparation-catalog.mjs";
import {
  PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS,
  collectPrivateTableRuntimeReadinessIssues,
  privateTableRuntimeReadinessMigrationOverride,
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

test("production readiness accepts sealed activated runtime bodies read-only", async () => {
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
  assert.deepEqual(calls.slice(-2), ["staff:COMMIT", "staff-end"]);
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
