import { correctionClient, correctionInventory } from "./helpers/postage-corrections.mjs";
import { recordPostageCorrections, readPostageCorrections, readPostagePair, reconcilePostagePair, recheckPostageCredit, recheckPostageRepayment } from "../src/lib/postageProvider.ts";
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
    {amount_reversed:12199},{amount:12000},{balance_transaction:null},{currency:"eur"}, {currency:undefined}, {currency:"USD"}]) {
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
    {cents:6099},{currency:"eur"}, {currency:undefined}, {currency:"USD"},{live:true}]) {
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
  assert.deepEqual(calls,[1,6100].map(reversedCents=>[{
    orderId, packageId:box.label.packageId, reason:"repayment_changed", cents:6100,reversedCents,
    refs:{transferId,chargeId,reversalId:box.label.reversalId,repaymentId:box.label.repaymentId},
  }]));
});

const priorCredit = { orderId,packageId:box.label.packageId,live:false,cents:6100,
  transactionId,refundId,creditId:bill.id };

test("late billing changes send only the original receipt identity, independently of repayment", async () => {
  const reports = [];
  const challenge = async change => { reports.push(change);return "challenged"; };
  const lookups = [];
  for (const patch of [{},{cents:6099},{cents:6101},{cents:0},{status:"reversed"}]) {
    const expected = structuredClone(priorCredit);
    const pending = recheckPostageCredit(expected,async id => {
      lookups.push(id);
      return {...bill,...patch,privateData:"discard"};
    },challenge);
    expected.creditId="another";
    expected.packageId="another";
    expected.cents=99;
    assert.equal(await pending,Object.keys(patch).length ? "challenged" : "unchanged");
  }
  assert.deepEqual(lookups,Array(5).fill(bill.id));
  assert.deepEqual(reports,[6099,6101,0,0].map(creditedCents=>({orderId,packageId:box.label.packageId,cents:6100,
    reason:"credit_changed",creditedCents,refs:{transactionId,refundId,creditId:bill.id}})));
});

test("invalid or missing billing data never becomes evidence of a reversal",async()=>{
  let reads=0, writes=0;
  const report = async () => { writes++; return "challenged"; };
  for (const patch of [{transactionId:refundId},{refundId:"bad"},{creditId:refundId},{creditId:""},
    {orderId:""},{packageId:[]},{live:null},{cents:0},{cents:1.1},{cents:500001}]) {
    assert.equal(await recheckPostageCredit({...priorCredit,...patch},async()=>{reads++;return bill;},report),"conflict");
  }
  assert.equal(reads,0);
  for (const patch of [{status:"pending"},{status:"unknown"},{id:"other"},{refundId:transactionId},
    {transactionId:refundId},{live:true},{currency:"eur"}, {currency:undefined}, {currency:"USD"},{cents:-1},{cents:null},{cents:500001},{cents:1.2}]) {
    assert.equal(await recheckPostageCredit(priorCredit,async()=>({...bill,status:"reversed",...patch}),report),"conflict");
  }
  for (const read of [async()=>null,async()=>{throw new Error("private");}]) {
    assert.equal(await recheckPostageCredit(priorCredit,read,report),"unavailable");
  }
  assert.equal(writes,0);
  const reversed = async()=>({...bill,status:"reversed"});
  for (const value of ["conflict","recorded",null,undefined,new Error("private")]) {
    assert.equal(await recheckPostageCredit(priorCredit,reversed,async()=>{
      writes++;
      if(value instanceof Error) throw value;
      return value;
    }),value==="conflict"?"conflict":"unavailable");
  }
  assert.equal(writes,5);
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
  for(const patch of [{amount:249},{amount:251},{amount_reversed:1},{currency:"eur"}, {currency:undefined}, {currency:"USD"},{destination:"acct_other"},
    {metadata:null},{source_transaction:chargeId},{livemode:true},{created:3},{balance_transaction:"txn_return1"},
    {balance_transaction:"txn_paid0"},{balance_transaction:"txn_fixed1"}]){
    const f=correctionFixture();
    Object.assign(f.fixes[0],patch);
    assert.deepEqual(f.compare(),{state:"conflict"});
  }
  for(const patch of [{created:2},{transfer:payments[1].id},{amount:249},{source_refund:"re_buyer"},
    {currency:"eur"}, {currency:undefined}, {currency:"USD"},{balance_transaction:"txn_cost0"}]){
    const f=correctionFixture();
    Object.assign(f.reversals[0],patch);
    assert.deepEqual(f.compare(),{state:"conflict"});
  }
  const f=correctionFixture();
  f.changed[0].amount_reversed++;
  assert.deepEqual(f.compare(),{state:"conflict"});
});

test("correction reads use one order group, with no requests for duplicate links", async () => {
  const {links,changed,reversals,fixes} = correctionFixture();
  const input = {...expected,corrections:links};
  const records = {original,deductions,repayments:changed,reversals,fixes};
  const {source:transfers,requests:calls} = correctionClient(records);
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
  assert.equal(calls.length,3);
  transfers.listReversals = async()=>{throw new Error("private");};
  assert.deepEqual(await readPostageCorrections({...input,corrections:links},transfers),{state:"unavailable"});
});

test("the budget covers every page and the last response", async t => {
  const {input,records} = correctionInventory(101);
  let now = 0;
  t.mock.method(performance,"now",()=>now);
  for (const slow of [1,2,5]) {
    now = 0;
    const {source,requests} = correctionClient(records,(page,_,i)=>{
      if(i===slow) now=10001;
      return page;
    });
    assert.deepEqual(await readPostageCorrections(input,source),{state:"unavailable"});
    assert.equal(requests.length,slow);
  }
});

test("a lost correction response retries only on request with the same verified snapshot", async () => {
  const {links,changed,reversals,fixes} = correctionFixture();
  const input = {...expected,corrections:links};
  const records = {original,deductions,repayments:changed,reversals,fixes};
  const {source:transfers} = correctionClient(records);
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
  assert.equal(await recordPostageCorrections(input,correctionClient(records).source,save),"conflict");
  transfers.retrieve = async()=>{throw new Error("private");};
  assert.equal(await recordPostageCorrections(input,transfers,save),"unavailable");
  assert.equal(writes.length,2);
});

test("large corrections write once after reading every provider page", async () => {
  for (const size of [101,200,4950]) {
    const {input,records} = correctionInventory(size, size === 200 ? Array.from({length:size},(_,i)=>i+1) : [1,size]);
    records.deductions.reverse();
    records.fixes.reverse();
    let writes = 0;
    const {source,requests} = correctionClient(records);
    const save = async (order,transfer,charge,rows) => {
      writes++;
      assert.deepEqual([order,transfer,charge],[input.orderId,input.transferId,input.chargeId]);
      assert.equal(Object.keys(rows).length,size);
      assert.equal(rows[input.labels.at(-1).packageId].correctionId,"tr_corrected"+size);
      assert.equal(Object.values(rows).filter(r=>r.correctionId).length,input.corrections.length);
      return "recorded";
    };
    assert.equal(await recordPostageCorrections(input,source,save),"recorded");
    assert.equal(writes,1);
    assert.equal(requests.length,1+Math.ceil(size/100)+Math.ceil((size+input.corrections.length)/100));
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
    assert.equal(await recordPostageCorrections(f.input,correctionClient(f.records).source,save),"conflict",String(change));
  }
  const oversized=correctionInventory(4951);
  const client = correctionClient(oversized.records);
  assert.equal(await recordPostageCorrections(oversized.input,client.source,save),"conflict");
  assert.equal(client.requests.length,0);
  assert.equal(calls,0);
});

test("balance references must be strings even inside expanded records",async()=>{
  const {input,records}=correctionInventory(2);
  const refs=[records.original,...records.deductions,...records.repayments,...records.reversals,...records.fixes];
  const read = () => readPostageCorrections(input,correctionClient(records).source);
  for (const record of refs) {
    const originalId=record.balance_transaction;
    record.balance_transaction={id:[refs[0].balance_transaction]};
    assert.deepEqual(await read(),{state:"conflict"});
    record.balance_transaction={id:originalId};
    assert.equal((await read()).state,"compared");
    record.balance_transaction=originalId;
  }
});

test("an unexpected records property cannot replace an independent provider read",async()=>{
  const {input,records}=correctionInventory(2);
  const {source,requests}=correctionClient(records,()=>Response.json({error:{message:"private"}},{status:503}));
  source.records=records;
  assert.deepEqual(await readPostageCorrections(input,source),{state:"unavailable"});
  assert.equal(requests.length,1);
});

test("payment JSON alone cannot reach the correction recorder", async () => {
  const {input,records} = correctionInventory(2);
  let writes = 0;
  const state = await recordPostageCorrections(input, JSON.parse(JSON.stringify({records})), async () => {
    writes++;
    return "recorded";
  });
  assert.equal(writes,0);
  assert.equal(state,"unavailable");
});

test("one full cart with every repayment reversed uses seven authenticated order reads", async () => {
  const {input,records} = correctionInventory(200, Array.from({length:200},(_,i)=>i+1));
  const {source,requests} = correctionClient(records);
  const result = await readPostageCorrections(input,source);
  assert.equal(result.state,"compared");
  assert.equal(result.packages.length,200);
  assert.equal(requests.length,7);
  for (const r of requests) {
    assert.equal(r.method,"GET");
    assert.equal(r.authenticated,true);
    assert.equal(r.version,"2025-10-29.clover");
  }
  const pages = path => requests.filter(r=>r.path===path).map(r=>r.query);
  assert.deepEqual(pages("/v1/transfers/tr_inventory"),[{}]);
  assert.deepEqual(pages("/v1/transfers/tr_inventory/reversals"),[
    {limit:"100"},{limit:"100",starting_after:"trr_deduct100"},
  ]);
  assert.deepEqual(pages("/v1/transfers"),[null,"tr_corrected100","tr_corrected200","tr_repay100"].map(id=>({
    limit:"100",transfer_group:"grainline_postage_tr_inventory",...(id && {starting_after:id}),
  })));
});


test("mixed sale reconciles the whole deduction total but records only voided labels", async () => {
  const {input,records} = correctionInventory(2);
  records.original.amount += 100;
  records.original.amount_reversed += 100;
  const sibling = {...records.deductions[0], id:"trr_stillShipped", balance_transaction:"txn_shipped"};
  records.deductions.unshift(sibling);
  const writes = [];
  const save = async (...args) => { writes.push(args); return "recorded"; };
  const write = () => recordPostageCorrections(input,correctionClient(records).source,save);
  assert.equal(await write(),"recorded");
  assert.deepEqual(Object.keys(writes[0][3]),input.labels.map(label=>label.packageId));
  sibling.balance_transaction = records.fixes[0].balance_transaction;
  assert.equal(await write(),"conflict");
  sibling.balance_transaction = "txn_shipped";
  sibling.id = records.reversals[0].id;
  assert.equal(await write(),"conflict");
  sibling.id = "trr_stillShipped";
  sibling.transfer = "tr_other";
  assert.equal(await write(),"conflict");
  sibling.transfer = input.transferId;
  sibling.amount--;
  assert.equal(await write(),"conflict");
  sibling.amount++;
  records.deductions.pop();
  records.original.amount_reversed -= 100;
  assert.equal(await write(),"conflict");
  assert.equal(writes.length,1);
});

test("missing, overlapping and wrong-group pages keep every box under review", async () => {
  const {input,records} = correctionInventory(101);
  let writes = 0;
  const save = async () => { writes++; return "recorded"; };
  for (const [step,change] of [
    [2,p=>p.has_more=false],
    [2,p=>p.data=[]],
    [2,p=>p.data.at(-1).id="../bad"],
    [2,p=>p.data.push(p.data[0])],
    [3,p=>p.data[0].id="trr_deduct1"],
    [4,p=>p.has_more="true"],
    [4,p=>p.data[0].transfer_group="another"],
    [4,p=>p.data[0].reversals.has_more=true],
    [4,p=>p.data[2].reversals.has_more=true],
    [4,p=>p.data[2].reversals.data=[]],
    [4,p=>p.data[3].reversals.data.push(records.reversals[0])],
    [4,p=>p.data.at(-1).id=["tr_repay98"]],
    [5,p=>p.data[0].id="tr_repay1"],
    [5,p=>p.data.pop()],
    [5,p=>p.has_more=true],
    [5,p=>p.data.push({...p.data[0],id:"tr_unexpected"})],
  ]) {
    const {source,requests} = correctionClient(records,(page,_,i)=>{
      if (step===i) change(page);
      return page;
    });
    assert.equal(await recordPostageCorrections(input,source,save),"conflict",String(change));
    assert.ok(requests.length<=5);
  }
  assert.equal(writes,0);
});

test("page boundaries follow the last verified ID, never a response URL or position",async()=>{
  const {input,records}=correctionInventory(101);
  const {source,requests}=correctionClient(records,(page,_,i)=>{
    if (i===2 || i===4) {
      page.data.length=10;
      page.url="https://invalid.example/";
    }
    return page;
  });
  assert.equal((await readPostageCorrections(input,source)).state,"compared");
  assert.equal(requests[2].query.starting_after,"trr_deduct10");
  assert.equal(requests[4].query.starting_after,"tr_repay8");
  assert.equal(requests.length,5);
});

test("a rate limit on any page discards the snapshot without retrying or writing",async()=>{
  const {input,records}=correctionInventory(101);
  let writes=0;
  for (let fail=1;fail<=5;fail++) {
    const {source,requests}=correctionClient(records,(page,_,i)=>i===fail
      ? Response.json({error:{message:"private"}},{status:429}) : page);
    const result=await recordPostageCorrections(input,source,async()=>{ writes++; return "recorded"; });
    assert.equal(result,"unavailable");
    assert.equal(requests.length,fail);
  }
  assert.equal(writes,0);
});
