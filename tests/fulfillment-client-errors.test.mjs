import * as tracking from "../src/lib/carrierTracking.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";

const require = createRequire(import.meta.url);
const path = "src/app/api/orders/[id]/fulfillment/route.ts";

function route(result = { outcome: "ok" }, buyer = false) {
  const state = { finalized: [], logged: 0 };
  const stub = () => new Proxy(function () {}, {
    get: (_target, key) => (key === "then" ? undefined : stub()),
    apply: () => undefined,
  });
  const dependencies = {
    "@/lib/carrierTracking": tracking,
    zod: require("zod"),
    "@/lib/shipping-token": { PACKAGE_FULFILLMENT: true },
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
    "@/lib/sanitize": { sanitizeText: (text) => text, truncateText: (text) => text },
    "@/lib/serverErrorLogger": {
      logServerError: () => {
        state.logged += 1;
      },
    },
    "@/lib/orderFulfillmentAuthority": {
      updateSellerOrderNotes: async () => ({ outcome: "ok" }),
    },
    "@/lib/orderFulfillmentFinalization": {
      finalizeBuyerOrderReceipt: async () => result,
      finalizeSellerOrderFulfillment: async (input) => {
        state.finalized.push(input);
        return result;
      },
    },
  };
  const javascript = ts.transpileModule(readFileSync(buyer ? path.replace("fulfillment", "confirm-delivery") : path, "utf8"), {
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

test("a refund hold is a conflict, with no promise of settlement to either participant", async () => {
  for (const buyer of [true, false]) {
    const subject = route({ outcome: "conflict", reason: "refunded" }, buyer);
    const res = await subject.postJson(buyer ? {} : { action: "ready_for_pickup" });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /Check the refund status/);
  }
});

test("manual tracking conflicts explain the active label purchase and avoid a success redirect", async () => {
  const subject = route({ outcome: "conflict", reason: "label_claim_active" });
  const response = await subject.postJson({
    action: "shipped", trackingCarrier: "USPS", trackingNumber: "MANUAL123",
  });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /label purchase.*contact support/i);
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

test("outside replacement tracking must explicitly target a shipment package", async () => {
  const subject = route({ outcome: "package_recorded" });
  const packageId = "2bb37910-32f7-468a-b85a-c578517feaba";
  const input = { action: "replace_tracking", trackingNumber: "NEW123", trackingCarrier: "UPS" };
  assert.equal((await subject.postJson(input)).status, 400);
  assert.equal((await subject.postJson({ ...input, packageId, trackingNumber: "" })).status, 400);
  assert.equal((await subject.postJson({ action: "ready_for_pickup", packageId })).status, 400);
  assert.equal(subject.state.finalized.length, 0);
  assert.equal((await subject.postJson({ ...input, packageId })).status, 303);
  assert.equal(subject.state.finalized[0].replacement, true);
  assert.equal(subject.state.finalized[0].packageId, packageId);
});

test("a changed package prompts a status and tracking check without diagnosing a duplicate", async () => {
  const subject = route({ outcome: "conflict", reason: "state_changed" });
  for (const action of ["shipped", "replace_tracking"]) {
    const input = { action, packageId: "2bb37910-32f7-468a-b85a-c578517feaba", trackingCarrier: "UPS", trackingNumber: "TRACK123" };
    const res = await subject.postJson(input);
    assert.equal(res.status, 409);
    const { error } = await res.json();
    assert.match(error, /refresh/i);
    assert.match(error, /tracking number/i);
    assert.doesNotMatch(error, /TRACK123/);
  }
  assert.doesNotMatch((await (await subject.postJson({ action: "ready_for_pickup" })).json()).error, /tracking/i);
});

test("opt-in order confirmations bind package, replacement and receipt while old clients keep 303", async () => {
  const headers = { "X-Grainline-Receipt": "1" };
  const packageId = "2bb37910-32f7-468a-b85a-c578517feaba";
  for (const action of ["shipped", "replace_tracking", "ready_for_pickup"]) {
    const box = action !== "ready_for_pickup";
    const input = box ? { action, packageId, trackingCarrier: "UPS", trackingNumber: "TRACK123" } : { action };
    const subject = route({ outcome: box ? "package_recorded" : "changed", orderId: "order", packageId });
    assert.deepEqual(await (await subject.postJson(input, headers)).json(),
      { ok: true, orderId: "order", action, packageId: box ? packageId : null });
    assert.equal((await subject.postJson(input)).status, 303);
    assert.equal((await route({ outcome: "conflict", reason: "state_changed" }).postJson(input, headers)).status, 409);
  }
  for (const action of ["delivered", "picked_up"]) {
    const buyer = route({ outcome: "changed", orderId: "order", action, auditLogId: "private" }, true);
    assert.deepEqual(await (await buyer.postJson({}, headers)).json(), { ok: true, orderId: "order", action });
    assert.equal((await buyer.postJson({})).status, 303);
  }
});

test("requesting a receipt never lets a maker mark an order delivered or collected", async () => {
  const seller = route();
  for (const action of ["delivered", "picked_up"]) {
    const response = await seller.postJson({ action }, { "X-Grainline-Receipt": "1" });
    assert.equal(response.status, 400);
  }
  assert.deepEqual(seller.state.finalized, []);
});

test("manual tracking explains format errors before finalization and accepts both length bounds", async () => {
  const subject = route();
  const input = { action: "shipped", trackingCarrier: "UPS" };
  for (const trackingNumber of ["BOX0", "-1234", "AB/123"]) {
    const reply = await subject.postJson({ ...input, trackingNumber });
    assert.equal(reply.status, 400);
    assert.match((await reply.json()).error, /5.{1,4}100 characters/);
  }
  assert.equal(subject.state.finalized.length, 0);
  for (const trackingNumber of ["A1- 2", "9".repeat(100)]) {
    await subject.postJson({ ...input, trackingNumber });
    assert.equal(subject.state.finalized.at(-1).trackingNumber, trackingNumber);
  }
});

test("a mismatched delivery method points to support instead of repeating a handoff", async () => {
  const subject = route({ outcome: "conflict", reason: "method_mismatch" });
  const response = await subject.postJson({ action: "ready_for_pickup" });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /delivery method.*contact support/i);
  assert.equal(subject.state.logged, 0);
});
