import assert from "node:assert/strict";
import { sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { readRefundLedger } from "./order-refund-history-ledger.mjs";
import { REFUND_TARGET } from "./order-refund-history-stage.mjs";
import { SUPPORT_TARGET, SUPPORT_MANIFEST } from "./support-provider-deletion-stage.mjs";

// Validate the complete refund reader history and its protected predecessors.
export async function readSupportLedger(client, sources) {
  const previous = new Map(sources);
  assert.equal(sha256([...previous].map(([n, h]) => n + " " + h + "\n").join("")), SUPPORT_MANIFEST);
  previous.delete(SUPPORT_TARGET);
  let target;
  let refund;
  const ledger = await readRefundLedger({
    async query(sql) {
      const { rows } = await client.query(sql);
      const targets = rows.filter(r => r.migration_name === SUPPORT_TARGET);
      assert.ok(targets.length <= 1, "Unexpected support correction attempts");
      target = targets[0];
      const peers = rows.filter(r => r.migration_name !== SUPPORT_TARGET);
      assert.ok(!target || !peers.some(r => r.id === target.id));
      refund = peers.find(r => r.migration_name === REFUND_TARGET);
      return { rows: peers };
    },
  }, previous);
  assert.equal(ledger.state, "applied", "Installed refund readers required");
  assert.equal(ledger.applied, 473);
  let targetHistory = null;
  if (target) {
    assert.equal(typeof target.id, "string");
    assert.ok(target.id.length > 0);
    assert.equal(target.checksum, sources.get(SUPPORT_TARGET));
    assert.equal(target.applied_steps_count, 1);
    assert.equal(target.rolled_back_at, null);
    assert.equal(target.rolled_back_us, null);
    assert.ok(target.finished_at instanceof Date && Number.isFinite(target.finished_at.getTime()));
    assert.match(target.started_us, /^[0-9]+$/u);
    assert.match(target.finished_us, /^[0-9]+$/u);
    assert.ok(BigInt(refund.finished_us) < BigInt(target.started_us));
    assert.ok(BigInt(target.started_us) <= BigInt(target.finished_us));
    targetHistory = sha256(JSON.stringify([target.id, SUPPORT_TARGET, target.checksum,
      target.started_us, target.finished_us, target.applied_steps_count]));
  }
  return {
    state: target ? "applied" : "pending", applied: target ? 474 : 473,
    peerHistory: ledger.peerHistory, shopHistory: ledger.shopHistory, refundHistory: ledger.targetHistory, targetHistory,
  };
}
