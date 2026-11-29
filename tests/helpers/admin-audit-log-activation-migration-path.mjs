import assert from "node:assert/strict";
import { existsSync } from "node:fs";

const LIVE_MIGRATION_PATH =
  "prisma/migrations/20261102020000_activate_admin_audit_log_rls/migration.sql";

export function adminAuditLogActivationMigrationPath() {
  const isolatedPath = process.env.ADMIN_AUDIT_LOG_RLS_ACTIVATION_MIGRATION_PATH;
  if (!isolatedPath) return LIVE_MIGRATION_PATH;
  assert.ok(
    existsSync(isolatedPath),
    "missing isolated AdminAuditLog activation migration",
  );
  return isolatedPath;
}
