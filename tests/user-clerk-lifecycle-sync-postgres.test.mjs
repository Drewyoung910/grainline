import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import {
  assertUserClerkLifecycleCatalog,
  readUserClerkLifecycleCatalog,
  reviewedUserClerkLifecycleSource,
} from "../scripts/user-clerk-lifecycle-production-inspect.mjs";

const databaseUrl =
  process.env.USER_CLERK_LIFECYCLE_REAL_ROLE_PROOF_DATABASE_URL;
const RUNTIME_ROLE = "grainline_app_runtime";
const STAFF_ROLE = "grainline_staff_read_runtime";

function validateProofTarget(value) {
  const parsed = new URL(value);
  assert.ok(
    ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname),
    "lifecycle role proof refuses a non-loopback database",
  );
  assert.equal(parsed.username, "ci");
  assert.equal(parsed.pathname, "/grainline_ci");
  return parsed.toString();
}

function roleUrl(value, role, password) {
  const parsed = new URL(value);
  parsed.username = role;
  parsed.password = password;
  return parsed.toString();
}

// Use the same Prisma conversion of bigint, uuid, boolean and nullable columns
// as the app, with real logins. The only external calls are test doubles.
async function exerciseWorker({ safeUrl, runtimePassword, staffPassword, actorId, targetId, owner }) {
  const { PrismaClient, Prisma } = await import("@prisma/client");
  const connect = (role, password) => new PrismaClient({
    adapter: new PrismaPg({ connectionString: roleUrl(safeUrl, role, password) }),
  });
  const app = connect(RUNTIME_ROLE, runtimePassword);
  const staff = connect(STAFF_ROLE, staffPassword);
  let providerCalls = 0;
  const worker = loadWithStubs("src/lib/userClerkLifecycleSync.ts", {
    "@prisma/client": { Prisma },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => staff },
    "@/lib/emailOutboxSanitize": loadWithStubs("src/lib/emailOutboxSanitize.ts"),
    "@clerk/nextjs/errors": { isClerkAPIResponseError: (error) => error.status === 422 },
    "@/lib/clerkUserLifecycle": {
      unbanClerkUser: async (id) => {
        assert.equal(id, `clerk_${targetId}`);
        providerCalls++;
        if (providerCalls === 1) {
          throw Object.assign(new Error("bad user@example.com https://example.com/private"), { status: 422 });
        }
        if (providerCalls === 2) {
          // Another staff request commits while the first is at the provider.
          assert.equal(await request(), 6n);
          assert.equal((await worker.claimUserClerkLifecycleSync(targetId)).action, "unavailable");
        }
        if (providerCalls === 4) throw new Error("provider timeout");
      },
    },
  });
  const request = () => app.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_catalog.set_config('app.user_id', ${actorId}, true)`;
    return worker.enqueueUnbanConvergence(tx, { actorId, targetId });
  });
  const run = (expectedGeneration) => worker.processUserClerkLifecycleSyncBatch({
    targetUserId: targetId, take: 1, expectedGeneration,
  });
  try {
    assert.equal(await request(), 4n);
    const rejected = await run(4n);
    assert.equal(rejected.failed, 1);
    assert.equal(rejected.idleAction, null);
    const retry = await owner.query(
      `SELECT "lastError", "claimToken", "nextAttemptAt" > "updatedAt" AS delayed
         FROM public."UserClerkLifecycleSync" WHERE "userId" = $1`, [targetId],
    );
    assert.deepEqual(retry.rows, [{ lastError: "bad [email] [url]", claimToken: null, delayed: true }]);
    assert.equal(await request(), 5n);
    assert.equal((await run(5n)).superseded, 1);
    assert.equal((await run(6n)).completed, 1);
    assert.equal((await run(6n)).idleAction, "done");
    assert.equal((await run(5n)).superseded, 1);
    assert.equal(await request(), 7n);
    assert.equal((await run(7n)).failed, 1);
    assert.equal(await request(), 8n);
    assert.equal((await run(8n)).idleAction, "unavailable");
    assert.equal(providerCalls, 4);
    const held = await owner.query(
      `SELECT "claimGeneration", "desiredGeneration", "appliedGeneration", "claimToken" IS NOT NULL AS held
         FROM public."UserClerkLifecycleSync" WHERE "userId" = $1`, [targetId],
    );
    assert.deepEqual(held.rows, [{
      claimGeneration: "7", desiredGeneration: "8", appliedGeneration: "6", held: true,
    }]);
  } finally {
    await Promise.all([app.$disconnect(), staff.$disconnect()]);
  }
}

async function expectSqlState(promise, code, message = null) {
  await assert.rejects(
    promise,
    (error) =>
      error?.code === code &&
      (message === null || message.test(error.message ?? "")),
  );
}

test(
  "User Clerk lifecycle split holds through separate runtime and staff logins",
  { skip: !databaseUrl },
  async () => {
    const safeUrl = validateProofTarget(databaseUrl);
    const suffix = randomUUID().replaceAll("-", "");
    const adminId = `ci_lifecycle_admin_${suffix}`;
    const undoAdminId = `ci_lifecycle_undo_admin_${suffix}`;
    const targetId = `ci_lifecycle_target_${suffix}`;
    const auditId = `ci_lifecycle_audit_${suffix}`;
    const runtimePassword = `ci_${randomUUID().replaceAll("-", "")}`;
    const staffPassword = `ci_${randomUUID().replaceAll("-", "")}`;
    const owner = new pg.Client({
      connectionString: safeUrl,
      connectionTimeoutMillis: 5_000,
    });
    let runtime;
    let staff;
    let sourceAuditId = null;
    let undoAuditId = null;
    let testError = null;
    let cleanupError = null;

    await owner.connect();
    try {
      assert.deepEqual(
        (
          await owner.query(`
            SELECT current_user AS actor, session_user AS login,
                   current_database() AS database
          `)
        ).rows[0],
        { actor: "ci", login: "ci", database: "grainline_ci" },
      );

      const reviewedSource = reviewedUserClerkLifecycleSource();
      const installedCatalog = await readUserClerkLifecycleCatalog(
        owner,
        reviewedSource,
      );
      assertUserClerkLifecycleCatalog(installedCatalog, reviewedSource, "ci");

      // Earlier full-chain proofs may temporarily credential either disposable
      // login. Credential presence is not an authority property; this proof
      // replaces both passwords below and clears them during cleanup.
      const rolePosture = await owner.query(
        `
          SELECT role.rolname, role.rolsuper, role.rolcreatedb,
                 role.rolcreaterole, role.rolinherit, role.rolcanlogin,
                 role.rolreplication, role.rolbypassrls
            FROM pg_catalog.pg_roles AS role
           WHERE role.rolname = ANY($1::text[])
           ORDER BY role.rolname
        `,
        [[RUNTIME_ROLE, STAFF_ROLE]],
      );
      assert.deepEqual(
        rolePosture.rows,
        [RUNTIME_ROLE, STAFF_ROLE].sort().map((rolname) => ({
          rolname,
          rolsuper: false,
          rolcreatedb: false,
          rolcreaterole: false,
          rolinherit: false,
          rolcanlogin: true,
          rolreplication: false,
          rolbypassrls: false,
        })),
      );

      const grants = (
        await owner.query(`
          SELECT
            (
              pg_catalog.has_table_privilege(
                $1, 'public."UserClerkLifecycleSync"', 'SELECT'
              ) OR pg_catalog.has_table_privilege(
                $1, 'public."UserClerkLifecycleSync"', 'INSERT'
              ) OR pg_catalog.has_table_privilege(
                $1, 'public."UserClerkLifecycleSync"', 'UPDATE'
              ) OR pg_catalog.has_table_privilege(
                $1, 'public."UserClerkLifecycleSync"', 'DELETE'
              )
            ) AS runtime_table,
            (
              pg_catalog.has_table_privilege(
                $2, 'public."UserClerkLifecycleSync"', 'SELECT'
              ) OR pg_catalog.has_table_privilege(
                $2, 'public."UserClerkLifecycleSync"', 'INSERT'
              ) OR pg_catalog.has_table_privilege(
                $2, 'public."UserClerkLifecycleSync"', 'UPDATE'
              ) OR pg_catalog.has_table_privilege(
                $2, 'public."UserClerkLifecycleSync"', 'DELETE'
              )
            ) AS staff_table,
            pg_catalog.has_function_privilege(
              $1,
              'public.grainline_user_clerk_lifecycle_enqueue(text,text,text,boolean)',
              'EXECUTE'
            ) AS runtime_enqueue,
            pg_catalog.has_function_privilege(
              $2,
              'public.grainline_user_clerk_lifecycle_enqueue(text,text,text,boolean)',
              'EXECUTE'
            ) AS staff_enqueue,
            pg_catalog.has_function_privilege(
              $1,
              'public.grainline_user_clerk_lifecycle_unban_convergence_enqueue(text,text)',
              'EXECUTE'
            ) AS runtime_unban_convergence,
            pg_catalog.has_function_privilege(
              $2,
              'public.grainline_user_clerk_lifecycle_unban_convergence_enqueue(text,text)',
              'EXECUTE'
            ) AS staff_unban_convergence,
            pg_catalog.has_function_privilege(
              $1, 'public.grainline_user_clerk_lifecycle_claim(text)', 'EXECUTE'
            ) AS runtime_claim,
            pg_catalog.has_function_privilege(
              $2, 'public.grainline_user_clerk_lifecycle_claim(text)', 'EXECUTE'
            ) AS staff_claim,
            pg_catalog.has_function_privilege(
              $1,
              'public.grainline_user_clerk_lifecycle_complete(text,bigint,uuid)',
              'EXECUTE'
            ) AS runtime_complete,
            pg_catalog.has_function_privilege(
              $2,
              'public.grainline_user_clerk_lifecycle_complete(text,bigint,uuid)',
              'EXECUTE'
            ) AS staff_complete,
            pg_catalog.has_function_privilege(
              $1,
              'public.grainline_user_clerk_lifecycle_fail(text,bigint,uuid,text)',
              'EXECUTE'
            ) AS runtime_fail,
            pg_catalog.has_function_privilege(
              $2,
              'public.grainline_user_clerk_lifecycle_fail(text,bigint,uuid,text)',
              'EXECUTE'
            ) AS staff_fail
        `, [RUNTIME_ROLE, STAFF_ROLE])
      ).rows[0];
      assert.deepEqual(grants, {
        runtime_table: false,
        staff_table: false,
        runtime_enqueue: true,
        staff_enqueue: false,
        runtime_unban_convergence: true,
        staff_unban_convergence: false,
        runtime_claim: false,
        staff_claim: true,
        runtime_complete: false,
        staff_complete: true,
        runtime_fail: false,
        staff_fail: true,
      });

      await owner.query(`ALTER ROLE ${RUNTIME_ROLE} PASSWORD '${runtimePassword}'`);
      await owner.query(`ALTER ROLE ${STAFF_ROLE} PASSWORD '${staffPassword}'`);
      runtime = new pg.Client({
        connectionString: roleUrl(safeUrl, RUNTIME_ROLE, runtimePassword),
        connectionTimeoutMillis: 5_000,
      });
      staff = new pg.Client({
        connectionString: roleUrl(safeUrl, STAFF_ROLE, staffPassword),
        connectionTimeoutMillis: 5_000,
      });
      await Promise.all([runtime.connect(), staff.connect()]);

      assert.deepEqual(
        (await runtime.query(
          "SELECT current_user AS actor, session_user AS login",
        )).rows[0],
        { actor: RUNTIME_ROLE, login: RUNTIME_ROLE },
      );
      assert.deepEqual(
        (await staff.query(
          "SELECT current_user AS actor, session_user AS login",
        )).rows[0],
        { actor: STAFF_ROLE, login: STAFF_ROLE },
      );

      for (const client of [runtime, staff]) {
        await expectSqlState(
          client.query('SELECT * FROM public."UserClerkLifecycleSync" LIMIT 1'),
          "42501",
        );
      }
      await expectSqlState(
        runtime.query(
          "SELECT * FROM public.grainline_user_clerk_lifecycle_claim($1)",
          [targetId],
        ),
        "42501",
      );
      await expectSqlState(
        staff.query(
          "SELECT public.grainline_user_clerk_lifecycle_enqueue($1,$2,$3,true)",
          [adminId, targetId, auditId],
        ),
        "42501",
      );

      await owner.query(
        `
          INSERT INTO public."User" (
            id, "clerkId", email, role, "updatedAt", banned,
            "bannedAt", "bannedBy"
          ) VALUES
            ($1, $2, $3, 'ADMIN', CURRENT_TIMESTAMP, false, NULL, NULL),
            ($4, $5, $6, 'ADMIN', CURRENT_TIMESTAMP, false, NULL, NULL),
            ($7, $8, $9, 'USER', CURRENT_TIMESTAMP, true,
             TIMESTAMP '2026-12-09 12:34:56.789', $1)
        `,
        [
          adminId,
          `clerk_${adminId}`,
          `${adminId}@example.invalid`,
          undoAdminId,
          `clerk_${undoAdminId}`,
          `${undoAdminId}@example.invalid`,
          targetId,
          `clerk_${targetId}`,
          `${targetId}@example.invalid`,
        ],
      );
      await runtime.query(
        "SELECT pg_catalog.set_config('app.user_id', $1, false)",
        [adminId],
      );
      const audit = await runtime.query(
        `
          SELECT * FROM public.grainline_admin_audit_append(
            $1, 'BAN_USER', 'USER', $2, 'real-role proof',
            pg_catalog.jsonb_build_object(
              'externalSyncVersion', '1',
              'appliedBannedAt', '2026-12-09T12:34:56.789Z'
            )
          )
        `,
        [adminId, targetId],
      );
      assert.equal(audit.rowCount, 1);
      sourceAuditId = audit.rows[0].id;

      const enqueue = await runtime.query(
        `
          SELECT public.grainline_user_clerk_lifecycle_enqueue(
            $1, $2, $3, true
          ) AS generation
        `,
        [adminId, targetId, sourceAuditId],
      );
      assert.equal(enqueue.rows[0].generation, "1");

      // Even an accidental future ACL grant cannot bypass the SESSION_USER
      // check in either direction.
      await owner.query(
        `GRANT EXECUTE ON FUNCTION
           public.grainline_user_clerk_lifecycle_claim(text)
         TO ${RUNTIME_ROLE}`,
      );
      await expectSqlState(
        runtime.query(
          "SELECT * FROM public.grainline_user_clerk_lifecycle_claim($1)",
          [targetId],
        ),
        "42501",
        /requires isolated staff runtime/u,
      );
      await owner.query(
        `REVOKE EXECUTE ON FUNCTION
           public.grainline_user_clerk_lifecycle_claim(text)
         FROM ${RUNTIME_ROLE}`,
      );

      await owner.query(
        `GRANT EXECUTE ON FUNCTION
           public.grainline_user_clerk_lifecycle_enqueue(text,text,text,boolean)
         TO ${STAFF_ROLE}`,
      );
      await expectSqlState(
        staff.query(
          "SELECT public.grainline_user_clerk_lifecycle_enqueue($1,$2,$3,true)",
          [adminId, targetId, sourceAuditId],
        ),
        "42501",
        /requires ordinary runtime/u,
      );
      await owner.query(
        `REVOKE EXECUTE ON FUNCTION
           public.grainline_user_clerk_lifecycle_enqueue(text,text,text,boolean)
         FROM ${STAFF_ROLE}`,
      );

      const claim = await staff.query(
        "SELECT * FROM public.grainline_user_clerk_lifecycle_claim($1)",
        [targetId],
      );
      assert.equal(claim.rows[0].action, "process");
      assert.equal(claim.rows[0].userId, targetId);
      assert.equal(claim.rows[0].clerkId, `clerk_${targetId}`);
      assert.equal(claim.rows[0].desiredBanned, true);
      assert.equal(claim.rows[0].desiredGeneration, "1");
      assert.equal(claim.rows[0].sourceAuditLogId, sourceAuditId);

      await expectSqlState(
        runtime.query(
          `SELECT public.grainline_user_clerk_lifecycle_complete(
             $1, $2, $3::uuid
           )`,
          [targetId, claim.rows[0].desiredGeneration, claim.rows[0].claimToken],
        ),
        "42501",
      );
      const completed = await staff.query(
        `SELECT public.grainline_user_clerk_lifecycle_complete(
           $1, $2, $3::uuid
         ) AS result`,
        [targetId, claim.rows[0].desiredGeneration, claim.rows[0].claimToken],
      );
      assert.equal(completed.rows[0].result, "completed");
      const done = await staff.query(
        "SELECT * FROM public.grainline_user_clerk_lifecycle_claim($1)",
        [targetId],
      );
      assert.equal(done.rows[0].action, "done");
      await expectSqlState(
        runtime.query(
          `SELECT public.grainline_user_clerk_lifecycle_repair_enqueue(
             $1, $2
           )`,
          [sourceAuditId, targetId],
        ),
        "42501",
      );
      const repairEnqueue = await staff.query(
        `SELECT public.grainline_user_clerk_lifecycle_repair_enqueue(
           $1, $2
         ) AS generation`,
        [sourceAuditId, targetId],
      );
      assert.equal(repairEnqueue.rows[0].generation, "1");
      // An undo can hold the audit row before it locks the user. An ordinary
      // enqueue already holds the user. Refuse to wait for that source.
      await owner.query("BEGIN");
      try {
        await owner.query('SELECT 1 FROM public."AdminAuditLog" WHERE id = $1 FOR UPDATE', [sourceAuditId]);
        await runtime.query("SET statement_timeout = '2s'");
        await expectSqlState(
          runtime.query("SELECT public.grainline_user_clerk_lifecycle_enqueue($1,$2,$3,true)", [adminId, targetId, sourceAuditId]),
          "55P03",
          /could not obtain lock/,
        );
      } finally {
        await owner.query("ROLLBACK");
        await runtime.query("RESET statement_timeout");
      }
      // Simulate a later ban by the same staff member. The previous audit
      // still exists but cannot become this ban's repair evidence.
      await owner.query(
        'UPDATE public."User" SET "bannedAt" = "bannedAt" + interval \'1 second\' WHERE id = $1',
        [targetId],
      );
      await expectSqlState(
        staff.query("SELECT public.grainline_user_clerk_lifecycle_repair_enqueue($1,$2)", [sourceAuditId, targetId]),
        "40001",
      );
      await expectSqlState(
        runtime.query("SELECT public.grainline_user_clerk_lifecycle_enqueue($1,$2,$3,true)", [adminId, targetId, sourceAuditId]),
        "42501",
      );
      assert.equal(done.rows[0].desiredGeneration, "1");
      const unchanged = await owner.query(
        'SELECT "desiredGeneration", "sourceAuditLogId" FROM public."UserClerkLifecycleSync" WHERE "userId" = $1',
        [targetId],
      );
      assert.deepEqual(unchanged.rows, [{ desiredGeneration: "1", sourceAuditLogId: sourceAuditId }]);

      await owner.query(
        `UPDATE public."User" SET banned = false, "bannedAt" = NULL,
           "bannedBy" = NULL WHERE id = $1`,
        [targetId],
      );
      // Create the UNDO_BAN_USER row the way the app does: the append
      // writer refuses UNDO_* actions, so go through the undo claim.
      const sourceAudit = await owner.query(
        'SELECT metadata FROM public."AdminAuditLog" WHERE id = $1',
        [sourceAuditId],
      );
      await runtime.query(
        "SELECT pg_catalog.set_config('app.user_id', $1, false)",
        [undoAdminId],
      );
      const undoAudit = await runtime.query(
        `
          SELECT public.grainline_admin_audit_undo_claim(
            $1, $2, 'real-role undo proof', $3, 'BAN_USER', 'USER', $4,
            $5::jsonb
          ) AS id
        `,
        [
          undoAdminId,
          sourceAuditId,
          adminId,
          targetId,
          JSON.stringify(sourceAudit.rows[0].metadata),
        ],
      );
      assert.equal(undoAudit.rowCount, 1);
      undoAuditId = undoAudit.rows[0].id;
      const undoEnqueue = await runtime.query(
        `
          SELECT public.grainline_user_clerk_lifecycle_enqueue(
            $1, $2, $3, false
          ) AS generation
        `,
        [undoAdminId, targetId, undoAuditId],
      );
      assert.equal(undoEnqueue.rows[0].generation, "2");
      const undoClaim = await staff.query(
        "SELECT * FROM public.grainline_user_clerk_lifecycle_claim($1)",
        [targetId],
      );
      assert.equal(undoClaim.rows[0].action, "process");
      assert.equal(undoClaim.rows[0].desiredBanned, false);
      assert.equal(undoClaim.rows[0].sourceAuditLogId, undoAuditId);
      const undoCompleted = await staff.query(
        `SELECT public.grainline_user_clerk_lifecycle_complete(
           $1, $2, $3::uuid
         ) AS result`,
        [targetId, undoClaim.rows[0].desiredGeneration, undoClaim.rows[0].claimToken],
      );
      assert.equal(undoCompleted.rows[0].result, "completed");
      const convergenceEnqueue = await runtime.query(
        `SELECT public.grainline_user_clerk_lifecycle_unban_convergence_enqueue(
           $1, $2
         ) AS generation`,
        [undoAdminId, targetId],
      );
      assert.equal(convergenceEnqueue.rows[0].generation, "3");
      const convergenceSource = await owner.query(
        `SELECT action, metadata
           FROM public."AdminAuditLog"
          WHERE "targetId" = $1
            AND action = 'UNBAN_USER_CLERK_SYNC_REQUESTED'
          ORDER BY "createdAt" DESC, id DESC
          LIMIT 1`,
        [targetId],
      );
      assert.equal(convergenceSource.rows[0].action, "UNBAN_USER_CLERK_SYNC_REQUESTED");
      assert.deepEqual(convergenceSource.rows[0].metadata, {
        actorKind: "staff",
        desiredBanned: false,
        idempotentConvergence: true,
      });
      const convergenceClaim = await staff.query(
        "SELECT * FROM public.grainline_user_clerk_lifecycle_claim($1)",
        [targetId],
      );
      assert.equal(convergenceClaim.rows[0].action, "process");
      assert.equal(convergenceClaim.rows[0].desiredBanned, false);
      const convergenceCompleted = await staff.query(
        `SELECT public.grainline_user_clerk_lifecycle_complete(
           $1, $2, $3::uuid
         ) AS result`,
        [
          targetId,
          convergenceClaim.rows[0].desiredGeneration,
          convergenceClaim.rows[0].claimToken,
        ],
      );
      assert.equal(convergenceCompleted.rows[0].result, "completed");
      const health = await staff.query(
        `SELECT * FROM public.grainline_user_clerk_lifecycle_health(
           (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - interval '1 hour'
         )`,
      );
      assert.deepEqual(health.rows[0], {
        staleClaimCount: 0,
        overdueRetryCount: 0,
      });
      await exerciseWorker({ safeUrl, runtimePassword, staffPassword, actorId: undoAdminId, targetId, owner });
    } catch (error) {
      testError = error;
    } finally {
      try {
        const connectionCloseResults = await Promise.allSettled([
          runtime?.end(),
          staff?.end(),
        ]);
        const connectionCloseErrors = connectionCloseResults
          .filter((result) => result.status === "rejected")
          .map((result) => result.reason);
        await owner.query(
          `REVOKE EXECUTE ON FUNCTION
             public.grainline_user_clerk_lifecycle_claim(text)
           FROM ${RUNTIME_ROLE}`,
        );
        await owner.query(
          `REVOKE EXECUTE ON FUNCTION
             public.grainline_user_clerk_lifecycle_enqueue(text,text,text,boolean)
           FROM ${STAFF_ROLE}`,
        );
        await owner.query(`ALTER ROLE ${RUNTIME_ROLE} PASSWORD NULL`);
        await owner.query(`ALTER ROLE ${STAFF_ROLE} PASSWORD NULL`);

        await owner.query("BEGIN");
        try {
          await owner.query("SET LOCAL session_replication_role = replica");
          await owner.query(
            'DELETE FROM public."UserClerkLifecycleSync" WHERE "userId" = $1',
            [targetId],
          );
          // The convergence function creates another audit ID internally. Limit
          // cleanup to this proof's unique target, including a failed assertion
          // between the committed function call and the read of that ID.
          await owner.query(
            `DELETE FROM public."AdminAuditLog"
              WHERE "targetType" = 'USER' AND "targetId" = $1
                AND (id = ANY($2::text[]) OR action = 'UNBAN_USER_CLERK_SYNC_REQUESTED')`,
            [targetId, [sourceAuditId, undoAuditId].filter(Boolean)],
          );
          const residue = await owner.query(
            'SELECT 1 FROM public."AdminAuditLog" WHERE "targetId" = $1 LIMIT 1',
            [targetId],
          );
          assert.equal(residue.rowCount, 0, "unexpected audit residue for synthetic target");
          await owner.query(
            'DELETE FROM public."User" WHERE id = ANY($1::text[])',
            [[adminId, undoAdminId, targetId]],
          );
          await owner.query("COMMIT");
        } catch (error) {
          await owner.query("ROLLBACK");
          throw error;
        }

        const restored = (
          await owner.query(
            `
              SELECT
                pg_catalog.has_function_privilege(
                  $1,
                  'public.grainline_user_clerk_lifecycle_claim(text)',
                  'EXECUTE'
                ) AS runtime_claim,
                pg_catalog.has_function_privilege(
                  $2,
                  'public.grainline_user_clerk_lifecycle_enqueue(text,text,text,boolean)',
                  'EXECUTE'
                ) AS staff_enqueue,
                (
                  SELECT auth.rolpassword IS NULL
                    FROM pg_catalog.pg_authid AS auth
                   WHERE auth.rolname = $1
                ) AS runtime_passwordless,
                (
                  SELECT auth.rolpassword IS NULL
                    FROM pg_catalog.pg_authid AS auth
                   WHERE auth.rolname = $2
                ) AS staff_passwordless,
                (
                  SELECT count(*)::integer
                    FROM public."UserClerkLifecycleSync"
                   WHERE "userId" = $3
                ) AS lifecycle_fixtures,
                (
                  SELECT count(*)::integer
                    FROM public."User"
                   WHERE id = ANY($4::text[])
                ) AS user_fixtures,
                (
                  SELECT count(*)::integer
                    FROM public."AdminAuditLog"
                   WHERE id = ANY($5::text[])
                ) AS audit_fixtures
            `,
            [
              RUNTIME_ROLE,
              STAFF_ROLE,
              targetId,
              [adminId, undoAdminId, targetId],
              [sourceAuditId ?? auditId, undoAuditId].filter(Boolean),
            ],
          )
        ).rows[0];
        assert.deepEqual(restored, {
          runtime_claim: false,
          staff_enqueue: false,
          runtime_passwordless: true,
          staff_passwordless: true,
          lifecycle_fixtures: 0,
          user_fixtures: 0,
          audit_fixtures: 0,
        });
        if (connectionCloseErrors.length > 0) {
          throw new AggregateError(
            connectionCloseErrors,
            "runtime proof connections did not close cleanly",
          );
        }
      } catch (error) {
        cleanupError = error;
      } finally {
        await owner.end().catch(() => {});
      }
    }

    if (testError && cleanupError) {
      throw new AggregateError(
        [testError, cleanupError],
        "User Clerk lifecycle proof and cleanup both failed",
      );
    }
    if (testError) {
      throw testError;
    }
    if (cleanupError) {
      throw cleanupError;
    }
  },
);
