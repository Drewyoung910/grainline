import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as query from "../src/lib/queryParams.ts";
import * as navigation from "../src/lib/staffReviewNavigation.ts";

const ref = "cm3n7order000001xyABC01234";
const link = {
  default: ({ href, prefetch, children }) =>
    React.createElement("a", { href, "data-prefetch": prefetch === false ? "off" : undefined }, children),
};

function fixture({ unlocked = true, detail = { id: ref }, fail = false, unflagged = false, total = 0 } = {}) {
  const calls = [];
  const staffClient = {};
  const session = { id: "staff-1", role: "EMPLOYEE", userId: "clerk", pin: unlocked, limited: false };
  const auth = { auth: () => session };
  const routes = {
    notFound: () => { throw Error("missing"); },
    redirect: path => { throw Object.assign(Error("redirect"), { path }); },
  };
  const gate = loadWithStubs("src/lib/adminPageAccess.ts", {
    "@clerk/nextjs/server": auth, "next/navigation": routes,
    "next/headers": { cookies: () => ({ get: () => ({ value: "pin" }) }) },
    "@/lib/adminPin": { verifyAdminPinCookieValue: () => session.pin },
    "@/lib/userIdentityAccess": { userClerkGate: () => ({ ...session }) },
  });
  let find, result = null;
  const Lookup = loadWithStubs("src/app/admin/orders/OrderLookup.tsx", {
    "next/link": link,
    react: { ...React, useActionState: action => {
      find = action;
      return [result, () => {}, false];
    } },
  });
  const modules = {
    "next/link": link,
    "next/navigation": routes,
    "@clerk/nextjs/server": auth,
    "@/components/AdminPinGate": { default: () => "PIN required" },
    "@/lib/adminPageAccess": gate,
    "@/lib/ratelimit": { safeRateLimit: (_, userId) => {
      calls.push(["limit", userId]);
      return { success: !session.limited };
    } },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => staffClient },
    "@/lib/queryParams": query,
    "@/lib/staffReviewNavigation": navigation,
    "@/lib/orderStaffReadAuthority": {
      readStaffOrderPage: async (actor, scope, page, size, client) => {
        assert.equal(client, staffClient);
        calls.push(["list", actor, scope, page, size]);
        const safePage = Math.min(page, Math.max(1, Math.ceil(total / size)));
        const offset = (safePage - 1) * size;
        const orders = Array.from({ length: Math.min(total - offset, size) }, (_, i) => ({
          id: "queue-order-" + (offset + i + 1), buyerLabel: "Buyer data purged",
          sellerLabel: "Workshop", itemCount: 0, items: [], reviewNeeded: scope === "REVIEW_NEEDED" && !unflagged,
        }));
        return { orders, totalCount: total, safePage };
      },
      readStaffOrderDetail: async (actor, id, client) => {
        assert.equal(client, staffClient);
        calls.push(["detail", actor, id]);
        if (fail) throw Error("query failed");
        return detail;
      },
    },
    "@/lib/orderPaymentEventReadAuthority": { staffOrderPaymentTimeline: (actor, id) => {
      calls.push(["history", actor, id]);
      return [];
    } },
    "@/lib/caseReadAuthority": { getVisibleCaseByOrderId: ({ actorUserId, orderId }) => {
      calls.push(["case", actorUserId, orderId]);
      return null;
    } },
    "@/lib/publicPaths": { publicListingPath: () => "/unavailable-listing" },
    "./OrderLookup": Lookup,
  };
  const Page = loadWithStubs("src/app/admin/orders/page.tsx", modules).default;
  const Detail = loadWithStubs("src/app/admin/orders/[id]/page.tsx", modules).default;
  let view;
  return {
    calls, session,
    render: async params => {
      view = await Page({ searchParams: Promise.resolve(params) });
      return renderToStaticMarkup(view);
    },
    open: async orderPage => renderToStaticMarkup(await Detail({
      params: Promise.resolve({ id: ref }), searchParams: Promise.resolve({ orderPage }),
    })),
    submit: async (input, clear = false) => {
      const data = new FormData();
      for (const value of Array.isArray(input) ? input : [input]) data.append("orderId", value);
      if (clear) data.set("clear", "yes");
      assert.equal(typeof find, "function");
      result = await find(result, data);
      return { result, html: renderToStaticMarkup(view).match(/<form\b[^>]*role="search"[\s\S]*?<\/form>/)?.[0] };
    },
  };
}

test("order search uses a form action and discards invalid bookmarked IDs without a read", async () => {
  const f = fixture();
  const html = await f.render({ page: "3" });
  assert.match(html, /role="search"/);
  assert.match(html, /Full order ID/);
  assert.match(html, /name="orderId"/);
  assert.doesNotMatch(html, /method="get"[^>]*role="search"|[?&]orderId=/);
  assert.match(html, /No orders yet/);
  assert.deepEqual(f.calls, [["list", "staff-1", "ALL", 3, 25]]);
  for (const orderId of ["#ABC01234", "private@example.invalid", [ref, ref]]) {
    await assert.rejects(f.render({ page: "3abc", orderId }), { path: "/admin/orders?page=1" });
  }
  assert.equal(f.calls.length, 1);
});

test("order search distinguishes Case navigation from copying a support request order ID", async () => {
  const f = fixture();
  const page = await f.render({});
  assert.match(page, /In a Case, follow the Order ID link/);
  assert.match(page, /Copy full order ID/);
  const help = page.match(/<input[^>]*id="order-lookup"[^>]*title="([^"]+)"/)?.[1];
  assert.match(help, /Enter the full order ID.*copy it from a support request/);
  const { result, html } = await f.submit("#ABC01234");
  assert.equal(result, "invalid");
  assert.equal(html.match(/role="status"[^>]*>([^<]+)/)?.[1], help);
  assert.doesNotMatch(html, /from a Case or support request/);
});

test("a PIN challenge precedes the lookup and does not render the search value", async () => {
  const f = fixture({ unlocked: false });
  assert.equal(await f.render({ orderId: ref }), "PIN required");
  assert.deepEqual(f.calls, []);
});

for (const input of [ref, "  #"+ref+"  "]) {
  test("an exact match outside the visible page preserves the queue and withholds details " + input.length, async () => {
    const f = fixture({ total: 301, detail: { id: ref, buyerEmail: "private@example.invalid", giftNote: "Keep private" } });
    await f.render({ page: "14" });
    const { result, html } = await f.submit(input);
    assert.deepEqual(result, { id: ref });
    assert.deepEqual(f.calls, [["list", "staff-1", "ALL", 14, 25], ["limit", "clerk"], ["detail", "staff-1", ref]]);
    assert.ok(html.includes('href="/admin/orders/'+ref+'?orderPage=13"'));
    assert.match(html, /data-prefetch="off"/);
    assert.doesNotMatch(html, /private@example|Keep private|orderId=|No orders yet|orders total/);
    const clear = await f.submit("", true);
    assert.equal(clear.result, null);
    assert.doesNotMatch(clear.html, /ABC01234|href=/);
    assert.equal(f.calls.length, 4);
  });
}

for (const [name,input] of [
  ["short display suffix","#ABC01234"],["duplicate",[ref,ref]],["email","private@example.invalid"],
  ["a path","../orders/other"],["overlong","x".repeat(192)],["embedded newline",ref+"\n"+ref],
  ["file", new Blob(["private"])],["missing field", []],
]) {
  test("ask for a full ID on "+name+" without reading an order", async () => {
    const f = fixture();
    await f.render({});
    const { result, html } = await f.submit(input);
    assert.equal(result, "invalid");
    assert.match(html, /Enter the full order ID/);
    assert.doesNotMatch(html, /private@example|href=/);
    assert.deepEqual(f.calls.slice(1), [["limit", "clerk"]]);
  });
}

for (const [name,detail] of [["missing",null],["unexpected record",{id:"other-order-id"}]]) {
  test("no unrelated order is offered for "+name, async () => {
    const f = fixture({ detail });
    await f.render({ page: "3abc" });
    const { html } = await f.submit(ref);
    assert.match(html, /No order found/);
    assert.doesNotMatch(html, /other-order-id|href="\/admin\/orders\/|3abc|No orders yet/);
    await assert.rejects(f.open("1"), /missing/);
    assert.deepEqual(f.calls.slice(-1), [["detail", "staff-1", ref]]);
  });
}

test("reader errors are not reported as empty results", async () => {
  const f = fixture({ fail: true });
  await f.render({});
  const { result, html } = await f.submit(ref);
  assert.equal(result, "unavailable");
  assert.match(html, /temporarily unavailable/);
  assert.doesNotMatch(html, /No order found|query failed|ABC01234/);
});

test("page boundaries stay in the staff reader and never offer a self-loop", async () => {
  for (const [raw, total, requested, safe, visible] of [
    ["1", 25, 1, 1, 25], ["2", 26, 2, 2, 1], ["88", 49, 88, 2, 24],
    ["1000", 24976, 1000, 1000, 1], ["1001", 25000, 1000, 1000, 25],
    ["999999", 25001, 1000, 1000, 25], ["bad", 25001, 1, 1, 25],
  ]) {
    const f = fixture({ total });
    const html = await f.render({ page: raw });
    const last = Math.min(1000, Math.ceil(total / 25));
    assert.deepEqual(f.calls, [["list", "staff-1", "ALL", requested, 25]]);
    assert.equal((html.match(/href="\/admin\/orders\/queue-order-\d+\?orderPage=\d+" data-prefetch="off"/g) ?? []).length, visible);
    assert.equal((html.match(/href="\?page=\d+" data-prefetch="off"/g) ?? []).length,
      Number(safe > 1) + Number(safe < last));
    assert.ok(html.includes("Page " + safe + " of " + last));
    assert.equal(html.includes('href="?page=' + (safe - 1) + '"'), safe > 1);
    assert.equal(html.includes('href="?page=' + (safe + 1) + '"'), safe < last);
    assert.equal(html.includes("newest 25,000"), total > 25000);
    if (last > 2) {
      const jump = html.match(/<form\b[^>]*method="get"[\s\S]*?<\/form>/)?.[0] ?? "";
      assert.match(jump, /name="page"/);
      assert.ok(jump.includes('max="' + last + '"'));
      assert.doesNotMatch(jump, /orderId|email/);
    }
  }
});

test("a new login, changed role, revoked PIN or throttle stops a previously rendered action", async () => {
  for (const [change, path] of [
    [{ userId: null }, "/"], [{ role: "USER" }, "/"], [{ banned: true }, "/banned"],
    [{ deletedAt: new Date() }, "/account/deleted"], [{ pin: false }, "/admin/orders?page=2"],
    [{ id: "other" }, "/admin/orders?page=2"], [{ role: "ADMIN" }, "/admin/orders?page=2"],
  ]) {
    const f = fixture({ total: 26 });
    await f.render({ page: "3" });
    Object.assign(f.session, change);
    await assert.rejects(f.submit(ref), { path });
    assert.ok(f.calls.slice(1).every(([kind]) => kind === "limit"));
  }
  const limited = fixture();
  await limited.render({});
  limited.session.limited = true;
  assert.equal((await limited.submit(ref)).result, "unavailable");
  assert.deepEqual(limited.calls.slice(1), [["limit", "clerk"]]);
});

test("detail rechecks permission, masks purged buyer data and keeps inactive listings historical", async () => {
  const detail = {
    id: ref, buyerDataPurgedAt: new Date(0), buyerName: null, buyerEmail: null,
    paidAt: null, processingDeadline: null, pickupReadyAt: null, pickedUpAt: null,
    estimatedDeliveryDate: null, shippedAt: null, deliveredAt: null,
    createdAt: new Date(0), sellerDisplayName: "Maker", fulfillmentStatus: "PENDING",
    sellerRefundState: "NONE", refundClaimState: null,
    items: [{
      id: "item", listingActive: false, listingId: "retired", quantity: 1, priceCents: 100,
      snapshot: { imageUrls: [], title: "Historic product", sellerName: "Maker" },
    }],
  };
  const f = fixture({ total: 26, detail });
  f.session.role = "ADMIN";
  await f.render({ page: "2" });
  assert.equal((await f.submit(ref)).result.id, ref);
  f.session.pin = false;
  assert.equal(await f.open("2"), "PIN required");
  f.session.pin = true;
  f.session.role = "USER";
  await assert.rejects(f.open("2"), { path: "/" });
  assert.equal(f.calls.length, 3);
  f.session.role = "ADMIN";
  const html = await f.open("2");
  assert.match(html, /Buyer data purged/);
  assert.match(html, /Historic product/);
  assert.match(html, /href="\/admin\/orders\?page=2"/);
  assert.doesNotMatch(html, /unavailable-listing|orderId=/);
  assert.deepEqual(f.calls.slice(3), [
    ["detail", "staff-1", ref], ["history", "staff-1", ref], ["case", "staff-1", ref],
  ]);
});

test("an unnamed buyer is not marked deleted and a purge overrides any residual contact details", async () => {
  for (const [name, purged, expected] of [
    [null, false, "Name unavailable"], ["   ", false, "Name unavailable"],
    ["Taylor", false, "Taylor"], ["Erased Name", true, "Buyer data purged"],
  ]) {
    const f = fixture({ detail: {
      id: ref, buyerId: purged ? null : "buyer", buyerDataPurgedAt: purged ? new Date(0) : null,
      buyerName: name, buyerEmail: purged ? "erased@example.invalid" : null,
      paidAt: null, processingDeadline: null, pickupReadyAt: null, pickedUpAt: null,
      estimatedDeliveryDate: null, shippedAt: null, deliveredAt: null, createdAt: new Date(0),
      sellerDisplayName: "Maker", fulfillmentStatus: "PENDING", sellerRefundState: "NONE",
      refundClaimState: null, items: [],
    } });
    f.session.role = "ADMIN";
    const html = await f.open("1");
    assert.ok(html.includes(expected), expected);
    assert.doesNotMatch(html, /Deleted user|Erased Name|erased@example/);
  }
});

test("valid prior bookmarks offer only a deliberate detail link and a clean return", async () => {
  for (const orderId of [ref, " #" + ref + " "]) {
    const f = fixture({ detail: { id: ref, buyerEmail: "private@example.invalid" } });
    const html = await f.render({ orderId, page: "13" });
    assert.deepEqual(f.calls, [["detail", "staff-1", ref]]);
    assert.ok(html.includes('href="/admin/orders/' + ref + '?orderPage=13" data-prefetch="off"'));
    assert.ok(html.includes('href="/admin/orders?page=13" data-prefetch="off"'));
    assert.doesNotMatch(html, /private@example|orderId=|<form|orders total/);
  }
  const f = fixture({ detail: { id: "different-order" } });
  const html = await f.render({ orderId: ref, page: "3abc" });
  assert.match(html, /No order found/);
  assert.match(html, /href="\/admin\/orders\?page=1"/);
  assert.doesNotMatch(html, /different-order|ABC01234|orderId=|3abc/);
  await assert.rejects(fixture({ fail: true }).render({ orderId: ref }), /query failed/);
});

test("typing a new reference hides the last match and keeps edits made during a request", () => {
  const next = "next-order-00001";
  const slots = [];
  let slot = 0, pending = false, result = { id: ref };
  const Lookup = loadWithStubs("src/app/admin/orders/OrderLookup.tsx", {
    "next/link": link,
    react: {
      useActionState: () => [result, () => {}, pending],
      useState(initial) {
        const index = slot++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], value => { slots[index] = value; }];
      },
    },
  }).default;
  function render() {
    slot = 0;
    const view = Lookup({ page: 4 });
    const html = renderToStaticMarkup(view);
    const controls = React.Children.toArray(view.props.children).find(node => node.type === "div");
    const input = React.Children.toArray(controls.props.children).find(node => node.type === "input");
    return { view, html, input };
  }
  const edit = value => render().input.props.onChange?.({ currentTarget: { value } });
  assert.match(render().html, /View order/);
  edit(next);
  assert.doesNotMatch(render().html, /View order|ABC01234/);
  render().view.props.onSubmit({});
  pending = true;
  edit("another-order");
  assert.match(render().html, /Checking order/);
  result = { id: next };
  pending = false;
  assert.equal(render().input.props.value, "another-order");
  assert.doesNotMatch(render().html, /View order|next-order/);
  render().view.props.onSubmit({});
  result = { id: "another-order" };
  assert.match(render().html, /View order #another-order/);
  edit("");
  assert.doesNotMatch(render().html, /View order/);
});

test("review-only orders use the full staff queue before pagination and preserve the return page", async () => {
  const f = fixture({ total: 53 });
  const list = await f.render({});
  assert.match(list, /href="\/admin\/orders\?filter=review" data-prefetch="off"/);
  const review = await f.render({ filter: "review", page: "2" });
  assert.deepEqual(f.calls, [
    ["list", "staff-1", "ALL", 1, 25],
    ["list", "staff-1", "REVIEW_NEEDED", 2, 25],
  ]);
  assert.match(review, /Orders needing review/);
  assert.match(review, /all review reasons/);
  assert.match(review, /href="\/admin\/orders" data-prefetch="off"/);
  assert.doesNotMatch(review, /role="search"|orderId=|filter=refunds/);
  assert.match(review, /href="\?filter=review&amp;page=1"/);
  assert.match(review, /href="\?filter=review&amp;page=3"/);
  assert.match(review, /type="hidden" name="filter" value="review"/);
  assert.match(review, /\/admin\/orders\/queue-order-26\?reviewPage=2/);
  assert.equal(navigation.staffReviewNavigation({ reviewPage: "2" }, "orders").queueHref,
    "/admin/orders?filter=review&page=2");
  assert.equal(navigation.staffReviewNavigation({ reviewPage: ["2", "3"] }, "orders").queueHref, "/admin/orders");
  const last = await f.render({ filter: "review", page: "22" });
  assert.match(last, /queue-order-53\?reviewPage=3/);
  assert.doesNotMatch(last, /queue-order-54|filter=review&amp;page=4/);
  assert.match(await fixture().render({ filter: "review" }), /No orders currently need review/);
});

test("unsupported or mixed filters cannot become an unrestricted list or detail query", async () => {
  const locked = fixture({ unlocked: false });
  assert.match(await locked.render({ filter: "review" }), /PIN required/);
  assert.deepEqual(locked.calls, []);
  const f = fixture({ total: 3 });
  for (const params of [
    { filter: ["review", "review"] }, { filter: "refunds" }, { filter: "labels" }, { filter: "unknown" },
    { filter: "review", orderId: ref },
  ]) await assert.rejects(f.render(params), /missing/);
  assert.deepEqual(f.calls, []);
  await assert.rejects(fixture({ total: 1, unflagged: true }).render({ filter: "review" }), /inconsistent/);
});
