import assert from "node:assert/strict";
import test from "node:test";
import * as zod from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as sql from "../src/lib/prismaRawSqlError.ts";
import * as request from "../src/lib/requestBody.ts";
import * as state from "../src/lib/refundRouteState.ts";
import * as status from "../src/lib/httpStatus.ts";

async function refusal(resolution, code, duringPrepare = false) {
  const error = { name: "PrismaClientKnownRequestError", code: "P2010", clientVersion: "test", meta: { code } };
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
        if (duringPrepare) throw error;
        return { resolution, action: "replay", status: resolution === "DISMISSED" ? "LOCAL_READY" : "PROVIDER_RECORDED" };
      },
    },
    "@/lib/caseStaffResolutionFinalization": {
      finalizeCaseStaffResolutionWithSideEffects() { throw error; },
    },
  });
  const response = await POST(new Request("https://example.invalid/api/cases/one/resolve", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ resolution, refundAmountCents: resolution === "REFUND_PARTIAL" ? 300 : null }),
  }), { params: Promise.resolve({ id: "one" }) });
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("Retry-After"), null);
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
  for (const args of [["REFUND_PARTIAL", "40001"], ["DISMISSED", "23514"], ["REFUND_FULL", "23514", true]]) {
    assert.match(await refusal(...args), /Refresh and try again/);
  }
});

for (const resolution of ["REFUND_FULL", "REFUND_PARTIAL"]) {
  test(resolution + " preparation refusal gives conditional postage guidance without diagnosing the cause", async () => {
    const message = await refusal(resolution, "23514", true);
    assert.match(message, /^Review the order’s payments, refunds and disputes\./);
    assert.match(message, /If a shipping label was purchased, check for a recorded carrier void or external reconciliation\./);
    assert.match(message, /Refresh and try again only after confirming the refund can proceed\.$/);
  });
}

test("dismissals and stale writes keep the original preparation response", async () => {
  for (const [resolution, code] of [["DISMISSED", "23514"], ["REFUND_PARTIAL", "40001"]]) {
    assert.equal(await refusal(resolution, code, true), "Case or refund state changed. Refresh and try again.");
  }
});

test("staff are told when an order's fees hold up a Case refund", async () => {
  for (const resolution of ["REFUND_FULL", "REFUND_PARTIAL", "DISMISSED"]) assert.match(await refusal(resolution, "55P03", true), /confirming the fees.*Nothing was changed/);
});
