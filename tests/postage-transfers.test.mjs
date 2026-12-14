import test from "node:test";
import assert from "node:assert/strict";
import { checkPostageTransfers as check } from "../src/lib/postageTransfers.ts";
import { comparePostageEvidence } from "../src/lib/postageReview.ts";

const orderId = "sample";
const transferId = "tr_original";
const destination = "acct_original";
const chargeId = "ch_order";
const labels = [1,2].map(i => ({ cents:6100, currency:"usd", transactionId:"label"+i,
  packageId:"parcel"+i, reversalId:"trr_box"+i, repaymentId:"tr_paid"+i }));
const expected = { labels, orderId, chargeId, transferId, destination, live:false };
const original = { id:transferId, object:"transfer", amount:20000, amount_reversed:12200, reversed:false,
  balance_transaction:"txn_original", created:1, currency:"usd", livemode:false,
  destination:{id:destination}, source_transaction:chargeId };
const deductions = labels.map(({reversalId},i) => ({ id:reversalId, object:"transfer_reversal",
  transfer:{id:transferId}, source_refund:null, amount:6100, currency:"usd", created:2,
  balance_transaction:"txn_cost"+i, metadata:{orderId, reason:"label_cost_deduction"} }));
const payments = labels.map(({reversalId, repaymentId},i) => ({ ...original, id:repaymentId,
  amount:6100, amount_reversed:0, created:3, source_transaction:null, destination,
  balance_transaction:{id:"txn_paid"+i}, metadata:{orderId, transferId, reversalId, reason:"postage_reimbursement"} }));

test("two equal reimbursements match independently and still need separate carrier credits", () => {
  const result = check(expected, original, deductions, payments.toReversed());
  assert.equal(result.state,"verified");
  const snapshot = { ...expected, repayments:result.repayments, credits:[] };
  assert.equal(comparePostageEvidence(snapshot).state,"review");
  snapshot.credits = labels.map(({transactionId},i) => ({id:"credit"+i, transactionId, status:"credited",
    cents:6100, currency:"usd"}));
  assert.equal(comparePostageEvidence(snapshot).state,"matched");
});

test("charge, environment, reversal and destination must all match original records", () => {
  for (const patch of [{source_transaction:"ch_other"},{destination:"acct_new"},{livemode:true},
    {amount_reversed:12199},{amount:12000},{balance_transaction:null},{currency:"eur"}]) {
    assert.deepEqual(check(expected,{...original,...patch},deductions,payments),{state:"conflict"});
  }
  for (const patch of [{transfer:"tr_other"},{source_refund:"re_buyer"},{amount:6101},{created:0},
    {metadata:null},{metadata:{orderId,reason:"refund"}},{balance_transaction:"txn_original"}]) {
    assert.deepEqual(check(expected,original,[{...deductions[0],...patch},deductions[1]],payments),{state:"conflict"});
  }
});

test("corrections, substitutions, missing or duplicated repayments fail closed", () => {
  const metadata = payments[0].metadata;
  for (const patch of [{id:"tr_substitute"},{amount_reversed:1},{reversed:true},{livemode:true},
    {source_transaction:chargeId},{amount:6099},{destination:"acct_new"},{created:1},
    {balance_transaction:"txn_cost0"},{metadata:null},{metadata:{...metadata,orderId:"other"}},
    {metadata:{...metadata,reversalId:labels[1].reversalId}}]) {
    assert.deepEqual(check(expected,original,deductions,[{...payments[0],...patch},payments[1]]),{state:"conflict"});
  }
  for (const list of [[], payments.slice(1),[payments[0],payments[0]]]) {
    assert.deepEqual(check(expected,original,deductions,list),{state:"conflict"});
  }
});
