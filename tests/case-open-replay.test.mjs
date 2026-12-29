import assert from "node:assert/strict";
import test from "node:test";
import * as zod from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as result from "../src/lib/caseOpenResult.ts";
import * as body from "../src/lib/caseMessageBody.ts";
import * as states from "../src/lib/prismaRawSqlError.ts";
import * as response from "../src/lib/privateResponse.ts";
import * as request from "../src/lib/requestBody.ts";
import * as origin from "../src/lib/requestOriginGuard.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import * as notifications from "../src/lib/notificationSources.ts";

const id = "11111111-1111-4111-8111-111111111111";
const input = { orderId: "order", reason: "NOT_RECEIVED", description: "The order has not shipped or arrived." };
const row = {
  caseId: id, orderId: input.orderId, buyerUserId: "buyer", sellerUserId: "maker",
  openingMessageId: "22222222-2222-4222-8222-222222222222",
  auditLogId: "case-open-audit:" + id, reason: input.reason,
};

function fixture() {
  let original;
  const effects = [];
  const errors = [];
  const stored = { status: "OPEN" };
  const db = { prisma: {
    async $queryRaw(sql, ...values) {
      assert.match(sql.join("?"), /public\.grainline_case_open\(/);
      // Model a valid stored buyer application, message and audit. The SQL
      // compares the normalized input and returns the Case's current status.
      const action = original ? "replay" : "created";
      original ??= values;
      if (values.some((v, i) => v !== original[i])) {
        throw { name: "PrismaClientKnownRequestError", code: "P2010", clientVersion: "test", meta: { code: "23505" } };
      }
      return [{ result: { ...row, action, status: stored.status } }];
    },
  } };
  const authority = loadWithStubs("src/lib/caseOpenAuthority.ts", { "@/lib/db": db, "@/lib/caseOpenResult": result });
  const { POST } = loadWithStubs("src/app/api/cases/route.ts", {
    zod, "@/lib/db": db, "@/lib/caseOpenAuthority": authority, "@/lib/prismaRawSqlError": states,
    "@/lib/requestBody": request, "@/lib/privateResponse": response, "@/lib/requestOriginGuard": origin,
    "@/lib/caseMessageBody": body, "@/lib/sanitize": sanitize, "@/lib/notificationSources": notifications,
    "@clerk/nextjs/server": { auth: () => ({ userId: "clerk" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: () => ({ id: "buyer" }), isAccountAccessError: () => false },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/notifications": { createNotification: () => effects.push("notification") },
    "@/lib/userEmailDeliveryAccess": { userEmailDeliveryRecipient: () => ({ email: "seller@example.test" }) },
    "@/lib/email": { renderCaseOpenedEmail: () => ({}) },
    "@/lib/caseEmail": {
      queueCaseEmail: () => effects.push("seller email"),
      sendCaseUpdateEmail: () => effects.push("buyer email"),
    },
    "@/lib/serverErrorLogger": { logServerError: error => errors.push(error.message) },
  });
  const post = async (data = input) => {
    const res = await POST(new Request("https://example.test/api/cases", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    }));
    assert.match(res.headers.get("cache-control"), /private, no-store/);
    return [res.status, await res.json()];
  };
  return { stored, post, effects, errors };
}

for (const status of ["OPEN", "IN_DISCUSSION", "PENDING_CLOSE", "UNDER_REVIEW", "RESOLVED", "CLOSED"]) {
  test("exact buyer retry after Case reaches " + status, async () => {
    const { stored, post, effects, errors } = fixture();
    const [code, created] = await post();
    assert.equal(code, 201);
    assert.equal(created.status, "OPEN");
    stored.status = status;
    const [retry, body] = await post();
    assert.equal(retry, 409, JSON.stringify({ retry, errors }));
    assert.match(body.error, status === "OPEN" ? /already open/ : /already has a case/i);
    assert.deepEqual(effects, ["notification", "seller email", "buyer email"]);
    assert.deepEqual(errors, []);
  });
}

test("different description or reason conflicts and an invalid request remains invalid", async () => {
  const { stored, post, effects, errors } = fixture();
  assert.equal((await post())[0], 201);
  stored.status = "UNDER_REVIEW";
  for (const change of [{ description: input.description + " Still waiting." }, { reason: "OTHER" }]) {
    const [code, body] = await post({ ...input, ...change });
    assert.equal(code, 409);
    assert.match(body.error, /not currently eligible/);
  }
  assert.equal((await post({ ...input, description: "short" }))[0], 400);
  assert.deepEqual(effects, ["notification", "seller email", "buyer email"]);
  assert.deepEqual(errors, []);
});

test("creation requires OPEN, replay requires a known status and matching identity", () => {
  const expected = { actorUserId: "buyer", orderId: input.orderId, reason: input.reason };
  for (const status of ["IN_DISCUSSION", "PENDING_CLOSE", "UNDER_REVIEW", "RESOLVED", "CLOSED"]) {
    assert.throws(() => result.validateCaseOpenResult({ ...row, action: "created", status }, expected), /status is invalid/);
  }
  const replay = { ...row, action: "replay", status: "UNDER_REVIEW" };
  assert.throws(() => result.validateCaseOpenResult({ ...replay, status: "UNKNOWN" }, expected), /status is invalid/);
  assert.throws(() => result.validateCaseOpenResult({ ...replay, orderId: "other" }, expected), /identity drifted/);
});
