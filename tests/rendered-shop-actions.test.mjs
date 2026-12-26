import test from "node:test";
import assert from "node:assert/strict";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as viewer from "../src/lib/renderedAccountPrecondition.ts";
import * as origin from "../src/lib/requestOriginGuard.ts";
import * as privateResponse from "../src/lib/privateResponse.ts";
import * as sources from "../src/lib/notificationSources.ts";
import { z } from "zod";

function routes() {
  const calls = [];
  const session = { userId: "current" };
  const lookup = async () => { calls.push("account"); return { id: "buyer" }; };
  const deps = {
    zod: { z },
    "@clerk/nextjs/server": { auth: async () => session },
    "@/lib/renderedAccountPrecondition": viewer,
    "@/lib/requestOriginGuard": origin,
    "@/lib/privateResponse": privateResponse,
    "@/lib/ensureUser": { ensureUser: lookup, ensureUserByClerkId: lookup },
    "@/lib/userIdentityAccess": { userClerkGate: lookup },
    "@/lib/ratelimit": { safeRateLimit: async () => { calls.push("quota"); return { success: true }; } },
    "@/lib/notificationSources": sources,
    "@/lib/notifications": { createNotification: async () => calls.push("bell") },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async () => null },
    "@/lib/sellerFollowAccess": {
      createSellerFollow: async (actor, id) => {
        calls.push(["follow", actor, id]);
        return { status: "OK", created: true, followerCount: 1, ownerUserId: "maker" };
      },
      deleteSellerFollow: async (actor, id) => {
        calls.push(["unfollow", actor, id]);
        return { status: "OK", followerCount: 0 };
      },
    },
  };
  const follow = loadWithStubs("src/app/api/follow/[sellerId]/route.ts", deps);
  const updates = loadWithStubs("src/app/api/seller/broadcast/route.ts", deps);
  function run(path, method, account, site = "https://example.test") {
    const headers = new Headers({ origin: site });
    if (account) headers.set(viewer.RENDERED_ACCOUNT_HEADER, account);
    const request = new Request("https://example.test/api/" + path, { method, headers });
    return path === "follow/shop"
      ? follow[method](request, { params: Promise.resolve({ sellerId: "shop" }) })
      : updates[method](request);
  }
  return { run, session, calls };
}

for (const [path, method] of [["follow/shop", "POST"], ["follow/shop", "DELETE"],
  ["seller/broadcast", "GET"], ["seller/broadcast", "POST"]]) {
  test(method + " " + path + " checks the displayed account before any work", async () => {
    const { session, run, calls } = routes();
    if (method !== "GET") {
      assert.equal((await run(path, method, "old", "https://other.test")).status, 403);
    }
    session.userId = null;
    assert.equal((await run(path, method, "old")).status, 401);
    session.userId = "current";
    for (const account of ["old", null]) {
      const response = await run(path, method, account);
      assert.equal(response.status, 409);
      assert.match(response.headers.get("cache-control"), /no-store/);
    }
    assert.deepEqual(calls, []);
    const response = await run(path, method, "current");
    if (path === "seller/broadcast") {
      assert.equal(response.status, 403, "matching the viewer never grants shop access");
      assert.ok(calls.includes("account"));
    } else {
      const create = method === "POST";
      assert.deepEqual(await response.json(), { following: create, followerCount: create ? 1 : 0 });
      assert.deepEqual(calls, ["quota", "account", [create ? "follow" : "unfollow", "buyer", "shop"],
        ...(create ? ["bell"] : [])]);
    }
  });
}
