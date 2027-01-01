import { readFileSync } from "node:fs";
import { join } from "node:path";

// The full suite has a complete source copy. The direct owner checks
// also run while the newest migrations are held outside the working tree.
function currentSource(path) {
  const root = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR ||
    process.env.HELD_SHIPPING_MIGRATIONS_DIR || "prisma/migrations";
  return readFileSync(join(root, path), "utf8");
}

export function reviewReplyPreferencesSource() {
  return currentSource("20261231115000_prepare_review_reply_preferences/migration.sql");
}

export function reviewReplyNoticeSource() {
  return currentSource("20261231115100_enable_review_reply_notice/migration.sql");
}

export function supportExportReaderSource() {
  return currentSource("20261231115200_isolate_internal_support_exports/migration.sql");
}

export function previousNotificationCoreSource() {
  const root = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
  return readFileSync(join(root, "20261017010000_correct_dispute_first_event_case/migration.sql"), "utf8");
}

export function staffTicketReaderSource() {
  return currentSource("20261231115300_read_staff_support_ticket/migration.sql");
}
