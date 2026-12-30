import assert from "node:assert/strict";
import test from "node:test";
import { LABEL_STEPS } from "../scripts/order-label-rollout-stage.mjs";
import { compareLabelReceipts, labelApproval } from "../scripts/order-label-rollout-inspect.mjs";

const release = "a".repeat(40);
const target = LABEL_STEPS.at(-1).name;

test("only this preparation may run and no retirement attestation applies", () => {
  const env = { RELEASE_COMMIT: release, LABEL_TARGET: target };
  assert.deepEqual(labelApproval(env, release), { target, retirement: null });
  for (const delta of [
    { RELEASE_COMMIT: "b".repeat(40) }, { SENDERS_RETIRED: "true" }, { RETIREMENT_SHA256: "c".repeat(64) },
    { LABEL_TARGET: "20261231120000_correct_order_legacy_label_receipts" },
    ...LABEL_STEPS.slice(0, -1).map(step => ({ LABEL_TARGET: step.name })),
  ]) assert.throws(() => labelApproval({ ...env, ...delta }, release));
});

function record(step, state) {
  const applied = step.applied - Number(state === "pending");
  const retained = "f".repeat(64);
  const ledger = {
    applied, state, target: step.name, manifest: step.manifest, predecessor: retained,
    history: Array.from({ length: applied - 473 }, (_, i) => String(i + 1).repeat(64)),
  };
  return {
    release, runId: "10", attempt: "1", target: step.name, retirement: null,
    drain: null,
    snapshot: { ledger, casePosture: retained, shopPosture: retained, installed: retained, retained },
  };
}

test("one reviewed step or a no-op preserves all prior receipts without a cutover", () => {
  for (const step of LABEL_STEPS.slice(-1)) {
    const before = record(step, "pending");
    const after = record(step, "applied");
    compareLabelReceipts(before, after);
    compareLabelReceipts(after, after);
    const drift = [
      { release: "b".repeat(40) }, { runId: "11" }, { attempt: "2" }, { target: "other" },
      { snapshot: { ...after.snapshot, retained: "6".repeat(64) } },
      { retirement: "1".repeat(64) },
      { drain: { ...after.drain, finalized: 11 } },
    ];
    for (const change of drift) assert.throws(() => compareLabelReceipts(before, { ...after, ...change }));
    assert.throws(() => compareLabelReceipts(before, before));
  }
});
