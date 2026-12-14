import { staffPaymentView } from "./helpers/staff-payment-view.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as authority from "../src/lib/postageStaff.ts";
import * as money from "../src/lib/money.ts";

const dir = "src/app/admin/orders/[id]/";
const parcel = "12345678-aaaa-4bbb-8ccc-123456789012";
const version = "a".repeat(64);
const item = { parcel, ordinal:2, cents:725, currency:"usd", state:"matched", version };
const panel = { page:1, total:1, entries:[item], closeVersion:null };

test("reject inconsistent panel responses and provider data before rendering", async () => {
  const read = result => authority.readPostagePanel({$queryRaw:async()=>[{result}]},"checker","order");
  assert.deepEqual(await read(panel),panel);
  assert.equal(await read(null),null);
  for (const data of [{...panel, closeVersion:version},{...panel,total:2,entries:[item,item]},
    ...[{transactionId:"private"},{cents:-1},{currency:"eur"}, {currency:undefined}, {currency:"USD"},{version:null},{state:"pending"}]
      .map(patch=>({...panel,entries:[{...item,...patch}]}))]) {
    await assert.rejects(read(data));
  }
});

test("a mismatched receipt explains the hold without offering a decision", async () => {
  const View = loadWithStubs(dir+"PostageReview.tsx",{"@/lib/money":money,
    "./postageActions":{confirmPostage:async()=>""}}).default;
  const read = result => authority.readPostagePanel({$queryRaw:async()=>[{result}]},"checker","order");
  const row = {...item,state:"mismatch",version:null};
  const held = {...panel,entries:[row]};
  const html = renderToStaticMarkup(React.createElement(View,{orderId:"order",panel:await read(held)}));
  assert.match(html,/no longer matches the order or label/);
  assert.doesNotMatch(html,/<form|<button|Close postage review|12345678-aaaa/);
  await assert.rejects(read({...held,closeVersion:version}));
  await assert.rejects(read({...held,entries:[{...row,version}]}));
});

test("receipt pages keep global numbering and cannot offer closure from a partial preview", async () => {
  const View = loadWithStubs(dir+"PostageReview.tsx",{"@/lib/money":money,
    "./postageActions":{confirmPostage:async()=>""}}).default;
  const render = panel => renderToStaticMarkup(React.createElement(View,{orderId:"order",panel}));
  const read = (result,page=1) => authority.readPostagePanel({$queryRaw:async()=>[{result}]},"checker","order",page);
  const receipt = {...item,ordinal:null,state:"acknowledged",version:null};
  const entries = Array.from({length:100},(_,index)=>({...receipt,
    parcel:"12345678-aaaa-4bbb-8ccc-"+String(index).padStart(12,"0")}));
  const first = {entries,page:1,total:101,closeVersion:null};
  const last = {entries:[receipt],page:2,total:101,closeVersion:version};
  for (const page of [0,1.5,51,"2",null]) await assert.rejects(read(first,page));
  await assert.rejects(read({...first,closeVersion:version}));
  await assert.rejects(read({...first,entries:entries.slice(1)}));
  await assert.rejects(read({...first,total:4951}));
  await assert.rejects(read(last));
  await assert.rejects(read(first,2));
  await assert.rejects(read({...last,total:102},2));
  const a = render(await read(first));
  assert.match(a,/Receipts 1–100 of 101/);
  assert.match(a,/href="[?]receipts=2#postage"/);
  assert.doesNotMatch(a,/Close postage review|Previous receipts/);
  const b = render(await read(last,2));
  assert.match(b,/Archived receipt 101/);
  assert.match(b,/href="[?]receipts=1#postage"/);
  assert.match(b,/Close postage review/);
  assert.doesNotMatch(b,/Next receipts/);
  assert.doesNotMatch(render(await read({...first,total:100,closeVersion:version})),/Next receipts/);
  assert.match(render(await read({...last,page:50,total:4950,entries:entries.slice(50)},50)),/Archived receipt 4950/);
});

test("show all confirmed discrepancies together without offering a release action", async () => {
  const issues = { creditChanged:true, pairChanged:true, reversedCents:1, comparedCents:null };
  const row = {...item, state:"challenged", version:null, issues};
  const read = entry => authority.readPostagePanel({$queryRaw:async()=>[{result:{
    ...panel,entries:[entry],closeVersion:null,
  }}]},"checker","order");
  for (const value of [null,undefined,{...issues,reversedCents:726},{...issues,reversedCents:-1},
    {...issues,comparedCents:2},{...issues,comparedCents:0},{...issues,reversedCents:0.5},{...issues,transferId:"private"},
    {creditChanged:false,pairChanged:false,reversedCents:0,comparedCents:null}]) {
    await assert.rejects(read({...row,issues:value}));
  }
  await assert.rejects(read({...item,issues}));
  const View = loadWithStubs(dir+"PostageReview.tsx",{"@/lib/money":money,
    "./postageActions":{confirmPostage:async()=>""}}).default;
  const html = renderToStaticMarkup(React.createElement(View,{orderId:"order",panel:await read(row)}));
  assert.match(html,/Maker repayment reversed by .*0[.]01/);
  assert.match(html,/Carrier credit changed/);
  assert.match(html,/Conflicting receipt references/);
  for (const reversedCents of [1,725]) {
    const updated = await read({...row,issues:{...issues,comparedCents:1,reversedCents}});
    const rendered = renderToStaticMarkup(React.createElement(View,{orderId:"order",panel:updated}));
    assert.match(rendered,/Previously compared correction of .*0[.]01/);
    assert.match(rendered,reversedCents===1 ? /Verify current settlement/ : /reversal has since increased/);
    assert.doesNotMatch(rendered,/<form|<button/);
  }
  assert.doesNotMatch(html,/<form|<button/);
});

test("render the next permitted action only, with no payment references", () => {
  const View = loadWithStubs(dir+"PostageReview.tsx",{"@/lib/money":money,
    "./postageActions":{confirmPostage:async()=>""}}).default;
  function render(state,closeVersion=null) {
    const row = {...item,state,version:state==="matched"?version:null};
    return renderToStaticMarkup(React.createElement(View,{orderId:"order",panel:{...panel,entries:[row],closeVersion}}));
  }
  const html = render("matched");
  assert.match(html,/Package 2/);
  assert.match(html,/\$7\.25/);
  assert.match(html,/Acknowledge receipt/);
  assert.match(html,/Carrier billing credit ID/);
  assert.match(html,/Maker repayment transfer ID/);
  assert.doesNotMatch(render("acknowledged",version),/billing credit ID/);
  assert.doesNotMatch(html,/Close postage review/);
  assert.ok(!html.includes(parcel) && !html.includes(version));
  for (const state of ["pending","acknowledged","challenged"]) assert.doesNotMatch(render(state),/<form/);
  assert.match(render("acknowledged",version),/Close postage review/);
});

test("direct action rechecks test boundary, admin PIN gate, confirmation and rate limit", async t => {
  const env = {...process.env};
  t.after(()=>{ for (const key of ["NODE_ENV","POSTAGE_REHEARSAL"]) {
    if (env[key]===undefined) delete process.env[key]; else process.env[key]=env[key];
  }});
  let admin=null, allowed=false, calls=0, saved=true;
  const decision={action:"acknowledge",parcel,version,creditDigest:"b".repeat(64),repaymentDigest:"c".repeat(64)};
  const close = {action:"close",version};
  let expected = decision;
  const {confirmPostage} = loadWithStubs(dir+"postageActions.ts",{
    "@/lib/adminPageAccess":{requireAdminPageAccess:async role=>{assert.equal(role,"ADMIN");return admin;}},
    "@/lib/orderStaffReadDb":{getOrderStaffReadClient:()=>{calls++;return "staff";}},
    "@/lib/ratelimit":{safeRateLimit:async()=>({success:allowed})},
    "@/lib/postageStaff":{...authority,submitPostageDecision:async(...args)=>{
      assert.deepEqual(args,["staff","checker","order",expected]);return saved;
    }},
    "next/cache":{revalidatePath:()=>{}},
  });
  const form=new FormData();
  const send=(input=decision)=>confirmPostage("order",input,"",form);
  process.env.NODE_ENV="production";
  process.env.POSTAGE_REHEARSAL="1";
  assert.match(await send(),/disabled/);
  process.env.NODE_ENV="test";
  assert.match(await send(),/PIN/);
  admin={id:"checker",role:"EMPLOYEE"};
  assert.match(await send(),/PIN/);
  admin.role="ADMIN";
  assert.match(await send(),/confirmation/);
  form.set("confirmed","yes");
  assert.match(await send({...decision,actor:"other"}),/Invalid review/);
  assert.match(await send({action:"acknowledge",parcel,version}),/Invalid review/);
  assert.match(await send({...decision,creditDigest:"raw-credit"}),/Invalid review/);
  assert.match(await send({...decision,repaymentDigest:"tr_raw"}),/Invalid review/);
  assert.match(await send(),/Too many/);
  assert.equal(calls,0);
  allowed=true;
  form.append("confirmed","no");
  assert.match(await send(),/confirmation/);
  assert.equal(calls,0);
  form.set("confirmed","yes");
  assert.match(await send(),/acknowledged/);
  saved=false;
  assert.match(await send(),/references do not match/);
  expected = close;
  assert.match(await send(close),/outstanding holds/);
  saved=true;
  assert.match(await send(close),/review closed/);
  assert.equal(calls,4);
});

test("order page skips the draft read outside the pinned admin rehearsal and handles failures", async t => {
  const env = {...process.env};
  t.after(()=>{ for (const key of ["NODE_ENV","POSTAGE_REHEARSAL"]) {
    if (env[key]===undefined) delete process.env[key]; else process.env[key]=env[key];
  }});
  const order = { id:"order", reviewNeeded:true, currency:"usd", createdAt:new Date(), paidAt:new Date(),
    processingDeadline:null, pickupReadyAt:null, pickedUpAt:null, shippedAt:null, estimatedDeliveryDate:null, deliveredAt:null,
    items:[], itemsSubtotalCents:100, shippingAmountCents:0, taxAmountCents:0, chargedTotalCents:100,
    sellerRefundState:"NONE", fulfillmentStatus:"PENDING", refundClaimState:null };
  let reads=0;
  const render = options => staffPaymentView({order,events:[],readPostagePanel:async()=>{reads++;return panel;},...options});
  process.env.POSTAGE_REHEARSAL="1";
  process.env.NODE_ENV="production";
  assert.doesNotMatch(await render(),/Postage panel/);
  process.env.NODE_ENV="test";
  assert.match(await render({access:false}),/PIN required/);
  assert.doesNotMatch(await render({role:"EMPLOYEE"}),/Postage panel/);
  assert.doesNotMatch(await render({order:{...order,reviewNeeded:false}}),/Postage panel/);
  assert.equal(reads,0);
  assert.match(await render(),/Postage panel/);
  assert.equal(reads,1);
  for (const [receipts,expected] of [["2",2],["999999",50],["-3",1],["1.5",1]]) {
    let page;
    await render({searchParams:{receipts},readPostagePanel:async(_client,_actor,_order,value)=>{page=value;return panel;}});
    assert.equal(page,expected);
  }
  const failed=await render({readPostagePanel:async()=>{throw new Error("private details");}});
  assert.match(failed,/Postage evidence is unavailable/);
  assert.doesNotMatch(failed,/private details/);
});

test("only the explicit test rehearsal switches package voids to the receipt wrapper", async t => {
  const { recordStaffPackageVoided } = loadWithStubs("src/lib/orderStaffMutationAuthority.ts", {
    "@/lib/dbUserContextState": await import("../src/lib/dbUserContextState.ts"),
  });
  const saved = new Map(["NODE_ENV","POSTAGE_REHEARSAL"].map(k => [k, process.env[k]]));
  t.after(() => {
    for (const [key,value] of saved) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const calls = [];
  const client = {
    async $queryRaw(sql, ...args) {
      calls.push(sql.join("?").match(/public[.](\w+)\(/)[1]);
      assert.deepEqual(args, ["checker","order",parcel,"Carrier confirmed cancellation"]);
      return [{ status:"updated" }];
    },
  };
  for (const [mode,flag] of [["production","1"],["development","1"],["test","0"],["test","1"]]) {
    process.env.NODE_ENV = mode;
    process.env.POSTAGE_REHEARSAL = flag;
    assert.equal(await recordStaffPackageVoided("checker","order",parcel," Carrier confirmed cancellation ",client),"updated");
    assert.throws(() => recordStaffPackageVoided("checker","order",parcel,"  ",client), TypeError);
  }
  const existing = "grainline_order_staff_package_void";
  assert.deepEqual(calls,[existing,existing,existing,"grainline_postage_void"]);
});
