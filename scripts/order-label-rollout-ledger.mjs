import assert from "node:assert/strict";
import { sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { readRefundLedger } from "./order-refund-history-ledger.mjs";
import { REFUND_TARGET } from "./order-refund-history-stage.mjs";
import { LABEL_STEPS, verifyLabelSources } from "./order-label-rollout-stage.mjs";

// The predecessor validator checks all unrecognized attempts, including the
// three historical rollbacks. Never filter by success or skip a missing step.
export async function readLabelLedger(client, sources, target) {
  verifyLabelSources(sources);
  const chosen = LABEL_STEPS.find(step => step.name === target);
  assert.ok(chosen);
  const previous = new Map(sources);
  for (const step of LABEL_STEPS) assert.ok(previous.delete(step.name));
  const appended = new Map();
  let refund;
  const baseline = await readRefundLedger({
    async query(sql) {
      const { rows } = await client.query(sql);
      const peers = [];
      const ids = new Set();
      for (const row of rows) {
        assert.ok(typeof row.id === "string" && row.id.length > 0 && !ids.has(row.id));
        ids.add(row.id);
        if (row.migration_name === REFUND_TARGET) refund = row;
        const step = LABEL_STEPS.find(s => s.name === row.migration_name);
        if (!step) peers.push(row);
        else {
          assert.ok(step.applied <= chosen.applied && !appended.has(step.name));
          appended.set(step.name, row);
        }
      }
      return { rows: peers };
    },
  }, previous);
  assert.equal(baseline.state, "applied");
  assert.equal(baseline.applied, 473);
  let end = BigInt(refund.finished_us);
  const history = [];
  for (const step of LABEL_STEPS) {
    if (step.applied > chosen.applied) break;
    const row = appended.get(step.name);
    if (!row) {
      assert.equal(step.name, target);
      break;
    }
    assert.equal(row.checksum, step.checksum);
    assert.equal(row.applied_steps_count, 1);
    assert.equal(row.rolled_back_at, null);
    assert.equal(row.rolled_back_us, null);
    assert.ok(row.finished_at instanceof Date && Number.isFinite(row.finished_at.getTime()));
    assert.match(row.started_us, /^[0-9]+$/u);
    assert.match(row.finished_us, /^[0-9]+$/u);
    assert.ok(end < BigInt(row.started_us) && BigInt(row.started_us) <= BigInt(row.finished_us));
    end = BigInt(row.finished_us);
    history.push(sha256(JSON.stringify([row.id, step.name, row.checksum, row.started_us, row.finished_us])));
  }
  const applied = 473 + history.length;
  return {
    applied,
    state: applied === chosen.applied ? "applied" : "pending",
    target,
    manifest: chosen.manifest,
    predecessor: sha256(JSON.stringify(baseline)),
    history,
  };
}

export function compareLabelLedgers(before, after) {
  const step = LABEL_STEPS.find(s => s.name === after.target);
  assert.ok(step);
  assert.equal(after.applied, step.applied);
  assert.equal(after.manifest, step.manifest);
  assert.equal(after.state, "applied");
  assert.equal(after.history.length, step.applied - 473);
  for (const value of [after.predecessor, ...after.history]) assert.match(value, /^[a-f0-9]{64}$/u);
  assert.deepEqual(before, before.state === "pending"
    ? { ...after, state: "pending", applied: step.applied - 1, history: after.history.slice(0, -1) }
    : after);
}
