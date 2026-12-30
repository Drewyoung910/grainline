import assert from "node:assert/strict";
import { sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { readShopLedger, SHOP_TARGET } from "./pending-order-case-ledger.mjs";
import { REFUND_TARGET, REFUND_MANIFEST } from "./order-refund-history-stage.mjs";

// Let the unchanged shop reader validate every predecessor attempt, including
// its three required rollback receipts, historical May bytes and manual peers.
export async function readRefundLedger(client, sources) {
  const previous = new Map(sources);
  assert.equal(sha256([...previous].map(([n, h]) => n + " " + h + "\n").join("")), REFUND_MANIFEST);
  previous.delete(REFUND_TARGET);
  let target;
  let shop;
  const ledger = await readShopLedger({
    async query(sql) {
      const { rows } = await client.query(sql);
      const targets = rows.filter(r => r.migration_name === REFUND_TARGET);
      assert.ok(targets.length <= 1, "Unexpected reader attempts");
      target = targets[0];
      const peers = rows.filter(r => r.migration_name !== REFUND_TARGET);
      assert.ok(!target || !peers.some(r => r.id === target.id));
      shop = peers.find(r => r.migration_name === SHOP_TARGET);
      return { rows: peers };
    },
  }, previous);
  assert.equal(ledger.state, "applied", "Installed shop correction required");
  assert.equal(ledger.applied, 472);
  let targetHistory = null;
  if (target) {
    assert.equal(typeof target.id, "string");
    assert.ok(target.id.length > 0);
    assert.equal(target.checksum, sources.get(REFUND_TARGET));
    assert.equal(target.applied_steps_count, 1);
    assert.equal(target.rolled_back_at, null);
    assert.equal(target.rolled_back_us, null);
    assert.ok(target.finished_at instanceof Date && Number.isFinite(target.finished_at.getTime()));
    assert.match(target.started_us, /^[0-9]+$/u);
    assert.match(target.finished_us, /^[0-9]+$/u);
    assert.ok(BigInt(shop.finished_us) < BigInt(target.started_us));
    assert.ok(BigInt(target.started_us) <= BigInt(target.finished_us));
    targetHistory = sha256(JSON.stringify([target.id, REFUND_TARGET, target.checksum,
      target.started_us, target.finished_us, target.applied_steps_count]));
  }
  return {
    state: target ? "applied" : "pending", applied: target ? 473 : 472,
    peerHistory: ledger.peerHistory, shopHistory: ledger.targetHistory, targetHistory,
  };
}
