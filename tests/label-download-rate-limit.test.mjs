import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as shippoRateEvidence from "../src/lib/shippoRateEvidence.ts";
import * as shippingQuoteState from "../src/lib/shippingQuoteState.ts";
import { normalizeShippoRateCurrency } from "../src/lib/shippo.ts";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";

const require = createRequire(import.meta.url);
const path = "src/app/api/orders/[id]/label/route.ts";

const fullRate = { object_id: "rate", amount: "5.00", currency: "USD" };

function fixture({ recheck, transactionId = "tx", rateObjectId = "rate", limited, packages = false, rate = fullRate, evidence = fullRate }) {
  const state = { shippoCalls: 0, proofs: 0 };
  const downloadLimiter = { name: "download" };
  const stub = () => new Proxy(function () {}, { get: () => stub(), apply: () => undefined });
  const dependencies = {
    "@/lib/shipping-token": { PACKAGE_FULFILLMENT: packages },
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
        (state.inputs ??= []).push({ ...input });
        state.proofs += 1;
        if (state.proofs > 1 && recheck) return recheck;
        return {
          outcome: "ready", orderId: "order", transactionId, rateObjectId, amountCents: 500, currency: "usd",
        };
      },
      isValidProviderLabelUrl: () => true,
    },
    "@/lib/shippo": {
      shippoRequest: async (path) => {
        state.shippoCalls += 1;
        if (path === "/rates/rate") return evidence;
        assert.equal(path, "/transactions/tx");
        return {
          status: "SUCCESS", test: true, object_id: "tx", label_url: "https://labels.example/label.pdf",
          rate,
        };
      },
      normalizeShippoRateCurrency,
      shippoCredentialTestMode: () => true,
    },
    "@/lib/shippoRateEvidence": shippoRateEvidence,
    "@/lib/shippingQuoteState": shippingQuoteState,
  };
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports, Response, URL, console,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: path });
  return {
    state,
    download: (query = "") => exports.GET(
      new Request("https://example.test/api/orders/order/label" + query),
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
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.equal(response.headers.get("location"), "https://labels.example/label.pdf");
  assert.equal(subject.state.shippoCalls, 1);
});

test("download refuses unlinked or contradictory evidence even if the expected rate still exists", async () => {
  for (const rate of [
    { ...fullRate, object_id: "different" }, null, {}, "/transactions/rate",
    "https://unrelated.example/rates/rate/", { ...fullRate, test: false },
    { object_id: "rate", amount: "270.00" }, { object_id: "rate", currency: "CAD" },
  ]) {
    const subject = fixture({ rate });
    const response = await subject.download();
    assert.equal(response.status, 502, JSON.stringify(rate));
    assert.equal(response.headers.get("location"), null);
    assert.equal(subject.state.shippoCalls, 1);
  }
});

test("download accepts a matching reference only with verified rate details", async () => {
  for (const rate of ["rate", "/rates/rate/", "https://api.goshippo.com/rates/rate/", { object_id: "rate" }]) {
    const subject = fixture({ rate });
    assert.equal((await subject.download()).status, 302);
    assert.equal(subject.state.shippoCalls, 2);
  }
  for (const patch of [{ test: false }, { currency: "CAD" }, { amount: "61" }, { object_id: "other" }]) {
    const subject = fixture({ rate: "rate", evidence: { ...fullRate, ...patch } });
    assert.equal((await subject.download()).status, 502, JSON.stringify(patch));
  }
});

test("disabled, malformed and duplicate package links never fall through to an order label", async () => {
  const id = "fb905d43-0253-4764-b063-b019f38ce3f6";
  for (const [packages, query] of [[false, "?package=" + id], [true, "?package="], [true, "?package=x"],
    [true, "?package=" + id + "&package=" + id]]) {
    const f = fixture({ packages });
    assert.equal((await f.download(query)).status, 404);
    assert.equal(f.state.proofs, 0);
    assert.equal(f.state.shippoCalls, 0);
  }
});

test("a label revoked or replaced during Shippo lookup cannot redirect to the original PDF", async () => {
  const packageId = "fb905d43-0253-4764-b063-b019f38ce3f6";
  const proof = { outcome: "ready", orderId: "order", transactionId: "tx", rateObjectId: "rate", amountCents: 500, currency: "usd" };
  for (const patch of [{ outcome: "unauthorized" }, { outcome: "conflict", reason: "label_unavailable" },
    { transactionId: "new" }, { rateObjectId: "changed" }, { amountCents: 600 }, { currency: "cad" }, { orderId: "other" }, {}]) {
    const subject = fixture({ packages: true, rate: "rate", recheck: { ...proof, ...patch } });
    const result = await subject.download("?package=" + packageId);
    const input = { actorUserId: "maker", orderId: "order", packageId };
    assert.deepEqual(subject.state.inputs, [input, input]);
    assert.equal(subject.state.shippoCalls, 2);
    assert.equal(result.status, Object.keys(patch).length ? 404 : 302);
    assert.equal(result.headers.has("location"), result.status === 302);
  }
});

test("unusable stored transaction and rate IDs never start a carrier download", async () => {
  for (const value of [".", "..", " tx "]) {
    for (const input of [{ transactionId: value }, { rateObjectId: value }]) {
      const subject = fixture(input);
      assert.equal((await subject.download()).status, 404);
      assert.equal(subject.state.shippoCalls, 0);
    }
  }
});
