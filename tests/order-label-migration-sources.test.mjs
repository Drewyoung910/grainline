import assert from "node:assert/strict";
import test from "node:test";
import { listMigrationArtifacts, sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { HELD } from "../scripts/pending-order-case-ledger.mjs";
import { refundLookupMigration, reviewedStaffTicketSources, staffTicketMigration, reviewedSupportExportSources, noticeMigration, reviewedNoticeSources, supportExportMigration, mailMigration, preferenceMigration, reviewedMailSources, reviewedPreferenceSources, reviewedShippingSources, reviewedRefundSources, shippingMigrations } from "./helpers/reviewed-shipping-sources.mjs";

const migrationRoot = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
const current = listMigrationArtifacts(process.cwd(), { migrationRoot });
const all = reviewedShippingSources(current);

test("only the exact featured listing, mail, preference, reply both Support readers and refund lookup may follow the sealed shipping history", () => {
  assert.equal(current.length, 485);
  assert.equal(current.at(-1).name, refundLookupMigration);
  const staff = reviewedStaffTicketSources(current);
  assert.equal(staff.length, 484);
  assert.equal(staff.at(-1).name, staffTicketMigration);
  const owner = reviewedSupportExportSources(current);
  assert.equal(owner.length, 483);
  assert.equal(owner.at(-1).name, supportExportMigration);
  const notices = reviewedNoticeSources(current);
  assert.equal(notices.length, 482);
  assert.equal(notices.at(-1).name, noticeMigration);
  const preferences = reviewedPreferenceSources(current);
  assert.equal(preferences.length, 481);
  assert.equal(preferences.at(-1).name, preferenceMigration);
  const mail = reviewedMailSources(current);
  assert.equal(mail.length, 480);
  assert.equal(mail.at(-1).name, mailMigration);
  assert.equal(all.length, 478);
  assert.throws(() => reviewedShippingSources(all));
  assert.throws(() => reviewedShippingSources([...current, current.at(-1)]));
  assert.throws(() => reviewedShippingSources(current.with(-1, current.at(-2)).with(-2, current.at(-1))));
  assert.throws(() => reviewedShippingSources(current.slice(0, -1)));
  assert.throws(() => reviewedShippingSources(current.with(-2, current.at(-3)).with(-3, current.at(-2))));
  assert.throws(() => reviewedShippingSources(current.slice(0, -2)));
  assert.throws(() => reviewedShippingSources(current.with(-3, current.at(-4)).with(-4, current.at(-3))));
  assert.throws(() => reviewedShippingSources(current.slice(0, -3)));
  assert.throws(() => reviewedShippingSources(current.with(-4, current.at(-5)).with(-5, current.at(-4))));
  assert.throws(() => reviewedShippingSources(current.slice(0, -4)));
  assert.throws(() => reviewedShippingSources(current.with(-5, current.at(-6)).with(-6, current.at(-5))));
  assert.throws(() => reviewedShippingSources(current.slice(0, -5)));
  assert.throws(() => reviewedShippingSources(current.with(-6, current.at(-7)).with(-7, current.at(-6))));
  assert.throws(() => reviewedShippingSources(current.slice(0, -6)));
  assert.throws(() => reviewedShippingSources(current.with(-7, current.at(-8)).with(-8, current.at(-7))));
  for (const i of [0, 474, 475, 476, 477, 478, 479, 480, 481, 482, 483, 484]) {
    const file = current[i];
    const sql = file.sql + "\n";
    assert.throws(() => reviewedShippingSources(current.toSpliced(i, 1)));
    assert.throws(() => reviewedShippingSources(current.with(i, { ...file, sql })));
    assert.throws(() => reviewedShippingSources(current.with(i, { ...file, sql, checksum: sha256(sql) })));
    assert.throws(() => reviewedShippingSources(current.with(i, { ...file, name: file.name + "_changed" })));
  }
});

test("only the reviewed additive label sources follow the sealed refund reader source", () => {
  const former = reviewedRefundSources(all);
  assert.equal(former.length, 476);
  assert.equal(former.at(-1).name, "20261230123000_prepare_order_refund_history_readers");
  assert.deepEqual(former.filter(m => HELD.includes(m.name)).map(m => m.name), HELD);
  const available = all.filter(m => !HELD.includes(m.name));
  assert.equal(available.length, 475);
  assert.deepEqual(available.slice(473).map(m => m.name), shippingMigrations);
  for (const migration of available.slice(473)) {
    assert.equal(sha256(migration.sql), migration.checksum);
    assert.ok(migration.sql.includes(
      "IF NOT (current_setting('server_version_num')::int/10000 = 17\n" +
      "          OR (current_setting('server_version_num')::int/10000 = 16\n" +
      "              AND session_user = 'ci' AND current_database() = 'grainline_ci')) OR NOT (",
    ));
    assert.ok(migration.sql.includes("WHERE session_user = current_user AND current_user = r.rolname AND r.rolcanlogin"));
    assert.ok(migration.sql.includes("(r.rolname = 'ci' AND current_database() = 'grainline_ci' AND r.rolsuper)"));
    assert.ok(migration.sql.includes("(r.rolname = 'neondb_owner' AND current_database()='neondb' AND NOT r.rolsuper AND r.rolbypassrls)"));
    assert.doesNotMatch(migration.sql, /^\s*(?:GRANT|SET ROLE|CREATE POLICY|INSERT INTO public\.db1_label_dispatch)\b/imu);
  }
  const journal = available[473].sql;
  assert.match(journal, /ALTER TABLE public\.db1_label_dispatch FORCE ROW LEVEL SECURITY/u);
  for (const { sql } of available.slice(473)) {
    assert.doesNotMatch(sql, /^CREATE OR REPLACE FUNCTION public\./gmu);
  }
  assert.match(available[474].sql, /ALTER TABLE postage965\.picker FORCE ROW LEVEL SECURITY/u);
});

test("partial, repeated, reordered and changed successors cannot yield a historical fixture", () => {
  const last = all.at(-1);
  assert.throws(() => reviewedRefundSources(all.slice(0, -1)));
  assert.throws(() => reviewedRefundSources([...all, last]));
  assert.throws(() => reviewedRefundSources(all.with(-2, last).with(-1, all.at(-2))));
  for (const index of [0, -4, -3, -2, -1]) {
    assert.throws(() => reviewedRefundSources(all.with(index, { ...all.at(index), checksum: "0".repeat(64) })));
  }
});
