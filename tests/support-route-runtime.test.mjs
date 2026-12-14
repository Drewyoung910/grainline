import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as support from "../src/lib/supportRequest.ts";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";

for (const path of ["src/app/api/support/route.ts", "src/app/api/legal/data-request/route.ts"]) {
  test(`${path}: invalid requests stop before persistence and valid email replies reach the requester`, async () => {
    const state = { sent: [], written: [] };
    const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
    const dependencies = {
      "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
      "@/lib/email": {
        sendRenderedEmail: async (email, options) => state.sent.push({ email, options }),
      },
      "@/lib/ratelimit": {
        getIP: () => "203.0.113.1",
        safeRateLimit: async () => ({ success: true, reset: 0 }),
        rateLimitResponse: () => new Response(null, { status: 429 }),
      },
      "@/lib/requestBody": {
        readBoundedJson: req => req.json(),
        isRequestBodyTooLargeError: () => false,
        isInvalidJsonBodyError: () => false,
      },
      "@/lib/supportRequest": support,
      "@/lib/supportRequestAccess": {
        submitSupportRequest: async (request) => {
          state.written.push(request);
          return { id: "request", slaDueAt: new Date(0), emailDeliveryToken: "token" };
        },
        recordSupportRequestDelivery: async () => true,
      },
      "@/lib/privateResponse": {
        privateJson: (json, init) => Response.json(json, init),
        privateResponse: (response) => response,
      },
      "@/lib/httpStatus": { HTTP_STATUS },
      "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
    };
    const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const exports = {};
    vm.runInNewContext(javascript, {
      exports, Response, Date, console,
      require: (name) => dependencies[name] ?? stub(),
    }, { filename: path });
    const post = (message, email = "alice@example.com") => exports.POST(new Request("https://example.test/x", {
      method: "POST", body: JSON.stringify({ message, email }),
    }));
    for (const invalid of [
      ["📦".repeat(5)], ["<b>📦</b>".repeat(9)], ["a".repeat(4001)],
      ["Please help with my order", "a".repeat(244) + "@example.com"],
    ]) {
      const reply = await post(...invalid);
      assert.equal(reply.status, HTTP_STATUS.BAD_REQUEST);
      assert.ok((await reply.json()).error);
    }
    assert.deepEqual(state.written, []);
    assert.deepEqual(state.sent, []);
    const response = await post("📦".repeat(10));
    assert.equal(state.written[0].message, "📦".repeat(10));
    assert.equal(state.written[0].kind, path.includes("legal") ? "data_request" : "support");
    assert.equal(response.status, HTTP_STATUS.ACCEPTED);
    assert.equal(state.sent[0].options.replyTo, "alice@example.com");
  });
}
