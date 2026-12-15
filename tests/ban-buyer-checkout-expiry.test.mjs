import * as concurrency from "../src/lib/concurrency.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as policy from "../src/lib/checkoutStockReservationRepairState.ts";

function compile(path) {
  return ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

function load(path, dependencies, extraGlobals = {}) {
  const stub = () => new Proxy(function () {}, {
    get: (_target, key) => (key === "then" ? undefined : stub()),
    apply: () => undefined,
  });
  const exports = {};
  vm.runInNewContext(compile(path), {
    exports, Date, Math, console, Promise, Error, ...extraGlobals,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: path });
  return exports;
}

function sessionSweep(pages, { expireFails = [], restoreFails = false } = {}) {
  const calls = { expired: [], restored: [], reported: [] };
  const remaining = [...pages];
  const report = (_error, context) => calls.reported.push(context.tags.source);
  const exports = load("src/lib/checkoutSessionExpiry.ts", {
    "@/lib/checkoutStockReservationRepairState": policy,
    "@/lib/concurrency": concurrency,
    "@sentry/nextjs": { captureMessage: report, captureException: report },
    "@/lib/stripe": {
      stripe: {
        checkout: {
          sessions: {
            list: async () => remaining.shift(),
            expire: async (id) => {
              if (expireFails.includes(id)) throw new Error("stripe down");
              calls.expired.push(id);
              return { ...pages.flatMap(p => p.data).find(s => s.id === id), status: "expired" };
            },
          },
        },
      },
    },
    "@/lib/checkoutStockRestore": {
      restoreBuyerExpiredCheckoutStockOnce: async ({ buyerId, sessionId }) => {
        if (restoreFails) throw new Error("db down");
        calls.restored.push([buyerId, sessionId]);
        return "restored";
      },
    },
  });
  return { calls, sweep: exports.expireOpenCheckoutSessionsForBuyer };
}

const session = (id, buyerId) => ({
  id, metadata: { buyerId, sellerId: "seller", checkoutReservationId: "reservation" },
  mode: "payment", livemode: false, payment_status: "unpaid", status: "open",
});

test("a banned buyer's open checkouts close and give their stock back, nobody else's", async () => {
  const { calls, sweep } = sessionSweep([
    { data: [session("cs_mine_1", "banned"), session("cs_other", "someone")], has_more: true },
    { data: [session("cs_mine_2", "banned"), { id: "cs_bare", metadata: null }], has_more: false },
  ]);
  const result = await sweep({ buyerId: "banned", source: "ban_user" });
  assert.deepEqual(calls.expired, ["cs_mine_1", "cs_mine_2"]);
  assert.deepEqual(calls.restored, [["banned", "cs_mine_1"], ["banned", "cs_mine_2"]]);
  assert.equal(result.expired, 2);
  assert.equal(result.failed, 0);
});

test("one failure is reported and does not stop the rest of the sweep", async () => {
  const { calls, sweep } = sessionSweep([
    { data: [session("cs_bad", "banned"), session("cs_good", "banned")], has_more: false },
  ], { expireFails: ["cs_bad"] });
  const result = await sweep({ buyerId: "banned", source: "ban_user" });
  assert.deepEqual(calls.expired, ["cs_good"]);
  assert.equal(result.failed, 1);
  assert.deepEqual(calls.reported, ["ban_user_buyer_checkout_session_expire"]);
});

async function runBan({ shop = null, failed = 0, revokeFails = false } = {}) {
  const order = [];
  const swept = [];
  const actions = [];
  let revoked = 0;
  let sellerSweeps = 0;
  const exports = load("src/lib/ban.ts", {
    "./checkoutSessionExpiry": {
      expireOpenCheckoutSessionsForBuyer: async (input) => { order.push("buyer"); swept.push(input); },
      expireOpenCheckoutSessionsForSeller: async () => {
        order.push("seller");
        sellerSweeps++;
        return { checked: 1, expired: 1 - failed, failed };
      },
    },
    "./userStaffAccess": {
      userStaffBanTarget: async () => ({ banned: false, deletedAt: null, role: "USER", clerkId: "clerk" }),
      mintUserStaffCapability: async () => "capability",
      userStaffBanApply: async () => ({ clerkId: "clerk" }),
    },
    "./sellerStaffPrivateAccess": {
      sellerStaffOrderabilityState: async () => shop,
      transitionSellerStaffOrderability: async () => shop,
    },
    "./orderBanReviewAuthority": {
      mintBanReviewCapability: async () => "review",
      flagBannedSellerOpenOrders: async () => [],
    },
    "./adminAuditLogAccess": {
      appendAdminAuditLog: async () => ({ id: "audit" }),
      appendAdminAuditLogForActor: async entry => actions.push(entry.action),
    },
    "./dbUserContext": {
      withDbUserContext: (_id, callback) => callback({
        commissionRequest: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
        adminAuditLog: { create: async () => ({ id: "audit" }) },
      }),
    },
    "./banAuditMetadata": { buildBanAuditMetadata: () => ({}) },
    "./clerkUserLifecycle": { banClerkUserAndRevokeSessions: async () => {
      order.push("sign-out");
      if (revokeFails) throw Error("unavailable");
      return { revokedSessionCount: ++revoked };
    } },
    "./db": { prisma: { adminAuditLog: { create: async () => ({ id: "log" }) } } },
  });
  const ban = exports.banUser({ userId: "buyer", adminId: "admin", reason: "reason" });
  if (revokeFails) await assert.rejects(ban, /active Clerk sessions could not be revoked/);
  else await ban;
  return { swept, actions, revoked, sellerSweeps, order };
}

test("banning an account sweeps its checkouts as a buyer, even with no shop", async () => {
  const { swept, sellerSweeps } = await runBan();
  assert.equal(sellerSweeps, 0);
  assert.equal(swept.length, 1);
  assert.equal(swept[0].buyerId, "buyer");
});

test("a failed seller sweep keeps ban repair eligible and never interrupts buyer cleanup or sign-out", async () => {
  const shop = { id: "seller", stripeAccountId: "acct", chargesEnabled: true, vacationMode: false };
  for (const failed of [0, 1]) {
    const { swept, actions, revoked, sellerSweeps } = await runBan({ shop, failed });
    assert.equal(sellerSweeps, 1);
    assert.equal(swept.length, 1);
    assert.equal(revoked, 1);
    assert.equal(actions.includes("BAN_USER_CHECKOUT_SESSIONS_EXPIRED"), failed === 0);
    assert.ok(actions.includes("BAN_USER_CLERK_SYNC"));
  }
});

test("hiding a listing finds its checkout even past the first page of line items", async () => {
  const expired = [];
  const cart = { ...session("cs_cart", "buyer"), metadata: { cartId: "cart" } };
  const lines = Array.from({ length: 30 }, (_, index) => ({
    price: { product: { metadata: { listingId: `listing_${index}` } } },
  }));
  const exports = load("src/lib/checkoutSessionExpiry.ts", {
    "@/lib/checkoutStockReservationRepairState": policy,
    "@/lib/concurrency": concurrency,
    "@/lib/stripe": {
      stripe: {
        checkout: {
          sessions: {
            list: async () => ({ data: [cart], has_more: false }),
            // What Stripe does: a retrieve expands only the first 10 lines.
            retrieve: async () => ({ line_items: { data: lines.slice(0, 10) } }),
            listLineItems: async () => ({ data: lines, has_more: false }),
            expire: async (id) => { expired.push(id); return { ...cart, status: "expired" }; },
          },
        },
      },
    },
    "@/lib/checkoutSessionExpiryState": {
      checkoutSessionMetadataReferencesListing: () => false,
    },
    "@/lib/checkoutStockRestore": { restoreSellerExpiredCheckoutStockOnce: async () => "restored" },
  });
  const result = await exports.expireOpenCheckoutSessionsForListing({
    listingId: "listing_25",
    sellerId: "seller",
    source: "test",
  });
  assert.equal(result.expired, 1);
  assert.deepEqual(expired, ["cs_cart"]);
});

test("a ban starts revocation before either sweep and still attempts both if sign-out fails", async () => {
  for (const revokeFails of [false, true]) {
    const { actions, order } = await runBan({ shop: { id: "seller", stripeAccountId: "acct" }, revokeFails });
    assert.equal(order[0], "sign-out");
    assert.deepEqual(order.slice(1).sort(), ["buyer", "seller"]);
    assert.ok(actions.includes(revokeFails ? "BAN_USER_CLERK_SYNC_FAILED" : "BAN_USER_CLERK_SYNC"));
  }
});

test("a ban also sweeps a disconnected shop with potentially payable older sessions", async () => {
  const result = await runBan({ shop: { id: "shop", stripeAccountId: null } });
  assert.equal(result.sellerSweeps, 1);
  assert.ok(result.actions.includes("BAN_USER_CHECKOUT_SESSIONS_EXPIRED"));
});
