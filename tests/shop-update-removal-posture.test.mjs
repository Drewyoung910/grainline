import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { SHOP_MANIFEST, SHOP_TARGET } from "../scripts/pending-order-case-ledger.mjs";
import { compareShopReceipts, readShopPosture } from "../scripts/shop-update-removal-posture.mjs";

const audit = "grainline_admin_audit_append";
const mail = "grainline_email_outbox_cancel_seller_broadcast";
function body(migration, name) {
  const root = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
  const text = readFileSync(join(root, migration, "migration.sql"), "utf8");
  const parts = text.split("$" + name + "$");
  assert.equal(parts.length, 3);
  return sha256(parts[1]);
}
const predecessor = {
  [audit]: "20261102010000_prepare_admin_audit_log_authorities",
  [mail]: "20261101080000_prepare_email_service_least_privilege",
};
const rows = applied => [audit, mail].map((name, i) => ({
  name, body: body(applied ? SHOP_TARGET : predecessor[name], name),
  identity_ok: true, owner_ok: true, access_ok: true, read_only: true,
  table_count: 10, forced_count: 2, posture: (i ? "a" : "b").repeat(64),
}));
const client = rows => ({
  async query(sql) {
    assert.match(sql, /^\s*WITH\b/);
    assert.match(sql, /pg_catalog\.pg_proc/);
    assert.match(sql, /pg_catalog\.pg_policy/);
    assert.doesNotMatch(sql, /\b(UPDATE|INSERT|DELETE|BEGIN|COMMIT|ROLLBACK)\b/i);
    return { rows };
  },
});

test("shop posture admits only the matching pair, with a stable digest across the body change", async () => {
  const before = await readShopPosture(client(rows(false)), "pending");
  assert.match(before, /^[a-f0-9]{64}$/);
  assert.equal(await readShopPosture(client(rows(true)), "applied"), before);
  for (const applied of [false, true]) {
    const state = applied ? "applied" : "pending";
    const pair = rows(applied);
    await assert.rejects(readShopPosture(client(rows(!applied)), state));
    for (const i of [0, 1]) {
      await assert.rejects(readShopPosture(client(pair.with(i, rows(!applied)[i])), state));
      await assert.rejects(readShopPosture(client([...pair, pair[i]]), state));
      await assert.rejects(readShopPosture(client([pair[i]]), state));
      for (const drift of [{ identity_ok: false }, { owner_ok: false }, { read_only: false },
        { access_ok: null }, { access_ok: false }, { name: pair[1 - i].name }, { table_count: 9 },
        { forced_count: 1 }, { posture: "x".repeat(64) }]) {
        await assert.rejects(readShopPosture(client(pair.with(i, { ...pair[i], ...drift })), state));
      }
      assert.notEqual(await readShopPosture(client(pair.with(i, { ...pair[i], posture: "d".repeat(64) })), state), before);
    }
  }
  await assert.rejects(readShopPosture({ query: () => assert.fail("unexpected query") }, "unknown"), /Unknown shop state/);
});

test("shop receipts bind the exact run, earlier history, Case and shop permissions and retry", () => {
  const before = {
    state: "pending", applied: 471, target: SHOP_TARGET, manifest: SHOP_MANIFEST,
    runId: "12", release: "a".repeat(40), targetHistory: null, peerHistory: "b".repeat(64),
    casePosture: "c".repeat(64), shopPosture: "d".repeat(64),
  };
  const after = { ...before, state: "applied", applied: 472, targetHistory: "e".repeat(64) };
  for (const first of [before, after]) {
    compareShopReceipts(first, after);
    assert.throws(() => compareShopReceipts(first, before));
    for (const field of Object.keys(after)) {
      assert.throws(() => compareShopReceipts(first, { ...after, [field]: "bad" }));
      const missing = { ...after };
      delete missing[field];
      assert.throws(() => compareShopReceipts(missing, missing));
    }
    for (const field of ["shopPosture", "casePosture", "peerHistory"]) {
      assert.throws(() => compareShopReceipts(first, { ...after, [field]: "f".repeat(64) }));
    }
  }
  assert.throws(() => compareShopReceipts(after, { ...after, targetHistory: "f".repeat(64) }));
});
