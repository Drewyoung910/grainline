import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { orderStaffReadRoleProvisionTestPath } from "./helpers/isolated-test-source-paths.mjs";

const migration = readFileSync(
  process.env.USER_CLERK_LIFECYCLE_SYNC_MIGRATION_PATH?.trim()
    || "prisma/migrations/20261202020000_prepare_user_clerk_lifecycle_sync/migration.sql",
  "utf8",
);
const grantAudit = readFileSync("scripts/audit-runtime-db-grants.mjs", "utf8");
const runtimeProvision = readFileSync("scripts/provision-runtime-db-role.sql", "utf8");
// CI swaps in a historical staff script while older release guards run;
// the current one is then at ORDER_STAFF_READ_ROLE_PROVISION_TEST_PATH.
const staffProvision = readFileSync(orderStaffReadRoleProvisionTestPath(), "utf8");
const lifecycleAccess = readFileSync("src/lib/userClerkLifecycleSync.ts", "utf8");
const opsHealthRoute = readFileSync("src/app/api/cron/ops-health/route.ts", "utf8");

test("lifecycle repair and health grants survive global grant convergence", () => {
  for (const functionIdentity of [
    "grainline_user_clerk_lifecycle_repair_enqueue(text,text)",
    "grainline_user_clerk_lifecycle_health(timestamp without time zone)",
  ]) {
    assert.match(grantAudit, new RegExp(functionIdentity.replace(/[()]/gu, "\\$&"), "u"));
  }
  for (const source of [runtimeProvision, staffProvision]) {
    assert.match(source, /grainline_user_clerk_lifecycle_repair_enqueue"\(text, text\)/u);
    assert.match(source, /grainline_user_clerk_lifecycle_health"\(timestamp without time zone\)/u);
  }
});

test("ops health surfaces stale Clerk lifecycle claims without reclaiming them", () => {
  assert.match(
    lifecycleAccess,
    /export async function userClerkLifecycleHealthSummary[\s\S]*grainline_user_clerk_lifecycle_health/u,
  );
  assert.match(lifecycleAccess, /getOrderStaffReadClient\(\)/u);
  assert.match(lifecycleAccess, /staleClaimCount[\s\S]*overdueRetryCount/u);
  assert.match(opsHealthRoute, /userClerkLifecycleHealthSummary\(staleUserClerkLifecycleBefore\)/u);
  assert.match(opsHealthRoute, /userClerkLifecycleStaleClaimCount/u);
  assert.match(opsHealthRoute, /userClerkLifecycleOverdueRetryCount/u);
  assert.doesNotMatch(opsHealthRoute, /repairUserClerkLifecycle|reclaimUserClerkLifecycle/u);
});

test("lifecycle health reports stale claims without exposing the private table", async () => {
  assert.match(
    migration,
    /grainline_user_clerk_lifecycle_health[\s\S]*"staleClaimCount"[\s\S]*"overdueRetryCount"/u,
  );
  assert.match(
    migration,
    /GRANT EXECUTE ON FUNCTION[\s\S]*grainline_user_clerk_lifecycle_health[\s\S]*TO grainline_staff_read_runtime/u,
  );

  const database = new PGlite();
  try {
    await database.exec(`
      CREATE ROLE grainline_app_runtime LOGIN NOINHERIT NOBYPASSRLS;
      CREATE ROLE grainline_staff_read_runtime LOGIN NOINHERIT NOBYPASSRLS;
      CREATE TYPE public."Role" AS ENUM ('USER', 'EMPLOYEE', 'ADMIN');
      CREATE TABLE public."User" (
        id text PRIMARY KEY, "clerkId" text NOT NULL,
        role public."Role" NOT NULL DEFAULT 'USER',
        banned boolean NOT NULL DEFAULT false,
        "bannedBy" text, "bannedAt" timestamp(3), "deletedAt" timestamp(3)
      );
      CREATE TABLE public."AdminAuditLog" (
        id text PRIMARY KEY, "adminId" text NOT NULL, action text NOT NULL,
        "targetType" text NOT NULL, "targetId" text NOT NULL,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        undone boolean NOT NULL DEFAULT false
      );
      INSERT INTO public."User" (id, "clerkId", role, banned) VALUES
        ('admin', 'clerk_admin', 'ADMIN', false),
        ('target', 'clerk_target', 'USER', true);
      UPDATE public."User" SET "bannedBy" = 'admin', "bannedAt" = timestamp '2026-12-09 12:34:56.789'
        WHERE id = 'target';
      INSERT INTO public."AdminAuditLog" (
        id, "adminId", action, "targetType", "targetId"
      ) VALUES ('audit-ban', 'admin', 'BAN_USER', 'USER', 'target');
      UPDATE public."AdminAuditLog" SET metadata =
        '{"externalSyncVersion":1,"appliedBannedAt":"2026-12-09T12:34:56.789Z"}'::jsonb
        WHERE id = 'audit-ban';
      SET app.user_id = 'admin';
    `);
    const executableMigration = migration
      .replaceAll("IF SESSION_USER <> 'grainline_app_runtime' THEN", "IF false THEN")
      .replaceAll("IF SESSION_USER <> 'grainline_staff_read_runtime' THEN", "IF false THEN");
    await database.exec(executableMigration);
    await database.query(`
      SELECT public.grainline_user_clerk_lifecycle_enqueue(
        'admin', 'target', 'audit-ban', true
      )
    `);
    await database.query(`
      SELECT * FROM public.grainline_user_clerk_lifecycle_claim('target')
    `);
    await database.exec(`
      UPDATE public."UserClerkLifecycleSync"
         SET "processingStartedAt" = CURRENT_TIMESTAMP - interval '6 minutes'
       WHERE "userId" = 'target'
    `);
    const health = await database.query(`
      SELECT * FROM public.grainline_user_clerk_lifecycle_health(
        (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - interval '5 minutes'
      )
    `);
    assert.deepEqual(health.rows[0], {
      staleClaimCount: 1,
      overdueRetryCount: 0,
    });

    await database.exec(`
      UPDATE public."User"
         SET "deletedAt" = CURRENT_TIMESTAMP
       WHERE id = 'target'
    `);
    const deletedHealth = await database.query(`
      SELECT * FROM public.grainline_user_clerk_lifecycle_health(
        (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - interval '5 minutes'
      )
    `);
    assert.deepEqual(deletedHealth.rows[0], {
      staleClaimCount: 0,
      overdueRetryCount: 0,
    });
  } finally {
    await database.close();
  }
});
