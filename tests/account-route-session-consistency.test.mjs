import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";

const exportRoutePath = "src/app/api/account/export/route.ts";

function exportFixture({ sessionClerkId = "clerk", resolvedClerkId = "clerk" } = {}) {
  const state = { rateLimits: 0, downloads: 0, audits: 0 };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    "@sentry/nextjs": { captureMessage: () => undefined },
    "@clerk/nextjs/server": {
      auth: async () => ({ userId: sessionClerkId, factorVerificationAge: [0, 0] }),
      reverificationErrorResponse: () => Response.json({}, { status: 403 }),
    },
    "@/lib/ensureUser": {
      ensureUser: async () => ({ id: "db-user", clerkId: resolvedClerkId }),
      isAccountAccessError: () => false,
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
    download: () => exports.POST(new Request("https://example.test/api/account/export", {
      method: "POST",
    })),
  };
}

test("account export refuses an inconsistent local user before any account work", async () => {
  const subject = exportFixture({ resolvedClerkId: "different-clerk-account" });
  const response = await subject.download();

  assert.equal(response.status, HTTP_STATUS.UNAUTHORIZED);
  assert.deepEqual(subject.state, { rateLimits: 0, downloads: 0, audits: 0 });
});

test("account export reaches the existing rate limit for a consistent local user", async () => {
  const subject = exportFixture();
  const response = await subject.download();

  assert.equal(response.status, HTTP_STATUS.TOO_MANY_REQUESTS);
  assert.deepEqual(subject.state, { rateLimits: 1, downloads: 0, audits: 0 });
});
