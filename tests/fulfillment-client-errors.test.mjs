import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";

const require = createRequire(import.meta.url);
function route(result, endpoint = "fulfillment") {
  const path = `src/app/api/orders/[id]/${endpoint}/route.ts`;
  const state = { finalized: [], logged: 0 };
  const stub = () => new Proxy(function () {}, {
    get: (_target, key) => (key === "then" ? undefined : stub()),
    apply: () => undefined,
  });
  const dependencies = {
    zod: require("zod"),
    "next/server": { NextResponse: { redirect: () => new Response(null, { status: 303 }) } },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "maker" }), isAccountAccessError: () => false },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true, reset: 0 }) },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
    "@/lib/requestBody": {
      readOptionalBoundedJson: (request) => request.json(),
      assertKnownContentLengthUnder() {},
      isRequestBodyTooLargeError: () => false,
      isMissingContentLengthError: () => false,
      isInvalidContentLengthError: () => false,
    },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/httpStatus": { HTTP_STATUS },
    "@/lib/appBaseUrl": { APP_BASE_URL: "https://example.test" },
    "@/lib/sanitize": { sanitizeText: (text) => text, normalizeFormLineBreaks: (text) => text },
    "@/lib/serverErrorLogger": {
      logServerError: () => {
        state.logged += 1;
      },
    },
    "@/lib/orderFulfillmentAuthority": {
      updateSellerOrderNotes: async () => ({ outcome: "changed", orderId: "order", notesVersion: "b".repeat(64), sellerNotes: "packed" }),
    },
    "@/lib/orderLabelAuthority": { sellerLabelPreflight: async () => result },
    "@/lib/orderFulfillmentFinalization": {
      finalizeBuyerOrderReceipt: async () => result,
      finalizeSellerOrderFulfillment: async (input) => {
        state.finalized.push(input);
        return result ?? { outcome: "changed", orderId: input.orderId, action: input.action };
      },
    },
  };
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports, Response, URL, Object, Set, console,
    require: (name) => dependencies[name] ?? stub(),
  }, { filename: path });
  const params = { params: Promise.resolve({ id: "order" }) };
  return {
    state,
    postJson: (body, headers = {}) => exports.POST(new Request("https://example.test/f", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }), params),
    postText: () => exports.POST(new Request("https://example.test/f", {
      method: "POST",
      headers: { "content-type": "text/plain", "content-length": "5" },
      body: "hello",
    }), params),
  };
}

for (const endpoint of ["fulfillment", "confirm-delivery", "label"]) {
  test(`${endpoint} explains a refund hold without declaring payment complete or suggesting a retry`, async () => {
    const subject = route({ outcome: "conflict", reason: "refunded" }, endpoint);
    const response = await subject.postJson(endpoint === "fulfillment" ? { action: "ready_for_pickup" } : {});
    assert.equal(response.status, endpoint === "label" ? 409 : 400);
    const { error } = await response.json();
    assert.match(error, /refund status/i);
    assert.doesNotMatch(error, /refunded orders|try again/i);
    assert.equal(response.headers.get("X-Grainline-Receipt"), null);
    assert.equal(subject.state.logged, 0);
  });
}

for (const [endpoint, body] of [
  ["fulfillment", { action: "ready_for_pickup" }],
  ["fulfillment", { action: "shipped", trackingCarrier: "UPS", trackingNumber: "TRACK123" }],
  ["label", {}],
]) {
  test(`${body.action ?? endpoint} explains a payment hold without assuming an open dispute`, async () => {
    const subject = route({ outcome: "conflict", reason: "open_dispute" }, endpoint);
    const response = await subject.postJson(body, { "X-Grainline-Receipt": "1" });
    assert.equal(response.status, 409);
    const { error } = await response.json();
    assert.match(error, /Contact support to check for a bank inquiry or dispute/);
    assert.doesNotMatch(error, /open (?:Stripe |payment )?dispute|resolve|try again/i);
    assert.equal(response.headers.get("X-Grainline-Receipt"), null);
    assert.equal(subject.state.logged, 0);
  });
}

test("manual tracking waits for an active label purchase without issuing a success receipt", async () => {
  const subject = route({ outcome: "conflict", reason: "label_claim_active" });
  const response = await subject.postJson({
    action: "shipped", trackingCarrier: "USPS", trackingNumber: "MANUAL123",
  });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /label purchase.*contact support/i);
  assert.equal(response.headers.get("X-Grainline-Receipt"), null);
  assert.equal(subject.state.logged, 0);
});

test("tracking on a pickup step is the client's mistake, not a server error", async () => {
  const subject = route();
  const response = await subject.postJson({
    action: "ready_for_pickup", trackingCarrier: "UPS", trackingNumber: "1Z999AA10123456784",
  });
  assert.equal(response.status, 400);
  assert.equal(subject.state.finalized.length, 0);
});

test("a body the route cannot read is a 415, not a server error", async () => {
  const subject = route();
  const response = await subject.postText();
  assert.equal(response.status, 415);
  assert.equal(subject.state.logged, 0);
});

test("an ordinary pickup step still goes through", async () => {
  const subject = route();
  const response = await subject.postJson({ action: "ready_for_pickup" });
  assert.equal(response.status, 303);
  assert.equal(subject.state.finalized.length, 1);
});

test("interactive fulfillment gets the exact updated order and action, notes redirect only without the receipt header", async () => {
  const subject = route();
  const header = { "X-Grainline-Receipt": "1" };
  for (const action of ["ready_for_pickup", "shipped"]) {
    const response = await subject.postJson(action === "shipped"
      ? { action, trackingCarrier: "UPS", trackingNumber: "1Z999AA10123456784" } : { action }, header);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, orderId: "order", action, packageId: null });
  }
  const payload = { action: "edit_notes", notesVersion: "a".repeat(64), noteEntry: "packed" };
  const notes = await subject.postJson(payload, header);
  assert.equal(notes.status, 200);
  assert.deepEqual(await notes.json(), {
    ok: true, orderId: "order", action: "edit_notes", notesVersion: "b".repeat(64), sellerNotes: "packed",
  });
  assert.equal((await subject.postJson(payload)).status, 303);
  assert.equal((await subject.postJson({ action: "update_notes", sellerNotes: "packed" }, header)).status, 409);
  assert.equal(subject.state.finalized.length, 2);
});

test("fulfillment refuses mixed notes without recording shipment or pickup", async () => {
  const subject = route();
  for (const base of [
    { action: "ready_for_pickup" },
    { action: "shipped", trackingCarrier: "UPS", trackingNumber: "1Z999AA10123456784" },
  ]) {
    for (const change of [{ sellerNotes: "draft" }, { sellerNotes: null }, { noteEntry: "draft" }, { notesVersion: "a".repeat(64) }]) {
      const response = await subject.postJson({ ...base, ...change });
      assert.equal(response.status, 400);
      assert.equal(subject.state.finalized.length, 0);
    }
  }
});

test("buyer receipt on a payment hold explains where to get help without assuming an open dispute", async () => {
  const subject = route({ outcome: "conflict", reason: "open_dispute" }, "confirm-delivery");
  const response = await subject.postJson({});
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    error: "You can’t confirm receipt here. Contact support to check for a bank inquiry or dispute.",
  });
  assert.equal(response.headers.get("Location"), null);
  assert.equal(subject.state.logged, 0);
});
