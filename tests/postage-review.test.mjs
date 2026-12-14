import test from "node:test";
import assert from "node:assert/strict";
import { comparePostageEvidence as compare } from "../src/lib/postageReview.ts";

const money = { currency: "usd", cents: 6100 };
const original = { transferId: "tr_original", destination: "acct_original" };
const labels = [1, 2].map(i => ({ ...money, packageId: "box" + i, transactionId: "txn" + i, reversalId: "trr_" + i }));
const credits = labels.map(({ transactionId }, i) => ({ ...money, transactionId, id: "credit" + i, status: "credited" }));
const repayments = labels.map(({ reversalId }, i) => ({ ...money, ...original, reversalId, id: "tr_paid" + i, status: "paid" }));
const full = { ...original, labels, credits, repayments };

test("missing and delayed evidence stays attached to the correct equal-price box", () => {
  assert.deepEqual(compare({ ...full, credits: [credits[1]], repayments: [repayments[0]] }), {
    state: "review", packages: [
      { packageId: "box1", carrier: "unknown", maker: "paid" },
      { packageId: "box2", carrier: "credited", maker: "unknown" },
    ],
  });
  assert.equal(compare({ ...full, credits: [], repayments: [] }).state, "review");
  for (const [key, statuses] of [["credits", ["pending", "denied"]], ["repayments", ["pending", "failed"]]]) {
    for (const status of statuses) {
      assert.equal(compare({ ...full, [key]: [{ ...full[key][0], status }, full[key][1]] }).state, "review");
    }
  }
  assert.equal(compare({ ...full, credits: credits.toReversed() }).state, "matched");
  assert.deepEqual(compare(full), compare({ ...full, repayments: repayments.toReversed() }));
});

test("reused receipts, duplicate targets, unrelated refunds and amount errors never net against a sibling", () => {
  for (const key of ["labels", "credits", "repayments"]) {
    const [one, two] = full[key];
    for (const patch of [{ cents: 6101 }, { cents: 0 }, { cents: 6100.1 }, { currency: "eur" }, { currency: undefined }, { currency: "USD" },
      ...(key === "labels" ? [{ packageId: two.packageId }, { reversalId: two.reversalId }] :
        [{ id: two.id }, { status: "unknown" }, { id: "" }]),
      ...(key === "credits" ? [{ id: one.transactionId }] : []),
      ...(key === "repayments" ? [{ transferId: "other" }, { destination: "acct_new" },
        { id: original.transferId }, { reversalId: "other" }] : [{ transactionId: "other" }])]) {
      assert.deepEqual(compare({ ...full, [key]: [{ ...one, ...patch }, two] }), { state: "conflict" });
    }
    assert.equal(compare({ ...full, [key]: [one, two, one] }).state, "conflict");
  }
  assert.equal(compare({ ...full, labels: [], credits: [], repayments: [] }).state, "conflict");
});
