import { readFileSync } from "node:fs";
import { join } from "node:path";

// The full suite has a complete source copy. The direct owner checks
// also run while the newest migrations are held outside the working tree.
export function reviewReplyPreferencesSource() {
  const root = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR ||
    process.env.HELD_SHIPPING_MIGRATIONS_DIR || "prisma/migrations";
  return readFileSync(join(root, "20261231115000_prepare_review_reply_preferences/migration.sql"), "utf8");
}
