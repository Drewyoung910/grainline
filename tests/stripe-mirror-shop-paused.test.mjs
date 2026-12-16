import { z } from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const path = "src/lib/stripeWebhookMirror.ts";

function fixture({ wasEnabled = true, ownerActive = true, sendFails = false } = {}) {
  const state = { sent: [], sentry: [], updates: 0, expired: 0 };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    "@sentry/nextjs": { captureException: (error) => state.sentry.push(error) },
    "@/lib/checkoutSessionExpiry": { expireOpenCheckoutSessionsForSeller: () => { state.expired++; } },
    "@/lib/db": { prisma: { $transaction: async (run) => run({}) } },
    "@/lib/sellerStripePrivateAccess": {
      sellerStripeMirrorState: async () => ({
        id: "seller", userId: "user", ownerAccountActive: ownerActive, chargesEnabled: wasEnabled, stripeAccountId: "acct",
      }),
      updateSellerStripeChargesEnabled: async () => {
        state.updates += 1;
      },
    },
    "@/lib/userEmailDeliveryAccess": {
      userEmailDeliveryRecipient: async () => ({ email: "m@example.com", name: "Mara" }),
    },
    "@/lib/email": {
      renderShopPausedEmail: (input) => ({ to: input.to, subject: "Paused", html: "<p>Paused</p>" }),
      sendRenderedEmail: async (email, options) => {
        if (sendFails) throw new Error("down");
        state.sent.push({ email, options });
      },
    },
  };
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports, console,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: path });
  return { state, exports, mirror: (chargesEnabled) => exports.mirrorStripeChargesEnabled({ accountId: "acct", account: { id: "acct", charges_enabled: chargesEnabled } }) };
}

test("the maker is told when Stripe pauses their shop", async () => {
  const subject = fixture();
  await subject.mirror(false);
  assert.equal(subject.state.sent.length, 1);
  assert.equal(subject.state.expired, 1);
  // Two webhooks racing on the same change must not send it twice.
  assert.match(subject.state.sent[0].options.idempotencyKey, /^shop-paused:seller:\d{4}-\d{2}-\d{2}$/);
});

test("no second email when nothing changed, or when the account is banned", async () => {
  const unchanged = fixture({ wasEnabled: false });
  await unchanged.mirror(false);
  assert.equal(unchanged.state.sent.length, 0);

  const banned = fixture({ ownerActive: false });
  await banned.mirror(false);
  assert.equal(banned.state.sent.length, 0);
});

test("turning back on sends nothing, and a failed email never fails the webhook", async () => {
  const on = fixture({ wasEnabled: false });
  await on.mirror(true);
  assert.equal(on.state.sent.length, 0);

  const failing = fixture({ sendFails: true });
  await failing.mirror(false);
  assert.equal(failing.state.sentry.length, 1);
  assert.equal(failing.state.updates, 1);
});

test("incomplete or mismatched account reads cannot pause a shop or enable sales", async () => {
  for (const account of [{ id: "acct" }, { id: "acct", charges_enabled: null },
    { id: "acct", charges_enabled: "false" }, { id: "other", charges_enabled: false },
    { id: "acct", deleted: true, charges_enabled: false }]) {
    for (const wasEnabled of [true, false]) {
      const { state, exports } = fixture({ wasEnabled });
      await assert.rejects(exports.mirrorStripeChargesEnabled({ accountId: "acct", account }));
      assert.equal(state.updates, 0);
      assert.equal(state.expired, 0);
      assert.equal(state.sent.length, 0);
    }
  }
});

test("an account reassigned since the seller read cannot update the new shop", async () => {
  const { state, exports } = fixture();
  await assert.rejects(exports.mirrorStripeChargesEnabled({
    accountId: "acct", account: { id: "acct", charges_enabled: false }, expectedSellerId: "old",
  }), /link changed/);
  assert.equal(state.updates, 0);
  assert.equal(state.expired, 0);
  assert.equal(state.sent.length, 0);
});

test("seller status keeps prior state on failed verification and honors confirmed disablement", async () => {
  for (const account of [{ id: "acct" }, { id: "other", charges_enabled: false }, { id: "acct", charges_enabled: false }]) {
    const { state, exports } = fixture();
    const { GET } = loadWithStubs("src/app/api/stripe/connect/status/route.ts", {
      "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
      "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
      "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "user" }) },
      "@/lib/sellerStripePrivateAccess": {
        sellerStripeOwnerState: async () => ({ id: "seller", stripeAccountId: "acct", chargesEnabled: true }),
      },
      "@/lib/stripeConnectV2": { isSupportedStripeConnectAccountVersion: () => true },
      "@/lib/stripe": { stripe: { accounts: { retrieve: async () => account } } },
      "@/lib/stripeWebhookMirror": exports,
      "@/lib/privateResponse": { privateJson: (body, init) => Response.json(body, init) },
      "@/lib/httpStatus": { HTTP_STATUS: { SERVICE_UNAVAILABLE: 503 } },
    });
    const response = await GET(new Request("https://example.org", { headers: { "X-Setup-Shop": "seller" } }));
    const confirmed = account.id === "acct" && account.charges_enabled === false;
    assert.equal(response.status, confirmed ? 200 : 503);
    assert.deepEqual(await response.json(), confirmed
      ? { hasStripeAccount: true, chargesEnabled: false }
      : { hasStripeAccount: true, chargesEnabled: true, refreshUnavailable: true });
    assert.equal(state.updates, Number(confirmed));
    assert.equal(state.expired, Number(confirmed));
    assert.equal(state.sent.length, Number(confirmed));
  }
});

test("Stripe setup issues a link only for a verified, active existing association", async () => {
  for (const mode of ["missing-status", "reassigned", "inactive", "ready"]) {
    const { exports } = fixture({ ownerActive: mode !== "inactive", wasEnabled: false });
    const links = [];
    const { POST } = loadWithStubs("src/app/api/stripe/connect/create/route.ts", {
      zod: { z },
      "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
      "@/lib/appBaseUrl": { APP_BASE_URL: "https://example.org" },
      "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
      "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "user" }) },
      "@/lib/sellerStripePrivateAccess": {
        sellerStripeOwnerState: async () => ({ id: mode === "reassigned" ? "old" : "seller", stripeAccountId: "acct" }),
      },
      "@/lib/stripeConnectV2": { isSupportedStripeConnectAccountVersion: () => true },
      "@/lib/requestBody": { readOptionalBoundedJson: async () => ({}) },
      "@/lib/stripe": { stripe: {
        accounts: { retrieve: async () => ({ id: "acct", charges_enabled: mode === "missing-status" ? undefined : false }) },
        accountLinks: { create: async ({ account }) => { links.push(account); return { url: "https://example.org/setup" }; } },
      } },
      "@/lib/stripeWebhookMirror": exports,
      "@/lib/privateResponse": { privateJson: (body, init) => Response.json(body, init) },
      "@/lib/httpStatus": { HTTP_STATUS: { SERVICE_UNAVAILABLE: 503 } },
    });
    const response = await POST(new Request("https://example.org", { method: "POST", headers: { "X-Setup-Shop": mode === "reassigned" ? "old" : "seller" } }));
    assert.equal(response.status, mode === "ready" ? 200 : 503, mode);
    assert.deepEqual(links, mode === "ready" ? ["acct"] : []);
  }
});

test("a stale or missing shop precondition stops Connect before any provider request", async () => {
  let providerCalls = 0;
  const unexpected = async () => { providerCalls++; throw new Error("unexpected provider request"); };
  for (const [path, method] of [["create", "POST"], ["status", "GET"], ["login-link", "POST"]]) {
    for (const stripeAccountId of ["acct", null]) {
      const route = loadWithStubs(`src/app/api/stripe/connect/${path}/route.ts`, {
        zod: { z },
        "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
        "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
        "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "user" }) },
        "@/lib/sellerStripePrivateAccess": { sellerStripeOwnerState: async () => ({ id: "seller", stripeAccountId }) },
        "@/lib/stripeConnectV2": { createStripeConnectV2Account: unexpected, isSupportedStripeConnectAccountVersion: () => true },
        "@/lib/stripe": { stripe: { accounts: { retrieve: unexpected, createLoginLink: unexpected }, accountLinks: { create: unexpected } } },
        "@/lib/privateResponse": { privateJson: (body, init) => Response.json(body, init) },
        "@/lib/httpStatus": { HTTP_STATUS: { CONFLICT: 409 } },
      });
      for (const headers of [{}, { "X-Setup-Shop": "other" }]) {
        const response = await route[method](new Request("https://example.org", { method, headers }));
        assert.equal(response.status, 409);
        assert.match((await response.json()).error, /reload/i);
      }
    }
  }
  assert.equal(providerCalls, 0);
});
