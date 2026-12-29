import assert from "node:assert/strict";
import test from "node:test";
import * as zod from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as result from "../src/lib/caseOpenResult.ts";
import * as readResult from "../src/lib/caseReadResult.ts";
import * as context from "../src/lib/dbUserContextState.ts";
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

function fixture({ conflict = "23505", visible = {} } = {}) {
  const lookups = [];
  let original, attempts = 0;
  const effects = [];
  const errors = [];
  const stored = { status: "OPEN" };
  const db = { prisma: {
    async $queryRaw(sql, ...values) {
      if (sql.join("?").includes("public.grainline_case_get_by_order(")) {
        lookups.push(values);
        if (visible instanceof Error) throw visible;
        return visible === null ? [] : [{
          id, buyerId: "buyer", sellerId: "maker", ...input, status: stored.status,
          resolution: null, refundAmountCents: null, sellerRespondBy: new Date(),
          escalateUnlocksAt: null, buyerMarkedResolved: false, sellerMarkedResolved: false,
          resolvedAt: null, createdAt: new Date(), actsAsStaff: false, ...visible,
        }];
      }
      assert.match(sql.join("?"), /public\.grainline_case_open\(/);
      attempts++;
      // Model a valid stored buyer application, message and audit. The SQL
      // compares the normalized input and returns the Case's current status.
      const action = original ? "replay" : "created";
      original ??= values;
      if (values.some((v, i) => v !== original[i])) {
        throw { name: "PrismaClientKnownRequestError", code: "P2010", clientVersion: "test", meta: { code: conflict } };
      }
      return [{ result: { ...row, action, status: stored.status } }];
    },
  } };
  const authority = loadWithStubs("src/lib/caseOpenAuthority.ts", { "@/lib/db": db, "@/lib/caseOpenResult": result });
  const { POST } = loadWithStubs("src/app/api/cases/route.ts", {
    zod, "@/lib/db": db, "@/lib/caseOpenAuthority": authority, "@/lib/prismaRawSqlError": states,
    "@/lib/caseReadAuthority": loadWithStubs("src/lib/caseReadAuthority.ts", {
      "@/lib/db": db, "@/lib/caseReadResult": readResult, "@/lib/dbUserContextState": context,
    }),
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
    const previous = attempts;
    const res = await POST(new Request("https://example.test/api/cases", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    }));
    assert.equal(attempts - previous, res.status === 400 ? 0 : 1);
    assert.match(res.headers.get("cache-control"), /private, no-store/);
    return [res.status, await res.json()];
  };
  return { stored, post, effects, errors, lookups };
}

for (const status of ["OPEN", "IN_DISCUSSION", "PENDING_CLOSE", "UNDER_REVIEW", "RESOLVED", "CLOSED"]) {
  test("exact buyer retry after Case reaches " + status, async () => {
    const { stored, post, effects, errors, lookups } = fixture();
    const [code, created] = await post();
    assert.equal(code, 201);
    assert.equal(created.status, "OPEN");
    stored.status = status;
    const [retry, body] = await post();
    assert.equal(retry, 409, JSON.stringify({ retry, errors }));
    assert.deepEqual(lookups, []);
    assert.doesNotMatch(body.error, /refresh|try again|changes|not added/i);
    assert.match(body.error, status === "OPEN" ? /already open/ : /already has a case/i);
    assert.deepEqual(effects, ["notification", "seller email", "buyer email"]);
    assert.deepEqual(errors, []);
  });
}

test("different description or reason conflicts and an invalid request remains invalid", async () => {
  const { stored, post, effects, errors, lookups } = fixture();
  assert.equal((await post())[0], 201);
  stored.status = "UNDER_REVIEW";
  for (const change of [{ description: input.description + " Still waiting." }, { reason: "OTHER" }]) {
    const [code, body] = await post({ ...input, ...change });
    assert.equal(code, 409);
    assert.deepEqual(body, { error: "This order already has a case. Your changes were not added." });
  }
  assert.equal((await post({ ...input, description: "short" }))[0], 400);
  assert.deepEqual(lookups, Array(2).fill(["buyer", input.orderId]));
  assert.deepEqual(effects, ["notification", "seller email", "buyer email"]);
  assert.deepEqual(errors, []);
});

test("whitespace around the same description is an exact retry", async () => {
  const { post, effects, lookups } = fixture();
  assert.equal((await post())[0], 201);
  const [code, body] = await post({ ...input, description: "  " + input.description + "\n" });
  assert.equal(code, 409);
  assert.deepEqual(body, { error: "A case is already open for this order." });
  assert.deepEqual(lookups, []);
  assert.equal(effects.length, 3);
});

test("unconfirmed, inconsistent and unrelated conflicts keep a neutral response", async () => {
  for (const options of [
    { visible: null },
    { visible: { buyerId: "other", actsAsStaff: true } },
    { visible: { description: null } },
    { visible: { reason: "OTHER" } }, // Same stored content, but no validated replay receipt.
    { visible: { orderId: "other", buyerId: "buyer" } },
    { visible: new Error("lookup unavailable") },
    { conflict: "23514" },
    { conflict: "40001" },
  ]) {
    const { post, effects, lookups } = fixture(options);
    assert.equal((await post())[0], 201);
    const [code, body] = await post({ ...input, reason: "OTHER" });
    assert.equal(code, 409);
    assert.deepEqual(body, { error: "We couldn’t open a new case for this order." });
    assert.equal(lookups.length, options.conflict ? 0 : 1);
    assert.deepEqual(effects, ["notification", "seller email", "buyer email"]);
  }
});

test("a refused actor or unknown order does not trigger a Case lookup", async () => {
  for (const [conflict, status] of [["23503", 404], ["42501", 403]]) {
    const { post, lookups, effects } = fixture({ conflict });
    assert.equal((await post())[0], 201);
    assert.equal((await post({ ...input, reason: "OTHER" }))[0], status);
    assert.deepEqual(lookups, []);
    assert.deepEqual(effects, ["notification", "seller email", "buyer email"]);
  }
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
