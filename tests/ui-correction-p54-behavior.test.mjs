import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const jsx = {
  Fragment: Symbol("Fragment"),
  jsx: (type, props, key) => ({ type, props, key }),
  jsxs: (type, props) => ({ type, props }),
};
function load(path, ports = {}, globals = {}) {
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const compiledModule = { exports: {} };
  new Function("require", "module", "exports", ...Object.keys(globals), code)(
    (name) => {
      if (name === "react/jsx-runtime") return jsx;
      assert.ok(Object.hasOwn(ports, name), `unmapped import: ${name}`);
      return ports[name];
    }, compiledModule, compiledModule.exports, ...Object.values(globals),
  );
  return compiledModule.exports;
}
const concurrency = await import("../src/lib/concurrency.ts");
const repair = await import("../src/lib/checkoutStockReservationRepairState.ts");
const checkoutState = load("src/lib/checkoutSuccessState.ts", {
  "./concurrency.ts": concurrency,
  "./checkoutStockReservationRepairState.ts": repair,
});
const draftState = load("src/lib/formDraftChange.ts");
const tagState = await import("../src/lib/tags.ts");
const variantState = await import("../src/lib/variantEditorState.ts");
function nodes(tree) {
  if (tree == null || typeof tree === "boolean") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (typeof tree !== "object") return [tree];
  return [tree, ...nodes(tree.props?.children)];
}
function text(tree) { return nodes(tree).filter((node) => typeof node !== "object").join(" "); }

// Execute the actual page, not a duplicate receipt algorithm. All ports are
// no-network fixtures: receipt authority deliberately knows buyer, not group.
async function receiptFixture(status, { primary = "cs_primary", extras = "cs_other", partial, override, readOrders, history, now = Date.now } = {}) {
  const reads = [], reports = [], lookups = [];
  const retrieves = [];
  const options = [];
  let returnUrl;
  const orders = {
    cs_primary: { paymentIndex: 0, id: "primary", currency: "usd", itemsSubtotalCents: 10000, items: [] },
    cs_other: { paymentIndex: 1, id: "older", currency: "usd", itemsSubtotalCents: 50000, items: [] },
  };
  const Page = load("src/app/checkout/success/page.tsx", {
    "next/link": { __esModule: true, default: "a" },
    "next/navigation": { redirect: (url) => { throw new Error(`redirect:${url}`); } },
    "node:timers/promises": { setTimeout: async () => {} },
    "@/lib/stripe": { stripe: { checkout: { sessions: { retrieve: async (id, _params, config) => {
      options.push(config);
      retrieves.push(id);
      if (id !== "cs_primary" && status === "unknown") throw new Error("controlled lookup failure");
      if (id === "cs_primary" && status === "offline") throw new Error("private lookup message");
      const first = id === "cs_primary";
      const unpaid = first ? ["pending", "foreign-pending", "expired"].includes(status) : status === "unpaid-extra";
      return {
        mode: "payment", livemode: false, currency: "usd", amount_total: first ? 10000 : 50000,
        id: status === "wrong-id" ? "cs_wrong" : id, payment_status: unpaid ? "unpaid" : "paid", status: status === "expired" ? "expired" : "complete",
        metadata: {
          buyerId: (first ? status === "foreign-pending" : status === "other-buyer") ? "another-buyer" : "buyer",
          checkoutGroupId: first || ["same", "unpaid-extra"].includes(status) ? "current" : "older",
        },
        ...override?.(id),
      };
    } } } } },
    "@/components/LocalDate": { __esModule: true, default: "date" },
    "./CartCountRefresh": { __esModule: true, default: "cart-refresh" },
    "./ProcessingRefresh": { __esModule: true, default: "processing-refresh" },
    "@/lib/serverErrorLogger": { logServerError: (error, context) => reports.push([String(error), context]) },
    "@/lib/pageAuth": { ensureUserForPage: async (url) => { returnUrl = url; return { id: "buyer" }; } },
    "@/lib/checkoutSuccessState": checkoutState,
    "@/lib/checkoutStockReservationRepairState": repair,
    "@/lib/publicPaths": load("src/lib/publicPaths.ts"),
    "@/lib/money": { DEFAULT_CURRENCY: "usd", formatCurrencyCents: (cents) => `CENTS:${cents}` },
    "@/lib/orderNumber": load("src/lib/orderNumber.ts"),
    "@/lib/orderTotals": load("src/lib/orderTotals.ts"),
    "@/lib/checkoutStockReservationAuthority": {
      resumeCheckoutStockReservations: async input => {
        lookups.push(input);
        return history ? history() : [];
      },
    },
    "@/lib/orderCheckoutReceiptAuthority": { readBuyerCheckoutReceipts: async (buyer, ids) => {
      assert.equal(buyer, "buyer");
      reads.push([...ids]);
      if (readOrders) return readOrders(reads.length, ids, orders);
      return status === "missing" ? [] : ids.map((id) => orders[id]).filter(Boolean);
    } },
    "@/lib/ratelimit": {
      checkoutReceiptRatelimit: {},
      safeRateLimitOpen: async () => ({ success: status !== "limited", reset: Date.now() + 60_000 }),
    },
  }, { Date: { now } }).default;
  const result = await Page({ searchParams: Promise.resolve({ session_id: primary, session_ids: extras, partial }) });
  const tree = typeof result.type === "function" ? result.type(result.props) : result;
  return { reads, reports, retrieves, options, lookups, returnUrl, text: text(tree), tree };
}
for (const status of ["pending", "offline"]) {
  test(`receipt refresh keeps ${status} payment out of the cart without exposing order data`, async () => {
    const result = await receiptFixture(status);
    assert.deepEqual(result.reads, []);
    assert.deepEqual(result.retrieves, ["cs_primary"]);
    assert.match(result.text, /before paying again|do not pay again/i);
    assert.doesNotMatch(result.text, /CENTS|successful|has been paid|private lookup|cs_primary/);
    assert.ok(nodes(result.tree).some((n) => n.props?.href === "/account/orders"));
    assert.ok(nodes(result.tree).some((n) => n.props?.href === "/support"));
    assert.deepEqual(nodes(result.tree).filter(n => n.type === "processing-refresh").map(n => !!n.props.manualOnly),
      [status === "offline"]);
  });
}

// The last maker's completion is the return URL's primary. Earlier makers
// can already be paid even when that final payment is still processing.
function directSession(id, pending = false, shops = 2) {
  return {
    ui_mode: "embedded", created: Math.floor(Date.now() / 1000),
    payment_status: pending && id === "cs_primary" ? "unpaid" : "paid",
    metadata: {
      buyerId: "buyer", cartId: "cart", checkoutGroupId: "current", sellerId: id.slice(3),
      checkoutReservationId: "hold_" + id, otherMakersInCart: "true",
      multiSellerCheckout: String(shops > 1), cartSellerCount: String(shops),
    },
  };
}
const recorded = (_, ids, orders) => ids.flatMap((id, paymentIndex) =>
  orders[id] ? [{ ...orders[id], paymentIndex }] : []);

for (const outcome of ["recorded", "delayed", "read failure", "mismatch", "refund"]) {
  test("last maker pending keeps the earlier payment distinct – " + outcome, async () => {
    const r = await receiptFixture("same", {
      override: id => directSession(id, true),
      readOrders: (...args) => {
        if (outcome === "read failure") throw new Error("private db detail");
        if (outcome === "delayed") return [];
        const [order] = recorded(...args);
        if (outcome === "mismatch") order.itemsSubtotalCents = 10000;
        if (outcome === "refund") order.notice = "Refund processing";
        return [order];
      },
    });
    assert.deepEqual(r.retrieves, ["cs_primary", "cs_other"]);
    assert.deepEqual(r.reads, Array(outcome === "delayed" ? 2 : 1).fill(["cs_other"]));
    assert.match(r.text, /1\s+payment\s+confirmed/i);
    assert.match(r.text, /one payment is unconfirmed/i);
    assert.match(r.text, /don’t pay again/i);
    assert.doesNotMatch(r.text, /2\s+payments|CENTS:10000|CENTS:60000|private db detail|Thanks for buying/i);
    const view = nodes(r.tree);
    const links = view.map(n => n.props?.href);
    assert.ok(links.includes("/account/orders") && links.includes("/support"));
    assert.ok(!links.includes("/cart") && !links.includes("/dashboard/orders/primary"));
    const shown = outcome === "recorded" || outcome === "refund";
    assert.equal(links.includes("/dashboard/orders/older"), shown);
    assert.deepEqual(view.filter(n => n.type === "cart-refresh").map(n => n.props.recordedOrders), shown ? [1] : []);
    assert.deepEqual(view.filter(n => n.type === "processing-refresh" && n.key === "cs_primary")
      .map(n => !!n.props.manualOnly), outcome === "mismatch" ? [] : [outcome === "read failure"]);
    if (shown) {
      assert.match(r.text, /recorded orders only/i);
      assert.match(r.text, /CENTS:50000/);
    } else assert.doesNotMatch(r.text, /CENTS/);
    if (outcome === "refund") assert.match(r.text, /Original charge/);
    if (outcome === "mismatch") assert.match(r.text, /matches your payment/);
    if (outcome === "delayed") assert.match(r.text, /1\s+receipt is\s+unavailable/i);
  });
}

test("last maker settles after earlier orders arrive out of sequence", async () => {
  for (const pending of [true, false]) {
    const r = await receiptFixture("same", {
      extras: "cs_other,cs_third,cs_other",
      override: id => {
        const session = directSession(id, pending);
        session.metadata.cartSellerCount = "3";
        return session;
      },
      readOrders: (attempt, ids, orders) => recorded(attempt, ids, {
        ...orders, cs_third: { ...orders.cs_other, id: "third" },
      }).reverse(),
    });
    assert.deepEqual(r.reads, [pending ? ["cs_other", "cs_third"] : ["cs_primary", "cs_other", "cs_third"]]);
    assert.match(r.text, pending ? /2\s+payments\s+confirmed/ : /3\s+payments\s+confirmed/);
    assert.match(r.text, pending ? /CENTS:100000/ : /CENTS:110000/);
    assert.equal(nodes(r.tree).some(n => n.type === "processing-refresh"), pending);
    assert.equal(nodes(r.tree).some(n => n.props?.href === "/cart"), !pending);
    assert.equal(/one payment is unconfirmed/i.test(r.text), pending);
  }
});

for (const [name, patch] of Object.entries({
  "different cart": { cartId: "other" },
  "unrelated listing": { listingId: "buy-now" },
  "missing cart": { cartId: undefined },
  "foreign group": { checkoutGroupId: "different" },
  "foreign buyer": { buyerId: "other" },
})) {
  test("pending maker never credits an earlier session with " + name, async () => {
    for (const pending of [false, true]) {
      const r = await receiptFixture("same", { override: id => {
        const session = directSession(id, pending);
        if (id === "cs_other") Object.assign(session.metadata, patch);
        return session;
      } });
      assert.deepEqual(r.reads, pending ? [] : [["cs_primary"]]);
      assert.doesNotMatch(r.text, /CENTS:50000|CENTS:60000/);
      assert.ok(!nodes(r.tree).some(n => n.props?.href === "/dashboard/orders/older"));
    }
  });
}

for (const scenario of ["limited", "unknown", "blank cart", "blank group", "Buy Now", "wrong mode", "processing", "wrong id"]) {
  test("pending last maker cannot expose an unverified cart receipt – " + scenario, async () => {
    const r = await receiptFixture(scenario, {
      override(id) {
        const session = directSession(id, true);
        if (id === "cs_primary") {
          if (scenario === "blank cart") session.metadata.cartId = " ";
          if (scenario === "blank group") session.metadata.checkoutGroupId = " ";
          if (scenario === "Buy Now") session.metadata.listingId = "piece";
        } else {
          if (scenario === "wrong mode") session.livemode = true;
          if (scenario === "processing") session.payment_status = "unpaid";
          if (scenario === "wrong id") session.id = "cs_wrong";
        }
        return session;
      },
    });
    assert.deepEqual(r.reads, []);
    const skip = ["limited", "blank cart", "blank group", "Buy Now"].includes(scenario);
    assert.deepEqual(r.retrieves, skip ? ["cs_primary"] : ["cs_primary", "cs_other"]);
    assert.doesNotMatch(r.text, /CENTS|payment confirmed|cs_primary|cs_other|lookup failure/i);
    assert.match(r.text, /before paying again|do not pay again/i);
    assert.equal(nodes(r.tree).filter(n => n.type === "processing-refresh").length, 1);
    assert.ok(!nodes(r.tree).some(n => n.props?.href === "/cart"));
  });
}

test("pending last maker keeps one verified receipt through a late read and an unresolved sibling", async () => {
  const r = await receiptFixture("same", {
    extras: "cs_foreign,cs_other,cs_waiting,cs_other,cs_primary",
    override(id) {
      const session = directSession(id, true);
      session.metadata.cartSellerCount = "3";
      if (id === "cs_foreign") session.metadata.buyerId = "different";
      if (id === "cs_waiting") session.payment_status = "unpaid";
      return session;
    },
    readOrders: (attempt, ids, orders) => attempt === 1 ? [] : recorded(attempt, ids, orders),
  });
  assert.deepEqual(r.reads, [["cs_other"], ["cs_other"]]);
  assert.deepEqual(r.retrieves, ["cs_primary", "cs_foreign", "cs_other", "cs_waiting"]);
  assert.match(r.text, /1\s+payment\s+confirmed/);
  assert.match(r.text, /one payment is unconfirmed/i);
  assert.match(r.text, /another checkout session/);
  assert.match(r.text, /couldn’t match all the checkout details/);
  assert.doesNotMatch(r.text, /2 other checkout sessions/);
  assert.match(r.text, /CENTS:50000/);
  assert.doesNotMatch(r.text, /CENTS:10000|cs_|2\s+payments|Thanks for buying/);
  assert.equal(nodes(r.tree).filter(n => n.type === "processing-refresh").length, 1);
  assert.ok(!nodes(r.tree).some(n => n.props?.href === "/cart"));
});

// Embedded redirect returns just the provider's current session. The cart
// never supplies the earlier sessions, even to the sign-in redirect.
const directRow = (stripeSessionId, checkoutGroupId = "current") => ({ stripeSessionId, checkoutGroupId, createdAt: new Date() });
for (const pending of [false, true]) {
  test("direct provider return recovers the earlier shop with final payment " + (pending ? "unconfirmed" : "paid"), async () => {
    const r = await receiptFixture("same", {
      extras: "", override: id => directSession(id, pending), readOrders: recorded,
      history: () => pending ? [directRow("cs_other")] : [directRow("cs_other"), directRow("cs_primary")],
    });
    assert.deepEqual(r.retrieves, ["cs_primary", "cs_other"]);
    assert.deepEqual(r.lookups, [{ buyerId: "buyer", checkoutGroupId: "current" }]);
    assert.deepEqual(r.reads, [pending ? ["cs_other"] : ["cs_primary", "cs_other"]]);
    assert.equal(r.returnUrl, "/checkout/success?session_id=cs_primary");
    assert.match(r.text, pending ? /CENTS:50000/ : /CENTS:60000/);
    assert.equal(/One payment is unconfirmed/.test(r.text), pending);
    assert.equal(nodes(r.tree).some(n => n.type === "processing-refresh"), pending);
    assert.ok(nodes(r.tree).some(n => n.props?.href === "/dashboard/orders/older"));
    assert.doesNotMatch(r.text, /cs_other|cs_primary/);
  });
}

test("direct provider return never treats reservation history as payment evidence", async () => {
  const r = await receiptFixture("unknown", {
    extras: "", override: id => directSession(id), history: () => [directRow("cs_other")],
  });
  assert.deepEqual(r.retrieves, ["cs_primary", "cs_other"]);
  assert.deepEqual(r.reads, [["cs_primary"]]);
  assert.match(r.text, /don’t pay again/);
  assert.doesNotMatch(r.text, /CENTS:60000|CENTS:50000|cs_other/);
  assert.ok(!nodes(r.tree).some(n => n.props?.href === "/cart"));
});

test("direct provider return preserves the first paid shop without guessing about missing makers", async () => {
  const first = await receiptFixture("same", {
    extras: "", override: id => directSession(id), history: () => [directRow("cs_primary")],
  });
  assert.deepEqual(first.retrieves, ["cs_primary"]);
  assert.deepEqual(first.reads, [["cs_primary"]]);
  assert.match(first.text, /partial receipt/);
  assert.ok(nodes(first.tree).some(n => n.props?.href === "/cart"));
  assert.ok(!nodes(first.tree).some(n => n.type === "processing-refresh"));
});

for (const reason of ["too old", "missing group", "single", "Buy Now", "partial", "explicit group", "no reservation"]) {
  test("direct provider return skips discovery for " + reason, async () => {
    const r = await receiptFixture("same", {
      extras: reason === "explicit group" ? "cs_other" : "",
      partial: reason === "partial" ? "1" : undefined,
      override(id) {
        const session = directSession(id);
        if (reason === "too old") session.created -= 7201;
        if (reason === "missing group") delete session.metadata.checkoutGroupId;
        if (reason === "no reservation") delete session.metadata.checkoutReservationId;
        if (reason === "Buy Now") session.metadata.listingId = "piece";
        if (reason === "single") return directSession(id, false, 1);
        return session;
      },
    });
    assert.deepEqual(r.lookups, []);
    assert.deepEqual(r.retrieves, reason === "explicit group" ? ["cs_primary", "cs_other"] : ["cs_primary"]);
  });
}

for (const reason of ["limited", "offline", "malformed", "foreign", "too many"]) {
  test("direct provider return keeps the verified charge when history is " + reason, async () => {
    const r = await receiptFixture(reason === "limited" ? "limited" : "same", {
      extras: "", override: id => directSession(id),
      history() {
        if (reason === "offline") throw Error("private db error");
        if (reason === "malformed") return [directRow("cs_other_secret_hidden")];
        if (reason === "foreign") return [directRow("cs_other", "other")];
        return [directRow("cs_other"), directRow("cs_unexpected")];
      },
    });
    assert.equal(r.lookups.length, reason === "limited" ? 0 : 1);
    assert.deepEqual(r.retrieves, ["cs_primary"]);
    assert.deepEqual(r.reads, [["cs_primary"]]);
    assert.match(r.text, /CENTS:10000/);
    assert.match(r.text, /don’t pay again/);
    assert.doesNotMatch(JSON.stringify([r.reports, r.text]), /private db error|cs_other|cs_primary/);
    assert.ok(!nodes(r.tree).some(n => n.props?.href === "/cart"));
    assert.deepEqual(nodes(r.tree).filter(n => n.type === "processing-refresh").map(n => n.props.manualOnly),
      reason === "limited" ? [] : [true]);
  });
}

test("direct provider return rejects conflicts between completed history and the verified payment", async () => {
  for (const patch of [
    { metadata: { sellerId: "primary" } }, { metadata: { cartId: "other" } },
    { metadata: { buyerId: "foreign" } }, { metadata: { checkoutGroupId: "other" } },
    { metadata: { listingId: "piece" } }, { metadata: { cartSellerCount: "3" } },
    { ui_mode: "hosted" }, { created: Math.floor(Date.now() / 1000) - 2000 },
    { payment_status: "unpaid" }, { livemode: true },
  ]) {
    const r = await receiptFixture("same", {
      extras: "", history: () => [directRow("cs_other")],
      override(id) {
        const session = directSession(id);
        if (id === "cs_primary") return session;
        return { ...session, ...patch, metadata: { ...session.metadata, ...patch.metadata } };
      },
    });
    assert.deepEqual(r.retrieves, ["cs_primary", "cs_other"]);
    assert.deepEqual(r.reads, [["cs_primary"]]);
    assert.match(r.text, /CENTS:10000/);
    assert.doesNotMatch(r.text, /CENTS:60000|CENTS:50000/);
    assert.ok(!nodes(r.tree).some(n => n.props?.href === "/cart"));
  }
});

test("direct provider return cannot choose between two payments for the same earlier maker", async () => {
  const r = await receiptFixture("same", {
    extras: "", history: () => [directRow("cs_other"), directRow("cs_duplicate")],
    override(id) {
      const session = directSession(id);
      session.metadata.cartSellerCount = "3";
      if (id === "cs_duplicate") session.metadata.sellerId = "other";
      return session;
    },
  });
  assert.deepEqual(r.retrieves, ["cs_primary", "cs_other", "cs_duplicate"]);
  assert.deepEqual(r.reads, [["cs_primary"]]);
  assert.match(r.text, /don’t pay again/);
  assert.doesNotMatch(r.text, /CENTS:60000|CENTS:50000/);
});

test("explicit links cannot bypass the same modern cart checks by listing the other session", async () => {
  for (const patch of [{ sellerId: "primary" }, { cartSellerCount: "3" }, { checkoutReservationId: "hold_cs_primary" }]) {
    const result = await receiptFixture("same", {
      override(id) {
        const session = directSession(id);
        if (id !== "cs_primary") Object.assign(session.metadata, patch);
        return session;
      },
    });
    assert.deepEqual(result.lookups, []);
    assert.deepEqual(result.reads, [["cs_primary"]]);
    assert.doesNotMatch(result.text, /CENTS:60000|CENTS:50000/);
    assert.match(result.text, /don’t pay again/);
  }
});

test("a damaged cart primary cannot downgrade an explicit receipt to a legacy group", async () => {
  for (const pending of [false, true]) {
    for (const patch of [
      { metadata: { checkoutReservationId: undefined } }, { metadata: { sellerId: " " } },
      { metadata: { cartSellerCount: "02" } }, { metadata: { cartSellerCount: "21" } },
      { metadata: { multiSellerCheckout: undefined } }, { metadata: { cartId: undefined } },
      { ui_mode: "hosted" }, { created: undefined }, { metadata: { checkoutGroupId: " current" } },
      { metadata: { checkoutReservationId: "hold_cs_other " } }, { metadata: { sellerId: "other " } },
    ]) {
      const r = await receiptFixture("same", {
        override(id) {
          const s = directSession(id, pending);
          if (id !== "cs_primary") return s;
          return { ...s, ...patch, metadata: { ...s.metadata, ...patch.metadata } };
        },
        readOrders: recorded,
      });
      assert.deepEqual(r.reads, pending ? [] : [["cs_primary"]]);
      assert.deepEqual(r.retrieves, ["cs_primary"]);
      assert.deepEqual(r.lookups, []);
      assert.doesNotMatch(r.text, /CENTS:60000|CENTS:50000|cs_other|cs_primary/);
      assert.match(r.text, /don’t pay again|do not pay again|before paying again/i);
      if (!pending) assert.match(r.text, /CENTS:10000/);
      const view = nodes(r.tree);
      assert.ok(view.some(n => n.props?.href === "/account/orders"));
      assert.ok(!view.some(n => n.props?.href === "/cart"));
      assert.equal(view.some(n => n.type === "processing-refresh"), pending);
    }
  }
});

test("legacy payments never absorb a cart with a missing cart ID in either order", async () => {
  for (const modern of ["cs_primary", "cs_other"]) {
    const r = await receiptFixture("same", { override(id) {
      if (id !== modern) return {};
      const s = directSession(id);
      delete s.metadata.cartId;
      return s;
    } });
    assert.deepEqual(r.reads, [["cs_primary"]]);
    assert.doesNotMatch(r.text, /CENTS:60000|CENTS:50000/);
    assert.ok(!nodes(r.tree).some(n => n.props?.href === "/cart"));
  }
});

test("a cart count alone never downgrades a damaged receipt to legacy group matching", async () => {
  const result = await receiptFixture("same", {
    override: id => ({ metadata: { buyerId: "buyer", checkoutGroupId: "current",
      ...(id === "cs_primary" ? { cartUnitCount: "1" } : {}) } }),
  });
  assert.deepEqual(result.retrieves, ["cs_primary"]);
  assert.deepEqual(result.reads, [["cs_primary"]]);
  assert.match(result.text, /don’t pay again/);
  assert.doesNotMatch(result.text, /CENTS:60000/);
});

test("an incomplete direct cart identity preserves the paid order without prompting another checkout", async () => {
  const s = directSession("cs_primary");
  delete s.metadata.sellerId;
  const r = await receiptFixture("same", { extras: "", override: () => s });
  assert.deepEqual(r.reads, [["cs_primary"]]);
  assert.deepEqual(r.lookups, []);
  assert.match(r.text, /CENTS:10000/);
  assert.match(r.text, /don’t pay again/);
  assert.ok(!nodes(r.tree).some(n => n.type === "processing-refresh" || n.props?.href === "/cart"));
});

test("the 31-minute receipt window spans every shop even when the primary was created in the middle", async () => {
  const middle = Math.floor(Date.now() / 1000) - 1200;
  for (const direct of [false, true]) {
    for (const reverse of [false, true]) {
      for (const extraSecond of [1, 0]) {
        const ids = reverse ? ["cs_third", "cs_other"] : ["cs_other", "cs_third"];
        const r = await receiptFixture("same", {
          extras: direct ? "" : ids.join(","),
          history: () => ids.map(id => directRow(id)),
          override(id) {
            const s = directSession(id);
            s.metadata.cartSellerCount = "3";
            s.created = middle + (id === "cs_primary" ? 0 : id === "cs_other" ? -960 : 900 + extraSecond);
            return s;
          },
          readOrders: (attempt, paid, orders) => recorded(attempt, paid, {
            ...orders, cs_third: { ...orders.cs_other, id: "third" },
          }),
        });
        assert.deepEqual(r.reads, [extraSecond ? ["cs_primary"] : ["cs_primary", ...ids]]);
        assert.equal(r.lookups.length, direct ? 1 : 0);
        assert.match(r.text, extraSecond ? /CENTS:10000/ : /CENTS:110000/);
        if (extraSecond) {
          assert.match(r.text, /don’t pay again/);
          assert.ok(!nodes(r.tree).some(n => n.props?.href === "/cart" || n.type === "processing-refresh"));
        }
      }
    }
  }
});

test("explicit cart receipts still work after the two-hour history window closes", async () => {
  const result = await receiptFixture("same", {
    override(id) {
      const session = directSession(id);
      session.created -= 8000;
      return session;
    },
  });
  assert.deepEqual(result.lookups, []);
  assert.deepEqual(result.reads, [["cs_primary", "cs_other"]]);
  assert.match(result.text, /CENTS:60000/);
});

test("explicit cart receipts reject duplicate holds and excess makers regardless of ordering", async () => {
  for (const duplicateHold of [true, false]) {
    const result = await receiptFixture("same", {
      extras: "cs_other,cs_third",
      override(id) {
        const session = directSession(id);
        if (duplicateHold) {
          session.metadata.cartSellerCount = "3";
          if (id === "cs_other") session.metadata.checkoutReservationId = "hold_cs_third";
        }
        return session;
      },
    });
    assert.deepEqual(result.retrieves, ["cs_primary", "cs_other", "cs_third"]);
    assert.deepEqual(result.reads, [["cs_primary"]]);
    assert.match(result.text, /don’t pay again/);
  }
});

function unfinishedCart(id, state, count = 2) {
  const session = directSession(id, true, count);
  if (id === "cs_primary") session.status = state;
  return session;
}

for (const state of ["open", "expired"]) {
  test("shop-specific checkout status keeps the earlier payment separate – " + state, async () => {
    const r = await receiptFixture("same", {
      override: id => unfinishedCart(id, state),
      readOrders: recorded,
    });
    assert.deepEqual(r.reads, [["cs_other"]]);
    assert.match(r.text, /1\s+payment\s+confirmed/);
    assert.match(r.text, /CENTS:50000/);
    assert.doesNotMatch(r.text, /CENTS:10000|CENTS:60000|No completed payment was found for this attempt/);
    assert.match(r.text, state === "open" ? /One shop’s checkout is still open/ : /One shop’s checkout has expired/);
    assert.match(r.text, /No payment was confirmed for that shop/);
    assert.match(r.text, /confirms payment for 1 of 2 shops/);
    assert.ok(!nodes(r.tree).some(n => n.type === "processing-refresh" || n.props?.href === "/cart"));
  });
}

test("visible receipt totals require recorded orders even when a shop has been paid", async () => {
  const r = await receiptFixture("same", {
    override: id => unfinishedCart(id, "expired"),
    readOrders: () => [],
  });
  assert.deepEqual(r.reads, [["cs_other"], ["cs_other"]]);
  assert.match(r.text, /1\s+payment\s+confirmed/);
  assert.doesNotMatch(r.text, /Amounts shown|CENTS:|has been paid/);
  assert.ok(nodes(r.tree).some(n => n.type === "processing-refresh"));
});

test("confirmed shop coverage never assumes how an omitted checkout ended", async () => {
  const r = await receiptFixture("same", {
    partial: "1", override: id => directSession(id, false, 3),
  });
  assert.deepEqual(r.lookups, []);
  assert.deepEqual(r.reads, [["cs_primary", "cs_other"]]);
  assert.match(r.text, /confirms payment for 2 of 3 shops/);
  assert.match(r.text, /CENTS:60000/);
  assert.match(r.text, /Amounts shown cover only/);
  assert.doesNotMatch(r.text, /unpaid|expired|processing|pay the remaining/i);
  assert.ok(!nodes(r.tree).some(n => n.type === "processing-refresh" || n.props?.href === "/cart"));
});

test("partial receipts cannot imply an uncounted shop still needs payment", async () => {
  const r = await receiptFixture("same", { extras: "", override: id => directSession(id) });
  assert.deepEqual(r.reads, [["cs_primary"]]);
  assert.match(r.text, /Check your orders before paying again/);
  assert.doesNotMatch(r.text, /unpaid|expired|processing/i);
  assert.ok(nodes(r.tree).some(n => n.props?.href === "/cart"));
});

test("unverified shop metadata cannot produce a count of confirmed shops", async () => {
  for (const kind of ["legacy", "foreign", "mismatch", "malformed"]) {
    const r = await receiptFixture("same", {
      partial: "1",
      override(id) {
        if (kind === "legacy") return {};
        const s = directSession(id, false, 3);
        if (kind === "malformed") delete s.metadata.checkoutReservationId;
        if (id === "cs_other" && kind === "foreign") s.metadata.buyerId = "other";
        if (id === "cs_other" && kind === "mismatch") s.amount_total = 1;
        return s;
      },
    });
    assert.doesNotMatch(r.text, /confirms payment for .* shops/);
    if (kind === "mismatch") assert.doesNotMatch(r.text, /Amounts shown|CENTS:/);
  }
});

for (const state of ["open", "expired"]) {
  for (const kind of ["single", "no previous ID", "prior paid", "delayed", "foreign", "bad charge", "limited"]) {
    test("original cart status for " + state + " with " + kind, async () => {
      const single = kind === "single";
      const known = ["prior paid", "delayed", "bad charge"].includes(kind);
      const r = await receiptFixture(kind === "limited" ? "limited" : "same", {
        extras: kind === "no previous ID" ? "" : "cs_other",
        override(id) {
          const session = unfinishedCart(id, state, single ? 1 : 2);
          if (id === "cs_other" && kind === "foreign") session.metadata.buyerId = "other";
          if (id === "cs_other" && kind === "bad charge") session.amount_total = 123;
          return session;
        },
        readOrders: kind === "delayed" ? () => [] : recorded,
      });
      assert.deepEqual(r.lookups, []);
      assert.deepEqual(r.retrieves, single || kind === "no previous ID" || kind === "limited"
        ? ["cs_primary"] : ["cs_primary", "cs_other"]);
      assert.deepEqual(r.reads, !known ? [] : kind === "delayed" ? [["cs_other"], ["cs_other"]] : [["cs_other"]]);
      assert.match(r.text, state === "open" ? /still open/i : /has expired/i);
      assert.match(r.text, /before paying again|don’t pay again/i);
      assert.doesNotMatch(r.text, /Thanks for buying|CENTS:10000|CENTS:60000|cs_other|cs_primary|2 payments/);
      assert.equal(/CENTS:50000/.test(r.text), kind === "prior paid");
      if (kind === "prior paid") assert.match(r.text, /Recorded orders only/);
      if (kind === "bad charge") assert.match(r.text, /matches your payment/);
      const links = nodes(r.tree).map(n => n.props?.href);
      assert.ok(links.includes("/account/orders") && links.includes("/support"));
      assert.equal(links.includes("/dashboard/orders/older"), kind === "prior paid");
      assert.ok(!links.includes("/dashboard/orders/primary") && !links.includes("/cart?step=payment"));
      assert.equal(nodes(r.tree).some(n => n.type === "processing-refresh"), kind === "delayed");
    });
  }
  test("original cart status rejects incomplete identities when " + state, async () => {
    for (const patch of [{ sellerId: "" }, { buyerId: "other" }, { cartId: " " }, { checkoutReservationId: "" },
      { checkoutGroupId: undefined }, { listingId: "alsoBuyNow" }, { cartSellerCount: "0" }, { multiSellerCheckout: "false" }]) {
      const session = unfinishedCart("cs_primary", state);
      Object.assign(session.metadata, patch);
      await assert.rejects(receiptFixture("same", { override: () => session }), /redirect:\/cart/);
    }
  });
}

test("a mismatched or incomplete provider reply cannot start a new checkout or automatic lookups", async () => {
  for (const reply of [{ id: "cs_wrong" }, { metadata: {} }, { payment_status: undefined },
    { status: null, payment_status: "unpaid" }]) {
    const result = await receiptFixture("same", { override: () => reply });
    assert.deepEqual(result.retrieves, ["cs_primary"]);
    assert.deepEqual(result.reads, []);
    assert.match(result.text, /before paying again/);
    assert.doesNotMatch(result.text, /CENTS|successful/);
    assert.deepEqual(nodes(result.tree).filter(n => n.type === "processing-refresh").map(n => n.props.manualOnly), [true]);
    assert.ok(!nodes(result.tree).some(n => n.props?.href === "/cart"));
  }
});

test("receipt refresh rejects another buyer or expired checkout before showing payment status", async () => {
  for (const status of ["foreign-pending", "expired"]) {
    await assert.rejects(receiptFixture(status), /redirect:\/cart/);
  }
});

for (const state of ["open", "expired"]) {
  test("Buy Now status explains an unpaid " + state + " checkout without a second payment", async () => {
    const session = { status: state, payment_status: "unpaid", ui_mode: "embedded",
      metadata: { buyerId: "buyer", listingId: "listing_123" } };
    const result = await receiptFixture("expired", { override: () => session });
    assert.match(result.text, state === "open" ? /still open/ : /has expired/);
    assert.match(result.text, /Check your orders before paying again/);
    assert.deepEqual(result.reads, []);
    assert.deepEqual(result.retrieves, ["cs_primary"]);
    assert.ok(nodes(result.tree).some(n => n.props?.href?.startsWith("/listing/listing_123--") && n.props.prefetch === false));
    assert.ok(!nodes(result.tree).some(n => n.type === "processing-refresh"));
    assert.doesNotMatch(result.text, /CENTS:|Thanks for buying/);
    for (const change of [{ buyerId: "other" }, { listingId: "../private" }, { listingId: "listing_123--other" },
      { cartId: "cart" }, { checkoutGroupId: "group" }, { cartUnitCount: "2" }]) {
      await assert.rejects(receiptFixture("expired", {
        override: () => ({ ...session, metadata: { ...session.metadata, ...change } }),
      }), /redirect:\/cart/);
    }
  });
}

test("receipt refresh rejects invalid primary session IDs even with valid extras", async () => {
  for (const primary of ["", "cs_primary_secret_value", "cs_bad id", "cs_" + "x".repeat(253), "cs_a\u0000", "x"]) {
    await assert.rejects(receiptFixture("same", { primary }), /redirect:\/cart/);
  }
});

test("a secret-shaped extra never enters a provider read, receipt or sign-in URL", async () => {
  const result = await receiptFixture("same", { extras: "cs_other_secret_value" });
  assert.deepEqual(result.retrieves, ["cs_primary"]);
  assert.deepEqual(result.reads, [["cs_primary"]]);
  assert.equal(result.returnUrl, "/checkout/success?session_id=cs_primary&partial=1");
  assert.doesNotMatch(result.text, /_secret_/);
  assert.match(result.text, /partial receipt/i);
});

test("unpaid sessions in the same checkout cannot increase a paid total", async () => {
  const result = await receiptFixture("unpaid-extra");
  assert.deepEqual(result.reads, [["cs_primary"]]);
  assert.match(result.text, /couldn’t confirm/);
  assert.doesNotMatch(result.text, /CENTS:60000/);
});

test("receipt limit always includes the primary even when it comes last", async () => {
  const extras = Array.from({ length: 21 }, (_, i) => `cs_extra_${i}`).join(",");
  const result = await receiptFixture("same", { extras });
  assert.equal(result.retrieves.length, 20);
  assert.equal(result.reads[0].length, 20);
  assert.equal(result.reads[0][0], "cs_primary");
  assert.match(result.text, /2\s+additional checkout/);
});

test("receipt truncation remains visible after sign-in and cannot add payments to a total", async () => {
  const extras = Array.from({ length: 49 }, (_, i) => "cs_extra_" + i).join(",");
  const result = await receiptFixture("foreign", { extras });
  assert.match(result.text, /partial receipt/i);
  const params = new URL(result.returnUrl, "https://example.test").searchParams;
  assert.equal(params.get("partial"), "1");
  assert.equal(params.get("session_ids").split(",").length, 19);
  const restored = await receiptFixture("foreign", { extras: params.get("session_ids"), partial: params.get("partial") });
  assert.deepEqual(restored.reads, [["cs_primary"]]);
  assert.match(restored.text, /partial receipt/i);
  assert.ok(nodes(restored.tree).some(n => n.props?.href === "/account/orders" && n.props.children === "See all orders"));
  assert.doesNotMatch(restored.text, /CENTS:60000/);
  for (const status of ["missing", "offline", "pending"]) {
    const waiting = await receiptFixture(status, { partial: "1" });
    assert.match(waiting.text, /partial receipt/i);
  }
});

test("a receipt only credits completed payment sessions from the same environment", async () => {
  for (const change of [{ status: "open" }, { status: "expired" }, { mode: "setup" }, { livemode: undefined }]) {
    const primary = await receiptFixture("same", { override: () => change });
    assert.deepEqual(primary.reads, []);
    assert.doesNotMatch(primary.text, /CENTS|successful|been paid/);
    const extra = await receiptFixture("same", { override: id => id === "cs_other" ? change : {} });
    assert.deepEqual(extra.reads, [["cs_primary"]]);
    assert.match(extra.text, /couldn’t confirm/);
  }
  const mixed = await receiptFixture("same", { override: id => ({ livemode: id === "cs_other" }) });
  assert.deepEqual(mixed.reads, [["cs_primary"]]);
});

test("paid count includes delayed orders while the displayed subtotal only covers recorded orders", async () => {
  const result = await receiptFixture("same", { extras: "cs_waiting" });
  assert.deepEqual(result.reads, [["cs_primary", "cs_waiting"]]);
  assert.match(result.text, /2\s+payments\s+confirmed/i);
  assert.match(result.text, /1\s+receipt is\s+unavailable right now/i);
  assert.match(result.text, /recorded orders only/i);
  assert.match(result.text, /CENTS:10000/);
  assert.ok(nodes(result.tree).some(n => n.type === "processing-refresh"));
});

test("a missing checkout group cannot silently discard other requested payments", async () => {
  const result = await receiptFixture("same", { override: () => ({ metadata: { buyerId: "buyer" } }) });
  assert.deepEqual(result.retrieves, ["cs_primary"]);
  assert.deepEqual(result.reads, [["cs_primary"]]);
  assert.match(result.text, /couldn’t confirm/);
  assert.doesNotMatch(result.text, /CENTS:60000/);
});

test("slow receipt verification stays within a shared provider budget", async () => {
  let clock = 0;
  const result = await receiptFixture("same", {
    extras: Array.from({ length: 19 }, (_, i) => "cs_extra_" + i).join(","),
    now: () => clock,
    override: id => { if (id !== "cs_primary") clock += 60000; },
  });
  assert.ok(result.retrieves.length > 1 && result.retrieves.length <= 4);
  for (const opt of result.options) {
    assert.equal(opt.maxNetworkRetries, 0);
    assert.ok(opt.timeout > 0 && opt.timeout <= 5000);
  }
  assert.match(result.text, /couldn’t confirm/);
});

test("a paid session awaiting its order never describes unconfirmed links as paid orders", async () => {
  const result = await receiptFixture("missing", { extras: Array.from({ length: 22 }, (_, i) => `cs_extra_${i}`).join(",") });
  assert.match(result.text, /payment received/i);
  assert.doesNotMatch(result.text, /\d+ orders are being processed/i);
  assert.ok(nodes(result.tree).some((n) => n.props?.href === "/support"));
});

test("receipt outages offer a manual retry without polling or asking for another payment", async () => {
  const failure = () => { throw Error("private failure"); };
  for (const result of [
    await receiptFixture("offline"),
    await receiptFixture("same", { readOrders: failure }),
    await receiptFixture("same", { extras: "", override: id => directSession(id), history: failure }),
  ]) {
    const controls = nodes(result.tree).filter(n => n.type === "processing-refresh");
    assert.deepEqual(controls.map(n => [n.key, n.props.manualOnly]), [["cs_primary", true]]);
    assert.doesNotMatch(result.text, /refresh this page|private failure/i);
    assert.ok(!nodes(result.tree).some(n => n.props?.href === "/cart"));
  }
});

function receiptClock(manualOnly = false) {
  const runtime = hooks();
  const timers = new Map();
  const document = new EventTarget();
  const calls = [];
  const window = new EventTarget();
  const pageShow = persisted => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
  let now = 0, slept = 0, pending = false, latest;
  runtime.react.useTransition = () => [pending, run => { pending = true; run(); }];
  runtime.react.useEffectEvent = fn => { latest = fn; return () => latest(); };
  const Refresh = load("src/app/checkout/success/ProcessingRefresh.tsx", {
    react: runtime.react,
    "next/navigation": { useRouter: () => ({ refresh: () => calls.push(now) }) },
  }, { document, Date: { now: () => now + slept }, performance: { now: () => now }, window: Object.assign(window, {
    setTimeout(fn, ms) { timers.set(fn, now + ms); return fn; },
    clearTimeout: fn => timers.delete(fn),
  }) }).default;
  function render() {
    runtime.begin();
    const tree = Refresh({ manualOnly });
    runtime.commit();
    return tree;
  }
  render();
  return {
    timers, calls, unmount: runtime.unmount,
    mode(manual) { manualOnly = manual; return render(); },
    settle() { pending = false; return render(); },
    restore(ms) {
      slept += ms;
      pageShow(true);
      return render();
    },
    visible(value, sleepMs = 0) {
      slept += sleepMs;
      document.hidden = !value;
      document.dispatchEvent(new Event("visibilitychange"));
      return render();
    },
    advance(ms, initialPageShow = false) {
      now = ms;
      if (initialPageShow) pageShow(false);
      for (const [fn, at] of [...timers]) {
        if (at <= now) { timers.delete(fn); fn(); }
      }
      return render();
    },
  };
}

test("a late first pageshow keeps the last scheduled receipt check", () => {
  const clock = receiptClock();
  const earlier = [2000, 4000, 8000, 15000, 30000];
  for (const at of earlier) {
    clock.advance(at);
    clock.settle();
  }
  // Initial load finishes just as the last timer comes due.
  clock.advance(60001, true);
  assert.deepEqual(clock.calls, [...earlier, 60001]);
  assert.equal(clock.timers.size, 0);
  assert.match(text(clock.settle()), /Check again/);
  clock.unmount();
});

test("visibility alone after device sleep leaves an old receipt on manual retry", () => {
  const clock = receiptClock();
  clock.visible(false);
  // Wall time moved while performance.now() stayed put. No pageshow event.
  const returned = clock.visible(true, 90_000);
  clock.advance(2_000);
  assert.deepEqual(clock.calls, []);
  assert.equal(clock.timers.size, 0);
  const button = nodes(returned).find(n => n.type === "button");
  assert.equal(button.props.disabled, false);
  button.props.onClick();
  clock.settle();
  clock.advance(70_000);
  assert.deepEqual(clock.calls, [2_000]);
  clock.unmount();
});

test("visibility alone after device sleep keeps the original deadline during a slow check", () => {
  const clock = receiptClock();
  clock.advance(2_000);
  clock.visible(false);
  const returned = clock.visible(true, 58_000);
  assert.deepEqual(clock.calls, [2_000]);
  assert.equal(clock.timers.size, 0);
  assert.equal(nodes(returned).find(n => n.type === "button").props.disabled, true);
  assert.equal(nodes(clock.settle()).find(n => n.type === "button").props.disabled, false);
  clock.advance(60_000);
  assert.deepEqual(clock.calls, [2_000]);
  clock.unmount();
});

test("a restored receipt skips missed checks even when the device paused its clock", () => {
  const clock = receiptClock();
  clock.restore(12000);
  clock.visible(true);
  assert.deepEqual(clock.calls, [0]);
  clock.settle();
  clock.advance(3000);
  clock.settle();
  const restored = clock.restore(90000);
  assert.deepEqual(clock.calls, [0, 3000]);
  assert.equal(clock.timers.size, 0);
  const button = nodes(restored).find(n => n.type === "button");
  assert.equal(button.props.disabled, false);
  button.props.onClick();
  assert.deepEqual(clock.calls, [0, 3000, 3000]);
  clock.unmount();
});

test("rapid manual checks coalesce without restarting automatic receipt checks", () => {
  const clock = receiptClock(true);
  const click = () => nodes(clock.advance(0)).find(n => n.type === "button").props.onClick;
  const first = click();
  first();
  first();
  clock.advance(100);
  clock.settle();
  assert.deepEqual(clock.calls, [0]);
  const second = click();
  second();
  second();
  clock.advance(100);
  clock.settle();
  assert.equal(clock.calls.length, 2);
  assert.equal(clock.timers.size, 0);
  clock.unmount();
});

for (const initialFailure of [true, false]) {
  test("manual receipt recovery stays manual through a pending reply, initial failure=" + initialFailure, () => {
    const clock = receiptClock(initialFailure);
    const button = tree => nodes(tree).find(n => n.type === "button");
    if (!initialFailure) {
      clock.advance(2000);
      clock.settle();
    }
    const failed = clock.mode(true);
    assert.equal(clock.timers.size, 0);
    assert.match(text(failed), /Check again/);
    button(failed).props.onClick();
    assert.equal(button(clock.advance(4000)).props.disabled, true);
    clock.settle();
    clock.mode(false);
    clock.visible(false);
    clock.visible(true);
    assert.match(text(clock.advance(120000)), /Check again/);
    assert.deepEqual(clock.calls, initialFailure ? [0] : [2000, 2000]);
    assert.equal(clock.timers.size, 0);
    clock.unmount();
  });
}

test("receipt checks end after one minute and manual retry never restarts the clock", () => {
  const clock = receiptClock();
  const button = tree => nodes(tree).find(n => n.type === "button");
  const deadlines = [2000, 4000, 8000, 15000, 30000, 60000];
  for (const at of deadlines) {
    assert.deepEqual([...clock.timers.values()], [at]);
    const tree = clock.advance(at);
    if (at < 60000) assert.equal(button(tree), undefined);
    else assert.equal(button(tree).props.disabled, true);
    clock.settle();
  }
  assert.deepEqual(clock.calls, deadlines);
  const done = clock.advance(90000);
  assert.match(text(done), /Automatic checks have finished.*Check again/);
  button(done).props.onClick();
  assert.equal(button(clock.advance(91000)).props.disabled, true);
  clock.settle();
  clock.advance(160000);
  assert.deepEqual(clock.calls, [...deadlines, 90000]);
  assert.equal(clock.timers.size, 0);
});

test("slow receipt requests skip overlapping deadlines and leaving cancels future checks", () => {
  const clock = receiptClock();
  for (const at of [2000, 4000, 8000]) clock.advance(at);
  clock.settle();
  clock.advance(15000);
  assert.deepEqual(clock.calls, [2000, 15000]);
  clock.unmount();
  assert.equal(clock.timers.size, 0);
  clock.visible(true);
  assert.equal(clock.timers.size, 0);
});

test("a hidden or stalled receipt page collapses missed checks into a single read", () => {
  const clock = receiptClock();
  clock.visible(false);
  clock.advance(29000);
  assert.deepEqual(clock.calls, []);
  clock.visible(true);
  clock.settle();
  clock.advance(78000);
  clock.settle();
  clock.visible(false);
  assert.match(text(clock.visible(true)), /Check again/);
  assert.deepEqual(clock.calls, [29000, 78000]);
  assert.equal(clock.timers.size, 0);
});

test("returning to an old hidden receipt leaves retries to the buyer", () => {
  const clock = receiptClock();
  clock.visible(false);
  clock.advance(3600000);
  const done = clock.visible(true);
  assert.match(text(done), /Check again/);
  assert.deepEqual(clock.calls, []);
  assert.equal(clock.timers.size, 0);
});

test("the same receipt clock stays directly under main through payment and partial recording", async () => {
  for (const result of [
    await receiptFixture("pending"),
    await receiptFixture("missing"),
    await receiptFixture("same", { readOrders: (_, ids, orders) => [orders[ids[0]]] }),
  ]) {
    assert.equal(result.tree.type, "main");
    const clocks = result.tree.props.children.filter(child => child?.type === "processing-refresh");
    assert.deepEqual(clocks.map(child => child.key), ["cs_primary"]);
  }
});

test("unknown checkout sessions never count older buyer-owned orders as this purchase", async () => {
  const result = await receiptFixture("unknown");
  assert.deepEqual(result.reads, [["cs_primary"]]);
  assert.match(result.text, /CENTS:10000/);
  assert.doesNotMatch(result.text, /CENTS:60000/);
  assert.match(result.text, /couldn’t confirm\s+another checkout session/);
  assert.ok(nodes(result.tree).some((node) => node.type === "processing-refresh"));
  assert.match(result.returnUrl, /session_ids=cs_other/);
});
test("checkout retains confirmed same-group receipts and rejects other groups or buyers", async () => {
  const same = await receiptFixture("same");
  assert.deepEqual(same.reads, [["cs_primary", "cs_other"]]);
  assert.match(same.text, /CENTS:60000/);
  for (const status of ["foreign", "other-buyer"]) {
    const result = await receiptFixture(status);
    assert.deepEqual(result.reads, [["cs_primary"]]);
    assert.doesNotMatch(result.text, /CENTS:60000|couldn’t confirm/);
  }
});
test("unusable extra IDs alone never start a payment timer", async () => {
  for (const override of [
    () => ({ metadata: { buyerId: "buyer", listingId: "bench" } }),
    () => directSession("cs_primary", false, 1),
    () => ({ metadata: { buyerId: "buyer" } }),
  ]) {
    const result = await receiptFixture("same", { override });
    assert.deepEqual(result.retrieves, ["cs_primary"]);
    assert.match(result.text, /couldn’t confirm/);
    assert.ok(!nodes(result.tree).some(n => n.type === "processing-refresh" || n.props?.href === "/cart"));
  }
});

test("a spent group budget still checks a confirmed payment awaiting an order", async () => {
  const result = await receiptFixture("limited", { override: id => directSession(id), readOrders: () => [] });
  assert.deepEqual(result.retrieves, ["cs_primary"]);
  assert.deepEqual(result.reads, [["cs_primary"], ["cs_primary"]]);
  assert.deepEqual(nodes(result.tree).filter(n => n.type === "processing-refresh").map(n => !!n.props.manualOnly), [false]);
});

test("a spent receipt budget never fans URL-controlled ids out to Stripe", async () => {
  const result = await receiptFixture("limited");
  assert.ok(!nodes(result.tree).some(n => n.type === "processing-refresh"));
  assert.deepEqual(result.retrieves, ["cs_primary"]);
  assert.deepEqual(result.reads, [["cs_primary"]]);
  assert.match(result.text, /couldn’t confirm\s+another checkout session/);
});

// Small explicit hook/DOM ports isolate ActionForm's effects. Actual Next
// form reset / Server Action integration is additionally checked in browser.
function hooks() {
  const slots = [];
  let cursor = 0;
  let effects = [];
  let layout = [];
  function schedule(queue, create, deps) {
    const i = cursor++;
    const old = slots[i];
    if (!old || !deps || deps.some((dep, index) => !Object.is(dep, old.deps?.[index]))) {
      queue.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: create() }; });
    }
  }
  const react = {
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], (value) => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
    },
    useCallback(callback) { cursor++; return callback; },
    useId() { cursor++; return "fixture-id"; },
    useLayoutEffect(create, deps) { schedule(layout, create, deps); },
    useEffect(create, deps) { schedule(effects, create, deps); },
  };
  return {
    react,
    unmount() { slots.forEach(slot => slot?.cleanup?.()); },
    begin() { cursor = 0; effects = []; layout = []; },
    commit(beforePassive) {
      layout.forEach(effect => effect());
      beforePassive?.();
      effects.forEach(effect => effect());
    },
  };
}
class Input {
  constructor(name, value, type = "text") { Object.assign(this, { name, value, type, checked: false }); }
}
class Select {}
function actionFixture(extraFields = []) {
  const runtime = hooks();
  const form = new EventTarget();
  form.id = "fixture";
  const city = new Input("city", "Submitted");
  const title = new Input("title", "Same");
  const revision = new Input("revision", "r1", "hidden");
  const optedIn = new Input("optedIn", "on", "checkbox");
  optedIn.checked = true;
  const fields = [city, title, revision, optedIn, ...extraFields];
  form.querySelectorAll = () => fields;
  class FormDataPort {
    constructor() { this.values = fields.filter((f) => f.type !== "checkbox" || f.checked).map((f) => [f.name, f.value]); }
    entries() { return this.values.values(); }
  }
  let result = { ok: false };
  const events = [], toasts = [];
  let guard;
  let tree;
  const timers = [];
  let pending = false;
  const document = { dispatchEvent(event) { events.push(event); }, body: {}, activeElement: {} };
  const feedback = [];
  const alert = {
    style: {},
    scrollIntoView() { feedback.push("scroll"); },
    focus() { feedback.push("focus"); },
    getBoundingClientRect() { return this.style.position ? { top: 642, bottom: 692 } : { top: 1000, bottom: 1050 }; },
  };
  const ActionForm = load("src/components/ActionForm.tsx", {
    "next/navigation": {},
    react: { ...runtime.react, createContext: () => ({ Provider: "provider" }), useActionState: () => [result, () => {}, pending] },
    "react-dom": { useFormStatus: () => ({ pending: false }) },
    "@/components/Toast": { emitToast: message => toasts.push(message) },
    "@/hooks/useUnsavedChangesGuard": { useUnsavedChangesGuard: (options) => { guard = options; return { armHistoryGuard() {} }; } },
    "@/lib/formDraftChange": draftState,
  }, {
    HTMLInputElement: Input, HTMLSelectElement: Select, FormData: FormDataPort,
    window: { innerHeight: 700, setTimeout: (callback) => timers.push(callback) },
    HTMLTextAreaElement: class TextArea {}, document,
  }).default;
  function render(props = {}, notice, beforePassive) {
    runtime.begin();
    tree = ActionForm({ action: async () => result, preserveOnError: true, warnOnUnsavedChanges: true, ...props });
    nodes(tree).find((node) => node.type === "form").props.ref.current = form;
    const status = nodes(tree).find((node) => node.props?.role === "status");
    if (status?.props.ref) status.props.ref.current = notice;
    const error = nodes(tree).find((node) => node.props?.role === "alert");
    if (error) error.props.ref.current = alert;
    runtime.commit(beforePassive);
  }
  render();
  return {
    form, city, title, revision, optedIn, events, toasts, render, document, feedback, alert,
    get dirty() { return guard.isDirty(); },
    pending(value) { pending = value; render(); },
    busy(busy) { form.dispatchEvent(new CustomEvent("grainline:upload-busy", { detail: { id: "photo", busy } })); },
    trySave() {
      let allowed = true;
      nodes(tree).find(node => node.type === "form").props.onSubmitCapture({
        currentTarget: form, preventDefault() { allowed = false; }, stopPropagation() {},
      });
      return allowed;
    },
    submit() { nodes(tree).find((node) => node.type === "form").props.onSubmitCapture({ currentTarget: form }); },
    edited() { form.dispatchEvent(new Event(draftState.FORM_DRAFT_CHANGE_EVENT)); while (timers.length) timers.shift()(); },
    complete(next, beforePassive) { result = next; render({}, undefined, beforePassive); },
  };
}
test("an edit during a pending action cannot submit the form again until settlement", () => {
  const f = actionFixture();
  assert.equal(f.trySave(), true);
  f.pending(true);
  f.edited();
  assert.equal(f.trySave(), false);
  f.pending(false);
  assert.equal(f.trySave(), true);
});

test("changing form identity or confirmation text cannot replay a previous success", () => {
  const f = actionFixture();
  f.submit();
  f.complete({ ok: true });
  f.edited();
  f.render({ id: "next-form", successToast: null });
  f.render({ id: "next-form", successToast: "Updated" });
  assert.deepEqual(f.events.map(event => event.type), ["actionform:ok"]);
  assert.deepEqual(f.toasts, ["Saved"]);
  assert.equal(f.dirty, true);
  f.submit();
  f.complete({ ok: true });
  assert.equal(f.events.length, 2);
  assert.equal(f.dirty, false);
});

test("successful saves retain newer plain-field edits, not stale hidden server revisions", () => {
  const f = actionFixture();
  f.submit();
  f.city.value = "Boston newer";
  f.optedIn.checked = false;
  f.edited();
  // Explicitly model React's native reset and the server's fresh defaults.
  f.form.dispatchEvent(new Event("reset"));
  f.city.value = "Submitted";
  f.title.value = "Fresh server title";
  f.optedIn.checked = true;
  f.revision.value = "r2";
  f.complete({ ok: true });
  assert.equal(f.city.value, "Boston newer");
  assert.equal(f.optedIn.checked, false);
  assert.equal(f.title.value, "Fresh server title");
  assert.equal(f.revision.value, "r2");
  assert.equal(f.dirty, true);
});
test("refused saves keep the latest signaled draft; a successful unchanged submission clears dirty state", () => {
  const f = actionFixture();
  f.edited();
  f.submit();
  f.city.value = "Newer";
  f.edited();
  f.form.dispatchEvent(new Event("reset"));
  f.city.value = "Submitted";
  f.complete({ ok: false, error: "Controlled refusal" });
  assert.equal(f.city.value, "Newer");
  assert.equal(f.dirty, true);
  f.submit();
  f.complete({ ok: true });
  assert.equal(f.dirty, false);
});

for (const ok of [false, true]) {
  test("first post-reset keystroke extends the draft after a " + (ok ? "save" : "refusal"), () => {
    const f = actionFixture();
    f.city.value = "Walnut";
    f.submit();
    f.pending(true);
    f.title.value = "Side table";
    f.edited();
    f.form.dispatchEvent(new Event("reset"));
    f.title.value = "Same";
    f.city.value = ok ? "Walnut" : "";
    f.revision.value = "r2";
    f.complete(ok ? { ok } : { ok, error: "Check the details" }, () => {
      f.title.value += "s";
      f.edited();
    });
    assert.equal(f.title.value, "Side tables");
    assert.equal(f.city.value, "Walnut");
    if (ok) assert.equal(f.revision.value, "r2");
    assert.equal(f.dirty, true);
    assert.deepEqual(f.events.map(e => e.type), [ok ? "actionform:ok" : "actionform:error"]);
  });
}

test("a pending save can settle in the same turn as the final edit", () => {
  for (const result of [{ ok: false, error: "Add a photo" }, { ok: true }]) {
    const f = actionFixture();
    f.submit();
    f.pending(true);
    f.title.value = "Oak desk";
    f.edited();
    // No timer runs between the final change and the native reset.
    f.title.value = "Oak desk with drawer";
    f.form.dispatchEvent(new Event(draftState.FORM_DRAFT_CHANGE_EVENT));
    f.form.dispatchEvent(new Event("reset"));
    f.title.value = "Same";
    f.complete(result);
    assert.equal(f.title.value, "Oak desk with drawer");
    assert.equal(f.dirty, true);
    assert.deepEqual(f.events.map(e => e.type), [result.ok ? "actionform:ok" : "actionform:error"]);
    if (!result.ok) assert.equal(f.events[0].detail.values.title, f.title.value);
  }
});

test("a pending edit without a reset keeps live fields and the reported draft through retry", () => {
  const photos = new Input("imageUrlsJson", '["first"]', "hidden");
  const f = actionFixture([photos]);
  f.submit();
  f.pending(true);
  f.title.value = "Changed oak table";
  f.document.activeElement = f.title;
  f.edited();
  assert.equal(f.trySave(), false);
  // A scripted widget signals before React commits its hidden value.
  f.form.dispatchEvent(new Event(draftState.FORM_DRAFT_CHANGE_EVENT));
  photos.value = '["second"]';
  f.complete({ ok: false, error: "Retry" });
  assert.equal(f.title.value, "Changed oak table");
  assert.equal(photos.value, '["second"]');
  assert.equal(f.events[0].detail.values.imageUrlsJson, '["second"]');
  assert.equal(f.events[0].detail.values.title, f.title.value);
  assert.equal(f.document.activeElement, f.title);
  assert.equal(f.dirty, true);
  f.pending(false);
  assert.equal(f.trySave(), true);
  f.title.value = "Latest title";
  f.edited();
  f.revision.value = "r2";
  f.complete({ ok: true });
  assert.equal(f.title.value, "Latest title");
  assert.equal(f.revision.value, "r2");
  assert.equal(f.dirty, true);
  assert.deepEqual(f.toasts, ["Saved"]);
  f.submit();
  f.complete({ ok: true });
  assert.equal(f.dirty, false);
});

test("a reset keeps committed widget edits on refusal and fresh server versions on success", () => {
  for (const result of [{ ok: true }, { ok: false, error: "Retry" }]) {
    const photos = new Input("imageUrlsJson", '["first"]', "hidden");
    const f = actionFixture([photos]);
    f.submit();
    f.form.dispatchEvent(new Event(draftState.FORM_DRAFT_CHANGE_EVENT));
    photos.value = '["second"]';
    f.form.dispatchEvent(new Event("reset"));
    photos.value = result.ok ? '["server"]' : '["first"]';
    if (result.ok) f.revision.value = "r2";
    f.complete(result);
    assert.equal(photos.value, result.ok ? '["server"]' : '["second"]');
    assert.equal(f.revision.value, result.ok ? "r2" : "r1");
    assert.equal(f.dirty, true);
  }
});

function editWhileSaving() {
  const f = actionFixture();
  f.submit();
  const selection = [];
  const node = new EventTarget();
  const field = f.title;
  Object.assign(field, {
    form: f.form, isConnected: true, value: "SmallA oak table",
    selectionStart: 5, selectionEnd: 6, selectionDirection: "backward",
    setSelectionRange(...args) { selection.push(args); },
    addEventListener: node.addEventListener.bind(node),
    removeEventListener: node.removeEventListener.bind(node),
    blur() { node.dispatchEvent(new Event("blur")); },
    getBoundingClientRect: () => ({ bottom: 50 }),
    scrollIntoView(opts) { f.feedback.push(opts.block); },
  });
  f.document.activeElement = field;
  f.edited();
  f.form.dispatchEvent(new Event("reset"));
  Object.assign(field, { value: "Same", selectionStart: 4, selectionEnd: 4 });
  return { f, field, selection };
}

test("a late refusal keeps the new edit and selection visible while reporting the offscreen error", () => {
  const { f, field, selection } = editWhileSaving();
  f.complete({ ok: false, error: "Add a photo" });
  assert.equal(field.value, "SmallA oak table");
  assert.deepEqual(selection, [[5, 6, "backward"]]);
  assert.deepEqual(f.feedback, []);
  assert.deepEqual(f.toasts, []);
  assert.equal(f.alert.style.position, "sticky");
  field.blur();
  assert.equal(f.alert.style.position, "");
  assert.equal(f.dirty, true);
  assert.equal(f.events[0].detail.values.title, field.value);
});

test("the current selection survives a successful save without replacing a newer revision", () => {
  const { f, field, selection } = editWhileSaving();
  f.revision.value = "r2";
  f.complete({ ok: true });
  assert.equal(field.value, "SmallA oak table");
  assert.equal(f.revision.value, "r2");
  assert.deepEqual(selection, [[5, 6, "backward"]]);
  assert.deepEqual(f.toasts, ["Saved"]);
  f.submit();
  f.complete({ ok: false, error: "Retry" });
  assert.deepEqual(selection, [[5, 6, "backward"]]);
  assert.deepEqual(f.feedback, ["scroll"]);
});

test("a field too low to fit with the alert stays visible", () => {
  const { f, field } = editWhileSaving();
  field.getBoundingClientRect = () => ({ bottom: 682 });
  f.complete({ ok: false, error: "Add a photo" });
  assert.deepEqual(f.feedback, ["center"]);
  assert.equal(f.alert.style.position, "sticky");
});

test("a visible inline error needs no second message while the maker types", () => {
  const { f, selection } = editWhileSaving();
  f.alert.getBoundingClientRect = () => ({ top: 40, bottom: 94 });
  f.complete({ ok: false, error: "Add a photo" });
  assert.deepEqual(f.feedback, []);
  assert.deepEqual(f.toasts, []);
  assert.deepEqual(selection, [[5, 6, "backward"]]);
});

test("a late response respects changed focus and the normal submit-button fallback", () => {
  for (const dropped of [true, false]) {
    const { f, selection } = editWhileSaving();
    f.document.activeElement = dropped ? f.document.body : f.city;
    f.complete({ ok: false, error: "Add a photo" });
    assert.deepEqual(selection, []);
    assert.deepEqual(f.feedback, dropped ? ["scroll", "focus"] : ["scroll"]);
    assert.deepEqual(f.toasts, []);
  }
});

test("workshop crops and uploads mark a draft only on a successful change", () => {
  const runtime = hooks();
  let signals = 0;
  const Workshop = load("src/components/ProfileWorkshopUploader.tsx", {
    react: runtime.react,
    "@/components/ImageRecropButton": "crop",
    "@/components/R2UploadButton": "upload",
    "@/components/Toast": { emitToast() {} },
    "@/lib/uploadedFileUrl": { uploadedFileUrl: file => file?.url },
    "@/lib/formDraftChange": { notifyFormDraftChange: () => { signals++; } },
  }).default;
  const render = () => { runtime.begin(); return nodes(Workshop({ initialUrl: "/first" })); };
  const find = type => render().find(node => node.type === type).props;
  find("upload").onClientUploadComplete([]);
  assert.equal(signals, 0);
  find("crop").onCropped("/cropped");
  assert.equal(find("input").value, "/cropped");
  assert.equal(signals, 1);
  find("upload").onClientUploadComplete([{ url: "/uploaded" }]);
  assert.equal(find("input").value, "/uploaded");
  assert.equal(signals, 2);
});

test("tag-only removal and variant-only removal signal meaningful draft changes", () => {
  for (const kind of ["tag", "variant"]) {
    const runtime = hooks();
    let signals = 0;
    const component = kind === "tag" ? "TagsInput" : "VariantEditor";
    const Component = load(`src/components/${component}.tsx`, {
      react: runtime.react,
      "@/lib/tags": tagState,
      "@/lib/variantEditorState": variantState,
      "@/lib/formDraftChange": { notifyFormDraftChange: () => { signals++; } },
    }).default;
    const props = kind === "tag" ? { initial: ["walnut", "handmade"] } : { initialGroups: [{ name: "Size", options: [{ label: "Small", priceAdjustCents: 0, inStock: true }] }] };
    runtime.begin();
    let tree = Component(props);
    assert.equal(signals, 0, "mounting is not a user edit");
    const remove = nodes(tree).find((node) => node.type === "button" && (node.props["aria-label"] === "Remove walnut" || node.props.title === "Remove group"));
    assert.ok(remove, `missing ${kind} remove button`);
    remove.props.onClick({ detail: 1 });
    runtime.begin();
    tree = Component(props);
    assert.equal(signals, 1);
    const hidden = nodes(tree).find((node) => node.type === "input" && node.props.type === "hidden");
    assert.equal(hidden.props.value, kind === "tag" ? '["handmade"]' : "[]");
  }
});

function variantRows() {
  const runtime = hooks(), focused = [], document = { body: {} };
  const Editor = load("src/components/VariantEditor.tsx", {
    react: runtime.react, "@/lib/variantEditorState": variantState,
    "@/lib/formDraftChange": { notifyFormDraftChange() {} },
  }, { document });
  const option = label => ({ label, priceAdjustCents: 500, inStock: true });
  const initialGroups = [
    { name: "Finish", options: [option("Walnut"), option("Oak")] },
    { name: "Size", options: [option("Small"), option("Large")] },
  ];
  let view;
  function render() {
    runtime.begin();
    const tree = Editor.default({ initialGroups, listingType: "IN_STOCK" });
    view = nodes(tree).filter(n => n.props);
    tree.props.ref.current = { querySelector(selector) {
      const target = view.find(n => n.props.id && selector === `[id="${n.props.id}"]`);
      return target && { focus: () => focused.push(target.props.id) };
    } };
    runtime.commit();
  }
  render();
  return {
    focused,
    labels: () => view.filter(n => n.type === "button" || n.props.type === "checkbox").map(n => n.props["aria-label"]),
    click(label, index = 0, detail = 0, moved = false) {
      const target = view.filter(n => n.type === "button" && (n.props.title || text(n)) === label)[index];
      assert.ok(target && !target.props.disabled, `available control: ${label}`);
      document.activeElement = target;
      target.props.onClick({ currentTarget: target, detail });
      if (moved) document.activeElement = {};
      render();
    },
  };
}

test("variant controls identify the group and option before a maker removes or disables them", () => {
  const f = variantRows();
  for (const name of ["Remove group 1 (Finish)", "Add option to group 2 (Size)",
    "In stock for option 1 (Small) in group 2 (Size)", "Remove option 2 (Oak) in group 1 (Finish)"]) {
    assert.ok(f.labels().includes(name), name);
  }
  f.click("Remove option");
  assert.ok(f.labels().includes("Remove option 1 (Oak) in group 1 (Finish)"));
});

test("keyboard edits reach newly added rows and leave focus off a reused Remove button", () => {
  const f = variantRows();
  f.click("+ Add option");
  assert.deepEqual(f.focused, ["fixture-id-group-0-option-2-label"]);
  f.click("Remove option");
  assert.equal(f.focused.at(-1), "fixture-id-group-0-option-0-label");
  f.click("Remove option", 1);
  assert.deepEqual(f.focused.slice(-2), ["fixture-id-group-0-option-0-label", "fixture-id-group-0-option-0-label"]);
  f.click("+ Add variant group");
  assert.equal(f.focused.at(-1), "variant-group-2-name");
  f.click("Remove group", 2);
  assert.equal(f.focused.at(-1), "variant-group-1-name");
  f.click("Remove group");
  f.click("Remove group");
  assert.equal(f.focused.at(-1), "fixture-id-add-group");
  const count = f.focused.length;
  f.click("+ Add variant group", 0, 1);
  f.click("+ Add option", 0, 1);
  f.click("+ Add option", 0, 0, true);
  assert.equal(f.focused.length, count);
});

test("the first upload warning and repeated save attempts bring the warning back into view", () => {
  const f = actionFixture();
  const notice = { scrollIntoView() { this.seen++; }, seen: 0 };
  f.busy(true);
  assert.equal(f.trySave(), false);
  f.render({}, notice);
  assert.ok(notice.seen > 0);
  const seen = notice.seen;
  assert.equal(f.trySave(), false);
  assert.ok(notice.seen > seen);
  f.busy(false);
  f.render();
  assert.equal(f.trySave(), true);
});

test("receipt recovery distinguishes two confirmed payments before either order arrives", async () => {
  const r = await receiptFixture("same", { readOrders: () => [] });
  assert.deepEqual(r.reads, [["cs_primary", "cs_other"], ["cs_primary", "cs_other"]]);
  assert.match(r.text, /2\s+payments\s+confirmed/i);
  assert.match(r.text, /2\s+receipts are\s+unavailable right now/i);
  assert.doesNotMatch(r.text, /CENTS|cs_primary|cs_other/);
  assert.ok(nodes(r.tree).some(n => n.props?.href === "/support"));
});

test("receipt recovery discloses an unresolved second payment even with zero recorded orders", async () => {
  const r = await receiptFixture("unknown", { readOrders: () => [] });
  assert.deepEqual(r.reads, [["cs_primary"], ["cs_primary"]]);
  assert.match(r.text, /couldn’t confirm\s+another checkout session/i);
  assert.doesNotMatch(r.text, /2\s+payments|CENTS/);
});

for (const failAt of [1, 2]) {
  test("receipt recovery keeps paid status when order read " + failAt + " fails", async () => {
    const r = await receiptFixture("same", { partial: "1", readOrders: attempt => {
      if (attempt === failAt) throw new Error("private detail cs_primary");
      return [];
    } });
    assert.equal(r.reads.length, failAt);
    assert.match(r.text, /2\s+payments\s+confirmed/i);
    assert.match(r.text, /couldn’t load/i);
    assert.match(r.text, /don’t pay again/i);
    assert.match(r.text, /partial receipt/i);
    assert.doesNotMatch(r.text, /CENTS|being recorded|cs_primary|private detail/);
    assert.ok(nodes(r.tree).some(n => n.props?.href === "/support"));
    assert.ok(nodes(r.tree).some(n => n.props?.href === "/account/orders"));
    assert.equal(r.reports.length, 1);
    assert.doesNotMatch(JSON.stringify(r.reports), /cs_primary|private detail/);
  });
}

test("receipt recovery keeps a partial order visible with one cart recount and a support link", async () => {
  const r = await receiptFixture("same", { readOrders: (_, ids, orders) => [orders[ids[1]]] });
  assert.match(r.text, /CENTS:50000/);
  assert.doesNotMatch(r.text, /CENTS:60000/);
  const components = nodes(r.tree);
  assert.equal(components.filter(n => n.type === "cart-refresh").length, 1);
  assert.ok(components.some(n => n.props?.href === "/support"));
});

test("receipt recovery treats missing extra payment evidence as unknown without counting it", async () => {
  const r = await receiptFixture("same", { override: id => id === "cs_other" ? { metadata: { buyerId: "buyer" } } : {} });
  assert.deepEqual(r.reads, [["cs_primary"]]);
  assert.match(r.text, /couldn’t confirm/);
  assert.doesNotMatch(r.text, /CENTS:60000/);
});

test("receipt links only to recorded orders and does not preload delayed history", async () => {
  const partial = await receiptFixture("same", { readOrders: (_, ids, orders) => [orders[ids[1]]] });
  const links = nodes(partial.tree).filter(n => n.props?.href);
  assert.deepEqual(links.filter(n => n.props.href.startsWith("/dashboard/orders/")).map(n => n.props.href),
    ["/dashboard/orders/older"]);
  assert.equal(links.find(n => n.props.href === "/account/orders").props.prefetch, false);
});

test("a delayed single order opens directly when it arrives on retry and polling stops", async () => {
  const result = await receiptFixture("same", { extras: "", readOrders: (attempt, ids, orders) =>
    attempt === 1 ? [] : [orders[ids[0]]] });
  assert.deepEqual(result.reads, [["cs_primary"], ["cs_primary"]]);
  const components = nodes(result.tree);
  assert.ok(components.some(n => n.props?.href === "/dashboard/orders/primary"));
  assert.equal(components.filter(n => n.type === "cart-refresh").length, 1);
  assert.ok(!components.some(n => n.type === "processing-refresh"));
  assert.doesNotMatch(result.text, /unavailable right now/);
});

test("an inconsistent read with more orders than payments cannot show a total or order links", async () => {
  const result = await receiptFixture("same", { extras: "", readOrders: (_, __, orders) => Object.values(orders) });
  assert.match(result.text, /couldn’t load/);
  assert.doesNotMatch(result.text, /CENTS/);
  assert.ok(!nodes(result.tree).some(n => n.props?.href?.startsWith("/dashboard/orders/")));
});

test("a known different buyer with missing group metadata does not start receipt polling", async () => {
  const result = await receiptFixture("same", { override: id =>
    id === "cs_other" ? { metadata: { buyerId: "different" } } : {} });
  assert.deepEqual(result.reads, [["cs_primary"]]);
  assert.ok(!nodes(result.tree).some(n => n.type === "processing-refresh"));
  assert.doesNotMatch(result.text, /couldn’t confirm|CENTS:60000/);
});

test("a direct return from one maker flags the other shops without inventing a payment", async () => {
  const result = await receiptFixture("same", { extras: "", override: id => directSession(id) });
  assert.deepEqual(result.reads, [["cs_primary"]]);
  assert.match(result.text, /partial receipt/i);
  assert.ok(nodes(result.tree).some(n => n.props?.href === "/cart"));
  assert.doesNotMatch(result.text, /unavailable right now|2 payments|CENTS:60000/);
  assert.ok(!nodes(result.tree).some(n => n.type === "processing-refresh"));
});

test("the expected maker count is compared against verified sessions only", async () => {
  for (const status of ["same", "foreign"]) {
    const result = await receiptFixture(status, { override(id) {
      const s = directSession(id);
      delete s.metadata.otherMakersInCart;
      if (status === "foreign" && id === "cs_other") s.metadata.checkoutGroupId = "older";
      return s;
    } });
    assert.equal(/partial receipt/i.test(result.text), status === "foreign");
    assert.equal(/don’t pay again/i.test(result.text), status === "foreign");
    assert.ok(!nodes(result.tree).some(n => n.props?.href === "/cart"));
  }
});

test("a complete selected checkout offers a cart return without claiming another charge", async () => {
  const result = await receiptFixture("same", { extras: "", override: id => directSession(id, false, 1) });
  assert.deepEqual(result.reads, [["cs_primary"]]);
  assert.doesNotMatch(result.text, /partial receipt|unavailable right now|2 payments/i);
  assert.ok(nodes(result.tree).some(n => n.props?.href === "/cart" && n.props.prefetch === false));
});

test("the cart hint cannot prompt a return to checkout while a paid order is still missing", async () => {
  const result = await receiptFixture("same", { extras: "", readOrders: () => [], override: id => directSession(id, false, 1) });
  assert.ok(!nodes(result.tree).some(n => n.props?.href === "/cart"));
  assert.match(result.text, /don’t pay again/);
});

test("delayed orders trigger a cart recount only when recorded orders appear", async () => {
  for (const count of [0, 1, 2]) {
    const result = await receiptFixture("same", {
      readOrders: (_, ids, orders) => ids.slice(0, count).map(id => orders[id]),
    });
    const components = nodes(result.tree);
    const counters = components.filter(n => n.type === "cart-refresh");
    assert.deepEqual(counters.map(n => n.props.recordedOrders), count ? [count] : []);
    assert.equal(components.some(n => n.type === "processing-refresh"), count < 2);
  }
});

test("the receipt effect recounts once per change in recorded orders", () => {
  let last, updates = 0;
  const Recount = load("src/app/checkout/success/CartCountRefresh.tsx", {
    react: { useEffect(run, deps) {
      if (!last || deps.some((value, index) => last[index] !== value)) run();
      last = deps;
    } },
    "@/lib/cartEvents": { notifyCartUpdated: () => { updates++; } },
  }).default;
  for (const recordedOrders of [1, 1, 1, 2, 2, 3]) Recount({ recordedOrders });
  assert.equal(updates, 3);
});

for (const scenario of ["missing", "delayed sibling", "read error", "unknown", "limited", "unpaid-extra"]) {
  test("multi-maker receipt withholds the cart prompt while unresolved — " + scenario, async () => {
    const result = await receiptFixture(scenario === "delayed sibling" ? "same" : scenario, {
      extras: ["missing", "read error"].includes(scenario) ? "" : "cs_other",
      override: id => ({ ...directSession(id, false, 3), payment_status:
        scenario === "unpaid-extra" && id === "cs_other" ? "unpaid" : "paid" }),
      readOrders: (_, ids, orders) => {
        if (scenario === "read error") throw Error("unavailable");
        return scenario === "missing" ? [] : [orders[ids[0]]];
      },
    });
    const links = nodes(result.tree).map(n => n.props?.href);
    assert.match(result.text, /partial receipt/i);
    assert.match(result.text, /don’t pay again/);
    assert.ok(links.includes("/account/orders") && links.includes("/support"));
    assert.ok(!links.includes("/cart"));
    assert.equal(links.filter(href => href === "/account/orders").length, 1);
    if (scenario === "delayed sibling") {
      assert.deepEqual(result.reads, [["cs_primary", "cs_other"]]);
      assert.match(result.text, /1\s+receipt is\s+unavailable right now/);
      assert.ok(links.includes("/dashboard/orders/primary"));
    }
    assert.doesNotMatch(result.text, /check your cart|return to remaining makers/i);
    assert.deepEqual(nodes(result.tree).filter(n => n.type === "processing-refresh").map(n => !!n.props.manualOnly),
      scenario === "limited" ? [] : [scenario === "read error"]);
  });
}

test("a recorded direct return offers one cart review, unless history was explicitly incomplete", async () => {
  for (const partial of [undefined, "1"]) {
    const result = await receiptFixture("same", { extras: "", partial, override: id => directSession(id, false, 3) });
    assert.match(result.text, /partial receipt/i);
    assert.deepEqual(result.reads, [["cs_primary"]]);
    const cart = nodes(result.tree).filter(n => n.props?.href === "/cart");
    assert.equal(cart.length, partial ? 0 : 1);
    if (!partial) assert.equal(cart[0].props.prefetch, false);
    assert.ok(!nodes(result.tree).some(n => n.type === "processing-refresh"));
  }
});

test("ambiguous receipt links retain the warning through sign-in without expanding payment reads", async () => {
  for (const params of [
    { partial: ["0", "1"] },
    { partial: ["1", "1"] },
    { primary: ["cs_primary", "cs_other"] },
    { extras: "not-a-session" },
  ]) {
    const result = await receiptFixture("same", {
      extras: "", ...params,
      override: () => ({ metadata: { buyerId: "buyer", checkoutGroupId: "current", otherMakersInCart: "true" } }),
    });
    assert.deepEqual(result.retrieves, ["cs_primary"]);
    assert.deepEqual(result.reads, [["cs_primary"]]);
    assert.match(result.text, /partial receipt/i);
    assert.equal(result.returnUrl, "/checkout/success?session_id=cs_primary&partial=1");
    assert.ok(!nodes(result.tree).some(n => n.props?.href === "/cart"));
  }
});

test("a delayed order never borrows the absent maker’s unit count", async () => {
  for (const quantity of [2, 3]) {
    const result = await receiptFixture("same", {
      override(id) {
        const session = directSession(id);
        session.metadata.cartUnitCount = id === "cs_primary" ? "3" : "2";
        return session;
      },
      readOrders: (_, ids, orders) => [{ ...orders[ids[1]], items: [{ quantity }] }],
    });
    if (quantity === 2) {
      assert.match(result.text, /CENTS:50000/);
      assert.match(result.text, /Recorded orders only/);
      assert.ok(nodes(result.tree).some(n => n.type === "processing-refresh"));
    } else {
      assert.match(result.text, /matches your payment/);
      assert.doesNotMatch(result.text, /CENTS/);
      assert.ok(!nodes(result.tree).some(n => n.type === "processing-refresh"));
      assert.doesNotMatch(JSON.stringify(result.reports), /cs_primary|cs_other|50000/);
    }
  }
});

test("the receipt verifies each maker payment before showing prices or inviting cart review", async () => {
  for (const override of [
    id => ({ amount_total: id === "cs_primary" ? 50000 : 10000 }),
    id => id === "cs_other" ? { currency: "cad" } : {},
    () => ({ amount_total: null }),
    () => ({ amount_total: 10000.1 }),
  ]) {
    const result = await receiptFixture("same", { override });
    assert.match(result.text, /2\s+payments\s+confirmed/);
    assert.match(result.text, /matches your payment/);
    assert.match(result.text, /don’t pay again/);
    assert.doesNotMatch(result.text, /CENTS|Thanks for buying|has been paid/);
    const links = nodes(result.tree).map(n => n.props?.href);
    assert.ok(links.includes("/support") && !links.includes("/cart"));
    assert.ok(!nodes(result.tree).some(n => n.type === "processing-refresh"));
    assert.equal(result.reports.length, 1);
    assert.doesNotMatch(JSON.stringify(result.reports), /cs_primary|cs_other|10000|50000/);
  }
});

test("newest order first and delayed orders both use their own verified payment", async () => {
  const reversed = await receiptFixture("same", { readOrders: (_, ids, orders) => ids.map(id => orders[id]).reverse() });
  assert.match(reversed.text, /CENTS:60000/);
  const delayed = await receiptFixture("same", {
    readOrders: (_, ids, orders) => [orders[ids[1]]],
    override: id => id === "cs_other" ? { amount_total: 10000 } : {},
  });
  assert.match(delayed.text, /couldn’t load/);
  assert.doesNotMatch(delayed.text, /CENTS/);
});

function inlineImageFixture() {
  const f = actionFixture(), runtime = hooks(), errors = [];
  const prepared = Promise.withResolvers(), response = Promise.withResolvers();
  const input = { click() {}, files: [{}] };
  const button = { closest: () => f.form };
  let focused;
  let update, image, tree, saving = false, uploads = 0, body = "Original";
  const editor = {
    on() {}, off() {}, isActive: () => false, view: { dom: f.form },
    storage: { markdown: { getMarkdown: () => `Original ![](${image})` } },
    getAttributes: () => ({}), extendMarkRange: () => editor,
    setLink({ href }) { editor.storage.markdown.getMarkdown = () => `[Original](${href})`; return editor; },
    chain: () => editor, focus: () => editor, setImage({ src }) { image = src; return editor; },
    run() { update({ editor }); return true; },
  };
  const Toolbar = load("src/components/MarkdownToolbar.tsx", {
    react: runtime.react,
    "@tiptap/react": { useEditor: options => { update = options.onUpdate; return editor; } },
    "@tiptap/starter-kit": { __esModule: true, default: { configure: () => ({}) } }, "@tiptap/extension-image": {}, "tiptap-markdown": {},
    "@tiptap/extension-link": { configure() {} },
    "@/components/ActionForm": { useActionFormPending: () => saving },
    "@/components/Toast": { useToast: () => ({ toast: message => errors.push(message) }) },
    "@/hooks/useFormUploadBusy": load("src/hooks/useFormUploadBusy.ts", { react: runtime.react }),
    "@/hooks/useR2Upload": { shrinkLargeImageForRouteUpload: () => prepared.promise },
    "@/lib/formDraftChange": draftState,
    "@/lib/uploadRules": { validateUploadSelection() {}, validateUploadFile() {} },
    "@/lib/urlValidation": { isFirstPartyMediaUrl: value => value === "https://media.test/image" },
  }, {
    document: { createElement: () => input }, FormData: Map,
    fetch: () => { uploads++; return response.promise; },
  }).default;
  function render() {
    runtime.begin();
    tree = Toolbar({ value: body, name: "body", onChange: value => { body = value; } });
    const props = nodes(tree).find(n => n.props?.title === "Image").props;
    if (props.ref) props.ref.current = button;
    button.disabled = props.disabled;
    for (const { props } of nodes(tree).filter(n => n.props?.title === "Link" || n.props?.id === "markdown-link-url")) {
      if (props.ref) props.ref.current = { focus() { focused = props.id ?? props.title; } };
    }
    runtime.commit();
    return props;
  }
  return {
    f, render, errors, prepared, response,
    get focused() { return focused; },
    links() {
      render();
      return {
        trigger: nodes(tree).find(n => n.props?.title === "Link").props,
        group: nodes(tree).find(n => n.props?.role === "group")?.props,
        input: nodes(tree).find(n => n.props?.id === "markdown-link-url")?.props,
        cancel: nodes(tree).find(n => n.props?.children === "Cancel")?.props,
      };
    },
    get body() { return nodes(tree).find(n => n.props?.name === "body").props.value; },
    get uploads() { return uploads; },
    open() { render().onClick(); return input.onchange; },
    saving() { saving = true; f.pending(true); return render(); },
    unmount() {
      const { ref } = render();
      if (ref) ref.current = null;
      runtime.unmount();
    },
  };
}

test("inline image preparation and upload block saving the old body until insertion", async () => {
  const p = inlineImageFixture(), upload = p.open()();
  const busy = p.render();
  assert.equal(p.body, "Original");
  assert.equal(p.f.trySave(), false);
  assert.equal(busy.disabled, true);
  assert.equal(busy["aria-busy"], true);
  assert.match(text(busy.children), /Uploading/);
  p.prepared.resolve({});
  await Promise.resolve();
  assert.equal(p.uploads, 1);
  assert.equal(p.f.trySave(), false);
  p.response.resolve({ ok: true, json: async () => ({ publicUrl: "https://media.test/image" }) });
  await upload;
  assert.equal(Boolean(p.render().disabled), false);
  assert.equal(p.body, "Original ![](https://media.test/image)");
  assert.equal(p.f.dirty, true);
  assert.equal(p.f.trySave(), true);
});

test("inline image failure releases only its own form guard and leaves the draft intact", async () => {
  const p = inlineImageFixture(), upload = p.open()();
  p.render();
  assert.equal(p.f.trySave(), false);
  p.f.busy(true);
  p.prepared.resolve({});
  p.response.resolve({ ok: false, json: async () => ({ error: "Retry later" }) });
  await upload;
  assert.deepEqual(p.errors, ["Retry later"]);
  assert.equal(Boolean(p.render().disabled), false);
  assert.equal(p.body, "Original");
  assert.equal(p.f.dirty, false);
  assert.equal(p.f.trySave(), false);
  p.f.busy(false);
  assert.equal(p.f.trySave(), true);
});

test("inline image preparation failure allows a retry without sending a file", async () => {
  const p = inlineImageFixture(), upload = p.open()();
  p.render();
  assert.equal(p.f.trySave(), false);
  p.prepared.reject(new Error("Cannot resize"));
  await upload;
  assert.deepEqual(p.errors, ["Cannot resize"]);
  assert.equal(p.uploads, 0);
  assert.equal(Boolean(p.render().disabled), false);
  assert.equal(p.body, "Original");
  assert.equal(p.f.trySave(), true);
});

test("inline image preparation finishing after unmount never starts an upload", async () => {
  const p = inlineImageFixture(), upload = p.open()();
  p.unmount();
  p.prepared.resolve({});
  p.response.resolve({ ok: false, json: async () => ({ error: "Unexpected upload" }) });
  await upload;
  assert.equal(p.uploads, 0);
  assert.equal(p.f.trySave(), true);
  assert.deepEqual(p.errors, []);
});

test("inline image unmount releases the form and ignores a late successful upload", async () => {
  const p = inlineImageFixture(), upload = p.open()();
  p.render();
  p.prepared.resolve({});
  await Promise.resolve();
  assert.equal(p.uploads, 1);
  p.unmount();
  assert.equal(p.f.trySave(), true);
  p.response.resolve({ ok: true, json: async () => ({ publicUrl: "https://media.test/image" }) });
  await upload;
  assert.equal(p.f.dirty, false);
  assert.deepEqual(p.errors, []);
});

test("inline image selection cannot start an upload while the post is saving", async () => {
  const p = inlineImageFixture(), choose = p.open();
  const pending = p.saving();
  p.prepared.resolve({});
  p.response.resolve({ ok: true, json: async () => ({ publicUrl: "https://media.test/image" }) });
  await choose();
  assert.equal(p.uploads, 0);
  assert.equal(pending.disabled, true);
  assert.equal(p.f.dirty, false);
});

test("blog link Enter waits for composition to finish and applies the final URL once", () => {
  const p = inlineImageFixture();
  p.links().trigger.onClick();
  p.links().input.onChange({ target: { value: "shop.test/part" } });
  let prevented = 0;
  const enter = nativeEvent => p.links().input.onKeyDown({ key: "Enter", nativeEvent, preventDefault() { prevented++; } });
  enter({ isComposing: true });
  enter({ isComposing: false, keyCode: 229 });
  p.render();
  assert.equal(p.body, "Original");
  assert.equal(prevented, 0);
  assert.equal(p.links().input.value, "shop.test/part");
  p.links().input.onChange({ target: { value: "shop.test/part-two" } });
  enter({ isComposing: false, keyCode: 13 });
  assert.equal(prevented, 1);
  assert.equal(p.links().trigger["aria-expanded"], false);
  assert.equal(p.body, "[Original](https://shop.test/part-two)");
});

test("blog link Escape and Cancel return focus to Link without applying a draft", () => {
  const p = inlineImageFixture();
  p.links().trigger.onClick();
  p.links().input.onChange({ target: { value: "shop.test/part" } });
  assert.equal(p.focused, "markdown-link-url");
  let stopped = 0;
  const escape = nativeEvent => p.links().group.onKeyDown({
    key: "Escape", nativeEvent, preventDefault() {}, stopPropagation() { stopped++; },
  });
  escape({ isComposing: true });
  escape({ isComposing: false, keyCode: 229 });
  assert.equal(p.links().input.value, "shop.test/part");
  escape({ keyCode: 27 });
  assert.equal(stopped, 1);
  assert.equal(p.links().trigger["aria-expanded"], false);
  assert.equal(p.focused, "Link");
  p.links().trigger.onClick();
  assert.equal(p.links().input.value, "");
  assert.equal(p.focused, "markdown-link-url");
  p.links().cancel.onClick();
  assert.equal(p.links().trigger["aria-expanded"], false);
  assert.equal(p.focused, "Link");
  assert.equal(p.body, "Original");
});

function listingTags(initial = []) {
  const runtime = hooks();
  const Tags = load("src/components/TagsInput.tsx", {
    react: runtime.react, "@/lib/tags": tagState,
    "@/lib/formDraftChange": { notifyFormDraftChange() {} },
  }).default;
  return () => {
    runtime.begin();
    const view = nodes(Tags({ initial }));
    const field = view.find(n => n.type === "input" && n.props.type !== "hidden").props;
    return {
      field, type(value) { field.onChange({ target: { value } }); },
      hidden: view.find(n => n.type === "input" && n.props.type === "hidden").props.value,
      status: view.find(n => n.props?.role === "status")?.props.children,
      remove: tag => view.find(n => n.props?.["aria-label"] === "Remove " + tag).props.onClick(),
      enter: (composing = false) => field.onKeyDown({
        key: "Enter", nativeEvent: { isComposing: composing },
        preventDefault() { assert.equal(composing, false); },
      }),
    };
  };
}

test("uncommitted listing tags submit separately even without the comma key event", () => {
  const render = listingTags(["maple"]);
  render().type("walnut, white oak");
  render().enter(true);
  assert.equal(render().field.value, "walnut, white oak");
  assert.equal(render().hidden, '["maple","walnut","white-oak"]');
  render().field.onBlur();
  assert.equal(render().field.value, "");
  assert.equal(render().hidden, '["maple","walnut","white-oak"]');
});

test("a maker can fix an eleventh tag without losing it or the existing ten", () => {
  const initial = Array.from({ length: 10 }, (_, i) => "tag" + i);
  const render = listingTags(initial);
  render().type("walnut");
  render().enter();
  assert.equal(render().field.value, "walnut");
  assert.match(render().status, /10/);
  render().remove("tag3");
  render().enter();
  assert.equal(render().field.value, "");
  assert.deepEqual(JSON.parse(render().hidden), [...initial.filter(t => t !== "tag3"), "walnut"]);
});

test("a repeated tag is skipped without refusing a paste or holding up a save", () => {
  const render = listingTags(["oak"]);
  render().field.onPaste({
    clipboardData: { getData: () => "maple, OAK; ash" }, currentTarget: {}, preventDefault() {},
  });
  assert.equal(render().field.value, "ash");
  assert.equal(render().hidden, '["oak","maple","ash"]');
  render().type("Oak");
  assert.equal(render().hidden, '["oak","maple"]');
  render().enter();
  assert.equal(render().field.value, "");
  assert.ok(!render().status);
});

test("a refused paste and overlong tags stay editable without a shortened submission", () => {
  const render = listingTags(["oak"]);
  render().field.onPaste({
    clipboardData: { getData: () => "maple, hand carved walnut serving bowl; ash" }, currentTarget: {}, preventDefault() {},
  });
  assert.match(render().field.value, /maple.*serving bowl.*ash/);
  assert.match(render().status, /24/);
  render().type("hand carved walnut serving bowl");
  render().field.onBlur();
  assert.equal(render().field.value, "hand carved walnut serving bowl");
  assert.match(render().status, /24/);
  assert.doesNotMatch(render().hidden, /hand-carved/);
  render().type("hand carved");
  render().enter();
  assert.equal(render().hidden, '["oak","hand-carved"]');
});
