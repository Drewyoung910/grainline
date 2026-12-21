import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";

const require = createRequire(import.meta.url);
const path = "src/app/api/account/delete/route.ts";
const accountDeletionPath = "src/lib/accountDeletion.ts";
const adminGuardPath = "src/lib/accountDeletionAdminGuard.ts";

function fixture({ role, clerkId = "clerk", viewerId = "clerk" }) {
  const state = {
    userResolutions: 0,
    rateLimits: 0,
    blockerReads: 0,
    locks: 0,
    clerkDeletes: 0,
    anonymized: 0,
  };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    zod: require("zod"),
    "@clerk/nextjs/server": {
      auth: async () => ({ userId: "clerk", factorVerificationAge: [0, 0] }),
      clerkClient: async () => ({ users: { deleteUser: async () => { state.clerkDeletes += 1; } } }),
      reverificationErrorResponse: () => Response.json({}, { status: 403 }),
    },
    "@/lib/ensureUser": {
      ensureUser: async () => {
        state.userResolutions += 1;
        return { id: "me", clerkId, role };
      },
    },
    "@/lib/renderedAccountPrecondition": {
      RENDERED_ACCOUNT_HEADER: "X-Grainline-Rendered-Account",
    },
    "@/lib/apiAccountAccess": { accountAccessErrorResponse: () => null },
    "@/lib/accountDeletion": {
      acquireAccountDeletionLock: async () => { state.locks += 1; return { key: "lock" }; },
      anonymizeUserAccount: async () => { state.anonymized += 1; return { ok: true }; },
      getAccountDeletionAdminRoleBlocker: (candidateRole) => candidateRole === "ADMIN" ? {
        code: "admin_role",
        count: 1,
        message: "Admin accounts can't be deleted here. Ask the site owner to remove your admin role first.",
      } : null,
      getAccountDeletionBlockers: async () => { state.blockerReads += 1; return []; },
      releaseAccountDeletionLock: async () => undefined,
    },
    "@/lib/accountDeletionSideEffects": { enqueueAccountDeletionLocalAnonymizeSideEffect: async () => "side-effect" },
    "@/lib/accountDeletionSideEffectDb": { getAccountDeletionSideEffectClient: () => ({}) },
    "@/lib/ratelimit": {
      accountDeletionRatelimit: {},
      safeRateLimit: async () => { state.rateLimits += 1; return { success: true, reset: 0 }; },
      rateLimitResponse: () => Response.json({}, { status: 429 }),
    },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/httpStatus": { HTTP_STATUS },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
    "@/lib/accountExportReverification": {
      ACCOUNT_DELETION_REVERIFICATION: {},
      hasFreshAccountDeletionSession: () => true,
    },
    "@/lib/requestBody": {
      readBoundedJson: (req) => req.json(),
      isRequestBodyTooLargeError: () => false,
      isInvalidJsonBodyError: () => false,
    },
  };
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports, Response, console,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: path });
  return {
    state,
    remove: () => {
      const headers = new Headers({ "content-type": "application/json" });
      if (viewerId !== null) headers.set("X-Grainline-Rendered-Account", viewerId);
      return exports.POST(new Request("https://example.test/api/account/delete", {
        method: "POST", headers, body: JSON.stringify({ confirmText: "DELETE" }),
      }));
    },
  };
}

test("a stale or missing rendered-account identity cannot begin account deletion", async () => {
  for (const viewerId of ["different-clerk-account", null]) {
    const subject = fixture({ role: "USER", viewerId });
    const response = await subject.remove();

    assert.equal(response.status, HTTP_STATUS.CONFLICT);
    assert.deepEqual(subject.state, {
      userResolutions: 0,
      rateLimits: 0,
      blockerReads: 0,
      locks: 0,
      clerkDeletes: 0,
      anonymized: 0,
    });
  }
});

test("an ADMIN cannot delete their own account from the settings page", async () => {
  const subject = fixture({ role: "ADMIN" });
  const response = await subject.remove();
  assert.equal(response.status, HTTP_STATUS.CONFLICT);
  const body = await response.json();
  assert.equal(body.blockers[0].code, "admin_role");
  assert.equal(subject.state.clerkDeletes, 0);
  assert.equal(subject.state.anonymized, 0);
});

test("an inconsistent account lookup cannot inspect or delete either account", async () => {
  const subject = fixture({ role: "USER", clerkId: "different-clerk-account" });
  const response = await subject.remove();

  assert.equal(response.status, HTTP_STATUS.UNAUTHORIZED);
  assert.deepEqual(subject.state, {
    userResolutions: 1,
    rateLimits: 0,
    blockerReads: 0,
    locks: 0,
    clerkDeletes: 0,
    anonymized: 0,
  });
});

test("an ordinary member can still delete their account", async () => {
  const subject = fixture({ role: "USER" });
  const response = await subject.remove();
  assert.equal(response.status, 200);
  assert.equal(subject.state.userResolutions, 1);
  assert.equal(subject.state.rateLimits, 1);
  assert.equal(subject.state.blockerReads, 1);
  assert.equal(subject.state.locks, 1);
  assert.equal(subject.state.clerkDeletes, 1);
});

test("the shared account-deletion guard rejects the exact current ADMIN", async () => {
  const javascript = ts.transpileModule(readFileSync(adminGuardPath, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports,
    require: (name) => {
      if (name === "@/lib/userIdentityAccess") {
        return {
          userClerkGate: async () => ({
            id: "me",
            role: "ADMIN",
            banned: false,
            deletedAt: null,
            termsAcceptedAt: null,
            termsVersion: null,
            ageAttestedAt: null,
          }),
        };
      }
      throw new Error(`Unexpected dependency: ${name}`);
    },
  }, { filename: adminGuardPath });

  await assert.rejects(
    exports.assertAccountDeletionUserNotAdmin({}, { userId: "me", clerkId: "clerk_me" }),
    /Admin accounts can't be deleted here/u,
  );
});

test("a queued LOCAL_ANONYMIZE for an ADMIN performs no provider or local side effect", async () => {
  const state = { guards: 0, stripeRejects: 0, reservationClaims: 0 };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    crypto: require("crypto"),
    "@prisma/client": require("@prisma/client"),
    "@sentry/nextjs": { captureException: () => undefined, captureMessage: () => undefined },
    "@/lib/db": { prisma: {} },
    "@/lib/accountDeletionAdminGuard": {
      getAccountDeletionAdminRoleBlocker: (role) => role === "ADMIN" ? {
        code: "admin_role", count: 1, message: "Admin accounts can't be deleted here.",
      } : null,
      assertAccountDeletionUserNotAdmin: async () => {
        state.guards += 1;
        throw new Error("Admin accounts can't be deleted here.");
      },
    },
    "@/lib/userIdentityAccess": { userClerkGate: async () => null },
    "@/lib/userAccountDeletionAccess": {
      getUserAccountDeletionPreflight: async () => ({
        userId: "me",
        clerkId: "clerk_me",
        deletedAt: null,
        sellerProfileId: "seller",
        stripeAccountId: "acct_admin",
        stripeAccountVersion: "v1",
        stripeControllerType: "standard",
      }),
    },
    "@/lib/accountDeletionSideEffects": {
      ACCOUNT_DELETION_SIDE_EFFECT_KIND: {
        LOCAL_ANONYMIZE: "LOCAL_ANONYMIZE",
        STRIPE_REJECT: "STRIPE_REJECT",
        MEDIA_DELETE: "MEDIA_DELETE",
        AUDIT_REDACT: "AUDIT_REDACT",
      },
      runAccountDeletionStripeRejectSideEffect: async () => {
        state.stripeRejects += 1;
        return true;
      },
    },
    "@/lib/checkoutStockReservationAuthority": {
      claimAccountCheckoutStockReservations: async () => {
        state.reservationClaims += 1;
        return [];
      },
    },
    "@/lib/ratelimit": {
      redis: {
        createScript: () => ({ eval: async () => 1 }),
        set: async () => "OK",
      },
    },
  };
  const javascript = ts.transpileModule(readFileSync(accountDeletionPath, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports,
    console,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: accountDeletionPath });

  await assert.rejects(
    exports.anonymizeUserAccount("me", {
      lock: { key: "account-delete:me", userId: "me", ownerToken: "owner" },
      sideEffectId: "local-effect",
      claimGeneration: 1n,
      claimToken: "00000000-0000-4000-8000-000000000001",
    }),
    /Admin accounts can't be deleted here/u,
  );
  assert.equal(state.guards, 1);
  assert.equal(state.stripeRejects, 0);
  assert.equal(state.reservationClaims, 0);
});

test("a role promoted after Stripe rejection performs no seller or checkout mutation", async () => {
  const state = {
    guards: 0,
    stripeRejects: 0,
    sellerMutations: 0,
    reservationClaims: 0,
  };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    crypto: require("crypto"),
    "@prisma/client": require("@prisma/client"),
    "@sentry/nextjs": { captureException: () => undefined, captureMessage: () => undefined },
    "@/lib/db": { prisma: {} },
    "@/lib/accountDeletionAdminGuard": {
      getAccountDeletionAdminRoleBlocker: () => null,
      assertAccountDeletionUserNotAdmin: async () => {
        state.guards += 1;
        if (state.guards === 2) throw new Error("Admin accounts can't be deleted here.");
      },
    },
    "@/lib/userIdentityAccess": { userClerkGate: async () => null },
    "@/lib/userAccountDeletionAccess": {
      getUserAccountDeletionPreflight: async () => ({
        userId: "me",
        clerkId: "clerk_me",
        deletedAt: null,
        sellerProfileId: "seller",
        stripeAccountId: "acct_promoted",
        stripeAccountVersion: "v1",
        stripeControllerType: "standard",
      }),
    },
    "@/lib/accountDeletionSideEffects": {
      ACCOUNT_DELETION_SIDE_EFFECT_KIND: {
        LOCAL_ANONYMIZE: "LOCAL_ANONYMIZE",
        STRIPE_REJECT: "STRIPE_REJECT",
        MEDIA_DELETE: "MEDIA_DELETE",
        AUDIT_REDACT: "AUDIT_REDACT",
      },
      runAccountDeletionStripeRejectSideEffect: async () => {
        state.stripeRejects += 1;
        return true;
      },
    },
    "@/lib/sellerAccountDeletionPrivateAccess": {
      pauseSellerForAccountDeletion: async () => {
        state.sellerMutations += 1;
      },
    },
    "@/lib/checkoutStockReservationAuthority": {
      claimAccountCheckoutStockReservations: async () => {
        state.reservationClaims += 1;
        return [];
      },
    },
    "@/lib/ratelimit": {
      redis: {
        createScript: () => ({ eval: async () => 1 }),
        set: async () => "OK",
      },
    },
  };
  const javascript = ts.transpileModule(readFileSync(accountDeletionPath, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports,
    console,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: accountDeletionPath });

  await assert.rejects(
    exports.anonymizeUserAccount("me", {
      lock: { key: "account-delete:me", userId: "me", ownerToken: "owner" },
      sideEffectId: "local-effect",
      claimGeneration: 1n,
      claimToken: "00000000-0000-4000-8000-000000000001",
    }),
    /Admin accounts can't be deleted here/u,
  );
  assert.equal(state.guards, 2);
  assert.equal(state.stripeRejects, 1);
  assert.equal(state.sellerMutations, 0);
  assert.equal(state.reservationClaims, 0);
});

test("a queued account deletion rechecks before side effects and while the User row is locked", () => {
  const deletion = readFileSync("src/lib/accountDeletion.ts", "utf8");
  const preflight = deletion.indexOf("const account = await getUserAccountDeletionPreflight(");
  const preEffectGuard = deletion.indexOf(
    "await assertAccountDeletionUserNotAdmin(prisma, {",
    preflight,
  );
  const stripeReject = deletion.indexOf("await runAccountDeletionStripeRejectSideEffect(", preEffectGuard);
  const preSellerGuard = deletion.indexOf(
    "await assertAccountDeletionUserNotAdmin(prisma, {",
    preEffectGuard + 1,
  );
  const sellerMutation = deletion.indexOf(
    "await disableSellerOrderabilityAfterStripeReject(",
    preSellerGuard,
  );
  const preCheckoutGuard = deletion.indexOf(
    "await assertAccountDeletionUserNotAdmin(prisma, {",
    preSellerGuard + 1,
  );
  const checkoutCleanup = deletion.indexOf(
    "await cleanupAccountCheckoutStockReservationsForDeletion(",
    preCheckoutGuard,
  );
  const snapshot = deletion.indexOf("const snapshot = await getUserAccountDeletionSnapshot(");
  const lockedGate = deletion.indexOf(
    "await assertAccountDeletionUserNotAdmin(tx, {",
    snapshot,
  );
  const finalization = deletion.indexOf("await finalizeUserAccountDeletion(", lockedGate);

  assert.notEqual(preflight, -1);
  assert.ok(preflight < preEffectGuard, "the claim-bound preflight must precede the ADMIN guard");
  assert.ok(preEffectGuard < stripeReject, "an ADMIN must be rejected before Stripe work");
  assert.ok(stripeReject < preSellerGuard, "the current role must be rechecked after Stripe work");
  assert.ok(preSellerGuard < sellerMutation, "an ADMIN must be rejected before seller mutation");
  assert.ok(sellerMutation < preCheckoutGuard, "the current role must be rechecked after seller mutation");
  assert.ok(preCheckoutGuard < checkoutCleanup, "an ADMIN must be rejected before checkout cleanup");
  assert.notEqual(snapshot, -1);
  assert.ok(snapshot < lockedGate, "the shared account guard must run after the locking snapshot");
  assert.ok(lockedGate < finalization, "an ADMIN must be rejected before anonymization finalizes");
});
