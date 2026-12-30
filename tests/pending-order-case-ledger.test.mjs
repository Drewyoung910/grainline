import assert from "node:assert/strict";
import { reviewedShopSources } from "./helpers/reviewed-refund-history-sources.mjs";
import test from "node:test";
import { listMigrationArtifacts } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import {
  SCHEMA_NUMERIC_GUARDS_MIGRATION as may,
  SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256 as original,
} from "../scripts/order-refund-immutable-event-production-ledger.mjs";
import { readCaseLedger, readShopLedger, TARGET, HELD } from "../scripts/pending-order-case-ledger.mjs";

// Reconstruct the exact historical Case input only after identifying the sole successor.
const withRefund = listMigrationArtifacts(process.cwd(), {
  migrationRoot: process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || undefined,
});
const withShop = reviewedShopSources(withRefund);
assert.equal(withShop.length, 475);
assert.equal(withShop.at(-1).name, "20261230120000_correct_shop_update_removal");
assert.equal(withShop.at(-1).checksum, "bed6510fe73a95357a993dca15eea6fa10ed65f23d9698ef15a36e36d3ab97eb");
const sources = new Map(withShop.slice(0, -1).map(f => [f.name, f.checksum]));
const stock = "20261228010000_correct_catalog_in_stock_availability";
const privacy = "20261222030000_prepare_seller_list_buyer_email_removal";
const manual = "20261023040000_repair_resend_failed_event_suppressions";
const base = 1800000000000000n;
function attempt(name, index) {
  const start = base + 2n * BigInt(index);
  return {
    id: "attempt-" + index, migration_name: name, checksum: name === may ? original : sources.get(name),
    started_us: String(start), finished_us: String(start + 1n),
    finished_at: new Date(Number((start + 1n) / 1000n)), rolled_back_at: null, rolled_back_us: null, applied_steps_count: 1,
  };
}
const names = [...sources.keys()].filter(name => ![...HELD, stock, privacy, TARGET].includes(name));
const pending = [...names, stock, privacy].map(attempt);
const applied = [...pending, attempt(TARGET, pending.length)];
const change = (rows, name, fields) => rows.map(row => row.migration_name === name ? { ...row, ...fields } : row);
const listing = "20260423_add_listing_variants";
const alias = "20260423000000_add_listing_variants";
const upload = "20260801194000_enable_direct_upload_rls";
const emailIndex = "20261002160000_add_user_email_suppression_key_index";
const history = [
  [alias, sources.get(listing)],
  [upload, "41c2099157737e7457997d5ad71932671f5813dcbb436b699671b8af29458ffb"],
  [emailIndex, "a28a86aeec3084e4a41341d415fd1fd98446d32939f0fe55d0e53d5e27d8dece"],
].map(([migration_name, checksum], index) => {
  const start = base - 100n + BigInt(index) * 5n;
  return {
    id: "rollback-" + index, migration_name, checksum, started_us: String(start),
    finished_at: null, finished_us: null, rolled_back_at: new Date(Number(start / 1000n)),
    rolled_back_us: String(start + 3n), applied_steps_count: 0,
  };
});

const inspect = (rows, files = sources) => inspectAll([...rows, ...history], files);
const inspectAll = (rows, files = sources) => readCaseLedger({ query: async sql => {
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
  for (const files of [new Map(withShop.map(f => [f.name, f.checksum])),
    new Map([...sources].toReversed()), new Map(sources).set(TARGET, "f".repeat(64)),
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

test("the three reviewed rollbacks are required, order independent and retained in peer history", async () => {
  assert.equal(sources.get(listing), "a54d0d3371a6149a683719963466305b449a6206ef8ddb4d5dc7eb0db1bb5d5e");
  assert.equal(sources.get(upload), "1bceed7a5076f15ae5c9c46a89bbaecdf583953f7a1ff80b26a8b0e7c21157c4");
  assert.equal(sources.get(emailIndex), "3f2e6061e1de1a6f6c92645979a686ec4d3ee36409dc4499c2c62c90dafe1cf8");
  await verifyRollbackHistory([pending, applied], inspect, inspectAll);
});

async function verifyRollbackHistory(snapshots, inspect, inspectAll) {
  for (const rows of snapshots) {
    const snapshot = await inspect(rows);
    assert.equal(snapshot.applied, rows.length);
    assert.deepEqual(await inspectAll([...history, ...rows].toReversed()), snapshot);
    assert.deepEqual(await inspectAll([...history, ...rows]), snapshot);
    await assert.rejects(inspectAll(rows));
    for (const prior of history) {
      const rest = history.filter(r => r !== prior);
      const withPrior = fields => inspectAll([...rest, { ...prior, ...fields }, ...rows]);
      const canonical = prior.migration_name === alias ? listing : prior.migration_name;
      await assert.rejects(inspectAll([...rest, ...rows]));
      await assert.rejects(inspect(rows.filter(r => r.migration_name !== canonical)));
      await assert.rejects(inspect([...rows, { ...prior, id: "extra-rollback" }]));
      for (const fields of [
        { migration_name: "unknown" }, { migration_name: TARGET }, { migration_name: HELD[0] },
        { migration_name: withShop.at(-1).name },
        { checksum: "0".repeat(64) }, { id: rows[0].id }, { id: rest[0].id }, { id: "" },
        { applied_steps_count: 1 }, { applied_steps_count: "0" },
        { finished_at: new Date(1) }, { finished_us: prior.rolled_back_us },
        { rolled_back_at: null }, { rolled_back_at: new Date(NaN) }, { rolled_back_us: null },
        { rolled_back_us: Number(base) }, { rolled_back_us: "1.5" }, { rolled_back_us: "1" },
        { rolled_back_us: rows.find(r => r.migration_name === stock).started_us },
      ]) await assert.rejects(withPrior(fields));
      if (prior.migration_name !== alias) {
        await assert.rejects(withPrior({ checksum: sources.get(canonical) }));
        const corrected = rows.find(r => r.migration_name === canonical);
        await assert.rejects(withPrior({ rolled_back_us: String(BigInt(corrected.started_us) + 1n) }));
      }
      for (const fields of [{ id: "replaced" }, { started_us: String(BigInt(prior.started_us) + 1n) },
        { rolled_back_us: String(BigInt(prior.rolled_back_us) - 1n) }]) {
        assert.notEqual((await withPrior(fields)).peerHistory, snapshot.peerHistory);
      }
    }
  }
}

test("the shop release admits exactly the reviewed successor on a completed Case history", async () => {
  const all = new Map(withShop.map(f => [f.name, f.checksum]));
  const name = withShop.at(-1).name;
  const last = { ...attempt(name, applied.length), checksum: all.get(name) };
  const done = [...applied, last];
  const check = (rows, inventory = all) => checkAll([...rows, ...history], inventory);
  const checkAll = (rows, inventory = all) => readShopLedger({ query: async sql => {
    assert.match(sql, /^\s*SELECT\b[^;]+FROM public\._prisma_migrations\s*$/iu);
    assert.doesNotMatch(sql, /\b(?:WHERE|DISTINCT|LIMIT|GROUP BY)\b/iu);
    return { rows };
  } }, inventory);
  await verifyRollbackHistory([applied, done], check, checkAll);
  const before = await check(applied.toReversed());
  assert.match(before.peerHistory, /^[a-f0-9]{64}$/u);
  assert.deepEqual(before, { state: "pending", applied: 471, peerHistory: before.peerHistory, targetHistory: null });
  const after = await check(done);
  assert.match(after.targetHistory, /^[a-f0-9]{64}$/u);
  assert.deepEqual(after, { ...before, state: "applied", applied: 472, targetHistory: after.targetHistory });
  assert.deepEqual(await check(done.toReversed()), after);
  assert.notEqual((await check(change(done, TARGET, { id: "other-case" }))).peerHistory, after.peerHistory);
  assert.notEqual((await check(change(done, name, { id: "other-shop" }))).targetHistory, after.targetHistory);

  await assert.rejects(inspect(applied, all), /Case source count/);
  await assert.rejects(inspect(done), /Unknown or held/);
  await assert.rejects(check(applied, sources), /Shop source count/);
  for (const n of [name, TARGET, stock, privacy, HELD[0]]) {
    await assert.rejects(check(applied, new Map(all).set(n, "0".repeat(64))), /Shop source inventory/);
  }
  for (const rows of [applied, done]) {
    await assert.rejects(check(rows.filter(r => r.migration_name !== TARGET)), /Incomplete/);
    await assert.rejects(check(change(rows, TARGET, { started_us: pending.at(-1).finished_us })), /release order/);
    await assert.rejects(check(change(rows, privacy, { started_us: pending.at(-2).finished_us })), /release order/);
    for (const held of HELD) await assert.rejects(check([...rows, attempt(held, 999)]), /Unknown or held/);
  }
  for (const fields of [{ id: applied[0].id }, { applied_steps_count: 0 }, { checksum: "0".repeat(64) },
    { finished_at: null, finished_us: null }, { rolled_back_at: new Date(1) },
    { started_us: applied.at(-1).finished_us }, { started_us: applied.at(-1).started_us }]) {
    await assert.rejects(check(change(done, name, fields)));
  }
  for (const failed of [last, { ...last, finished_us: null, finished_at: null, applied_steps_count: 0 }]) {
    await assert.rejects(check([...done, failed]));
    await assert.rejects(check([failed, ...done]));
  }
});
