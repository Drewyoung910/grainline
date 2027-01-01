import assert from "node:assert/strict";
import test from "node:test";
import * as zod from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as sql from "../src/lib/prismaRawSqlError.ts";
import * as request from "../src/lib/requestBody.ts";
import * as state from "../src/lib/refundRouteState.ts";
import * as status from "../src/lib/httpStatus.ts";

async function refusal(resolution, code, stage = "finalize", expectedStatus = 409) {
  const calls = [];
  const error = code instanceof Error ? code : { name: "PrismaClientKnownRequestError", code: "P2010", clientVersion: "test", meta: { code } };
  const { POST } = loadWithStubs("src/app/api/cases/[id]/resolve/route.ts", {
    zod,
    "@clerk/nextjs/server": { auth: () => ({ userId: "staff" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: () => ({ id: "actor", role: "ADMIN" }) },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/privateResponse": { privateJson: (body, init) => Response.json(body, init) },
    "@/lib/requestBody": request, "@/lib/httpStatus": status,
    "@/lib/prismaRawSqlError": sql, "@/lib/refundRouteState": state,
    "@/lib/caseStaffResolutionAuthority": {
      prepareCaseStaffResolution() {
        calls.push("prepare");
        if (stage === "prepare") throw error;
        if (stage === "provider") return { resolution, action: "replay", status: "RECONCILIATION_REQUIRED" };
        return { resolution, action: "replay", status: resolution === "DISMISSED" ? "LOCAL_READY" : "PROVIDER_RECORDED" };
      },
    },
    "@/lib/caseRefundProviderReconciliation": {
      isCaseRefundProviderReconciliationRequiredError: () => false,
      resolveCaseRefundProviderOutcome() { calls.push("provider"); throw error; },
    },
    "@/lib/caseStaffResolutionFinalization": {
      finalizeCaseStaffResolutionWithSideEffects() { calls.push("finalize"); throw error; },
    },
  });
  const response = await POST(new Request("https://example.invalid/api/cases/one/resolve", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ resolution, refundAmountCents: resolution === "REFUND_PARTIAL" ? 300 : null }),
  }), { params: Promise.resolve({ id: "one" }) });
  assert.deepEqual(calls, stage === "prepare" ? ["prepare"] : ["prepare", stage]);
  assert.equal(response.status, expectedStatus);
  assert.equal(response.headers.get("Retry-After"), expectedStatus === 503 ? "30" : null);
  return (await response.json()).error;
}

for (const resolution of ["REFUND_FULL", "REFUND_PARTIAL"]) {
  test(resolution + " finalization conflict gives a next step for repeated refusals", async () => {
    const message = await refusal(resolution, "23514");
    assert.match(message, /refresh/i);
    assert.match(message, /administrator.*refund status/i);
  });
}

test("a stale write, a dismissal and a preparation conflict retain refresh guidance", async () => {
  for (const args of [["REFUND_PARTIAL", "40001"], ["DISMISSED", "23514"], ["REFUND_FULL", "23514", "prepare"]]) {
    assert.match(await refusal(...args), /Refresh and try again/);
  }
});

for (const resolution of ["REFUND_FULL", "REFUND_PARTIAL"]) {
  test(resolution + " preparation refusal gives conditional postage guidance without diagnosing the cause", async () => {
    const message = await refusal(resolution, "23514", "prepare");
    assert.match(message, /^Review the order’s payments, refunds and disputes\./);
    assert.match(message, /If a shipping label was purchased, check for a recorded carrier void or external reconciliation\./);
    assert.match(message, /Refresh and try again only after confirming the refund can proceed\.$/);
  });
}

test("dismissals and stale writes keep the original preparation response", async () => {
  for (const [resolution, code] of [["DISMISSED", "23514"], ["REFUND_PARTIAL", "40001"]]) {
    assert.equal(await refusal(resolution, code, "prepare"), "Case or refund state changed. Refresh and try again.");
  }
});

test("a refused refund recovery calls for reconciliation before finalization", async () => {
  const message = await refusal("REFUND_FULL", "23514", "provider");
  assert.match(message, /staff reconciliation/i);
  assert.doesNotMatch(message, /retry shortly/i);
});

test("a staff authority refusal during refund recovery asks for administrator review", async () => {
  const message = await refusal("REFUND_PARTIAL", "42501", "provider", 403);
  assert.match(message, /administrator.*original Case refund/i);
  assert.doesNotMatch(message, /retry shortly/i);
});

test("a connection reset during refund inspection keeps the timed retry", async () => {
  const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
  const message = await refusal("REFUND_FULL", reset, "provider", 503);
  assert.match(message, /retry shortly/i);
});
