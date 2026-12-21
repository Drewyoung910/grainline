import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";
import * as shippoRateEvidence from "../src/lib/shippoRateEvidence.ts";

const require = createRequire(import.meta.url);
const path = "src/app/api/orders/[id]/label/route.ts";

function fixture({ limited, recheck }) {
  const state = { shippoCalls: 0, proofs: 0 };
  const downloadLimiter = { name: "download" };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    zod: require("zod"),
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "maker" }), isAccountAccessError: () => false },
    "@/lib/httpStatus": { HTTP_STATUS },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/ratelimit": {
      labelDownloadRatelimit: downloadLimiter,
      labelPurchaseRatelimit: {},
      safeRateLimit: async (limiter) => ({
        success: !(limited && limiter === downloadLimiter),
        reset: 0,
      }),
      rateLimitResponse: (_reset, message) => Response.json({ error: message }, { status: 429 }),
    },
    "@/lib/orderLabelAuthority": {
      sellerLabelDownload: async input => {
        assert.equal(input.actorUserId, 'maker');
        assert.equal(input.orderId, 'order');
        state.proofs += 1;
        if (state.proofs > 1 && recheck) return recheck;
        return {
          outcome: "ready", orderId: "order", transactionId: "tx", rateObjectId: "rate", amountCents: 500, currency: "usd",
        };
      },
      isValidProviderLabelUrl: () => true,
    },
    "@/lib/shippo": {
      shippoRequest: async () => {
        state.shippoCalls += 1;
        return {
          status: "SUCCESS", test: true, object_id: "tx", label_url: "https://labels.example/label.pdf",
          rate: { object_id: "rate", amount: "5.00", currency: "USD" },
        };
      },
      normalizeShippoRateCurrency: (value) => value.toLowerCase(),
      shippoCredentialTestMode: () => true,
    },
    "@/lib/shippoRateEvidence": shippoRateEvidence,
    "@/lib/shippingQuoteState": { safeProviderShippingCents: () => 500 },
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
    download: () => exports.GET(
      new Request("https://example.test/api/orders/order/label"),
      { params: Promise.resolve({ id: "order" }) },
    ),
  };
}

test("a maker over the download limit spends no Shippo calls", async () => {
  const subject = fixture({ limited: true });
  const response = await subject.download();
  assert.equal(response.status, 429);
  assert.equal(subject.state.shippoCalls, 0);
});

test("an ordinary download still redirects to the label", async () => {
  const subject = fixture({ limited: false });
  const response = await subject.download();
  assert.equal(response.status, 302);
  assert.equal(subject.state.proofs, 2);
  assert.equal(response.headers.get("location"), "https://labels.example/label.pdf");
  assert.equal(subject.state.shippoCalls, 1);
});

test("a hold or changed label during carrier retrieval prevents a stale redirect", async () => {
  const issued = { outcome: "ready", orderId: "order", transactionId: "tx", rateObjectId: "rate", amountCents: 500, currency: "usd" };
  for (const recheck of [
    { outcome: "unauthorized" }, { outcome: "conflict", reason: "label_unavailable" },
    { ...issued, transactionId: "replacement" }, { ...issued, rateObjectId: "other" },
    { ...issued, amountCents: 501 }, { ...issued, currency: "cad" },
  ]) {
    const subject = fixture({ recheck });
    const response = await subject.download();
    assert.equal(response.status, 404);
    assert.equal(response.headers.has("location"), false);
    assert.equal(subject.state.shippoCalls, 1);
    assert.equal(subject.state.proofs, 2);
  }
});
