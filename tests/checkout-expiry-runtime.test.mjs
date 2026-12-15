import test from "node:test";
import assert from "node:assert/strict";
import Stripe from "stripe";
import { deliver } from "./helpers/signed-webhook-fixture.mjs";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as policy from "../src/lib/checkoutStockReservationRepairState.ts";
import * as expiryState from "../src/lib/checkoutSessionExpiryState.ts";
import * as closure from "../src/lib/orderSellerClosureSessions.ts";
import * as pairs from "../src/lib/blockedPairCheckoutSessions.ts";
import * as concurrency from "../src/lib/concurrency.ts";
import * as connect from "../src/lib/stripeConnectV2State.ts";
import * as body from "../src/lib/requestBody.ts";
import * as status from "../src/lib/httpStatus.ts";
import * as webhook from "../src/lib/stripeWebhookState.ts";

const shop = { sellerId: "shop", source: "test" };
const closed = { ...shop, stripeAccountId: "acct_original" };
const blocked = { firstUserId: "buyer", secondUserId: "maker", source: "test" };
const session = (suffix, account = "acct_original") => ({
  id: "cs_test_" + suffix, status: "open", payment_status: "unpaid", mode: "payment", livemode: false,
  metadata: { buyerId: "buyer", sellerId: "shop", sellerStripeAccountId: account, checkoutReservationId: "r" + suffix },
});
const first = session("first");
const expired = s => ({ ...s, status: "expired" });
const page = data => ({ data, has_more: false });

function fixture(rows = [first], overrides = {}) {
  const calls = [], restored = [], logs = [];
  const find = id => rows.find(s => s.id === id);
  const methods = {
    list: () => page(rows),
    expire: id => expired(find(id)),
    retrieve: id => expired(find(id)),
    ...overrides,
  };
  const sessions = Object.fromEntries(Object.entries(methods).map(([key, fn]) => [key, async (...args) => {
    calls.push([key, ...args]);
    return fn(...args);
  }]));
  function log(error, context) {
    logs.push(JSON.stringify([String(error), context]));
    if (overrides.brokenReporter) throw Error("reporter unavailable");
  }
  const restore = async ({ sessionId }) => { restored.push(sessionId); return "restored"; };
  const api = loadWithStubs("src/lib/checkoutSessionExpiry.ts", {
    "@/lib/stripe": { stripe: { checkout: { sessions } } },
    "@/lib/checkoutStockReservationRepairState": policy,
    "@/lib/checkoutSessionExpiryState": expiryState,
    "@/lib/orderSellerClosureSessions": closure,
    "@/lib/blockedPairCheckoutSessions": pairs,
    "@/lib/concurrency": concurrency,
    "@/lib/sellerProfileServiceAccess": { blockedPairCheckoutTargets: async () => [{ sellerId: "shop", buyerId: "buyer" }] },
    "@/lib/checkoutStockRestore": { restoreSellerExpiredCheckoutStockOnce: restore, restoreBuyerExpiredCheckoutStockOnce: restore },
    "@sentry/nextjs": { captureMessage: log, captureException: log },
  });
  return { api, calls, logs, restored };
}

test("a delayed account notice leaves replacement and unattributed checkouts alone, a shop pause covers both", async () => {
  const rows = [first, session("second", "acct_new"), session("legacy", null)];
  const f = fixture(rows);
  const result = await f.api.expireOpenCheckoutSessionsForSeller(closed);
  assert.deepEqual(f.calls.filter(c => c[0] === "expire").map(c => c[1]), [first.id]);
  assert.deepEqual(f.restored, [first.id]);
  assert.equal(result.failed, 1);
  const paused = fixture(rows);
  assert.equal((await paused.api.expireOpenCheckoutSessionsForSeller(shop)).expired, 3);
});

test("the charge-status mirror scopes its actual sweep even if a new checkout arrives during the update", async () => {
  const rows = [first];
  const f = fixture(rows);
  const mirror = loadWithStubs("src/lib/stripeWebhookMirror.ts", {
    "@/lib/checkoutSessionExpiry": f.api,
    "@/lib/db": { prisma: { $transaction: async fn => fn({}) } },
    "@/lib/sellerStripePrivateAccess": {
      sellerStripeMirrorState: () => ({ id: "shop", userId: "maker", stripeAccountId: "acct_original",
        ownerAccountActive: true, chargesEnabled: true }),
      updateSellerStripeChargesEnabled: () => rows.push(session("second", "acct_new")),
    },
  });
  await mirror.mirrorStripeChargesEnabled({ accountId: "acct_original", account: { id: "acct_original", charges_enabled: false } });
  assert.deepEqual(f.restored, [first.id]);
});

test("a committed vacation change needs no Stripe account read to schedule shop cleanup", async () => {
  const scheduled = [], rows = [first, session("second", "acct_new")];
  const f = fixture(rows);
  const { POST } = loadWithStubs("src/app/api/seller/vacation/route.ts", {
    "next/server": { after: cb => scheduled.push(cb) },
    zod: await import("zod"),
    "@clerk/nextjs/server": { auth: async () => ({ userId: "maker" }) },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/ensureSeller": { ensureSeller: () => ({ seller: { id: "shop", userId: "maker" } }) },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerVacationUpdate: () => true },
    "@/lib/sellerStripePrivateAccess": { sellerStripeOwnerState: () => { throw Error("account unavailable"); } },
    "@/lib/checkoutSessionExpiry": f.api,
    "@/lib/requestBody": body, "@/lib/httpStatus": status,
    "@/lib/privateResponse": await import("../src/lib/privateResponse.ts"),
  });
  const response = await POST(new Request("https://example.invalid", {
    method: "POST", body: JSON.stringify({ vacationMode: true }),
  }));
  assert.equal(response.status, 200);
  assert.equal(scheduled.length, 1);
  await scheduled[0]();
  assert.equal(f.restored.length, 2);
});

test("failing diagnostics cannot stop the next checkout or retain raw provider details", async () => {
  for (const kind of ["BlockedPair", "Seller", "Listing"]) {
    const rows = [first, session("second")];
    const f = fixture(rows, {
      brokenReporter: true,
      expire: id => {
        if (id === first.id) throw Error("private-provider-payload");
        return expired(rows[1]);
      },
      listLineItems: () => page([{ price: { product: { metadata: { listingId: "listing" } } } }]),
    });
    const result = await f.api["expireOpenCheckoutSessionsFor" + kind](kind === "BlockedPair"
      ? blocked : { ...shop, listingId: "listing" });
    assert.equal(result.failed, 1);
    assert.deepEqual(f.restored, [rows[1].id]);
    assert.ok(f.logs.length);
    assert.doesNotMatch(f.logs.join(" "), /private-provider-payload|cs_test_|buyerId|sellerId/);
  }
});

test("an incomplete listing lookup cannot be reported as a clean sweep", async () => {
  for (const reply of [{ data: [], has_more: true }, { data: [] }, page([{ price: { product: "unexpanded" } }])]) {
    const f = fixture([first], { listLineItems: () => reply });
    const result = await f.api.expireOpenCheckoutSessionsForListing({ ...shop, listingId: "listing" });
    assert.equal(result.failed, 1);
    assert.deepEqual(f.restored, []);
  }
});

test("listing lookup, block, closure reconciliation and expiry all set transport limits", async () => {
  const f = fixture([first], {
    listLineItems: () => page([{ price: { product: { metadata: { listingId: "listing" } } } }]),
    expire: () => { throw Error("reply lost"); },
  });
  await f.api.expireCheckoutSessionsForClosedAccount(closed);
  await f.api.expireOpenCheckoutSessionsForListing({ ...shop, listingId: "listing" });
  await f.api.expireOpenCheckoutSessionsForBlockedPair(blocked);
  assert.deepEqual(f.calls.map(c => c[0]), ["list", "expire", "retrieve", "list", "listLineItems", "expire", "list", "expire"]);
  for (const call of f.calls) {
    assert.ok(call.at(-1)?.timeout > 0 && call.at(-1).timeout <= 5000, call[0]);
    assert.equal(call.at(-1).maxNetworkRetries, 0);
  }
});

test("an exhausted scan stops before another request and reports incomplete coverage", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  for (const kind of ["Buyer", "Seller", "Listing", "BlockedPair"]) {
    const f = fixture([first], { list: () => {
      t.mock.timers.tick(31_000);
      return { data: [first], has_more: true };
    } });
    const sweep = f.api["expireOpenCheckoutSessionsFor" + kind];
    const input = kind === "BlockedPair" ? blocked : { ...shop, buyerId: "buyer", listingId: "listing" };
    if (kind === "BlockedPair") await assert.rejects(sweep(input));
    else assert.ok((await sweep(input)).failed > 0);
    assert.deepEqual(f.calls.map(c => c[0]), ["list"]);
  }
});

test("expiry landing at the deadline still settles, and a later page stays retryable", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const f = fixture([first], {
    list: () => ({ data: [first], has_more: true }),
    expire: () => { t.mock.timers.tick(60_000); return expired(first); },
  });
  const result = await f.api.expireOpenCheckoutSessionsForSeller(shop);
  assert.equal(result.failed, 1);
  assert.equal(result.expired, 1);
  assert.deepEqual(f.restored, [first.id]);
  assert.deepEqual(f.calls.map(c => c[0]), ["list", "expire"]);
});

test("a different buyer or reservation in the completed reply cannot acknowledge account closure", async () => {
  for (const retrieve of [true, false]) {
    const other = { ...first, status: "complete", payment_status: "paid", metadata: { ...first.metadata, buyerId: "other" } };
    const f = fixture([first], {
      expire: () => { if (retrieve) throw Error("reply lost"); return other; },
      retrieve: () => other,
    });
    await assert.rejects(f.api.expireCheckoutSessionsForClosedAccount(closed), /identity changed/);
    assert.deepEqual(f.restored, []);
  }
});

test("a signed closure that runs short of time fails its lease and retries the expired session", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const sdk = new Stripe("local_fixture");
  const payload = JSON.stringify({
    id: "evt_local", type: "v2.core.account.closed", created: new Date().toISOString(),
    object: "v2.core.event", related_object: { type: "v2.core.account", id: "acct_original" },
  });
  const secret = "whsec_offline_fixture";
  const signature = sdk.webhooks.generateTestHeaderString({ payload, secret });
  const events = [];
  let generation = 0n;
  const f = fixture([first], {
    list: () => page(generation === 1n ? [first] : [expired(first)]),
    expire: () => { t.mock.timers.tick(4600); throw Error("lost response"); },
  });
  const { POST } = loadWithStubs("src/app/api/stripe/webhook/v2/route.ts", {
    "next/headers": { headers: () => new Headers({ "stripe-signature": signature }) },
    "next/server": { NextResponse: Response },
    "@/lib/stripe": { stripe: { parseEventNotification: sdk.parseEventNotification.bind(sdk) } },
    "@/lib/httpStatus": status, "@/lib/requestBody": body, "@/lib/stripeWebhookState": webhook,
    "@/lib/stripeConnectV2": connect, "@/lib/checkoutSessionExpiry": f.api,
    "@/lib/stripeWebhookEvents": {
      beginStripeWebhookEvent: () => ({ action: "process", claimGeneration: ++generation }),
      markStripeWebhookEventFailed: (_, g) => events.push(["failed", g]),
      markStripeWebhookEventProcessed: (_, g) => events.push(["processed", g]),
    },
    "@/lib/orderSellerDeauthorizationAuthority": { applyStripeSellerDeauthorization: async () => {
      if (generation === 1n) t.mock.timers.tick(15_300);
      return { sellerProfileId: "shop" };
    } },
  });
  const run = () => POST(new Request("https://example.invalid", { method: "POST", body: payload }));
  const previous = process.env.STRIPE_V2_WEBHOOK_SECRET;
  process.env.STRIPE_V2_WEBHOOK_SECRET = secret;
  try {
    assert.equal((await run()).status, 500);
    assert.deepEqual(events, [["failed", 1n]]);
    assert.deepEqual(f.calls.map(c => c[0]), ["list", "expire"]);
    assert.equal(f.calls[1].at(-1).timeout, 4700);
    assert.deepEqual(f.restored, []);
    assert.equal((await run()).status, 200);
    assert.deepEqual(events, [["failed", 1n], ["processed", 2n]]);
    assert.deepEqual(f.calls.map(c => c[0]), ["list", "expire", "list"]);
    assert.deepEqual(f.restored, [first.id]);
  } finally {
    if (previous === undefined) delete process.env.STRIPE_V2_WEBHOOK_SECRET;
    else process.env.STRIPE_V2_WEBHOOK_SECRET = previous;
  }
});

test("ban repair revokes access before Stripe cleanup and reports an incomplete batch", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const calls = [], log = [];
  const repair = loadWithStubs("src/lib/banSideEffectRepair.ts", {
    "@/lib/adminAuditLogAccess": {
      adminAuditLogBanRepairState: () => ({ checkoutExpired: false }),
      adminAuditLogBanRepairCandidates: () => Array.from({ length: 3 }, (_, i) => ({ id: "ban" + i, targetId: "u" + i })),
      appendAdminAuditLogBanRepairEvent: (_, entry) => log.push(entry.action),
    },
    "@/lib/banAuditMetadata": { readBanAuditMetadata: () => ({ externalSyncVersion: 1 }) },
    "@/lib/userStaffAccess": {
      userBanRepairTarget: () => ({ banned: true, sellerProfileId: "shop", stripeAccountId: "acct_original" }),
    },
    "@/lib/clerkUserLifecycle": {
      banClerkUserAndRevokeSessions: () => { calls.push("sign-out"); return { revokedSessionCount: 1 }; },
    },
    "@/lib/checkoutSessionExpiry": { expireOpenCheckoutSessionsForSeller: async () => {
      calls.push("checkout");
      t.mock.timers.tick(50_000);
      return { failed: 1 };
    } },
  });
  const result = await repair.processBanUserExternalSideEffectRepairBatch();
  assert.deepEqual(calls, ["sign-out", "checkout"]);
  assert.deepEqual(log, ["BAN_USER_CLERK_SYNC"]);
  assert.equal(result.failed, 1);
  assert.equal(result.partialIssueCount, 1);
  assert.equal(result.checked, 1);
});

test("the legacy signed account update rechecks current charges with a bounded read before sweeping", async () => {
  const changes = [], reads = [];
  const payload = { id: "evt_account", object: "event", type: "account.updated", created: Math.floor(Date.now() / 1000),
    data: { object: { id: "acct_original", object: "account", charges_enabled: true, details_submitted: true } } };
  const { status, calls } = await deliver(payload, {
    accountLookup: async (...args) => {
      reads.push(args);
      return { id: "acct_original", charges_enabled: false };
    },
    mirror: input => changes.push(input),
  });
  assert.equal(status, 200);
  assert.equal(calls.at(-1)[0], "complete");
  assert.deepEqual(reads, [["acct_original", {}, { timeout: 5000, maxNetworkRetries: 0 }]]);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].account.charges_enabled, false);
  assert.equal(changes[0].accountId, "acct_original");
});

test("a page of previously settled bans cannot starve an older failed seller cleanup", async () => {
  const candidates = Array.from({ length: 22 }, (_, i) => ({ id: "ban" + i, targetId: "u" + i }));
  const targets = [], actions = [];
  const repair = loadWithStubs("src/lib/banSideEffectRepair.ts", {
    "@/lib/banAuditMetadata": { readBanAuditMetadata: () => ({ externalSyncVersion: 1 }) },
    "@/lib/adminAuditLogAccess": {
      adminAuditLogBanRepairCandidates: () => candidates,
      adminAuditLogBanRepairState: (_, input) => {
        if (input.originalActionId === "ban0") throw Error("concurrent undo");
        return { latestSyncAction: "BAN_USER_CLERK_SYNC", checkoutExpired: input.originalActionId !== "ban21" };
      },
      appendAdminAuditLogBanRepairEvent: (_, input) => actions.push([input.action, input.originalActionId]),
    },
    "@/lib/userStaffAccess": { userBanRepairTarget: (_, input) => {
      targets.push(input.targetId);
      return { banned: true, sellerProfileId: "shop", stripeAccountId: "acct_original" };
    } },
    "@/lib/checkoutSessionExpiry": { expireOpenCheckoutSessionsForSeller: () => ({ checked: 1, expired: 1, failed: 0 }) },
  });
  const result = await repair.processBanUserExternalSideEffectRepairBatch();
  assert.equal(result.checked, 22);
  assert.equal(result.failed, 1);
  assert.equal(result.skipped, 20);
  assert.equal(result.repaired, 1);
  assert.deepEqual(targets, ["u21"]);
  assert.deepEqual(actions, [["BAN_USER_CHECKOUT_SESSIONS_EXPIRED", "ban21"]]);
});

test("failed audit writes never count as durable repair, and later candidates still run", async () => {
  const attempts = [];
  const repair = loadWithStubs("src/lib/banSideEffectRepair.ts", {
    "@/lib/banAuditMetadata": { readBanAuditMetadata: () => ({ externalSyncVersion: 1 }) },
    "@/lib/adminAuditLogAccess": {
      adminAuditLogBanRepairCandidates: () => ["a", "b", "c"].map(id => ({ id, targetId: id })),
      adminAuditLogBanRepairState: () => ({ latestSyncAction: null, checkoutExpired: false }),
      appendAdminAuditLogBanRepairEvent: (_, input) => {
        if (input.targetId === "a") throw Error("write failed");
      },
    },
    "@/lib/userStaffAccess": { userBanRepairTarget: (_, input) => ({ banned: true, clerkId: input.targetId }) },
    "@/lib/clerkUserLifecycle": { banClerkUserAndRevokeSessions: async id => {
      attempts.push(id);
      return { revokedSessionCount: 1 };
    } },
  });
  const result = await repair.processBanUserExternalSideEffectRepairBatch({ take: 2 });
  assert.deepEqual(attempts, ["a", "b"]);
  assert.equal(result.failed, 1);
  assert.equal(result.repaired, 1);
  assert.equal(result.partialIssueCount, 1);
});

test("repair includes a shop that disconnected after creating a checkout", async () => {
  const f = fixture();
  const actions = [];
  const repair = loadWithStubs("src/lib/banSideEffectRepair.ts", {
    "@/lib/adminAuditLogAccess": {
      adminAuditLogBanRepairState: () => ({ latestSyncAction: "BAN_USER_CLERK_SYNC", checkoutExpired: false }),
      appendAdminAuditLogBanRepairEvent: (_, entry) => actions.push(entry.action),
    },
    "@/lib/userStaffAccess": {
      userBanRepairTarget: () => ({ banned: true, sellerProfileId: "shop", stripeAccountId: null }),
    },
    "@/lib/checkoutSessionExpiry": f.api,
  });
  const result = await repair.repairBanUserExternalSideEffects({ originalActionId: "ban", targetId: "maker" });
  assert.deepEqual(f.restored, [first.id]);
  assert.deepEqual(actions, ["BAN_USER_CHECKOUT_SESSIONS_EXPIRED"]);
  assert.equal(result.status, "repaired");
});

test("a slow last page leaves closure retryable before starting database-only restorations", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const f = fixture([first], { list: () => {
    t.mock.timers.tick(20_000);
    return page([expired(first)]);
  } });
  await assert.rejects(f.api.expireCheckoutSessionsForClosedAccount(closed), /time limit/);
  assert.deepEqual(f.restored, []);
});

test("the final in-flight block expiry settles without reporting a failure for each remaining row", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const f = fixture([first, session("second"), session("third")], { expire: () => {
    t.mock.timers.tick(10_000);
    return expired(first);
  } });
  await assert.rejects(f.api.expireOpenCheckoutSessionsForBlockedPair(blocked), /time limit/);
  assert.deepEqual(f.restored, [first.id]);
  assert.deepEqual(f.logs, []);
});

test("a changed stock reference in the expiry reply is never passed to restoration", async () => {
  const listed = { ...first, metadata: { ...first.metadata, reservedStock: "piece:2" } };
  const f = fixture([listed], { expire: () => expired(first) });
  const result = await f.api.expireOpenCheckoutSessionsForListing({ ...shop, listingId: "piece" });
  assert.equal(result.failed, 1);
  assert.deepEqual(f.restored, []);
});

test("a staff lookup exhausting the repair budget never launches a late provider write", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const effects = [];
  const repair = loadWithStubs("src/lib/banSideEffectRepair.ts", {
    "@/lib/adminAuditLogAccess": {
      adminAuditLogBanRepairState: () => ({ checkoutExpired: false }),
      appendAdminAuditLogBanRepairEvent: () => effects.push("audit"),
    },
    "@/lib/userStaffAccess": {
      userBanRepairTarget: () => {
        t.mock.timers.tick(45_000);
        return { banned: true, clerkId: "account", sellerProfileId: "shop" };
      },
    },
    "@/lib/clerkUserLifecycle": { banClerkUserAndRevokeSessions: () => effects.push("Clerk") },
    "@/lib/checkoutSessionExpiry": { expireOpenCheckoutSessionsForSeller: () => effects.push("Stripe") },
  });
  const result = await repair.repairBanUserExternalSideEffects({
    originalActionId: "ban", targetId: "maker", deadline: Date.now() + 45_000,
  });
  assert.equal(result.status, "failed");
  assert.deepEqual(effects, []);
});

test("a full audit window reports limited coverage even when all visible bans were settled", async () => {
  const repair = loadWithStubs("src/lib/banSideEffectRepair.ts", {
    "@/lib/banAuditMetadata": { readBanAuditMetadata: () => ({ externalSyncVersion: 1 }) },
    "@/lib/adminAuditLogAccess": {
      adminAuditLogBanRepairCandidates: (_, { limit }) => Array.from({ length: limit }, (_, i) => ({
        id: "ban" + i, targetId: "u" + i,
      })),
      adminAuditLogBanRepairState: () => ({ latestSyncAction: "BAN_USER_CLERK_SYNC", checkoutExpired: true }),
    },
  });
  const result = await repair.processBanUserExternalSideEffectRepairBatch();
  assert.equal(result.checked, 100);
  assert.equal(result.skipped, 100);
  assert.equal(result.partialIssueCount, 1);
  assert.equal(result.failed, 0);
});

test("a busy seller scan is limited to two in-flight expiries and rejects duplicate pages", async () => {
  const rows = Array.from({ length: 12 }, (_, i) => session("busy" + i));
  let active = 0, peak = 0;
  const f = fixture(rows, {
    list: () => ({ data: rows, has_more: true }),
    expire: async id => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
      return expired(rows.find(row => row.id === id));
    },
  });
  const result = await f.api.expireOpenCheckoutSessionsForSeller(shop);
  assert.equal(peak, 2);
  assert.equal(result.failed, 1);
  assert.equal(result.expired, rows.length);
  assert.equal(f.calls.filter(([method]) => method === "list").length, 2);
  assert.deepEqual(f.restored.sort(), rows.map(row => row.id).sort());
});
