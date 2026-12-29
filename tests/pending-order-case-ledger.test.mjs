import assert from "node:assert/strict";
import test from "node:test";
import { listMigrationArtifacts } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import {
  SCHEMA_NUMERIC_GUARDS_MIGRATION as may,
  SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256 as original,
} from "../scripts/order-refund-immutable-event-production-ledger.mjs";
import { caseSources, readCaseLedger, TARGET, HELD } from "../scripts/pending-order-case-ledger.mjs";

// CI sets aside migrations while running historical checks. Use its complete snapshot.
const migrationRoot = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR;
const sources = migrationRoot
  ? new Map(listMigrationArtifacts(process.cwd(), { migrationRoot }).map(f => [f.name, f.checksum]))
  : caseSources();
const stock = "20261228010000_correct_catalog_in_stock_availability";
const privacy = "20261222030000_prepare_seller_list_buyer_email_removal";
const manual = "20261023040000_repair_resend_failed_event_suppressions";
const base = 1800000000000000n;
function attempt(name, index) {
  const start = base + 2n * BigInt(index);
  return {
    id: "attempt-" + index, migration_name: name, checksum: name === may ? original : sources.get(name),
    started_us: String(start), finished_us: String(start + 1n),
    finished_at: new Date(Number((start + 1n) / 1000n)), rolled_back_at: null, applied_steps_count: 1,
  };
}
const names = [...sources.keys()].filter(name => ![...HELD, stock, privacy, TARGET].includes(name));
const pending = [...names, stock, privacy].map(attempt);
const applied = [...pending, attempt(TARGET, pending.length)];
const change = (rows, name, fields) => rows.map(row => row.migration_name === name ? { ...row, ...fields } : row);
const inspect = (rows, files = sources) => readCaseLedger({ query: async sql => {
  assert.match(sql, /^\s*SELECT\b[^;]+FROM public\._prisma_migrations\s*$/iu);
  assert.doesNotMatch(sql, /\b(?:WHERE|DISTINCT|LIMIT|GROUP BY)\b/iu);
  return { rows };
} }, files);

test("only Case changes between 470 pending, 471 applied and a reordered restart", async () => {
  assert.equal(sources.size, 474);
  assert.equal(sources.get(TARGET), "237c2dfc2aeaaf9cb50e243e47cd0eef6628bca27f974ba0f4eba275ce1662ee");
  assert.deepEqual(HELD, ["20261201010000_correct_seller_featured_listing_eligibility",
    "20261202010000_prepare_order_seller_payout_ledger", "20261202020000_prepare_user_clerk_lifecycle_sync"]);
  const before = await inspect(pending.toReversed());
  const { peerHistory } = before;
  assert.match(peerHistory, /^[a-f0-9]{64}$/u);
  assert.deepEqual(before, { state: "pending", applied: 470, peerHistory, targetHistory: null });
  const after = await inspect(applied);
  assert.match(after.targetHistory, /^[a-f0-9]{64}$/u);
  assert.deepEqual(after, { state: "applied", applied: 471, peerHistory, targetHistory: after.targetHistory });
  for (const fields of [{ id: "new-case-row" }, { finished_us: String(base + 942n) }]) {
    const changed = await inspect(change(applied, TARGET, fields));
    assert.equal(changed.peerHistory, peerHistory);
    assert.notEqual(changed.targetHistory, after.targetHistory);
  }
  assert.deepEqual(await inspect(applied.toReversed()), after);
  for (const fields of [{ id: "replacement" }, { started_us: String(base + 1n) },
    { finished_us: String(base + 2n) }]) {
    assert.notEqual((await inspect(change(applied, names[0], fields))).peerHistory, peerHistory);
  }
});

test("source seal checked before querying, including order, exact bytes and every hold", async () => {
  for (const files of [new Map([...sources].toReversed()), new Map(sources).set(TARGET, "f".repeat(64)),
    new Map(sources).set("unexpected", "a".repeat(64)), new Map([...sources].filter(([n]) => n !== HELD[0]))]) {
    await assert.rejects(readCaseLedger({ query: () => assert.fail("queried before sealing") }, files),
      /Case source/);
  }
});

test("historical May bytes and reviewed manual applications only", async () => {
  assert.equal(original, "faf1ac4063a888e0405981aba57c177c4bbb33b184a8b315ace52152d21dc274");
  const zero = { applied_steps_count: 0 };
  for (const rows of [pending, applied]) {
    const reviewed = await inspect(change(rows, manual, zero));
    assert.notEqual(reviewed.peerHistory, (await inspect(rows)).peerHistory);
    await assert.rejects(inspect(change(rows, may, { checksum: sources.get(may) })), /peer successful ledger row drifted/);
    await assert.rejects(inspect(change(rows, manual, { ...zero, checksum: "0".repeat(64) })), /ledger row/);
    for (const name of [names[0], ...rows.slice(466).map(row => row.migration_name)]) {
      await assert.rejects(inspect(change(rows, name, zero)), /ledger row/);
      await assert.rejects(inspect(change(rows, name, { checksum: "0".repeat(64) })), /peer successful ledger row drifted/);
    }
  }
});

test("strict microsecond ordering for 010, 020, stock, 030 and Case", async () => {
  assert.deepEqual(applied.slice(466).map(r => r.migration_name), [
    "20261222010000_prepare_admin_seller_timeline", "20261222020000_prepare_admin_marketplace_activity",
    stock, privacy, TARGET,
  ]);
  assert.equal(new Set(applied.map(r => +r.finished_at)).size, 1);
  for (let i = 467; i < applied.length; i++) {
    for (const started_us of [applied[i - 1].finished_us, applied[i - 1].started_us]) {
      await assert.rejects(inspect(change(applied, applied[i].migration_name, { started_us })), /release order/);
    }
  }
  await assert.rejects(inspect(change(pending, names[0], { finished_us: pending.at(-2).started_us })), /before stock/);
  for (const fields of [{ finished_us: "0" }, { started_us: "1.2" }, { finished_us: null },
    { started_us: Number(base) }, { applied_steps_count: "1" }, { id: pending[0].id }]) {
    await assert.rejects(inspect(change(pending, stock, fields)));
  }
});

test("no missing, duplicate, held or unresolved attempt can be hidden by row count", async () => {
  for (const rows of [pending, applied]) {
    await assert.rejects(inspect(rows.slice(1)), /Incomplete/);
    await assert.rejects(inspect(rows.with(0, rows[1])), /Multiple/);
    for (const name of [...HELD, "unknown"]) {
      await assert.rejects(inspect(rows.with(0, attempt(name, 500))), /Unknown or held/);
    }
    for (const row of rows.slice(466)) {
      const failed = { ...row, id: "failed", finished_at: null, finished_us: null, applied_steps_count: 0 };
      const marked = { ...failed, rolled_back_at: new Date(1) };
      for (const extra of [row, failed, marked]) {
        await assert.rejects(inspect([...rows, extra]), /Multiple/);
        await assert.rejects(inspect([extra, ...rows]), /Multiple|ledger row/);
      }
      await assert.rejects(inspect(change(rows, row.migration_name, marked)), /ledger row/);
    }
  }
  await assert.rejects(inspect(pending.slice(0, -1)), /Incomplete/);
});
