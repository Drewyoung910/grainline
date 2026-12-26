import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const path = "src/app/api/email/unsubscribe/route.ts";

// The real route with its ports stubbed. Nothing here exercises the database.
function fixture({ validToken = true, superseded = false, ipLimited = false, changedDuringSave = false } = {}) {
  const state = { ipChecks: 0, unsubscribed: [] };
  class StaleUnsubscribeTokenError extends Error {}
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    zod: require("zod"),
    "next/server": { NextResponse: Response, NextRequest: Request },
    "@/lib/unsubscribe": {
      StaleUnsubscribeTokenError,
      unsubscribeEmail: async (email) => {
        if (changedDuringSave) throw new StaleUnsubscribeTokenError();
        state.unsubscribed.push(email);
        return { ok: true };
      },
      unsubscribeTokenSuperseded: async () => superseded,
      verifyUnsubscribeToken: () => validToken,
    },
    "@/lib/ratelimit": {
      getIP: () => "203.0.113.1",
      rateLimitResponse: () => new Response(null, { status: 429 }),
      unsubscribeRatelimit: "ip",
      unsubscribeEmailRatelimit: "address",
      safeRateLimit: async (limiter) => {
        if (limiter === "ip") {
          state.ipChecks += 1;
          return { success: !ipLimited, reset: 0 };
        }
        return { success: true, reset: 0 };
      },
    },
    "@/lib/security": { logSecurityEvent: () => {} },
    "@/lib/privacyTelemetry": { hashEmailForTelemetry: () => "hash" },
    "@/lib/requestBody": {
      isRequestBodyTooLargeError: () => false,
      readBoundedText: () => "",
      readOptionalBoundedJson: async () => null,
    },
    "@/lib/serverErrorLogger": { logServerError: () => {} },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/httpStatus": {
      HTTP_STATUS: {
        OK: 200, BAD_REQUEST: 400, FORBIDDEN: 403, PAYLOAD_TOO_LARGE: 413,
        TOO_MANY_REQUESTS: 429, INTERNAL_SERVER_ERROR: 500,
      },
    },
  };
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports, Response, URL, URLSearchParams, encodeURIComponent,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: path });
  return { state, exports };
}

const url = (extra = "") =>
  `https://example.test/api/email/unsubscribe?email=a%40example.com&token=t&issuedAt=1${extra}`;

test("a valid one-click POST from a busy mail provider IP is not stopped by the IP limit", async () => {
  const subject = fixture({ ipLimited: true });
  const response = await subject.exports.POST(new Request(url(), { method: "POST" }));
  assert.equal(response.status, 200);
  assert.deepEqual(subject.state.unsubscribed, ["a@example.com"]);
  assert.equal(subject.state.ipChecks, 0);
});

test("an invalid token still counts against the IP limit", async () => {
  const subject = fixture({ validToken: false, ipLimited: true });
  const response = await subject.exports.POST(new Request(url(), { method: "POST" }));
  assert.equal(response.status, 429);
  assert.deepEqual(subject.state.unsubscribed, []);
});

test("the confirmation page still counts against the IP limit", async () => {
  const subject = fixture({ ipLimited: true });
  const response = await subject.exports.GET(new Request(url()));
  assert.equal(response.status, 429);
});

test("a link replaced by a later opt-in sends the person to their settings", async () => {
  const subject = fixture({ superseded: true });
  const response = await subject.exports.GET(new Request(url()));
  assert.equal(response.status, 400);
  const html = await response.text();
  assert.match(html, /href="\/account\/settings"/);
  assert.doesNotMatch(html, /invalid or has expired/);
});

for (const [reason, method, options] of [
  ["outdated", "GET", { superseded: true }],
  ["expired", "GET", { validToken: false }],
  ["replaced before submission", "POST", { superseded: true }],
  ["replaced during submission", "POST", { changedDuringSave: true }],
]) {
  test(`a newsletter link that is ${reason} shows a guest how to opt out`, async () => {
    const subject = fixture(options);
    const response = await subject.exports[method](new Request(url("&response=html"), { method }));
    assert.equal(response.status, 400);
    const html = await response.text();
    assert.match(html, /newsletter/i);
    assert.match(html, /href="mailto:privacy@thegrainline\.com"/);
    assert.doesNotMatch(html, /<form|token=|a@example|You.re unsubscribed/i);
    assert.deepEqual(subject.state.unsubscribed, []);
  });
}

test("one-click errors remain generic and never return browser instructions", async () => {
  for (const options of [{ superseded: true }, { validToken: false }, { changedDuringSave: true }]) {
    const subject = fixture(options);
    const response = await subject.exports.POST(new Request(url(), { method: "POST" }));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { ok: false, error: "Invalid unsubscribe link" });
    assert.deepEqual(subject.state.unsubscribed, []);
  }
});
