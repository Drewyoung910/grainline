import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as renderedAccount from "../src/lib/renderedAccountPrecondition.ts";
import { beforeBreadcrumb, beforeSend } from "../src/lib/sentryFilter.ts";

const require = createRequire(import.meta.url);
const path = "src/app/api/users/[id]/report/route.ts";

// Actual route with isolated ports.
async function report(reason, outcome = "accepted", viewer = "clerk") {
  const state = { reports: 0, emails: [], alerts: [] };
  const crumb = beforeBreadcrumb({ category: "console", message: "provider details 555-0102" });
  let processEvent = (event) => event;
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    zod: require("zod"),
    "@sentry/nextjs": {
      withScope: (run) => {
        const original = processEvent;
        try {
          run({ addEventProcessor: (process) => { processEvent = process; } });
        } finally {
          processEvent = original;
        }
      },
      captureMessage: (message, context) => state.alerts.push(processEvent({ message, ...context, breadcrumbs: [crumb] })),
      captureException: (error, context) => state.alerts.push({ error: error.message, ...context }),
    },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/renderedAccountPrecondition": renderedAccount,
    "@/lib/userReportAccess": {
      USER_REPORT_TARGET_TYPES: [
        "LISTING",
        "MESSAGE_THREAD",
        "REVIEW",
        "BLOG_COMMENT",
        "SELLER_PROFILE",
      ],
      createUserReport: async () => {
        state.reports += 1;
        return { reportId: "report" };
      },
    },
    "@/lib/ensureUser": { ensureUser: async () => ({ id: "reporter" }) },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
    "@/lib/userRelationshipAccess": { userRelationshipTargetState: async () => ({ deletedAt: null }) },
    "@/lib/requestBody": {
      readBoundedJson: (request) => request.json(),
      isRequestBodyTooLargeError: () => false,
      isInvalidJsonBodyError: () => false,
    },
    "@/lib/textLength": { codePointLength: (text) => [...text].length },
    "@/lib/sanitize": { sanitizeText: (text) => text, truncateText: (text) => text },
    "@/lib/emailBaseUrl": { EMAIL_APP_URL: "https://grainline.test" },
    "@/lib/email": {
      sendRenderedEmail: async (email, options) => {
        state.emails.push(email);
        state.mailOptions = options;
        if (outcome === "rejected") throw new Error("provider details 555-0102");
        return outcome === "unconfirmed" ? null : "message-id";
      },
    },
  };
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports, Response,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: path });
  const response = await exports.POST(
    new Request("https://example.test/api/users/reported/report", {
      method: "POST",
      headers: viewer ? { [renderedAccount.RENDERED_ACCOUNT_HEADER]: viewer } : {},
      body: JSON.stringify({ reason, details: "private report details" }),
    }),
    { params: Promise.resolve({ id: "reported" }) },
  );
  return { status: response.status, ...state };
}

test("a stale or missing viewer cannot send report details under the current account", async () => {
  for (const viewer of ["another", null]) {
    const result = await report("HARASSMENT", "accepted", viewer);
    assert.equal(result.reports, 0);
    assert.deepEqual(result.emails, []);
    assert.deepEqual(result.alerts, []);
    assert.equal(result.status, 409);
  }
});

test("a harassment or inappropriate report emails abuse@ without its details", async () => {
  for (const reason of ["HARASSMENT", "INAPPROPRIATE"]) {
    const result = await report(reason);
    assert.equal(result.status, 200);
    assert.equal(result.reports, 1);
    assert.equal(result.emails.length, 1);
    assert.equal(result.mailOptions, undefined);
    assert.deepEqual(result.alerts, []);
    assert.equal(result.emails[0].to, "abuse@thegrainline.com");
    assert.match(result.emails[0].html, /grainline\.test\/admin\/reports/);
    assert.doesNotMatch(result.emails[0].html, /private report details/);
  }
});

test("other reasons do not send mail", async () => {
  for (const reason of ["SPAM", "FAKE_LISTING", "OTHER"]) {
    const result = await report(reason);
    assert.equal(result.status, 200);
    assert.equal(result.emails.length, 0);
    assert.deepEqual(result.alerts, []);
  }
});

for (const outcome of ["unconfirmed", "rejected"]) {
  test(`${outcome} staff email warns once without failing the report or forwarding provider text`, async () => {
    const result = await report("HARASSMENT", outcome);
    assert.equal(result.status, 200);
    assert.equal(result.reports, 1);
    assert.equal(result.emails.length, 1);
    assert.equal(result.mailOptions, undefined);
    assert.equal(result.alerts.length, 1);
    const event = beforeSend(result.alerts[0]);
    assert.equal(event.level, "warning");
    assert.equal(event.tags.source, "user_report_staff_email");
    assert.equal(event.extra.reportId, "report");
    assert.deepEqual(Array.from(event.breadcrumbs ?? []), []);
    assert.doesNotMatch(JSON.stringify(event), /provider details|555-0102|private report details/);
  });
}
