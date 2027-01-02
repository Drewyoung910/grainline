import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as prefs from "../src/lib/notificationDeliveryPreferences.ts";
import * as privateResponse from "../src/lib/privateResponse.ts";
import * as profanity from "../src/lib/profanity.ts";
import * as viewer from "../src/lib/renderedAccountPrecondition.ts";
import * as requestBody from "../src/lib/requestBody.ts";
import * as origin from "../src/lib/requestOriginGuard.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import * as textLength from "../src/lib/textLength.ts";

function updates({ fail, resetFails = false } = {}) {
  let spent = false;
  const calls = [], writes = [];
  const sellerBroadcast = {
    findFirst: () => writes.at(-1) ?? null,
    create: ({ data }) => {
      writes.push({ ...data, sentAt: new Date() });
      return { id: "update" };
    },
  };
  const transaction = async (run, options) => {
    assert.equal(options.isolationLevel, "Serializable");
    const mode = fail;
    fail = undefined;
    if (mode === "start") throw new Error("connection unavailable");
    const before = writes.length;
    let value;
    try {
      value = await run({ sellerBroadcast: {
        ...sellerBroadcast,
        findFirst: () => mode?.startsWith("race") ? { sentAt: new Date() } : sellerBroadcast.findFirst(),
        create: (input) => {
          if (mode === "insert") throw new Error("insert failed");
          return sellerBroadcast.create(input);
        },
      }, mode });
    } catch (error) {
      writes.length = before;
      throw error;
    }
    if (mode === "lost reply" || mode === "race with lost reply") throw new Error("commit response lost");
    return value;
  };
  const { POST } = loadWithStubs("src/app/api/seller/broadcast/route.ts", {
    zod: { z },
    "next/server": { after: () => calls.push("scheduled") },
    "@clerk/nextjs/server": { auth: () => ({ userId: "maker" }) },
    "@prisma/client": { Prisma: { TransactionIsolationLevel: { Serializable: "Serializable" } } },
    "@/lib/db": { prisma: { sellerBroadcast, $transaction: transaction } },
    "@/lib/userIdentityAccess": { userClerkGate: () => ({ id: "owner" }) },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: () => ({ sellerProfileId: "shop", chargesEnabled: true }) },
    "@/lib/userFollowerAccess": {
      userOwnerBroadcastFollowers: () => {
        calls.push("followers");
        return [{ userId: "buyer", notificationPreferences: {} }];
      },
    },
    "@/lib/ratelimit": {
      broadcastAttemptRatelimit: "attempt",
      broadcastRatelimit: "weekly",
      rateLimitResponse: () => Response.json({}, { status: 429 }),
      safeRateLimit: (key, id) => {
        assert.equal(id, "shop");
        calls.push(key);
        if (key === "weekly") {
          if (spent) return { success: false };
          spent = true;
        }
        return { success: true };
      },
    },
    "@/lib/directUploadLifecycle": {
      syncSellerBroadcastDirectUploadReferences: ({ client }) => {
        if (client.mode === "media") throw new Error("media check failed");
      },
    },
    "@/lib/ratelimitPolicy": {
      resetRateLimitTokens: async (limiter, id) => {
        calls.push(["restore", limiter, id]);
        if (resetFails) throw new Error("reset failed");
        spent = false;
      },
    },
    "@/lib/transactionRetry": { withSerializableRetry: (run) => run() },
    "@/lib/profanityTelemetry": { captureProfanityFlag: () => calls.push("flagged") },
    "@/lib/requestBody": requestBody,
    "@/lib/renderedAccountPrecondition": viewer,
    "@/lib/notificationDeliveryPreferences": prefs,
    "@/lib/requestOriginGuard": origin,
    "@/lib/privateResponse": privateResponse,
    "@/lib/sanitize": sanitize,
    "@/lib/textLength": textLength,
    "@/lib/profanity": profanity,
  });
  const send = (message) => POST(new Request("https://example.test/api/seller/broadcast", {
    method: "POST",
    headers: { "Content-Type": "application/json", [viewer.RENDERED_ACCOUNT_HEADER]: "maker" },
    body: JSON.stringify({ message }),
  }));
  return { send, calls, writes };
}

test("a shop update that expands past 500 characters leaves the weekly send for the correction", async () => {
  const { send, calls, writes } = updates();
  const refused = await send("½" + "a".repeat(497) + "!");
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /500/);
  assert.deepEqual(calls, ["attempt"]);
  assert.deepEqual(writes, []);

  const saved = await send("½" + "a".repeat(496) + "🪵");
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { broadcastId: "update", recipientCount: 1 });
  assert.deepEqual(calls, ["attempt", "attempt", "followers", "weekly", "scheduled"]);
  assert.equal(writes[0].message, "1⁄2" + "a".repeat(496) + "🪵");

  assert.equal((await send("A second update")).status, 429);
  assert.equal(writes.length, 1);
  assert.equal(calls.filter((event) => event === "weekly").length, 1);
});

test("the raw cap, empty text and profanity rules still apply before the weekly allowance", async () => {
  const { send, calls, writes } = updates();
  assert.equal((await send(" " + "a".repeat(500))).status, 400);
  assert.equal((await send("   ")).status, 400);
  const blocked = await send(profanity.SLUR_WORDS[0]);
  assert.equal(blocked.status, 400);
  assert.equal((await blocked.json()).error, profanity.SHOP_TEXT_SLUR_MESSAGE);
  assert.deepEqual(writes, []);
  assert.deepEqual(calls, ["attempt", "attempt", "attempt"]);
  assert.equal((await send(profanity.MILD_WORDS[0])).status, 200);
  assert.ok(calls.includes("flagged"));
  assert.equal(writes.length, 1);
});

for (const fail of ["start", "insert", "media"]) {
  test("a failed " + fail + " leaves the shop its weekly send but still counts the attempt", async () => {
    const { send, calls, writes } = updates({ fail });
    await assert.rejects(send("Unpublished"), /unavailable|failed/);
    assert.equal(writes.length, 0);
    assert.deepEqual(calls, ["attempt", "followers", "weekly", ["restore", "weekly", "shop"]]);
    assert.equal((await send("Corrected")).status, 200);
    assert.equal((await send("Duplicate")).status, 429);
    assert.deepEqual(writes.map(row => row.message), ["Corrected"]);
    assert.equal(calls.filter(key => key === "scheduled").length, 1);
  });
}

test("a lost commit receipt or concurrent update never gives back a weekly send", async () => {
  const lost = updates({ fail: "lost reply" });
  await assert.rejects(lost.send("Possibly saved"), /commit response lost/);
  assert.equal(lost.writes.length, 1);
  assert.equal((await lost.send("Retry")).status, 429);
  assert.deepEqual(lost.calls, ["attempt", "followers", "weekly", "attempt"]);
  const race = updates({ fail: "race" });
  assert.equal((await race.send("Already taken")).status, 429);
  assert.deepEqual(race.calls, ["attempt", "followers", "weekly"]);
  assert.equal(race.writes.length, 0);
  const uncertain = updates({ fail: "race with lost reply" });
  await assert.rejects(uncertain.send("Raced"), /commit response lost/);
  assert.deepEqual(uncertain.calls, ["attempt", "followers", "weekly"]);
});

test("a failed allowance restore stays closed and preserves the original error", async () => {
  const { send, calls, writes } = updates({ fail: "media", resetFails: true });
  await assert.rejects(send("Unpublished"), /media check failed/);
  assert.equal((await send("Try again")).status, 429);
  assert.equal(writes.length, 0);
  assert.ok(!calls.includes("scheduled"));
});
