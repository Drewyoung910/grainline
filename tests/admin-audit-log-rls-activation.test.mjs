import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

import {
  privateTableRlsActivation,
  verifyPrivateTableRlsActivationSource,
} from "../scripts/private-table-rls-activation-catalog.mjs";
import {
  functionSourceFromMigration,
  verifyPrivateTablePreparationSource,
} from "../scripts/private-table-preparation-catalog.mjs";
import {
  REVIEWED_MANUALLY_APPLIED_MIGRATIONS,
} from "../scripts/reviewed-manually-applied-migrations.mjs";

const releaseId = "admin_audit_log_v1";

test("AdminAuditLog activation is policyless and removes all direct authority", () => {
  const release = privateTableRlsActivation(releaseId);
  const verified = verifyPrivateTableRlsActivationSource(releaseId);
  const migration = readFileSync(verified.migrationPath, "utf8");

  assert.equal(release.table, "AdminAuditLog");
  assert.equal(release.mode, "policyless_combined_enable_force");
  assert.deepEqual(release.policies, []);
  assert.deepEqual(release.predecessorRuntimePrivileges, [
    "SELECT", "INSERT", "UPDATE", "DELETE",
  ]);
  assert.deepEqual(release.activatedRuntimePrivileges, []);
  assert.deepEqual(release.activatedStaffPrivileges, []);
  assert.deepEqual(release.activatedAccountDeletionPrivileges, []);
  assert.deepEqual(release.activatedPublicPrivileges, []);
  assert.deepEqual(release.companionAuthority.activatedPrivileges, [
    "SELECT", "INSERT", "DELETE",
  ]);
  assert.equal(release.companionAuthority.predecessorPolicies.length, 1);
  assert.equal(release.companionAuthority.activatedPolicies.length, 3);
  assert.deepEqual(
    release.functionChanges.inPlaceReplacements.map((entry) => entry.name),
    [
      "grainline_account_deletion_side_effect_complete",
      "grainline_admin_audit_account_deletion_candidates",
      "grainline_admin_audit_account_deletion_redaction_plans_enqueue",
      "grainline_admin_audit_account_deletion_redaction_apply",
    ],
  );
  assert.deepEqual(
    release.functionChanges.additions,
    [{
      name: "grainline_admin_audit_redaction_json_transition_safe",
      arguments: "jsonb, jsonb",
      executeRole: "none",
      securityDefiner: false,
      volatility: "i",
    }],
  );
  assert.equal(release.preparation.functions.length, 16);
  assert.equal(release.preparation.retainedFunctions.length, 23);
  assert.deepEqual(
    release.reviewedSuccessorFunctions.map((entry) => ({
      identity: `${entry.name}(${entry.arguments})`,
      executeRole: entry.executeRole,
      sourceMd5: entry.sourceMd5,
    })),
    [
      {
        identity: "grainline_seller_staff_listing_review_transition(text, text, text, text, timestamp without time zone)",
        executeRole: "staff",
        sourceMd5: "b5d1b63fea0f7e56b366a9e80e9f38e4",
      },
      {
        identity: "grainline_seller_staff_listing_remove_transition(text, text, text, timestamp without time zone)",
        executeRole: "staff",
        sourceMd5: "2b657d81f4f84053e10781018a80eef6",
      },
      {
        identity: "grainline_seller_staff_listing_undo_transition(text, text, text)",
        executeRole: "staff",
        sourceMd5: "6dcbda0ca1fda2f0be64d674ac397168",
      },
    ],
  );
  assert.equal(verified.migrationDigest, release.migrationSha256);
  assert.equal(
    REVIEWED_MANUALLY_APPLIED_MIGRATIONS.get(release.migration),
    release.migrationSha256,
  );
  assert.equal(verified.rollbackDigest, release.rollbackSha256);
  assert.match(
    migration,
    /LOCK TABLE public\."AdminAuditLog", public\."AccountDeletionSideEffect"\s+IN ACCESS EXCLUSIVE MODE/u,
  );
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/u);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/u);
  assert.match(
    migration,
    /FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime,\s+grainline_account_deletion_runtime/u,
  );
  assert.equal((migration.match(/\bCREATE POLICY\b/gu) ?? []).length, 3);
  assert.match(
    migration,
    /DROP POLICY "AccountDeletionSideEffect_account_deletion_runtime_all"/u,
  );
  assert.match(
    migration,
    /GRANT SELECT, INSERT, DELETE\s+ON TABLE public\."AccountDeletionSideEffect"\s+TO grainline_account_deletion_runtime/u,
  );
  assert.doesNotMatch(
    migration,
    /GRANT SELECT, INSERT, UPDATE, DELETE\s+ON TABLE public\."AccountDeletionSideEffect"/u,
  );
  assert.doesNotMatch(migration, /DROP\s+(?:TABLE|COLUMN|FUNCTION|TRIGGER)/iu);
});

test("AdminAuditLog activation seals the table, trigger, and every function", () => {
  const verified = verifyPrivateTableRlsActivationSource(releaseId);
  const migration = readFileSync(verified.migrationPath, "utf8");

  for (const marker of [
    "AdminAuditLog columns drifted",
    "AdminAuditLog constraints drifted",
    "AdminAuditLog indexes drifted",
    "AdminAuditLog trigger inventory drifted",
    "AdminAuditLog has an unreviewed function reader or writer",
  ]) {
    assert.match(migration, new RegExp(marker, "u"));
  }
  for (const entry of [
    ...verified.preparation.release.functions,
    ...verified.preparation.release.retainedFunctions,
    ...verified.release.reviewedSuccessorFunctions,
  ]) {
    assert.match(migration, new RegExp(`public\\.${entry.name}\\(`, "u"));
  }
  assert.match(
    migration,
    /reviewed successor function posture drifted/u,
  );
  assert.match(
    migration,
    /COALESCE\(\s*pg_catalog\.to_regprocedure\('public\.grainline_seller_staff_listing_review_transition\(text,text,text,text,timestamp without time zone\)'/u,
  );
  assert.match(
    migration,
    /COALESCE\(\s*pg_catalog\.to_regprocedure\('public\.grainline_seller_staff_listing_remove_transition/u,
  );
  const listingPreparation = verifyPrivateTablePreparationSource(
    "listing_domain_v1",
  );
  for (const entry of verified.release.reviewedSuccessorFunctions) {
    assert.equal(
      createHash("md5")
        .update(listingPreparation.functionSources.get(entry.name), "utf8")
        .digest("hex"),
      entry.sourceMd5,
      `${entry.name} successor source drifted`,
    );
  }
});

test("AdminAuditLog activation admits only monotonic JSON redaction transitions", async () => {
  const migration = readFileSync(
    "prisma/migrations/20261102020000_activate_admin_audit_log_rls/migration.sql",
    "utf8",
  );
  const functionStart = migration.indexOf(
    "CREATE FUNCTION public.grainline_admin_audit_redaction_json_transition_safe(",
  );
  const functionEndMarker =
    "$grainline_admin_audit_redaction_json_transition_safe$;";
  const functionEnd = migration.indexOf(functionEndMarker, functionStart)
    + functionEndMarker.length;
  assert.notEqual(functionStart, -1, "redaction transition helper is absent");
  assert.equal(
    functionEnd >= functionEndMarker.length,
    true,
    "redaction transition helper body is incomplete",
  );

  const database = new PGlite();
  try {
    await database.exec(migration.slice(functionStart, functionEnd));
    const cases = [
      {
        label: "nested and partial text redaction",
        before: { nested: { email: "contact alice@example.com now" } },
        after: {
          nested: {
            email: "contact [deleted account] now",
            redactedForAccountDeletion: true,
          },
          redactedForAccountDeletion: true,
        },
        expected: true,
      },
      {
        label: "direct-reference marker",
        before: { retained: 1 },
        after: { retained: 1, redactedForAccountDeletion: true },
        expected: true,
      },
      {
        label: "scalar wrapper",
        before: "alice@example.com",
        after: {
          value: "[deleted account]",
          redactedForAccountDeletion: true,
        },
        expected: true,
      },
      {
        label: "field deletion",
        before: { secret: "alice@example.com", retained: 1 },
        after: {
          secret: "[deleted account]",
          redactedForAccountDeletion: true,
        },
        expected: false,
      },
      {
        label: "unreviewed field addition",
        before: { secret: "alice@example.com" },
        after: {
          secret: "[deleted account]",
          added: true,
          redactedForAccountDeletion: true,
        },
        expected: false,
      },
      {
        label: "reordered retained text",
        before: "prefix-alice@example.com-suffix",
        after: "suffix-[deleted account]-prefix",
        expected: false,
      },
      {
        label: "zero-length replacement",
        before: "a",
        after: "[deleted account][deleted account]",
        expected: false,
      },
      {
        label: "array length change",
        before: ["alice@example.com", 1],
        after: ["[deleted account]"],
        expected: false,
      },
      {
        label: "non-text scalar change",
        before: { retained: 1 },
        after: { retained: 2, redactedForAccountDeletion: true },
        expected: false,
      },
    ];

    for (const entry of cases) {
      const result = await database.query(
        `SELECT public.grainline_admin_audit_redaction_json_transition_safe(
           $1::jsonb,
           $2::jsonb
         ) AS safe`,
        [JSON.stringify(entry.before), JSON.stringify(entry.after)],
      );
      assert.equal(result.rows[0]?.safe, entry.expected, entry.label);
    }
  } finally {
    await database.close();
  }
});

test("generic completion cannot erase an unapplied audit-redaction plan", async () => {
  const migration = readFileSync(
    "prisma/migrations/20261102020000_activate_admin_audit_log_rls/migration.sql",
    "utf8",
  );
  const functionStart = migration.indexOf(
    "CREATE OR REPLACE FUNCTION public.grainline_account_deletion_side_effect_complete(",
  );
  const functionEndMarker = "$grainline_account_deletion_side_effect_complete$;";
  const functionEnd = migration.indexOf(functionEndMarker, functionStart)
    + functionEndMarker.length;
  assert.notEqual(functionStart, -1, "generic completion replacement is absent");
  assert.equal(
    functionEnd >= functionEndMarker.length,
    true,
    "generic completion replacement body is incomplete",
  );

  const claimToken = "11111111-1111-4111-8111-111111111111";
  const database = new PGlite();
  try {
    await database.exec(`
      CREATE TABLE public."AccountDeletionSideEffect" (
        id text PRIMARY KEY,
        "userId" text NOT NULL,
        kind text NOT NULL,
        "dedupKey" text NOT NULL,
        payload jsonb NOT NULL DEFAULT '{}'::jsonb,
        status text NOT NULL,
        attempts integer NOT NULL DEFAULT 0,
        "claimGeneration" bigint NOT NULL DEFAULT 0,
        "claimToken" uuid,
        "processingStartedAt" timestamp(3) without time zone,
        "processedAt" timestamp(3) without time zone,
        "nextAttemptAt" timestamp(3) without time zone,
        "lastError" text,
        "createdAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await database.exec(migration.slice(functionStart, functionEnd));
    await database.query(
      `INSERT INTO public."AccountDeletionSideEffect" (
         id, "userId", kind, "dedupKey", payload, status,
         "claimGeneration", "claimToken", "processingStartedAt"
       ) VALUES
       ('ordinary', 'user-1', 'LOCAL_ANONYMIZE', 'ordinary', '{"safe":true}',
        'PROCESSING', 1, $1::uuid, CURRENT_TIMESTAMP),
       ('audit', 'user-1', 'AUDIT_REDACT', 'audit', '{"plan":"retained"}',
        'PROCESSING', 1, $1::uuid, CURRENT_TIMESTAMP)`,
      [claimToken],
    );

    const ordinary = await database.query(
      `SELECT public.grainline_account_deletion_side_effect_complete(
         'ordinary', 1, $1::uuid
       ) AS result`,
      [claimToken],
    );
    assert.equal(ordinary.rows[0]?.result, "completed");
    assert.deepEqual(
      (await database.query(
        `SELECT status, payload FROM public."AccountDeletionSideEffect"
          WHERE id='ordinary'`,
      )).rows[0],
      { status: "DONE", payload: {} },
    );

    const unappliedAudit = await database.query(
      `SELECT public.grainline_account_deletion_side_effect_complete(
         'audit', 1, $1::uuid
       ) AS result`,
      [claimToken],
    );
    assert.equal(unappliedAudit.rows[0]?.result, "superseded");
    assert.deepEqual(
      (await database.query(
        `SELECT status, payload FROM public."AccountDeletionSideEffect"
          WHERE id='audit'`,
      )).rows[0],
      { status: "PROCESSING", payload: { plan: "retained" } },
    );

    await database.query(
      `UPDATE public."AccountDeletionSideEffect"
          SET status='DONE', payload='{}'::jsonb,
              "processedAt"=CURRENT_TIMESTAMP,
              "processingStartedAt"=NULL
        WHERE id='audit'`,
    );
    const appliedAudit = await database.query(
      `SELECT public.grainline_account_deletion_side_effect_complete(
         'audit', 1, $1::uuid
       ) AS result`,
      [claimToken],
    );
    assert.equal(appliedAudit.rows[0]?.result, "already_completed");
    const wrongFence = await database.query(
      `SELECT public.grainline_account_deletion_side_effect_complete(
         'audit', 2, $1::uuid
       ) AS result`,
      [claimToken],
    );
    assert.equal(wrongFence.rows[0]?.result, "superseded");
  } finally {
    await database.close();
  }
});

test("AdminAuditLog redaction functions do not shadow metadata patch aliases", () => {
  const migration = readFileSync(
    "prisma/migrations/20261102020000_activate_admin_audit_log_rls/migration.sql",
    "utf8",
  );
  assert.doesNotMatch(migration, /\bpatch record;/u);
  assert.doesNotMatch(migration, /\bFOR patch IN\b/u);
  assert.equal((migration.match(/\bmetadata_patch record;/gu) ?? []).length, 2);
  assert.equal((migration.match(/\bFOR metadata_patch IN\b/gu) ?? []).length, 2);
});

test("AdminAuditLog rollback restores predecessor CRUD before disabling RLS", () => {
  const verified = verifyPrivateTableRlsActivationSource(releaseId);
  const rollback = readFileSync(verified.rollbackPath, "utf8");
  const predecessor = readFileSync(
    "prisma/migrations/20261011170000_prepare_account_deletion_side_effect_claim_fence/migration.sql",
    "utf8",
  );
  const grant = rollback.indexOf(
    'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."AdminAuditLog"',
  );
  const noForce = rollback.indexOf(
    'ALTER TABLE public."AdminAuditLog" NO FORCE ROW LEVEL SECURITY',
  );
  const disable = rollback.indexOf(
    'ALTER TABLE public."AdminAuditLog" DISABLE ROW LEVEL SECURITY',
  );

  assert.equal(grant >= 0, true);
  assert.equal(grant < noForce, true);
  assert.equal(noForce < disable, true);
  assert.match(
    rollback,
    /CREATE POLICY "AccountDeletionSideEffect_account_deletion_runtime_all"[\s\S]*FOR ALL[\s\S]*USING \(true\)[\s\S]*WITH CHECK \(true\)/u,
  );
  assert.match(
    rollback,
    /GRANT SELECT, INSERT, UPDATE, DELETE\s+ON TABLE public\."AccountDeletionSideEffect"\s+TO grainline_account_deletion_runtime/u,
  );
  assert.doesNotMatch(rollback, /migrate resolve --rolled-back/u);
  assert.match(rollback, /new reviewed forward migration with a new name/u);
  assert.match(
    rollback,
    /DROP FUNCTION public\.grainline_admin_audit_redaction_json_transition_safe\(/u,
  );
  assert.equal(
    functionSourceFromMigration(
      rollback,
      "grainline_account_deletion_side_effect_complete",
    ),
    functionSourceFromMigration(
      predecessor,
      "grainline_account_deletion_side_effect_complete",
    ),
  );
  assert.match(rollback, /grainline_admin_audit_rollback_function_preflight/u);
  assert.match(rollback, /grainline_admin_audit_rollback_function_postflight/u);
  assert.match(
    rollback,
    /REVOKE ALL ON FUNCTION\s+public\.grainline_account_deletion_side_effect_complete\(text, bigint, uuid\)[\s\S]*FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime,[\s\S]*grainline_account_deletion_runtime/u,
  );
  assert.match(
    rollback,
    /GRANT EXECUTE ON FUNCTION\s+public\.grainline_account_deletion_side_effect_complete\(text, bigint, uuid\)[\s\S]*TO grainline_account_deletion_runtime/u,
  );
  assert.doesNotMatch(rollback, /DROP\s+(?:TABLE|COLUMN|TRIGGER)/iu);
});

test("AccountDeletionSideEffect hardened policies preserve only reviewed direct operations", () => {
  const verified = verifyPrivateTableRlsActivationSource(releaseId);
  const migration = readFileSync(verified.migrationPath, "utf8");

  assert.match(
    migration,
    /CREATE POLICY "AccountDeletionSideEffect_account_deletion_runtime_select"[\s\S]*FOR SELECT[\s\S]*USING \(true\)/u,
  );
  assert.match(
    migration,
    /CREATE POLICY "AccountDeletionSideEffect_account_deletion_runtime_insert"[\s\S]*kind = 'LOCAL_ANONYMIZE'[\s\S]*"dedupKey" = 'account-delete:local:' \|\| "userId"[\s\S]*payload = '\{\}'::jsonb[\s\S]*kind = 'STRIPE_REJECT'[\s\S]*payload - ARRAY/u,
  );
  assert.match(
    migration,
    /CREATE POLICY "AccountDeletionSideEffect_account_deletion_runtime_delete_done"[\s\S]*status = 'DONE'[\s\S]*"processedAt" IS NOT NULL[\s\S]*INTERVAL '90 days'/u,
  );
  assert.doesNotMatch(
    migration,
    /CREATE POLICY "AccountDeletionSideEffect_account_deletion_runtime_update/u,
  );
});

test("runtime provisioning recognizes only predecessor or exact activation", () => {
  const provisioning = readFileSync("scripts/provision-runtime-db-role.sql", "utf8");
  assert.match(
    provisioning,
    /AdminAuditLog RLS is partially or unexpectedly configured; refusing runtime-role provisioning/u,
  );
  assert.match(
    provisioning,
    /REVOKE ALL ON TABLE public\."AdminAuditLog" FROM PUBLIC, :"runtime_role"/u,
  );
  assert.match(
    provisioning,
    /relrowsecurity\s+AND relforcerowsecurity\s+AND policy_count = 3\s+AND hardened_exact_policy_count = 3\s+\) AS hardened_active/u,
  );
  for (const name of [
    "grainline_admin_audit_append",
    "grainline_admin_audit_undo_claim",
    "grainline_admin_audit_account_deletion_write_fence",
    "grainline_admin_audit_account_deletion_candidates",
    "grainline_admin_audit_account_deletion_redaction_plans_enqueue",
  ]) {
    assert.match(provisioning, new RegExp(`public\."${name}"\\(`, "u"));
  }
});
