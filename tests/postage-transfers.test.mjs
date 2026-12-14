import { correctionInventory } from "./helpers/postage-corrections.mjs";
import { recordPostageCorrections, readPostageCorrections, readPostagePair, reconcilePostagePair, recheckPostageRepayment } from "../src/lib/postageProvider.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { checkPostageTransfers as check, comparePostageCorrections } from "../src/lib/postageTransfers.ts";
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

function correctionFixture(amounts = [250,6100]) {
  const changed = payments.map((t,i)=>({...t,amount_reversed:amounts[i],reversed:amounts[i]===t.amount}));
  const links = labels.map((l,i)=>({packageId:l.packageId, reversedCents:amounts[i],
    repaymentReversalId:"trr_return"+i, correctionId:"tr_fixed"+i}));
  const reversals = deductions.map((d,i)=>({...d, id:links[i].repaymentReversalId, transfer:payments[i].id,
    amount:amounts[i],created:4,balance_transaction:"txn_return"+i}));
  const fixes = payments.map((t,i)=>({...t,id:links[i].correctionId,amount:amounts[i],created:5,
    balance_transaction:"txn_fixed"+i,metadata:{reason:"postage_correction",orderId,
      packageId:labels[i].packageId,repaymentId:t.id,repaymentReversalId:reversals[i].id}}));
  const compare = () => comparePostageCorrections({...expected,corrections:links},original,deductions,
    changed,reversals,fixes);
  return {changed,links,reversals,fixes,compare};
}

test("partial and full corrections match by original deduction and destination in any order",()=>{
  const {compare,links,reversals,fixes,changed} = correctionFixture();
  fixes.reverse();
  links.reverse();
  changed.reverse();
  reversals.reverse();
  assert.deepEqual(compare(),{state:"compared",packages:[
    {packageId:"parcel1",correctedCents:250},{packageId:"parcel2",correctedCents:6100}]});
  assert.deepEqual(check(expected,original,deductions,changed),{state:"conflict"});
});

test("equally priced packages reject reused, missing and swapped corrective transfers",()=>{
  for(const alter of [
    f=>f.links.pop(),f=>f.reversals.pop(),f=>f.fixes.pop(),f=>f.changed.pop(),
    f=>f.fixes.push(f.fixes[0]),f=>f.reversals.push(f.reversals[1]),
    f=>f.links[1]=f.links[0],f=>f.fixes[1]=f.fixes[0],f=>f.reversals[0]=f.reversals[1],
    f=>f.changed[0]=f.changed[1],f=>f.links[1].correctionId=f.links[0].correctionId,
    f=>f.links[0].repaymentReversalId=f.links[1].repaymentReversalId,
    f=>f.fixes[0].metadata=f.fixes[1].metadata,f=>f.fixes[0].metadata.orderId="another",
    f=>f.fixes[0].metadata.packageId="parcel2",f=>f.fixes[1].metadata.repaymentId=payments[0].id,
    f=>f.fixes[1].metadata.repaymentReversalId=f.reversals[0].id,
    f=>f.links[0].correctionId=f.fixes[0].id=payments[1].id,
    f=>f.links[0].repaymentReversalId=f.reversals[0].id=f.fixes[0].metadata.repaymentReversalId=deductions[1].id,
  ]){
    const f=correctionFixture([250,250]);
    alter(f);
    assert.deepEqual(f.compare(),{state:"conflict"},String(alter));
  }
});

test("stale amounts, duplicate balances and reversals of corrections stay unresolved",()=>{
  for(const patch of [{amount:249},{amount:251},{amount_reversed:1},{currency:"eur"},{destination:"acct_other"},
    {metadata:null},{source_transaction:chargeId},{livemode:true},{created:3},{balance_transaction:"txn_return1"},
    {balance_transaction:"txn_paid0"},{balance_transaction:"txn_fixed1"}]){
    const f=correctionFixture();
    Object.assign(f.fixes[0],patch);
    assert.deepEqual(f.compare(),{state:"conflict"});
  }
  for(const patch of [{created:2},{transfer:payments[1].id},{amount:249},{source_refund:"re_buyer"},
    {currency:"eur"},{balance_transaction:"txn_cost0"}]){
    const f=correctionFixture();
    Object.assign(f.reversals[0],patch);
    assert.deepEqual(f.compare(),{state:"conflict"});
  }
  const f=correctionFixture();
  f.changed[0].amount_reversed++;
  assert.deepEqual(f.compare(),{state:"conflict"});
});

test("correction reads use specific transfers once, with no requests for duplicate links", async () => {
  const {links,changed,reversals,fixes} = correctionFixture();
  const input = {...expected,corrections:links};
  const calls = [];
  const transfers = {
    async retrieve(id,opts) {
      calls.push([id,opts]);
      return [original,...changed,...fixes].find(t=>t.id===id);
    },
    async retrieveReversal(id,ref,opts) {
      calls.push([id,ref,opts]);
      return [...deductions,...reversals].find(t=>t.id===ref && (t.transfer.id??t.transfer)===id);
    },
  };
  for (const patch of [{labels:Array(101).fill(labels[0])},{corrections:[links[0],links[0]]},
    {labels:[labels[0],labels[0]]}, ...[{correctionId:payments[1].id},{repaymentReversalId:deductions[0].id},
      {correctionId:"../"},{packageId:"other"},{reversedCents:6101}].map(x=>({corrections:[{...links[0],...x}]}))]) {
    assert.deepEqual(await readPostageCorrections({...input,...patch},transfers),{state:"conflict"});
  }
  assert.equal(calls.length,0);
  const pending = readPostageCorrections(input,transfers);
  input.corrections = [];
  assert.deepEqual(await pending,{state:"compared",packages:[
    {packageId:"parcel1",correctedCents:250},{packageId:"parcel2",correctedCents:6100}]});
  assert.equal(calls.length,9);
  assert.equal(calls.filter(c=>c.length===2 && c[0]===transferId).length,1);
  for (const call of calls) assert.deepEqual(call.at(-1),{timeout:4000,maxNetworkRetries:0});
  transfers.retrieveReversal = async()=>{throw new Error("private");};
  assert.deepEqual(await readPostageCorrections({...input,corrections:links},transfers),{state:"unavailable"});
});

test("a slow transfer read exhausts the shared budget before checking more packages", async t => {
  const {links} = correctionFixture();
  let now = 0;
  t.mock.method(performance,"now",()=>now);
  let reads = 0;
  const transfers = {
    async retrieve() { reads++; now=10001; return original; },
    async retrieveReversal() { reads++; return deductions[0]; },
  };
  assert.deepEqual(await readPostageCorrections({...expected,corrections:links},transfers),{state:"unavailable"});
  assert.equal(reads,1);
});

test("a lost correction response retries only on request with the same verified snapshot", async () => {
  const {links,changed,reversals,fixes} = correctionFixture();
  const input = {...expected,corrections:links};
  const transfers = {
    retrieve:async id=>[original,...changed,...fixes].find(t=>t.id===id),
    retrieveReversal:async (_,id)=>[...deductions,...reversals].find(t=>t.id===id),
  };
  const writes = [];
  const save = async (...args) => {
    writes.push(args);
    if (writes.length === 1) throw new Error("private");
    return "replay";
  };
  const copy = structuredClone(input);
  const first = recordPostageCorrections(copy,transfers,save);
  copy.labels[0].repaymentId = "tr_wrong";
  copy.corrections[0].correctionId = "tr_wrong";
  copy.orderId = "wrong";
  assert.equal(await first,"unavailable");
  assert.equal(writes.length,1);
  assert.equal(await recordPostageCorrections(input,transfers,save),"replay");
  assert.deepEqual(writes[0],writes[1]);
  assert.deepEqual(writes[0].slice(0,3),[orderId,transferId,chargeId]);
  assert.deepEqual(writes[0][3].parcel1,{cents:6100,reversedCents:250,repaymentId:"tr_paid1",
    reversalId:"trr_box1",correctionId:"tr_fixed0",repaymentReversalId:"trr_return0"});
  fixes[0].amount++;
  assert.equal(await recordPostageCorrections(input,transfers,save),"conflict");
  transfers.retrieve = async()=>{throw new Error("private");};
  assert.equal(await recordPostageCorrections(input,transfers,save),"unavailable");
  assert.equal(writes.length,2);
});

test("complete records support large corrections without multiplying provider requests", async () => {
  for (const size of [101,200,4950]) {
    const {input,records} = correctionInventory(size, size === 200 ? Array.from({length:size},(_,i)=>i+1) : [1,size]);
    records.deductions.reverse();
    records.fixes.reverse();
    let writes = 0, reads = 0;
    const transfers = {retrieve:async()=>{reads++;},retrieveReversal:async()=>{reads++;}};
    const save = async (order,transfer,charge,rows) => {
      writes++;
      assert.deepEqual([order,transfer,charge],[input.orderId,input.transferId,input.chargeId]);
      assert.equal(Object.keys(rows).length,size);
      assert.equal(rows[input.labels.at(-1).packageId].correctionId,"tr_corrected"+size);
      assert.equal(Object.values(rows).filter(r=>r.correctionId).length,input.corrections.length);
      return "recorded";
    };
    assert.equal(await recordPostageCorrections(input,{records},save),"recorded");
    assert.equal(writes,1);
    assert.equal(await recordPostageCorrections(input,transfers,save),"unavailable");
    assert.equal(reads,0);
    assert.equal(writes,1);
  }
});

test("late or cross-package mismatches cannot write a partial correction set", async () => {
  let calls=0;
  const save = async () => { calls++; return "recorded"; };
  for (const change of [
    f=>f.records.deductions.pop(),
    f=>f.records.repayments.at(-1).amount_reversed++,
    f=>f.records.fixes.at(-1).balance_transaction=f.records.deductions[0].balance_transaction,
    f=>f.records.fixes.at(-1).balance_transaction={id:[f.records.original.balance_transaction]},
    f=>f.records.fixes.at(-1).metadata.packageId=f.input.labels[0].packageId,
    f=>f.records.fixes.at(-1).livemode=true,
    f=>f.records.reversals.push(f.records.reversals[0]),
    f=>f.records.repayments[101].id=f.records.repayments[0].id,
    f=>f.input.labels[102].packageId=f.input.labels[1].packageId,
    f=>f.input.corrections[1].correctionId=f.input.corrections[0].correctionId,
    f=>f.records.original.source_transaction="ch_other",
    f=>f.records.repayments[100].destination="acct_other",
    f=>f.records.reversals[1].transfer=f.records.repayments[0].id,
  ]) {
    const f=correctionInventory(200);
    change(f);
    assert.equal(await recordPostageCorrections(f.input,{records:f.records},save),"conflict",String(change));
  }
  const oversized=correctionInventory(4951);
  assert.equal(await recordPostageCorrections(oversized.input,{records:oversized.records},save),"conflict");
  assert.equal(calls,0);
});

test("balance references must be strings even inside expanded records",async()=>{
  const {input,records}=correctionInventory(2);
  const refs=[records.original,...records.deductions,...records.repayments,...records.reversals,...records.fixes];
  const transfers={
    retrieve:async id=>refs.find(t=>t.id===id),
    retrieveReversal:async (_,id)=>refs.find(t=>t.id===id),
  };
  for (const record of refs) {
    const originalId=record.balance_transaction;
    record.balance_transaction={id:[refs[0].balance_transaction]};
    for (const source of [transfers,{records}]) {
      assert.deepEqual(await readPostageCorrections(input,source),{state:"conflict"});
    }
    record.balance_transaction={id:originalId};
    assert.equal((await readPostageCorrections(input,{records})).state,"compared");
    record.balance_transaction=originalId;
  }
});

test("an unexpected records property cannot replace an independent provider read",async()=>{
  const {input,records}=correctionInventory(2);
  const source={records};
  let reads=0;
  source.retrieve=async()=>{reads++; throw new Error("unavailable");};
  assert.deepEqual(await readPostageCorrections(input,source),{state:"unavailable"});
  assert.equal(reads,1);
});
