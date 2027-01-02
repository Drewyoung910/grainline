import assert from "node:assert/strict";
import {
  previousNotificationCoreSource,
  reviewReplyNoticeSource,
  reviewReplyPreferencesSource,
  supportExportReaderSource,
  staffTicketReaderSource,
} from "./helpers/review-reply-preferences-source.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  functionSourceFromMigration,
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
const catalogName = "grainline_listing_public_catalog_page";
const catalogIdentity = `${catalogName}(jsonb, integer, integer)`;
const catalogBefore = sourceByIdentity.get(catalogIdentity);
const catalogCorrection = readFileSync(
  process.env.CATALOG_IN_STOCK_MIGRATION_PATH ||
    "prisma/migrations/20261228010000_correct_catalog_in_stock_availability/migration.sql",
  "utf8",
);
sourceByIdentity.set(catalogIdentity, functionSourceFromMigration(catalogCorrection, catalogName));
const featuredName = "grainline_seller_owner_featured_listing_toggle";
const featuredIdentity = `${featuredName}(text, text)`;
const featuredBefore = sourceByIdentity.get(featuredIdentity);
const migrationRoot = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
const featuredSql = readFileSync(
  `${migrationRoot}/20261231113000_retain_featured_listing_choices/migration.sql`,
  "utf8",
);
sourceByIdentity.set(featuredIdentity, functionSourceFromMigration(featuredSql, featuredName));
const replyValidator = "public.grainline_notification_preferences_valid(jsonb)";
const replyWriter = "public.grainline_user_owner_notification_preference_update(text, text, boolean)";
const preferenceSql = reviewReplyPreferencesSource();
const validatorBody = (sql) => sql
  .split('grainline_notification_preferences_valid"(preferences JSONB)')[1]
  .split("AS $$")[1].split("$$;")[0];
const preferenceBody = (sql) => functionSourceFromMigration(sql, "grainline_user_owner_notification_preference_update");
sourceByIdentity.set(replyValidator, validatorBody(preferenceSql));
sourceByIdentity.set(replyWriter, preferenceBody(preferenceSql));

const ticketIdentity = "public.grainline_support_request_staff_by_id(text)";
const ticketBody = staffTicketReaderSource().split("$staff_by_id$")[1];
sourceByIdentity.set(ticketIdentity, ticketBody);

const supportName = "grainline_support_request_owner_export";
const supportIdentity = `public.${supportName}()`;
sourceByIdentity.set(supportIdentity, functionSourceFromMigration(supportExportReaderSource(), supportName));

const coreName = "grainline_notification_create_core";
const socialName = "grainline_notification_create_social_event";
const reviewIdentity = (name) => `public.${name}(text, text, public."NotificationType", text, text, text)`;
const coreIdentity = reviewIdentity(coreName);
const socialIdentity = reviewIdentity(socialName);
sourceByIdentity.set(coreIdentity, functionSourceFromMigration(reviewReplyNoticeSource(), coreName));
sourceByIdentity.set(socialIdentity, functionSourceFromMigration(readFileSync(
  `${migrationRoot}/20260722051500_prepare_notification_rls/migration.sql`, "utf8",
), socialName));

const shopActions = [
  "grainline_admin_audit_append(text, text, text, text, text, jsonb)",
  "grainline_email_outbox_cancel_seller_broadcast(text)",
];
const shopSql = (name) => readFileSync(
  "docs/rls-drafts/shop-update-removal/" + name + ".sql", "utf8",
);
for (const identity of shopActions) {
  sourceByIdentity.set(identity, functionSourceFromMigration(shopSql("migration"), identity.split("(")[0]));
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
    reply_enum: true,
    function_execute: entry.identity !== coreIdentity,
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
        assert.match(sql, /pg_catalog\.pg_enum[\s\S]+enumlabel = 'REVIEW_REPLY'/u);
        if (!this.staff) expected.push({ identity: coreIdentity });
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

test("the corrected catalog build refuses a predecessor or any changed body", () => {
  const expected = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter(
    (entry) => entry.executeRole === "runtime",
  );
  const role = "grainline_app_runtime";
  const current = sourceByIdentity.get(catalogIdentity);
  assert.equal(typeof catalogBefore, "string");
  assert.notEqual(current, catalogBefore);
  assert.equal(sha256(catalogCorrection), "d429c45ec264c94fb1f519282433b2bd7f5968be553b6af8247b10eeb0d77e74");
  for (const source of [catalogBefore, current + "\n-- drift"]) {
    const rows = readyRows(expected, role, new Map([[catalogIdentity, source]]));
    assert.deepEqual(
      collectPrivateTableRuntimeReadinessIssues(rows, expected, role),
      [`${catalogIdentity} body drifted`],
    );
  }
});

test("shop removal requires both corrected functions and runtime execution", () => {
  const role = "grainline_app_runtime";
  const expected = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter(
    (entry) => shopActions.includes(entry.identity) && entry.executeRole === "runtime",
  );
  assert.equal(expected.length, 2);
  const rows = readyRows(expected, role);
  const issues = (values) => collectPrivateTableRuntimeReadinessIssues(values, expected, role);
  assert.deepEqual(issues(rows), []);
  for (const identity of shopActions) {
    const change = (override) => rows.map((row) => (
      row.function_identity === identity ? { ...row, ...override } : row
    ));
    const old = functionSourceFromMigration(shopSql("rollback"), identity.split("(")[0]);
    for (const source of [old, sourceByIdentity.get(identity) + " "]) {
      assert.deepEqual(issues(change({ source })), [`${identity} body drifted`]);
    }
    assert.deepEqual(issues(change({ function_execute: false })), [
      `${identity} is absent or not executable`,
    ]);
  }
});

test("runtime readiness requires the retained featured listing writer and its execute grant", () => {
  const expected = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter(
    (entry) => entry.identity === featuredIdentity,
  );
  assert.equal(expected.length, 1);
  assert.equal(expected[0].executeRole, "runtime");
  const role = "grainline_app_runtime";
  const [row] = readyRows(expected, role);
  const issues = (change) => collectPrivateTableRuntimeReadinessIssues(
    [{ ...row, ...change }], expected, role,
  );
  assert.deepEqual(issues({}), []);
  assert.deepEqual(expected[0].sourceSha256s, [sha256(row.source)]);
  assert.ok(featuredBefore);
  for (const source of [featuredBefore, row.source + " "]) {
    assert.deepEqual(issues({ source }), [`${featuredIdentity} body drifted`]);
  }
  assert.deepEqual(issues({ function_execute: false }), [
    `${featuredIdentity} is absent or not executable`,
  ]);
});

test("review reply preferences require the exact installed validator, writer and enum", () => {
  const role = "grainline_app_runtime";
  const previous = new Map([
    [replyValidator, validatorBody(readFileSync(
      `${migrationRoot}/20260531033000_prune_unsupported_email_preferences/migration.sql`, "utf8",
    ))],
    [replyWriter, preferenceBody(readFileSync(
      `${migrationRoot}/20261027030000_correct_email_eligibility_lock_order/migration.sql`, "utf8",
    ))],
  ]);
  const expected = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter((entry) => previous.has(entry.identity));
  assert.deepEqual(expected.map((entry) => entry.identity), [...previous.keys()]);
  const rows = readyRows(expected, role);
  const issues = (values) => collectPrivateTableRuntimeReadinessIssues(values, expected, role);
  assert.deepEqual(issues(rows), []);
  assert.deepEqual(issues([{ ...rows[0], reply_enum: false }, rows[1]]), ["review reply notification type is absent"]);
  for (const [i, entry] of expected.entries()) {
    assert.equal(entry.executeRole, "runtime");
    assert.deepEqual(entry.sourceSha256s, [sha256(rows[i].source)]);
    const change = (fields) => rows.map((row, index) => i === index ? { ...row, ...fields } : row);
    for (const source of [previous.get(entry.identity), rows[i].source + " "]) {
      assert.deepEqual(issues(change({ source })), [`${entry.identity} body drifted`]);
    }
    assert.deepEqual(issues(change({ function_execute: false })), [`${entry.identity} is absent or not executable`]);
  }
});

test("the reply sender, Support export and exact staff lookup require the reviewed installed bodies and execution rights", async () => {
  const social = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter((entry) => entry.identity === socialIdentity);
  assert.equal(social.length, 1);
  assert.equal(social[0].executeRole, "runtime");
  assert.deepEqual(social[0].sourceSha256s, [sha256(sourceByIdentity.get(socialIdentity))]);
  assert.ok(!PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.some((entry) => entry.identity.includes(coreName)));
  const oldCore = functionSourceFromMigration(previousNotificationCoreSource(), coreName);
  const retained = verifyPrivateTablePreparationSource(
    "admin_audit_log_v1",
    process.cwd(),
    privateTableRuntimeReadinessMigrationOverride("admin_audit_log_v1"),
  ).release.retainedFunctions
    .filter((entry) => entry.name === coreName);
  assert.equal(retained.length, 1);
  assert.equal(retained[0].sourceSha256, sha256(oldCore));
  assert.deepEqual(retained[0].executeRoles, []);
  assert.notEqual(sha256(oldCore), sha256(sourceByIdentity.get(coreIdentity)));

  async function reject(identity, fields) {
    const calls = [];
    class FixtureClient {
      async connect() {}
      async query(sql, [identities] = []) {
        calls.push(sql);
        if (!identities) return { rows: [] };
        const rows = readyRows(identities.map((item) => ({ identity: item })), "grainline_app_runtime");
        assert.ok(identities.includes(identity));
        return { rows: rows.map((row) => row.function_identity === identity ? { ...row, ...fields } : row) };
      }
      async end() {}
    }
    await assert.rejects(
      verifyPrivateTableRuntimeReadiness({ env: productionEnv, ClientImpl: FixtureClient }),
      /readiness gate stopped/u,
    );
    assert.equal(calls.at(-1), "ROLLBACK");
    assert.ok(!calls.includes("COMMIT"));
  }
  for (const fields of [
    { source: oldCore }, { source: sourceByIdentity.get(coreIdentity) + " " },
    { function_exists: false }, { function_execute: true }, { function_execute: null },
  ]) await reject(coreIdentity, fields);
  const ticket = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter((entry) => entry.identity === ticketIdentity);
  assert.equal(ticket.length, 1);
  assert.equal(ticket[0].executeRole, "runtime");
  assert.deepEqual(ticket[0].sourceSha256s, [sha256(ticketBody)]);
  for (const fields of [
    { source: ticketBody + " " }, { source: null }, { function_exists: false },
    { function_execute: false }, { function_execute: null },
  ]) await reject(ticketIdentity, fields);
  const support = PRIVATE_TABLE_RUNTIME_READINESS_FUNCTIONS.filter((entry) => entry.identity === supportIdentity);
  assert.equal(support.length, 1);
  assert.equal(support[0].executeRole, "runtime");
  const installed = sourceByIdentity.get(supportIdentity);
  assert.deepEqual(support[0].sourceSha256s, [sha256(installed)]);
  const original = functionSourceFromMigration(readFileSync(
    `${migrationRoot}/20261023050000_correct_support_request_email_reuse_privacy/migration.sql`, "utf8",
  ), supportName);
  assert.notEqual(original, installed);
  for (const fields of [
    { source: original }, { source: installed + " " }, { source: null },
    { function_exists: false }, { function_execute: false }, { function_execute: null },
  ]) await reject(supportIdentity, fields);
  await reject(socialIdentity, { function_execute: false });
  await reject(socialIdentity, { source: sourceByIdentity.get(socialIdentity) + " " });
});
