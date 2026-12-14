import { readPostagePair, reconcilePostagePair, recheckPostageRepayment } from "../src/lib/postageProvider.ts";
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

const refundId = "a".repeat(32);
const transactionId = "b".repeat(32);
const box = { orderId, transferId, destination, chargeId, live:false,
  label:{...labels[0], transactionId, refundId} };
const bill = {status:"posted",id:"bill_123", transactionId, refundId, currency:"usd", cents:6100, live:false};
function readers(patch = {}) {
  const calls = [];
  return {
    calls, shippoKey:"shippo_test_fixture",
    async request(url, init) {
      calls.push([url,init]);
      return Response.json({object_id:refundId,transaction:transactionId,status:"SUCCESS",test:true,
        object_owner:"private@example.test", ...patch});
    },
    transfers: {
      async retrieve(id,options) {
        calls.push([id,options]);
        return id === transferId ? original : payments[0];
      },
      async retrieveReversal(id, reversal, options) {
        calls.push([id,reversal,options]);
        return deductions[0];
      },
    },
  };
}

test("read only by bound IDs, without logging or returning provider bodies", async () => {
  const source = readers();
  const result = await readPostagePair(box,bill,source);
  assert.deepEqual(result, {state:"matched", credit:{id:bill.id, transactionId, currency:"usd", cents:6100,
    status:"credited"}, repayment:{id:"tr_paid1", reversalId:"trr_box1", transferId, destination,
    cents:6100, currency:"usd", status:"paid"}});
  const [[url, init], ...stripe] = source.calls;
  assert.equal(url, "https://api.goshippo.com/refunds/"+refundId+"/");
  assert.equal(init.headers.Authorization, "ShippoToken shippo_test_fixture");
  assert.equal(init.method,"GET");
  assert.equal(init.redirect,"error");
  assert.equal(init.cache,"no-store");
  assert.ok(init.signal instanceof AbortSignal);
  const options = {timeout:4000,maxNetworkRetries:0};
  assert.deepEqual(stripe,[[transferId,options],[transferId,"trr_box1",options],["tr_paid1",options]]);
});

test("Shippo success without independent credit amount cannot prove repayment", async () => {
  for (const [status,state] of [["SUCCESS","needs_billing"],["PENDING","pending"],["QUEUED","pending"],
    ["ERROR","conflict"],["REFUNDED","conflict"]]) {
    const source = readers({status,amount:"61.00",currency:"USD"});
    assert.deepEqual(await readPostagePair(box,null,source),{state});
    assert.equal(source.calls.length,1);
  }
  for (const patch of [{object_id:"other"},{transaction:"other"},{status:"PENDING"},{test:false},{test:null}]) {
    const source = readers(patch);
    assert.deepEqual(await readPostagePair(box,bill,source),{state:"conflict"});
    assert.equal(source.calls.length,1);
  }
});

test("reject wrong mode, untrusted identifiers and mismatched billing before any reads", async () => {
  const source = readers();
  for (const patch of [{status:"pending"},{status:"reversed"},{id:undefined},{id:refundId},{refundId:"other"},{transactionId:"wrong"},
    {cents:6099},{currency:"eur"},{live:true}]) {
    assert.deepEqual(await readPostagePair(box,{...bill,...patch},source),{state:"conflict"});
  }
  for (const patch of [{refundId:"../"},{refundId:transactionId},{repaymentId:transferId},{reversalId:"bad"}]) {
    assert.deepEqual(await readPostagePair({...box,label:{...box.label,...patch}},null,source),{state:"conflict"});
  }
  assert.deepEqual(await readPostagePair({...box,live:true},null,source),{state:"conflict"});
  assert.equal(source.calls.length,0);
});

test("provider errors stay inconclusive and changed repayments block a match", async () => {
  for (const request of [async()=>new Response("private",{status:503}),async()=>new Response("invalid"),
    async()=>Response.json({large:"x".repeat(5000)}),async()=>{throw new Error("private");}]) {
    assert.deepEqual(await readPostagePair(box,bill,{...readers(),request}),{state:"unavailable"});
  }
  const source = readers();
  source.transfers.retrieveReversal = async()=>{throw new Error("private");};
  assert.deepEqual(await readPostagePair(box,bill,source),{state:"unavailable"});
  const changed = readers();
  changed.transfers.retrieve = async id => id === transferId ? original : {...payments[0],amount_reversed:1};
  assert.deepEqual(await readPostagePair(box,bill,changed),{state:"conflict"});
});

test("two equal boxes cannot exchange billing records, deductions or repayments", async () => {
  const second = { ...box, label:{ ...labels[1], transactionId:"c".repeat(32), refundId:"d".repeat(32) } };
  const otherBill = { ...bill, id:"bill_456", transactionId:second.label.transactionId, refundId:second.label.refundId };
  const source = readers({object_id:otherBill.refundId,transaction:otherBill.transactionId});
  assert.deepEqual(await readPostagePair(second,bill,source),{state:"conflict"});
  assert.equal(source.calls.length,0);
  assert.deepEqual(await readPostagePair(second,otherBill,source),{state:"conflict"});
  source.transfers.retrieveReversal = async()=>deductions[1];
  assert.deepEqual(await readPostagePair(second,otherBill,source),{state:"conflict"});
  source.transfers.retrieve = async id => id === transferId ? original : payments[1];
  const one = await readPostagePair(box,bill,readers());
  const two = await readPostagePair(second,otherBill,source);
  assert.equal(two.state,"matched");
  const snapshot = { ...expected, labels:[box.label,second.label], credits:[two.credit,one.credit],
    repayments:[one.repayment,two.repayment] };
  assert.equal(comparePostageEvidence(snapshot).state,"matched");
  const reused = await readPostagePair(second,{...otherBill,id:bill.id},source);
  assert.deepEqual(comparePostageEvidence({...snapshot,credits:[one.credit,reused.credit]}),{state:"conflict"});
});

test("record only the verified receipt even if inputs change during provider reads", async () => {
  const input = structuredClone(box);
  const billing = structuredClone(bill);
  const writes = [];
  const result = reconcilePostagePair(input,billing,readers(),async receipt => {
    writes.push(receipt);
    return "recorded";
  });
  input.orderId = "different";
  input.chargeId = "ch_wrong";
  input.label.packageId = "sibling";
  input.label.refundId = "e".repeat(32);
  billing.id = "other";
  assert.equal(await result,"recorded");
  assert.deepEqual(writes,[{
    orderId, transferId, chargeId, packageId:box.label.packageId, transactionId, refundId,
    reversalId:box.label.reversalId, cents:6100, currency:"usd", creditId:bill.id, repaymentId:box.label.repaymentId,
  }]);
});

test("unknown and failed writes stay inconclusive and never retry inside the check", async () => {
  for (const outcome of ["replay","conflict","challenged",null,"ok",{state:"recorded"},new Error("private")]) {
    let writes = 0;
    const result = await reconcilePostagePair(box,bill,readers(),async () => {
      writes++;
      if (outcome instanceof Error) throw outcome;
      return outcome;
    });
    assert.equal(result,["replay","conflict","challenged"].includes(outcome) ? outcome : "unavailable");
    assert.equal(writes,1);
  }
});

test("missing or contradictory evidence never reaches the receipt writer", async () => {
  let writes = 0;
  for (const [source,billing,state] of [
    [readers({status:"QUEUED"}),null,"pending"],
    [readers(),null,"needs_billing"],
    [readers({transaction:"wrong"}),bill,"conflict"],
    [readers(),{...bill,cents:6099},"conflict"],
    [{...readers(),request:async()=>{throw new Error("private");}},bill,"unavailable"],
  ]) {
    assert.equal(await reconcilePostagePair(box,billing,source,async()=>{writes++;}),state);
  }
  assert.equal(writes,0);
});

test("only a fully identified partial or full repayment reversal can challenge a receipt", async () => {
  const calls = [];
  const challenge = async (...args) => { calls.push(args); return "challenged"; };
  const checkRepayment = patch => recheckPostageRepayment(box,{
    ...readers().transfers,
    retrieve:async id => id === transferId ? original : {...payments[0],...patch},
  },challenge);
  assert.equal(await checkRepayment({}),"unchanged");
  for (const patch of [{amount_reversed:-1},{amount_reversed:0.1},{amount_reversed:6101},
    {amount_reversed:6100},{reversed:true},{id:"tr_other"},{amount:6099},{destination:"acct_other"},
    {metadata:{...payments[0].metadata,orderId:"other"}},{balance_transaction:"txn_cost0"},{livemode:true}]) {
    assert.equal(await checkRepayment({amount_reversed:1,...patch}),"conflict");
  }
  assert.deepEqual(calls,[]);
  assert.equal(await checkRepayment({amount_reversed:1}),"challenged");
  assert.equal(await checkRepayment({amount_reversed:6100,reversed:true}),"challenged");
  const args = [orderId,box.label.packageId,"repayment_changed",box.label.repaymentId];
  assert.deepEqual(calls,[[...args,1],[...args,6100]]);
});

test("late checks fail closed on missing records, unknown writes and lost responses", async () => {
  const source = readers();
  let writes = 0;
  const fail = async () => { writes++; throw new Error("private"); };
  assert.equal(await recheckPostageRepayment({...box,transferId:""},source.transfers,fail),"conflict");
  assert.equal(source.calls.length,0);
  source.transfers.retrieve = async () => { throw new Error("private"); };
  assert.equal(await recheckPostageRepayment(box,source.transfers,fail),"unavailable");
  assert.equal(writes,0);
  source.transfers.retrieve = async id => id === transferId ? original : {...payments[0],amount_reversed:2};
  assert.equal(await recheckPostageRepayment(box,source.transfers,fail),"unavailable");
  assert.equal(writes,1);
  assert.equal(await recheckPostageRepayment(box,source.transfers,async()=>"recorded"),"unavailable");
  assert.equal(await recheckPostageRepayment(box,source.transfers,async()=>"conflict"),"conflict");
});
