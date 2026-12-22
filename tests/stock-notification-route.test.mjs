import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import ts from "typescript";
import * as renderedAccount from "../src/lib/renderedAccountPrecondition.ts";

function loadRoute({
  authenticated = true,
  rateLimitAllowed = true,
  subscribeStatus = "OK",
  subscribed = true,
} = {}) {
  const calls = { subscribe: [], delete: [] };
  const dependencies = {
    "@clerk/nextjs/server": {
      auth: async () => ({ userId: authenticated ? "clerk_stock_owner" : null }),
    },
    "@/lib/ratelimit": {
      notifyRatelimit: {},
      safeRateLimit: async () => ({ success: rateLimitAllowed, reset: Date.now() + 1000 }),
      rateLimitResponse: () => Response.json({ error: "rate limited" }, { status: 429 }),
    },
    "@/lib/ensureUser": {
      ensureUserByClerkId: async () => ({ id: "stock_owner" }),
      isAccountAccessError: () => false,
    },
    "@/lib/privateResponse": {
      privateJson: (body, init) => Response.json(body, init),
      privateResponse: (response) => response,
    },
    "@/lib/requestOriginGuard": {
      getExplicitCrossOriginPostRejection: (request) => (
        request.headers.get("x-cross-origin") === "1" ? {} : null
      ),
    },
    "@/lib/renderedAccountPrecondition": renderedAccount,
    "@/lib/stockNotificationAccess": {
      subscribeOwnerStockNotification: async (userId, listingId) => {
        calls.subscribe.push({ userId, listingId });
        return { resultStatus: subscribeStatus, subscribed };
      },
      deleteOwnerStockNotification: async (userId, listingId) => {
        calls.delete.push({ userId, listingId });
        return { count: 1 };
      },
    },
  };
  const { outputText } = ts.transpileModule(
    readFileSync("src/app/api/listings/[id]/notify/route.ts", "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  );
  const routeModule = { exports: {} };
  new Function("require", "module", "exports", outputText)((name) => {
    assert.ok(Object.hasOwn(dependencies, name), `unexpected dependency ${name}`);
    return dependencies[name];
  }, routeModule, routeModule.exports);
  return { route: routeModule.exports, calls };
}

function request(method, crossOrigin = false) {
  const headers = new Headers({
    [renderedAccount.RENDERED_ACCOUNT_HEADER]: "clerk_stock_owner",
  });
  if (crossOrigin) headers.set("x-cross-origin", "1");
  return new Request("http://localhost/api/listings/listing_1/notify", {
    method,
    headers,
  });
}

const context = { params: Promise.resolve({ id: "listing_1" }) };

test("stock notification POST fails before authority work for cross-origin and unauthenticated requests", async () => {
  const crossOrigin = loadRoute();
  assert.equal((await crossOrigin.route.POST(request("POST", true), context)).status, 403);
  assert.deepEqual(crossOrigin.calls.subscribe, []);

  const unauthenticated = loadRoute({ authenticated: false });
  assert.equal((await unauthenticated.route.POST(request("POST"), context)).status, 401);
  assert.deepEqual(unauthenticated.calls.subscribe, []);
});

test("stock notification POST maps the database eligibility decision without a second listing read", async () => {
  for (const [subscribeStatus, expectedStatus] of [
    ["SELF", 400],
    ["BLOCKED", 404],
    ["UNAVAILABLE", 400],
    ["OK", 200],
  ]) {
    const loaded = loadRoute({ subscribeStatus, subscribed: subscribeStatus === "OK" });
    const response = await loaded.route.POST(request("POST"), context);
    assert.equal(response.status, expectedStatus, subscribeStatus);
    assert.deepEqual(loaded.calls.subscribe, [{
      userId: "stock_owner",
      listingId: "listing_1",
    }]);
    if (subscribeStatus === "OK") {
      assert.deepEqual(await response.json(), { subscribed: true });
    }
  }
});

test("stock notification DELETE is actor-bound and respects the mutation rate limit", async () => {
  const rateLimited = loadRoute({ rateLimitAllowed: false });
  assert.equal((await rateLimited.route.DELETE(request("DELETE"), context)).status, 429);
  assert.deepEqual(rateLimited.calls.delete, []);

  const loaded = loadRoute();
  const response = await loaded.route.DELETE(request("DELETE"), context);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { subscribed: false });
  assert.deepEqual(loaded.calls.delete, [{
    userId: "stock_owner",
    listingId: "listing_1",
  }]);
});

test("a restock control rendered for another account cannot mutate the authenticated actor", async () => {
  for (const method of ["POST", "DELETE"]) {
    const stale = loadRoute();
    const staleRequest = request(method);
    staleRequest.headers.set(renderedAccount.RENDERED_ACCOUNT_HEADER, "clerk_previous_account");
    const staleResponse = await stale.route[method](staleRequest, context);
    assert.equal(staleResponse.status, 409);
    assert.deepEqual(stale.calls, { subscribe: [], delete: [] });

    const current = loadRoute();
    const currentRequest = request(method);
    currentRequest.headers.set(renderedAccount.RENDERED_ACCOUNT_HEADER, "clerk_stock_owner");
    assert.equal((await current.route[method](currentRequest, context)).status, 200);
    assert.equal(current.calls.subscribe.length + current.calls.delete.length, 1);
  }
});

test("the rendered-account precondition requires the exact current account", () => {
  const missing = request("POST");
  missing.headers.delete(renderedAccount.RENDERED_ACCOUNT_HEADER);
  assert.equal(renderedAccount.renderedAccountIsCurrent(missing, "clerk_stock_owner"), false);

  const current = request("POST");
  current.headers.set(renderedAccount.RENDERED_ACCOUNT_HEADER, "clerk_stock_owner");
  assert.equal(renderedAccount.renderedAccountIsCurrent(current, "clerk_stock_owner"), true);

  const stale = request("POST");
  stale.headers.set(renderedAccount.RENDERED_ACCOUNT_HEADER, "clerk_previous_account");
  assert.equal(renderedAccount.renderedAccountIsCurrent(stale, "clerk_stock_owner"), false);
});
