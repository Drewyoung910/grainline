import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as detailState from "../src/lib/orderParticipantDetailState.ts";
import * as context from "../src/lib/dbUserContextState.ts";

// The two older orders share the visible eight characters, a third shares six.
// These are separate buyer and seller histories. A successful read exposes one ID.
function fixture() {
  const orders = ["first_ab12XZ98", ...Array.from({ length: 53 }, (_, i) => "other_ID." + i),
    "oldest_ab12XZ98", "last_QQ12xz98"].map(id => ({
    id, buyer: "buyer", seller: "maker", buyerName: "Private", buyerEmail: "hidden@example.invalid",
  }));
  const state = { actor: "buyer", session: "active", shop: "shop", calls: [], keys: [], private: true };
  state.reads = [];
  const pageReader = side => async ({ actorUserId, limit, cursor }) => {
    state.reads.push({ side, actorUserId, limit, cursor });
    if (state.failPage === state.reads.length) throw new Error("missing page");
    const rows = (state.history ?? orders).filter(row => row[side] === actorUserId);
    const start = cursor ? rows.findIndex(row => row.id === cursor.orderId) + 1 : 0;
    const page = rows.slice(start, start + limit).map(row => ({
      ...row, createdAt: new Date("2026-12-15T18:00:00Z"), items: [{ title: "Walnut top", notes: "Hidden" }],
    }));
    return { rows: page, cursor: page.length === limit
      ? { createdAtEpochMillis: page.at(-1).createdAt.getTime(), orderId: page.at(-1).id } : null };
  };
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
  const Lookup = loadWithStubs("src/components/OrderIdLookup.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-" + state.actor, sessionId: state.session }) },
    "@/lib/orderParticipantReadAuthority": { readBuyerOrderSummaryPage: pageReader("buyer"), readSellerOrderSummaryPage: pageReader("seller") },
    "@/lib/db": { prisma }, "@/lib/orderParticipantDetailAuthority": authority,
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
  test(side + " uses one scoped read for a copied ID beyond page two and none for short references", async () => {
    const { state, orders, action } = fixture();
    const id = orders.at(-2).id;
    assert.ok(!orders.slice(0, 50).some(o => o.id === id));
    state.actor = sale ? "maker" : "buyer";
    const find = action(sale);
    for (const short of ["#12XZ98", "ab12XZ98", "QQ12xz98"]) assert.deepEqual(await find(short), { state: "short" });
    for (const bad of [null, [id], {}, "", "invalid/segment", "a".repeat(192), "private@example.invalid"]) {
      assert.deepEqual(await find(bad), { state: "invalid" });
    }
    assert.equal(state.calls.length, 0);
    assert.deepEqual(await find(" #" + id + " "), { state: "found", id });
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

test("an unavailable session, account, shop or limiter prevents the order read", async () => {
  for (const change of [{ session: null }, { banned: true }, { deletedAt: new Date() }, { shop: "other" }, { private: false }, { limited: true }]) {
    const { state, action } = fixture();
    state.actor = "maker";
    const find = action(true);
    Object.assign(state, change);
    assert.deepEqual(await find("first_ab12XZ98"), { state: change.limited ? "limited" : "expired" });
    assert.equal(state.calls.length, 0);
    assert.deepEqual(await find("#12XZ98", true), { state: change.limited ? "limited" : "expired" });
    assert.equal(state.reads.length, 0);
  }
});

function form(sale, findAction, pageNumbers = []) {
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
    "@/components/LocalDate": { default: () => null },
    react: hooks, "@clerk/nextjs": { useAuth: () => ({ isLoaded: true, sessionId: "active" }) },
    "@/lib/orderReferenceInput": loadWithStubs("src/lib/orderReferenceInput.ts"),
  }).default({ sale, findAction, pageNumbers });
  const nodes = t => Array.isArray(t) ? t.flatMap(nodes) : t?.props ? [t, ...nodes(t.props.children)] : [];
  const get = tag => {
    i = 0;
    return nodes(View.type(View.props)).find(n => n.type === tag)?.props;
  };
  return { get, key: View.key, recent() {
    i = 0;
    return nodes(View.type(View.props)).find(n => n.type === "button" && n.props.type === "button")?.props;
  }, links() {
    i = 0;
    return nodes(View.type(View.props)).filter(n => n.type === "a").map(n => n.props.href);
  }, async submit(value) {
    get("input").onChange({ target: { value } });
    assert.equal(get("a"), undefined);
    let prevented = false;
    get("form").onSubmit({ preventDefault() { prevented = true; } });
    assert.ok(prevented);
    await new Promise(resolve => setImmediate(resolve));
  } };
}

for (const sale of [false, true]) {
  test((sale ? "Sales" : "Purchases") + " finds every visible match without sending a short number or guessing an order", async () => {
    const calls = [];
    const find = async value => { calls.push(value); return { state: "missing" }; };
    const page = form(sale, find, ["ab12XZ98", "zz123456", "AB12xz98", "qq12xz98"]);
    await page.submit(" #12xZ98 ");
    assert.deepEqual(page.links(), ["#listed-order-1", "#listed-order-3", "#listed-order-4"]);
    await page.submit("ab12xz98");
    assert.deepEqual(page.links(), ["#listed-order-1", "#listed-order-3"]);
    await page.submit("#ZZ123456");
    assert.deepEqual(page.links(), ["#listed-order-2"]);
    await page.submit("#999999");
    assert.deepEqual(page.links(), []);
    assert.deepEqual(calls, []);
    await page.submit("longer_order_id");
    assert.deepEqual(calls, ["longer_order_id"]);
    const older = form(sale, find, ["xx999999"]);
    assert.notEqual(page.key, older.key);
    await older.submit("999999");
    assert.deepEqual(older.links(), ["#listed-order-1"]);
  });
}

test("only a verified match gets a link, and editing or closing retires stale results", async () => {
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
    await view.submit("ab12XZ98");
    release({ state: "found", id });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(view.get("a"), undefined);
    await view.submit("missing_id");
    assert.equal(view.get("a"), undefined);
    await view.submit(id);
    view.get("details").onToggle({ currentTarget: { open: false } });
    assert.equal(view.get("input").value, "");
    assert.equal(view.get("a"), undefined);
  }
});

for (const sale of [false, true]) {
  test((sale ? "Sales" : "Purchases") + " can explicitly compare short numbers beyond the visible list, including ties", async () => {
    const { state, action, orders } = fixture();
    state.actor = sale ? "maker" : "buyer";
    const find = action(sale);
    const make = i => ({ ...orders[0], id: "entry_" + String(i).padStart(8, "0") });
    state.history = Array.from({ length: 501 }, (_, i) => make(i));
    state.history[99] = orders[0];
    state.history[100] = orders.at(-2);
    state.history[499] = orders.at(-1);
    state.history[500] = { ...orders[0], id: "older_ab12XZ98" };
    assert.deepEqual(await find("#12XZ98"), { state: "short" });
    assert.equal(state.reads.length, 0);
    const result = await find("#12XZ98", true);
    assert.equal(result.state, "recent");
    assert.equal(result.capped, true);
    assert.deepEqual(result.matches, [orders[0], orders.at(-2), orders.at(-1)].map(({ id }) => ({
      id, placedAt: "2026-12-15T18:00:00.000Z", title: "Walnut top",
    })));
    assert.equal(state.reads.length, 5);
    assert.equal(state.reads[1].cursor.orderId, orders[0].id);
    assert.ok(state.reads.every(r => r.side === (sale ? "seller" : "buyer") && r.actorUserId === state.actor && r.limit === 100));
    assert.deepEqual(await find("ZZ123456", true), { state: "recent", capped: true, matches: [] });
    state.history = orders;
    const exact = await find("Ab12xz98", true);
    assert.deepEqual(exact.matches.map(m => m.id), [orders[0].id, orders.at(-2).id]);
    assert.equal(exact.capped, false);
    state.actor = "new-account";
    const attempts = state.reads.length;
    assert.deepEqual(await find("Ab12xz98", true), { state: "expired" });
    assert.equal(state.reads.length, attempts);
  });
}
test("a failed later read never returns earlier partial matches as the complete list", async () => {
  const { state, action, orders } = fixture();
  state.history = Array.from({ length: 101 }, (_, i) => ({ ...orders[0], id: i + "_ab12xz98" }));
  state.failPage = 2;
  assert.deepEqual(await action(false)("Ab12xz98", true), { state: "error" });
});

test("recent order comparison is opt-in and discards a delayed response after editing or closing", async () => {
  for (const sale of [false, true]) {
    const calls = [];
    let respond;
    const page = form(sale, (value, recent) => {
      calls.push([value, recent]);
      return new Promise(resolve => { respond = resolve; });
    }, ["ab12xz98"]);
    const result = { state: "recent", capped: true, matches: ["x_ab12xz98", "y_ab12xz98"].map(id => ({
      id, title: null, placedAt: "2026-12-15T18:00:00.000Z",
    })) };
    for (const action of ["edit", "close", "view"]) {
      await page.submit("#AB12XZ98");
      assert.deepEqual(page.links(), ["#listed-order-1"]);
      page.recent().onClick();
      assert.equal(page.recent(), undefined);
      assert.deepEqual(calls.at(-1), ["#AB12XZ98", true]);
      if (action === "edit") page.get("input").onChange({ target: { value: "999999" } });
      if (action === "close") page.get("details").onToggle({ currentTarget: { open: false } });
      respond(result);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(page.links(), action !== "view" ? [] :
        result.matches.map(({ id }) => "/dashboard/" + (sale ? "sales" : "orders") + "/" + id));
    }
    assert.equal(calls.length, 3);
  }
});
