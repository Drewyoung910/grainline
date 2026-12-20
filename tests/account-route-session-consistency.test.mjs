import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";

const exportRoutePath = "src/app/api/account/export/route.ts";

function exportFixture({
  sessionClerkId = "clerk",
  resolvedClerkId = "clerk",
  viewerId = "clerk",
} = {}) {
  const state = { userResolutions: 0, rateLimits: 0, downloads: 0, audits: 0 };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    "@sentry/nextjs": { captureMessage: () => undefined },
    "@clerk/nextjs/server": {
      auth: async () => ({ userId: sessionClerkId, factorVerificationAge: [0, 0] }),
      reverificationErrorResponse: () => Response.json({}, { status: 403 }),
    },
    "@/lib/ensureUser": {
      ensureUser: async () => {
        state.userResolutions += 1;
        return { id: "db-user", clerkId: resolvedClerkId };
      },
      isAccountAccessError: () => false,
    },
    "@/lib/renderedAccountPrecondition": {
      RENDERED_ACCOUNT_HEADER: "X-Grainline-Rendered-Account",
    },
    "@/lib/ratelimit": {
      accountExportRatelimit: {},
      safeRateLimit: async () => {
        state.rateLimits += 1;
        return { success: false, reset: 0 };
      },
      rateLimitResponse: () => Response.json({}, { status: HTTP_STATUS.TOO_MANY_REQUESTS }),
    },
    "@/lib/accountExportFormat": {
      accountExportJsonResponse: () => {
        state.downloads += 1;
        return Response.json({});
      },
    },
    "@/lib/audit": {
      logUserAuditAction: async () => {
        state.audits += 1;
        return "audit";
      },
    },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
    "@/lib/accountExportReverification": {
      ACCOUNT_EXPORT_REVERIFICATION: {},
      hasFreshAccountExportSession: () => true,
    },
    "@/lib/serverErrorLogger": { logServerError: () => undefined },
    "@/lib/httpStatus": { HTTP_STATUS },
  };
  const javascript = ts.transpileModule(readFileSync(exportRoutePath, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports,
    Request,
    Response,
    console,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: exportRoutePath });
  return {
    state,
    download: () => {
      const headers = new Headers();
      if (viewerId !== null) headers.set("X-Grainline-Rendered-Account", viewerId);
      return exports.POST(new Request("https://example.test/api/account/export", {
        method: "POST",
        headers,
      }));
    },
  };
}

test("account export refuses a stale or missing rendered-account identity before account lookup", async () => {
  for (const viewerId of ["different-clerk-account", null]) {
    const subject = exportFixture({ viewerId });
    const response = await subject.download();

    assert.equal(response.status, HTTP_STATUS.CONFLICT);
    assert.deepEqual(subject.state, { userResolutions: 0, rateLimits: 0, downloads: 0, audits: 0 });
  }
});

test("account export refuses an inconsistent local user before export work", async () => {
  const subject = exportFixture({ resolvedClerkId: "different-clerk-account" });
  const response = await subject.download();

  assert.equal(response.status, HTTP_STATUS.UNAUTHORIZED);
  assert.deepEqual(subject.state, { userResolutions: 1, rateLimits: 0, downloads: 0, audits: 0 });
});

test("account export reaches the existing rate limit for a consistent local user", async () => {
  const subject = exportFixture();
  const response = await subject.download();

  assert.equal(response.status, HTTP_STATUS.TOO_MANY_REQUESTS);
  assert.deepEqual(subject.state, { userResolutions: 1, rateLimits: 1, downloads: 0, audits: 0 });
});

test("account settings clients bind actions and responses to the rendered account", () => {
  const settingsPage = readFileSync("src/app/account/settings/page.tsx", "utf8");
  const exportButton = readFileSync("src/components/AccountExportButton.tsx", "utf8");
  const deletionButton = readFileSync("src/components/AccountDeletionButton.tsx", "utf8");

  assert.match(settingsPage, /<AccountExportButton key=\{me\.clerkId\} viewerId=\{me\.clerkId\} \/>/);
  assert.match(settingsPage, /<AccountDeletionButton key=\{me\.clerkId\} viewerId=\{me\.clerkId\} \/>/);
  assert.match(exportButton, /\[RENDERED_ACCOUNT_HEADER\]: viewerId/);
  assert.match(exportButton, /clerk\.user\?\.id !== viewerId[\s\S]*downloadBlob\(result\.blob, result\.filename\)/);
  assert.match(deletionButton, /\[RENDERED_ACCOUNT_HEADER\]: viewerId/);
  assert.match(deletionButton, /activeUserId !== viewerId[\s\S]*deleteAccountWithReverification\(confirmText, viewerId\)/);
  assert.match(deletionButton, /clerk\.user && clerk\.user\.id !== viewerId[\s\S]*await signOut/);
});
