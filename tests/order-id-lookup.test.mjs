import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as detailState from "../src/lib/orderParticipantDetailState.ts";
import * as context from "../src/lib/dbUserContextState.ts";
import * as history from "../src/lib/orderHistoryCursor.ts";

// The two older orders share the visible eight characters, a third shares six.
// These are separate buyer and seller histories. A successful read exposes one ID.
function fixture() {
  const orders = ["first_ab12XZ98", ...Array.from({ length: 53 }, (_, i) => "other_ID." + i),
    "oldest_ab12XZ98", "last_QQ12xz98"].map(id => ({
    id, buyer: "buyer", seller: "maker", buyerName: "Private", buyerEmail: "hidden@example.invalid",
  }));
  const state = { actor: "buyer", session: "active", shop: "shop", calls: [], pages: [], keys: [], private: true };
  const prisma = { async $queryRaw({ sql, args }) {
    state.calls.push({ sql, args });
    const side = sql.includes("buyer_detail_v4") ? "buyer" : "seller";
    const [actor, id] = args.slice(-2);
    const rows = state.rows ?? orders.filter(o => o[side] === actor && o.id === id).map(o => ({ order_id: o.id }));
    return rows.map(row => ({
      ...row, created_at_epoch_millis: 1_700_000_000_000, paid_at_epoch_millis: 1_700_000_000_001,
      currency: "usd", items_subtotal_cents: 500, shipping_amount_cents: 0, tax_amount_cents: 0,
      fulfillment_method: "PICKUP", fulfillment_status: "PENDING", review_needed: false,
      seller_refund_state: "NONE", deauthorized_case_access: false, case_open_label_blocked: false,
      gift_wrapping: false, gift_note: "Private message", items: [],
      ...(side === "seller" ? {
        buyer_id: "buyer", buyer_name: "Private", seller_notes: "Shop only", deauthorized_review_hold: false,
      } : { seller_user_id: "maker" }),
    }));
  } };
  const authority = loadWithStubs("src/lib/orderParticipantDetailAuthority.ts", {
    "@/lib/db": { prisma }, "@/lib/dbUserContextState": context, "@/lib/orderParticipantDetailState": detailState,
    "@prisma/client": { Prisma: { sql: (parts, ...args) => ({ sql: parts.join("?"), args }) } },
  });
  const readPage = side => async ({ actorUserId, limit, cursor }) => {
    state.pages.push({ actorUserId, limit, cursor, side });
    if (state.failPage) throw new Error("read failed");
    const own = orders.filter(o => o[side] === actorUserId);
    const start = cursor ? own.findIndex(o => o.id === cursor.orderId) + 1 : 0;
    return { rows: own.slice(start, start + limit).map(o => ({
      id: o.id, createdAt: new Date(1_700_000_000_000), items: [{ title: "Tray" }], buyerName: "Private",
    })) };
  };
  const Lookup = loadWithStubs("src/components/OrderIdLookup.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-" + state.actor, sessionId: state.session }) },
    "@/lib/db": { prisma }, "@/lib/orderParticipantDetailAuthority": authority,
    "@/lib/orderHistoryCursor": history,
    "@/lib/orderParticipantReadAuthority": {
      readBuyerOrderSummaryPage: readPage("buyer"), readSellerOrderSummaryPage: readPage("seller"),
    },
    "@/lib/orderReferenceInput": loadWithStubs("src/lib/orderReferenceInput.ts"),
    "@/lib/userIdentityAccess": { userClerkGate: async () => ({ id: state.actor, banned: state.banned, deletedAt: state.deletedAt }) },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async () => ({ sellerProfileId: state.shop }) },
    "@/lib/sellerOwnerPrivateAccess": { sellerOwnerPrivateState: async () => state.private },
    "@/lib/ratelimit": { safeRateLimit: async (_, key) => { state.keys.push(key); return { success: !state.limited }; } },
  }).default;
  return { state, orders, action: sale => Lookup({ viewerId: state.actor, ...(sale ? { sellerProfileId: state.shop } : {}) }).props.findAction };
}

for (const sale of [false, true]) {
  const side = sale ? "seller" : "buyer";
  test(side + " opens a copied full ID with one scoped read", async () => {
    const { state, orders, action } = fixture();
    const id = orders.at(-2).id;
    assert.ok(!orders.slice(0, 50).some(o => o.id === id));
    state.actor = sale ? "maker" : "buyer";
    const find = action(sale);
    for (const bad of [null, [id], {}, "", "invalid/segment", "a".repeat(192), "private@example.invalid"]) {
      assert.deepEqual(await find(bad), { state: "invalid" });
    }
    assert.equal(state.calls.length, 0);
    assert.deepEqual(await find(" #" + id + " "), { state: "found", matches: [{ id, placedAt: null, title: null }] });
    assert.equal(state.pages.length, 0);
    assert.equal(state.calls.length, 1);
    assert.deepEqual(state.calls[0].args.slice(-2), [state.actor, id]);
    assert.match(state.calls[0].sql, sale ? /grainline_order_seller_detail_v5/ : /grainline_order_buyer_detail_v4/);
    assert.doesNotMatch(state.calls[0].sql, /_page|oldest|_group/);
    assert.deepEqual(await find(id.toUpperCase()), { state: "missing" });
    assert.deepEqual(await find("missing_12XZ98"), { state: "missing" });
    state.actor = "stranger";
    assert.deepEqual(await find(id), { state: "expired" });
    assert.equal(state.calls.length, 3);
    assert.deepEqual(await action(sale)(id), { state: "missing" });
    assert.ok(state.keys.every(k => /^order-lookup:clerk-(buyer|maker|stranger)$/.test(k)));
    state.rows = [{ order_id: id }, { order_id: id }];
    assert.deepEqual(await action(sale)(id), { state: "error" });
    state.rows = [{ order_id: "wrong_12XZ98" }];
    assert.deepEqual(await action(sale)(id), { state: "error" });
  });
}

for (const sale of [false, true]) {
  test((sale ? "seller" : "buyer") + " finds every own order for the number in an email or on a page", async () => {
    const { state, orders, action } = fixture();
    state.actor = sale ? "maker" : "buyer";
    orders.push({ id: "foreign_ab12XZ98", buyer: "someone", seller: "elsewhere" });
    const ids = async number => (await action(sale)(number)).matches?.map(m => m.id);
    assert.deepEqual(await ids("#AB12XZ98"), ["first_ab12XZ98", "oldest_ab12XZ98"]);
    assert.deepEqual(await ids(" ab12xz98 "), ["first_ab12XZ98", "oldest_ab12XZ98"]);
    // Emails sent before this change used six characters.
    assert.deepEqual(await ids("#12XZ98"), ["first_ab12XZ98", "oldest_ab12XZ98", "last_QQ12xz98"]);
    assert.deepEqual(await action(sale)("ZZZZZZZZ"), { state: "missing" });
    assert.ok(state.pages.every(p => p.actorUserId === state.actor && p.side === (sale ? "seller" : "buyer")));
    assert.doesNotMatch(JSON.stringify(await action(sale)("AB12XZ98")), /Private|hidden@/);
    assert.equal(state.calls.length, 0);
    state.failPage = true;
    assert.deepEqual(await action(sale)("AB12XZ98"), { state: "error" });
  });
}

test("number search reads five pages at most and says when older orders were not checked", async () => {
  const { state, orders, action } = fixture();
  const buyer = { buyer: "buyer", seller: "maker" };
  orders.length = 0;
  for (let i = 0; i < 499; i++) orders.push({ id: "bulk_row_" + i + "_xxxxxxxx", ...buyer });
  orders.push({ id: "edge_ab12XZ98", ...buyer }, { id: "beyond_cd34EF56", ...buyer });
  assert.deepEqual((await action(false)("AB12XZ98")).matches.map(m => m.id), ["edge_ab12XZ98"]);
  assert.equal(state.pages.length, 5);
  assert.deepEqual(await action(false)("CD34EF56"), { state: "missing", partial: true });
  assert.equal(state.pages.length, 10);
});

test("an unavailable session, account, shop or limiter prevents the order read", async () => {
  for (const change of [{ session: null }, { banned: true }, { deletedAt: new Date() }, { shop: "other" }, { private: false }, { limited: true }]) {
    const { state, action } = fixture();
    state.actor = "maker";
    const find = action(true);
    Object.assign(state, change);
    for (const number of ["first_ab12XZ98", "AB12XZ98"]) {
      assert.deepEqual(await find(number), { state: change.limited ? "limited" : "expired" });
    }
    assert.equal(state.calls.length + state.pages.length, 0);
  }
});

function form(sale, findAction) {
  let i = 0;
  const values = [];
  const hooks = {
    useState(initial) {
      const n = i++;
      if (!(n in values)) values[n] = initial;
      return [values[n], next => { values[n] = next; }];
    },
    useRef(initial) { return values[i++] ??= { current: initial }; },
    useEffect() {},
  };
  const View = loadWithStubs("src/components/OrderIdLookupForm.tsx", {
    react: hooks, "@/components/icons": {}, "@clerk/nextjs": { useAuth: () => ({ isLoaded: true, sessionId: "active" }) },
  }).default({ sale, findAction });
  const nodes = t => Array.isArray(t) ? t.flatMap(nodes) : t?.props ? [t, ...nodes(t.props.children)] : [];
  const get = tag => {
    i = 0;
    return nodes(View.type(View.props)).find(n => n.type === tag)?.props;
  };
  return { get, async submit(value) {
    get("input").onChange({ target: { value } });
    assert.equal(get("a"), undefined);
    let prevented = false;
    get("form").onSubmit({ preventDefault() { prevented = true; } });
    assert.ok(prevented);
    await new Promise(resolve => setImmediate(resolve));
  } };
}

test("only verified matches get links, and editing retires stale results", async () => {
  for (const sale of [false, true]) {
    const { state, action, orders } = fixture();
    const id = "a".repeat(183) + "ab12XZ98";
    orders.at(-1).id = id;
    state.actor = sale ? "maker" : "buyer";
    const find = action(sale);
    let release;
    const view = form(sale, value => value === "waiting" ? new Promise(resolve => { release = resolve; }) : find(value));
    assert.equal(view.get("input").name, undefined);
    assert.equal(view.get("input").autoComplete, "off");
    assert.equal(view.get("form").method, "post");
    await view.submit("waiting");
    await view.submit(id);
    assert.equal(view.get("a").href, (sale ? "/dashboard/sales/" : "/dashboard/orders/") + id);
    await view.submit("ZZZZZZZZ");
    release({ state: "found", matches: [{ id, placedAt: null, title: null }] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(view.get("a"), undefined);
    await view.submit("missing_id");
    assert.equal(view.get("a"), undefined);
    await view.submit(id);
    view.get("input").onChange({ target: { value: "changed" } });
    assert.equal(view.get("a"), undefined);
  }
});
