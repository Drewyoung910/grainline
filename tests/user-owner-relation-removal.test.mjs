import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import { auditUserIndirectAccess } from "../scripts/audit-user-indirect-access.mjs";

const require = createRequire(import.meta.url);

function load(file, mocks, suffix = "") {
  const source = readFileSync(file, "utf8") + suffix;
  const javascript = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports,
    require: (name) => name === "zod" ? require(name) : mocks[name] ?? {},
    URL,
    Date,
  }, { filename: file });
  return exports;
}

test("onboarding resolves Clerk owner and denies unavailable accounts before reading seller", async () => {
  let owner = { id: "local_owner", banned: false, deletedAt: null };
  const queries = [];
  const db = {
    sellerProfile: {
      findUnique: async (query) => {
        queries.push(query);
        return { id: "seller", userId: "local_owner", onboardingStep: 2, chargesEnabled: false, _count: { listings: 1 } };
      },
    },
  };
  const loaded = load("src/app/dashboard/onboarding/actions.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk_owner" }) },
    "@/lib/db": { prisma: db },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/userIdentityAccess": {
      userAccountByClerkId: async (client, clerkId) => {
        assert.equal(client, db);
        assert.equal(clerkId, "clerk_owner");
        return owner;
      },
    },
    "@/lib/sellerOwnerPrivateAccess": {
      sellerOwnerOnboardingMutationState: async (userId) => {
        assert.equal(userId, "local_owner");
        return db.sellerProfile.findUnique({
          where: { userId },
          select: {
            id: true,
            userId: true,
            onboardingStep: true,
            chargesEnabled: true,
            _count: { select: { listings: true } },
          },
        });
      },
    },
  }, "\nexport { getSeller as testGetSeller };\n");
  const seller = await loaded.testGetSeller("seller");
  assert.equal(seller.userId, "local_owner");
  assert.equal(queries.length, 1);
  assert.equal(queries[0].where.userId, "local_owner");
  assert.equal("user" in queries[0].select, false);
  for (const unavailable of [null, { ...owner, banned: true }, { ...owner, deletedAt: new Date() }]) {
    owner = unavailable;
    await assert.rejects(loaded.testGetSeller("seller"), /No seller profile|Account suspended/);
  }
  assert.equal(queries.length, 1);
});

test("Stripe Connect creation uses authenticated owner email without a nested User projection", async () => {
  const operations = [];
  const db = {};
  const loaded = load("src/app/api/stripe/connect/create/route.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk_owner" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "local_owner", email: "owner@example.com" }) },
    "@/lib/db": { prisma: db },
    "@/lib/sellerStripePrivateAccess": {
      sellerStripeOwnerState: async (userId) => {
        assert.equal(userId, "local_owner");
        const bound = operations.some(([step]) => step === "persist");
        return { id: "seller", stripeAccountId: bound ? "acct_test" : null, stripeAccountVersion: bound ? "v2" : null,
          chargesEnabled: false, shipFromCountry: "CA" };
      },
      bindSellerStripeAccount: async (client, input) => {
        assert.equal(client, db);
        operations.push(["persist", input.stripeAccountId]);
      },
    },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/requestBody": { readOptionalBoundedJson: async () => ({}) },
    "@/lib/internalReturnUrl": { safeInternalReturnUrl: () => null },
    "@/lib/stripeConnectV2": {
      isSupportedStripeConnectAccountVersion: (version) => version === "v2",
      STRIPE_CONNECT_ACCOUNT_VERSION: "v2",
      STRIPE_CONNECT_COUNTRY: "US",
      STRIPE_CONNECT_CONTROLLER_SUMMARY: "controller",
      createStripeConnectV2Account: async (input) => { operations.push(["create", input.email, input.country, input.idempotencyKey]); return { id: "acct_test" }; },
    },
    "@/lib/stripe": { stripe: { accountLinks: { create: async (input) => { operations.push(["link", input.account]); return { url: "https://test.example/onboarding" }; } } } },
    "@/lib/appBaseUrl": { APP_BASE_URL: "https://app.example" },
    "@/lib/privateResponse": { privateJson: (body) => body },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
  });
  const result = await loaded.POST(new Request("https://app.example", { method: "POST", headers: { "X-Setup-Shop": "seller" } }));
  assert.equal(result.url, "https://test.example/onboarding");
  assert.deepEqual(operations, [["create", "owner@example.com", "US", "connect-v2-account:seller"], ["persist", "acct_test"], ["link", "acct_test"]]);
});

test("converted owner and cart surfaces have no remaining statically visible User relation", () => {
  const report = auditUserIndirectAccess(process.cwd());
  const files = new Set([
    "src/app/api/stripe/connect/create/route.ts",
    "src/app/api/verification/apply/route.ts",
    "src/app/dashboard/onboarding/actions.ts",
    "src/app/dashboard/profile/page.tsx",
    "src/app/dashboard/verification/page.tsx",
    "src/app/api/cart/add/route.ts",
    "src/app/api/cart/update/route.ts",
    "src/app/api/cart/checkout/single/route.ts",
    "src/app/api/cart/checkout/single/resume/route.ts",
    "src/app/api/shipping/quote/route.ts",
    "src/lib/cartOwnerAccess.ts",
  ]);
  assert.deepEqual(report.relations.filter(({ query }) => files.has(query.file)), []);
  const ownerFiles = new Set([...files].filter((file) => !file.includes("/cart/") && !file.includes("/shipping/") && file !== "src/lib/cartOwnerAccess.ts"));
  assert.deepEqual(report.opaqueShapes.filter(({ query }) => ownerFiles.has(query.file)), []);
});

test("Connect rechecks the owner binding before issuing an onboarding link", async () => {
  for (const scenario of ["unchanged", "different shop", "unlinked", "changed during outage", "replaced", "version changed", "owner changed"]) {
    let reads = 0;
    let links = 0;
    const loaded = load("src/app/api/stripe/connect/create/route.ts", {
      "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk_owner" }) },
      "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "owner" }) },
      "@/lib/sellerStripePrivateAccess": {
        sellerStripeOwnerState: async () => {
          reads += 1;
          if (reads > 1 && scenario === "unlinked") return null;
          return { id: reads > 1 && scenario === "owner changed" ? "other" : "seller",
            stripeAccountId: reads > 1 && scenario === "replaced" ? "acct_2" : "acct_1",
            stripeAccountVersion: reads > 1 && scenario === "version changed" ? "unknown" : "v2",
            chargesEnabled: false };
        },
      },
      "@/lib/stripeWebhookMirror": {
        mirrorStripeChargesEnabled: async ({ expectedSellerId }) => {
          assert.equal(expectedSellerId, "seller");
          return scenario === "different shop" ? { matched: false } : { matched: true, sellerId: "seller", localAccountActive: true };
        },
      },
      "@/lib/serverErrorLogger": { logServerError() {} },
      "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
      "@/lib/requestBody": { readOptionalBoundedJson: async () => ({}) },
      "@/lib/internalReturnUrl": { safeInternalReturnUrl: () => null },
      "@/lib/stripeConnectV2": { isSupportedStripeConnectAccountVersion: version => version === "v2" },
      "@/lib/stripe": { stripe: {
        accounts: { retrieve: async () => {
          if (scenario === "changed during outage") throw new Error("offline");
          return { id: "acct_1", charges_enabled: true };
        } },
        accountLinks: { create: async () => { links += 1; return { url: "https://test.example/onboarding" }; } },
      } },
      "@/lib/appBaseUrl": { APP_BASE_URL: "https://app.example" },
      "@/lib/privateResponse": { privateJson: (body, init) => ({ ...body, status: init?.status ?? 200 }) },
      "@/lib/httpStatus": { HTTP_STATUS: { CONFLICT: 409, SERVICE_UNAVAILABLE: 503 } },
      "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
    });
    const result = await loaded.POST(new Request("https://app.example", { method: "POST", headers: { "X-Setup-Shop": "seller" } }));
    const failedVerification = scenario === "different shop" || scenario === "changed during outage";
    assert.equal(result.status, failedVerification ? 503 : scenario === "unchanged" ? 200 : 409, scenario);
    assert.equal(reads, failedVerification ? 1 : 2, scenario);
    assert.equal(links, scenario === "unchanged" ? 1 : 0);
  }
});
