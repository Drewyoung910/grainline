import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assertReviewedPeerMigrationLedger } from "./order-refund-immutable-event-production-ledger.mjs";

const predecessors = new Map([
  ["20261222010000_prepare_admin_seller_timeline", "e5edec9a33e13cbc1fb4b97db745defca28d19fa9b483d8a079c96f888fd451d"],
  ["20261222020000_prepare_admin_marketplace_activity", "5d40077ca93c6f475f715c3c814712f219a48c7f90264a46709f639b633958c8"],
  ["20261228010000_correct_catalog_in_stock_availability", "d429c45ec264c94fb1f519282433b2bd7f5968be553b6af8247b10eeb0d77e74"],
]);
const stockBody = "7004118e6df26f5a2844440171f60920c951bb666e41a3e867474140387685ea";
const target = "20261222030000_prepare_seller_list_buyer_email_removal";

// Both inspections use the caller's existing read-only transaction. Only the
// target may still be pending. Its existing restart and postflight checks differ.
export async function readSellerListPrivacyLedger(client, migration, migrationsDir = "prisma/migrations") {
  // Stock sorts after the privacy migration, but must already be installed.
  const sources = new Map(predecessors);
  sources.set(target, "ee9672fe64e46c95f30984b1e9146513647ee92b9723338bac57bc51a5b0b266");
  const release = [...sources.keys()].sort();
  const tail = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name >= release[0].slice(0, 14))
    .map((entry) => entry.name)
    .sort();
  if (migration !== target || tail.length !== release.length || tail.some((name, i) => name !== release[i])) {
    throw new Error("Seller list privacy source order changed");
  }
  for (const [name, checksum] of sources) {
    const bytes = readFileSync(join(migrationsDir, name, "migration.sql"));
    if (createHash("sha256").update(bytes).digest("hex") !== checksum) {
      throw new Error("Seller list privacy source changed");
    }
  }
  const { rows: result } = await client.query(
    `SELECT migration_name, checksum, finished_at, rolled_back_at, applied_steps_count,
            (SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc, 'UTF8')), 'hex')
               FROM pg_catalog.pg_proc AS p
              WHERE p.oid = pg_catalog.to_regprocedure('public.grainline_listing_public_catalog_page(jsonb,integer,integer)')
                AND p.prokind = 'f') AS stock_body
       FROM public._prisma_migrations WHERE migration_name = ANY($1::text[])`,
    [release],
  );
  const rows = result.map(({ stock_body, ...row }) => {
    if (stock_body !== stockBody) throw new Error("Installed stock catalog body changed");
    return row;
  });
  if (rows.some((row) => !release.includes(row.migration_name))) {
    throw new Error("Unexpected seller list privacy ledger row");
  }
  for (const [migrationName, repositoryChecksum] of predecessors) {
    const matched = rows.filter((row) => row.migration_name === migrationName);
    // Each prerequisite requires exactly one completed row per migration.
    if (matched.length !== 1) throw new Error("Seller list privacy predecessor count changed");
    assertReviewedPeerMigrationLedger({ migrationName, repositoryChecksum, rows: matched });
  }
  return { rows: rows.filter((row) => row.migration_name === target) };
}
