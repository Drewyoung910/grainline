import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migrationPath =
  process.env.USER_CLERK_LIFECYCLE_SYNC_MIGRATION_PATH?.trim()
  || "prisma/migrations/20261202020000_prepare_user_clerk_lifecycle_sync/migration.sql";
const migration = readFileSync(migrationPath, "utf8");
const schema = readFileSync("prisma/schema.prisma", "utf8");
const worker = readFileSync("src/lib/userClerkLifecycleSync.ts", "utf8");
const ban = readFileSync("src/lib/ban.ts", "utf8");
const audit = readFileSync("src/lib/audit.ts", "utf8");
const repair = readFileSync("src/lib/banSideEffectRepair.ts", "utf8");
const cron = readFileSync("src/app/api/cron/ban-side-effects/route.ts", "utf8");
const opsHealth = readFileSync("src/app/api/cron/ops-health/route.ts", "utf8");
const realRoleProof = readFileSync(
  "tests/user-clerk-lifecycle-sync-postgres.test.mjs",
  "utf8",
);
const ci = readFileSync(".github/workflows/ci.yml", "utf8");

test("Clerk lifecycle sync is private, generation-fenced, and uses one worker", () => {
  assert.match(schema, /model UserClerkLifecycleSync \{/u);
  assert.match(
    migration,
    /"sourceAuditLogId" varchar\(191\) NOT NULL/u,
  );
  assert.match(
    migration,
    /CREATE INDEX "UserClerkLifecycleSync_pending_idx"/u,
  );
  for (const match of migration.matchAll(/(?:CONSTRAINT|CREATE INDEX)\s+"([^"]+)"/gu)) {
    assert.ok(Buffer.byteLength(match[1], "utf8") <= 63);
  }
  assert.match(
    migration,
    /ALTER TABLE public\."UserClerkLifecycleSync" FORCE ROW LEVEL SECURITY/u,
  );
  assert.doesNotMatch(migration, /CREATE POLICY/u);
  assert.match(
    migration,
    /SESSION_USER <> 'grainline_app_runtime'[\s\S]*grainline_user_clerk_lifecycle_enqueue/u,
  );
  assert.match(
    migration,
    /SESSION_USER <> 'grainline_staff_read_runtime'/u,
  );
  assert.match(
    migration,
    /grainline_user_clerk_lifecycle_repair_enqueue[\s\S]*audit\.undone = false[\s\S]*externalSyncVersion' = '1'/u,
  );
  assert.match(
    migration,
    /grainline_user_clerk_lifecycle_unban_convergence_enqueue[\s\S]*UNBAN_USER_CLERK_SYNC_REQUESTED[\s\S]*idempotentConvergence[\s\S]*desiredBanned/u,
  );
  assert.match(migration, /FOR UPDATE OF sync SKIP LOCKED/u);
  assert.match(migration, /AND sync\."claimToken" IS NULL/u);
  assert.doesNotMatch(
    migration,
    /"processingStartedAt" <= now_utc - interval/u,
  );
  assert.match(migration, /WHEN result = 'superseded' THEN now_utc/u);
  assert.match(worker, /banClerkUserAndRevokeSessions\(claim\.clerkId\)/u);
  assert.match(worker, /unbanClerkUser\(claim\.clerkId\)/u);
  assert.match(worker, /completeUserClerkLifecycleSync\(claim\)/u);
  assert.match(worker, /failUserClerkLifecycleSync\(claim, error\)/u);
  assert.match(worker, /isDefinitiveUserClerkLifecycleProviderRejection/u);
  assert.match(worker, /claimHeldForReview: !definitiveRejection/u);
  assert.match(ban, /enqueueUserClerkLifecycleSync/u);
  assert.match(ban, /processUserClerkLifecycleSyncBatch/u);
  assert.match(audit, /enqueueUserClerkLifecycleSync/u);
  assert.match(audit, /sourceAuditLogId: undoAuditLogId/u);
  assert.ok(
    audit.indexOf("await userStaffUnbanApply(tx")
      < audit.indexOf("sourceAuditLogId: undoAuditLogId"),
    "undo must update the local user before enqueuing the matching provider state",
  );
  assert.doesNotMatch(ban, /banClerkUserAndRevokeSessions/u);
  assert.doesNotMatch(ban, /await unbanClerkUser\(/u);
  assert.doesNotMatch(audit, /await unbanClerkUser\(/u);
  assert.doesNotMatch(repair, /banClerkUserAndRevokeSessions/u);
  assert.match(repair, /enqueueBanRepairUserClerkLifecycleSync/u);
  assert.match(cron, /processUserClerkLifecycleSyncBatch/u);
  assert.match(cron, /USER_CLERK_LIFECYCLE_BATCH_SIZE = 10/u);
  assert.match(cron, /LEGACY_BAN_REPAIR_BATCH_SIZE = 10/u);
  assert.match(cron, /const failed = lifecycle\.failed \+ legacy\.failed/u);
  assert.match(opsHealth, /userClerkLifecycleHealthSummary/u);
  assert.match(opsHealth, /userClerkLifecycleStaleClaimCount/u);
  assert.match(opsHealth, /userClerkLifecycleOverdueRetryCount/u);
  assert.match(realRoleProof, /session_user AS login/u);
  assert.match(realRoleProof, /new pg\.Client/u);
  assert.match(realRoleProof, /requires isolated staff runtime/u);
  assert.match(realRoleProof, /requires ordinary runtime/u);
  assert.equal(
    [...ci.matchAll(
      /node --test tests\/user-clerk-lifecycle-sync-postgres\.test\.mjs/gu,
    )].length,
    2,
    "both PostgreSQL 16 and 17 must exercise the separate login proof",
  );
  assert.match(
    ci,
    /Prove User Clerk lifecycle split through real PostgreSQL 16 logins/u,
  );
  assert.match(
    ci,
    /Prove User Clerk lifecycle split through real PostgreSQL 17 logins/u,
  );
});

test("newer desired state waits for the active claim and then wins", async () => {
  const database = new PGlite();
  try {
    await database.exec(`
      CREATE ROLE grainline_app_runtime LOGIN NOINHERIT NOBYPASSRLS;
      CREATE ROLE grainline_staff_read_runtime LOGIN NOINHERIT NOBYPASSRLS;
      CREATE TYPE public."Role" AS ENUM ('USER', 'EMPLOYEE', 'ADMIN');
      CREATE TABLE public."User" (
        id text PRIMARY KEY,
        "clerkId" text NOT NULL,
        role public."Role" NOT NULL DEFAULT 'USER',
        banned boolean NOT NULL DEFAULT false,
        "bannedBy" text, "bannedAt" timestamp(3),
        "deletedAt" timestamp(3)
      );
      CREATE TABLE public."AdminAuditLog" (
        id text PRIMARY KEY,
        "adminId" text NOT NULL,
        action text NOT NULL,
        "targetType" text NOT NULL,
        "targetId" text NOT NULL,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        undone boolean NOT NULL DEFAULT false
      );
      INSERT INTO public."User" (id, "clerkId", role) VALUES
        ('admin', 'clerk_admin', 'ADMIN'),
        ('target', 'clerk_target', 'USER');
      SET app.user_id = 'admin';
    `);

    // PGlite executes as its owner rather than opening separate direct-login
    // sessions. Keep the source role checks asserted above and neutralize only
    // those connection-identity branches in this disposable behavior proof.
    const executableMigration = migration
      .replaceAll("IF SESSION_USER <> 'grainline_app_runtime' THEN", "IF false THEN")
      .replaceAll("IF SESSION_USER <> 'grainline_staff_read_runtime' THEN", "IF false THEN");
    await database.exec(executableMigration);

    await database.exec(`
      UPDATE public."User" SET banned = true, "bannedBy" = 'admin',
        "bannedAt" = timestamp '2026-12-09 12:34:56.789' WHERE id = 'target';
      INSERT INTO public."AdminAuditLog" (
        id, "adminId", action, "targetType", "targetId", metadata
      ) VALUES (
        'audit-ban', 'admin', 'BAN_USER', 'USER', 'target',
        '{"externalSyncVersion":1,"appliedBannedAt":"2026-12-09T12:34:56.789Z"}'::jsonb
      );
    `);
    const firstEnqueue = await database.query(`
      SELECT public.grainline_user_clerk_lifecycle_enqueue(
        'admin', 'target', 'audit-ban', true
      ) AS generation
    `);
    assert.equal(firstEnqueue.rows[0].generation, 1);
    const duplicateEnqueue = await database.query(`
      SELECT public.grainline_user_clerk_lifecycle_enqueue(
        'admin', 'target', 'audit-ban', true
      ) AS generation
    `);
    assert.equal(duplicateEnqueue.rows[0].generation, 1);
    const repairEnqueue = await database.query(`
      SELECT public.grainline_user_clerk_lifecycle_repair_enqueue(
        'audit-ban', 'target'
      ) AS generation
    `);
    assert.equal(repairEnqueue.rows[0].generation, 1);

    const firstClaim = await database.query(`
      SELECT * FROM public.grainline_user_clerk_lifecycle_claim('target')
    `);
    assert.equal(firstClaim.rows[0].action, "process");
    assert.equal(firstClaim.rows[0].desiredBanned, true);
    assert.equal(firstClaim.rows[0].desiredGeneration, 1);
    const firstToken = firstClaim.rows[0].claimToken;
    // A partial claim with a token but no generation can never be completed.
    await assert.rejects(
      database.query(`UPDATE public."UserClerkLifecycleSync" SET "claimGeneration" = NULL
        WHERE "userId" = 'target'`),
      (error) => error.code === "23514",
    );

    await database.exec(`
      UPDATE public."User" SET banned = false WHERE id = 'target';
      INSERT INTO public."AdminAuditLog" (
        id, "adminId", action, "targetType", "targetId"
      ) VALUES ('audit-unban', 'admin', 'UNBAN_USER', 'USER', 'target');
    `);
    const secondEnqueue = await database.query(`
      SELECT public.grainline_user_clerk_lifecycle_enqueue(
        'admin', 'target', 'audit-unban', false
      ) AS generation
    `);
    assert.equal(secondEnqueue.rows[0].generation, 2);

    const blockedClaim = await database.query(`
      SELECT * FROM public.grainline_user_clerk_lifecycle_claim('target')
    `);
    assert.equal(blockedClaim.rows[0].action, "unavailable");
    const correlatedClaim = await database.query(`
      SELECT "sourceAuditLogId", "claimSourceAuditLogId"
        FROM public."UserClerkLifecycleSync"
       WHERE "userId" = 'target'
    `);
    assert.deepEqual(correlatedClaim.rows[0], {
      sourceAuditLogId: "audit-unban",
      claimSourceAuditLogId: "audit-ban",
    });

    const staleCompletion = await database.query(`
      SELECT public.grainline_user_clerk_lifecycle_complete(
        'target', 1, $1::uuid
      ) AS result
    `, [firstToken]);
    assert.equal(staleCompletion.rows[0].result, "superseded");

    const secondClaim = await database.query(`
      SELECT * FROM public.grainline_user_clerk_lifecycle_claim('target')
    `);
    assert.equal(secondClaim.rows[0].action, "process");
    assert.equal(secondClaim.rows[0].desiredBanned, false);
    assert.equal(secondClaim.rows[0].desiredGeneration, 2);
    const secondToken = secondClaim.rows[0].claimToken;

    const failed = await database.query(`
      SELECT public.grainline_user_clerk_lifecycle_fail(
        'target', 2, $1::uuid, 'provider unavailable'
      ) AS result
    `, [secondToken]);
    assert.equal(failed.rows[0].result, "failed");
    await database.exec(`
      UPDATE public."UserClerkLifecycleSync"
         SET "nextAttemptAt" = CURRENT_TIMESTAMP
       WHERE "userId" = 'target'
    `);

    const retryClaim = await database.query(`
      SELECT * FROM public.grainline_user_clerk_lifecycle_claim('target')
    `);
    assert.equal(retryClaim.rows[0].action, "process");
    assert.equal(retryClaim.rows[0].desiredGeneration, 2);
    assert.notEqual(retryClaim.rows[0].claimToken, secondToken);

    const completed = await database.query(`
      SELECT public.grainline_user_clerk_lifecycle_complete(
        'target', 2, $1::uuid
      ) AS result
    `, [retryClaim.rows[0].claimToken]);
    assert.equal(completed.rows[0].result, "completed");

    const finalState = await database.query(`
      SELECT "desiredBanned", "desiredGeneration", "appliedBanned",
             "appliedGeneration", "claimToken", "nextAttemptAt", "lastError"
        FROM public."UserClerkLifecycleSync"
       WHERE "userId" = 'target'
    `);
    assert.deepEqual(finalState.rows[0], {
      desiredBanned: false,
      desiredGeneration: 2,
      appliedBanned: false,
      appliedGeneration: 2,
      claimToken: null,
      nextAttemptAt: null,
      lastError: null,
    });

    const staleTokenResult = await database.query(`
      SELECT public.grainline_user_clerk_lifecycle_complete(
        'target', 2, $1::uuid
      ) AS result
    `, [secondToken]);
    assert.equal(staleTokenResult.rows[0].result, "superseded");
  } finally {
    await database.close();
  }
});

test("elapsed processing claims are never stolen automatically", async () => {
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
      INSERT INTO public."AdminAuditLog" VALUES
        ('audit-ban', 'admin', 'BAN_USER', 'USER', 'target');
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
    const first = await database.query(`
      SELECT * FROM public.grainline_user_clerk_lifecycle_claim('target')
    `);
    await database.exec(`
      UPDATE public."UserClerkLifecycleSync"
         SET "processingStartedAt" = CURRENT_TIMESTAMP - interval '6 minutes'
       WHERE "userId" = 'target'
    `);
    const unavailable = await database.query(`
      SELECT * FROM public.grainline_user_clerk_lifecycle_claim('target')
    `);
    assert.equal(unavailable.rows[0].action, "unavailable");
    const released = await database.query(`
      SELECT public.grainline_user_clerk_lifecycle_fail(
        'target', 1, $1::uuid, 'worker stopped before provider completion'
      ) AS result
    `, [first.rows[0].claimToken]);
    assert.equal(released.rows[0].result, "failed");
    await database.exec(`
      UPDATE public."UserClerkLifecycleSync"
         SET "nextAttemptAt" = CURRENT_TIMESTAMP
       WHERE "userId" = 'target'
    `);
    const retried = await database.query(`
      SELECT * FROM public.grainline_user_clerk_lifecycle_claim('target')
    `);
    assert.equal(retried.rows[0].action, "process");
    assert.equal(retried.rows[0].desiredGeneration, 1);
    assert.notEqual(retried.rows[0].claimToken, first.rows[0].claimToken);
  } finally {
    await database.close();
  }
});

test("a BAN_USER undo audit can enqueue the matching unban generation", async () => {
  const database = new PGlite();
  try {
    await database.exec(`
      CREATE ROLE grainline_app_runtime LOGIN NOINHERIT NOBYPASSRLS;
      CREATE ROLE grainline_staff_read_runtime LOGIN NOINHERIT NOBYPASSRLS;
      CREATE TYPE public."Role" AS ENUM ('USER', 'EMPLOYEE', 'ADMIN');
      CREATE TABLE public."User" (
        id text PRIMARY KEY,
        "clerkId" text NOT NULL,
        role public."Role" NOT NULL DEFAULT 'USER',
        banned boolean NOT NULL DEFAULT false,
        "bannedBy" text, "bannedAt" timestamp(3),
        "deletedAt" timestamp(3)
      );
      CREATE TABLE public."AdminAuditLog" (
        id text PRIMARY KEY,
        "adminId" text NOT NULL,
        action text NOT NULL,
        "targetType" text NOT NULL,
        "targetId" text NOT NULL,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        undone boolean NOT NULL DEFAULT false
      );
      INSERT INTO public."User" (id, "clerkId", role, banned) VALUES
        ('admin', 'clerk_admin', 'ADMIN', false),
        ('target', 'clerk_target', 'USER', false);
      INSERT INTO public."AdminAuditLog" (
        id, "adminId", action, "targetType", "targetId", metadata, undone
      ) VALUES
        ('audit-ban', 'other-admin', 'BAN_USER', 'USER', 'target', '{}'::jsonb, true),
        ('audit-undo', 'admin', 'UNDO_BAN_USER', 'USER', 'target',
         '{"originalActionId":"audit-ban"}'::jsonb, false);
      SET app.user_id = 'admin';
    `);
    const executableMigration = migration
      .replaceAll("IF SESSION_USER <> 'grainline_app_runtime' THEN", "IF false THEN")
      .replaceAll("IF SESSION_USER <> 'grainline_staff_read_runtime' THEN", "IF false THEN");
    await database.exec(executableMigration);

    const enqueued = await database.query(`
      SELECT public.grainline_user_clerk_lifecycle_enqueue(
        'admin', 'target', 'audit-undo', false
      ) AS generation
    `);
    assert.equal(enqueued.rows[0].generation, 1);

    await assert.rejects(
      database.query(`
        SELECT public.grainline_user_clerk_lifecycle_enqueue(
          'admin', 'target', 'audit-ban', false
        )
      `),
      /source audit is invalid/u,
    );
    await assert.rejects(
      database.query(`
        SELECT public.grainline_user_clerk_lifecycle_repair_enqueue(
          'audit-ban', 'target'
        )
      `),
      /repair source audit is invalid/u,
    );
  } finally {
    await database.close();
  }
});

test("an idempotent unban gets an honest purpose-bound convergence source", async () => {
  const database = new PGlite();
  try {
    await database.exec(`
      CREATE ROLE grainline_app_runtime LOGIN NOINHERIT NOBYPASSRLS;
      CREATE ROLE grainline_staff_read_runtime LOGIN NOINHERIT NOBYPASSRLS;
      CREATE TYPE public."Role" AS ENUM ('USER', 'EMPLOYEE', 'ADMIN');
      CREATE TABLE public."User" (
        id text PRIMARY KEY,
        "clerkId" text NOT NULL,
        role public."Role" NOT NULL DEFAULT 'USER',
        banned boolean NOT NULL DEFAULT false,
        "bannedBy" text, "bannedAt" timestamp(3),
        "deletedAt" timestamp(3)
      );
      CREATE TABLE public."AdminAuditLog" (
        id text PRIMARY KEY,
        "adminId" text NOT NULL,
        action text NOT NULL,
        "targetType" text NOT NULL,
        "targetId" text NOT NULL,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        undone boolean NOT NULL DEFAULT false,
        "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO public."User" (id, "clerkId", role, banned) VALUES
        ('admin', 'clerk_admin', 'ADMIN', false),
        ('target', 'clerk_target', 'USER', false);
      SET app.user_id = 'admin';
    `);
    const executableMigration = migration
      .replaceAll("IF SESSION_USER <> 'grainline_app_runtime' THEN", "IF false THEN")
      .replaceAll("IF SESSION_USER <> 'grainline_staff_read_runtime' THEN", "IF false THEN");
    await database.exec(executableMigration);

    const enqueued = await database.query(`
      SELECT public.grainline_user_clerk_lifecycle_unban_convergence_enqueue(
        'admin', 'target'
      ) AS generation
    `);
    assert.equal(enqueued.rows[0].generation, 1);

    const request = await database.query(`
      SELECT id, action, metadata
        FROM public."AdminAuditLog"
       WHERE action = 'UNBAN_USER_CLERK_SYNC_REQUESTED'
    `);
    assert.equal(request.rows.length, 1);
    assert.match(request.rows[0].id, /^[0-9a-f-]{36}$/u);
    assert.equal(request.rows[0].action, "UNBAN_USER_CLERK_SYNC_REQUESTED");
    assert.deepEqual(request.rows[0].metadata, {
      actorKind: "staff",
      desiredBanned: false,
      idempotentConvergence: true,
    });

    const claim = await database.query(`
      SELECT * FROM public.grainline_user_clerk_lifecycle_claim('target')
    `);
    assert.equal(claim.rows[0].action, "process");
    assert.equal(claim.rows[0].desiredBanned, false);
    assert.equal(claim.rows[0].sourceAuditLogId, request.rows[0].id);
  } finally {
    await database.close();
  }
});
