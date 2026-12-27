import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as query from "../src/lib/queryParams.ts";

const ref = "cm3n7order000001xyABC01234";

function fixture({ unlocked = true, detail = { id: ref }, fail = false } = {}) {
  const calls = [];
  const staffClient = {};
  const { default: Page } = loadWithStubs("src/app/admin/orders/page.tsx", {
    "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
    "next/navigation": { notFound: () => { throw Error("missing"); } },
    "@/components/AdminPinGate": { default: () => "PIN required" },
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => {
      calls.push(["guard"]);
      return unlocked ? { id: "staff-1" } : null;
    } },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => {
      calls.push(["client"]);
      return staffClient;
    } },
    "@/lib/queryParams": query,
    "@/lib/orderStaffReadAuthority": {
      readStaffOrderPage: async (actor, scope, page, size, client) => {
        assert.equal(client, staffClient);
        calls.push(["list", actor, scope, page, size]);
        return { orders: [], totalCount: 0, safePage: 1 };
      },
      readStaffOrderDetail: async (actor, id, client) => {
        assert.equal(client, staffClient);
        calls.push(["detail", actor, id]);
        if (fail) throw Error("query failed");
        return detail;
      },
    },
  });
  return { calls, render: async (params) => renderToStaticMarkup(await Page({searchParams: Promise.resolve(params)})) };
}

test("the full reference is a separate lookup, with normal queue pagination intact", async () => {
  const f = fixture();
  const html = await f.render({page:"3"});
  assert.match(html,/role="search"/);
  assert.match(html,/Full order ID/);
  assert.match(html,/name="orderId"/);
  assert.match(html,/No orders yet/);
  assert.deepEqual(f.calls,[["guard"],["client"],["list","staff-1","ALL",3,25]]);
});

test("a PIN challenge precedes the lookup and does not render the search value", async () => {
  const f = fixture({unlocked:false});
  assert.equal(await f.render({orderId:ref}),"PIN required");
  assert.deepEqual(f.calls,[["guard"]]);
});

for (const input of [ref, "  #"+ref+"  "]) {
  test("an exact match outside the visible page preserves the queue and withholds details " + input.length,async () => {
    const f = fixture({detail:{id:ref,buyerEmail:"private@example.invalid",giftNote:"Keep private",buyerDataPurgedAt:new Date()}});
    const html = await f.render({orderId:input,page:"13"});
    assert.deepEqual(f.calls,[["guard"],["client"],["detail","staff-1",ref]]);
    assert.ok(html.includes('href="/admin/orders/'+ref+'?orderPage=13"'));
    assert.ok(html.includes('href="/admin/orders?page=13"'));
    assert.doesNotMatch(html,/private@example|Keep private|No orders yet|orders total/);
  });
}

for (const [name,input] of [
  ["short display suffix","#ABC01234"],["duplicate",[ref,ref]],["email","private@example.invalid"],
  ["a path","../orders/other"],["overlong","x".repeat(192)],["embedded newline",ref+"\n"+ref],
]) {
  test("ask for a full ID on "+name+" without reading orders",async () => {
    const f=fixture();
    const html=await f.render({orderId:input});
    assert.match(html,/Enter the full order ID/);
    assert.doesNotMatch(html,/private@example|No orders yet|orders total/);
    assert.deepEqual(f.calls,[["guard"]]);
  });
}

for (const [name,detail] of [["missing",null],["unexpected record",{id:"other-order-id"}]]) {
  test("no unrelated order is offered for "+name,async () => {
    const f=fixture({detail});
    const html=await f.render({orderId:ref,page:"3abc"});
    assert.match(html,/No order found/);
    assert.doesNotMatch(html,/other-order-id|href="\/admin\/orders\/|3abc|No orders yet/);
    assert.ok(html.includes('href="/admin/orders?page=1"'));
  });
}

test("reader errors are not reported as empty results", async () => {
  const f=fixture({fail:true});
  await assert.rejects(f.render({orderId:ref}),/query failed/);
});
