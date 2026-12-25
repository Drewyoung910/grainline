import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "prisma/migrations/20261222060000_correct_email_processing_health/migration.sql",
  "utf8",
);
const predecessorMigration = readFileSync(
  "prisma/migrations/20261101080000_prepare_email_service_least_privilege/migration.sql",
  "utf8",
);
const predecessorDefinition = predecessorMigration.match(
  /CREATE OR REPLACE FUNCTION public\.grainline_email_service_ops_health\([\s\S]*?\$grainline_email_service_ops_health\$;/u,
)?.[0];
assert.ok(predecessorDefinition);

test("email health reports overdue queued retries and stale processing claims", async () => {
  const database = new PGlite();
  try {
    await database.exec(`
      CREATE ROLE grainline_app_runtime LOGIN NOINHERIT NOBYPASSRLS;
      CREATE TABLE public."EmailOutbox" (
        id text PRIMARY KEY,
        status text NOT NULL,
        "nextAttemptAt" timestamp(3) without time zone,
        "processingStartedAt" timestamp(3) without time zone,
        "updatedAt" timestamp(3) without time zone NOT NULL,
        "acknowledgedAt" timestamp(3) without time zone
      );
      CREATE TABLE public."ResendWebhookEvent" (
        "svixId" text PRIMARY KEY,
        "processedAt" timestamp(3) without time zone,
        "processingStartedAt" timestamp(3) without time zone,
        "lastError" text,
        "acknowledgedAt" timestamp(3) without time zone
      );
    `);
    await database.exec(predecessorDefinition);
    await database.exec(`
      REVOKE ALL ON FUNCTION public.grainline_email_service_ops_health(
        timestamp without time zone, timestamp without time zone
      ) FROM PUBLIC, grainline_app_runtime;
      GRANT EXECUTE ON FUNCTION public.grainline_email_service_ops_health(
        timestamp without time zone, timestamp without time zone
      ) TO grainline_app_runtime;
    `);
    await database.exec(migration);
    await database.exec(`
      INSERT INTO public."EmailOutbox" (
        id, status, "nextAttemptAt", "processingStartedAt", "updatedAt"
      ) VALUES
        ('pending-overdue', 'PENDING', timestamp '2026-12-22 09:00:00', NULL, timestamp '2026-12-22 09:00:00'),
        ('failed-overdue', 'FAILED', timestamp '2026-12-22 09:00:00', NULL, timestamp '2026-12-22 09:00:00'),
        ('processing-stale', 'PROCESSING', NULL, timestamp '2026-12-22 09:00:00', timestamp '2026-12-22 09:00:00'),
        ('processing-recent', 'PROCESSING', NULL, timestamp '2026-12-22 09:50:00', timestamp '2026-12-22 09:50:00'),
        ('failed-future', 'FAILED', timestamp '2026-12-22 10:30:00', NULL, timestamp '2026-12-22 09:00:00'),
        ('pending-missing-schedule', 'PENDING', NULL, NULL, timestamp '2026-12-22 09:50:00'),
        ('dead-unacknowledged', 'DEAD', NULL, NULL, timestamp '2026-12-22 09:00:00');
    `);
    await database.exec("SET ROLE grainline_app_runtime");
    const health = await database.query(`
      SELECT * FROM public.grainline_email_service_ops_health(
        timestamp '2026-12-22 09:30:00',
        timestamp '2026-12-22 09:30:00'
      )
    `);
    assert.deepEqual(health.rows[0], {
      staleEmailCount: 4,
      deadEmailCount: 1,
      stalledResendCount: 0,
    });
  } finally {
    await database.close();
  }
});
