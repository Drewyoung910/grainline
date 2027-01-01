import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";
import { privateJson, privateResponse } from "../src/lib/privateResponse.ts";
import { getExplicitCrossOriginPostRejection } from "../src/lib/requestOriginGuard.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import * as requestBody from "../src/lib/requestBody.ts";
import * as reviewText from "../src/lib/reviewText.ts";

const require = createRequire(import.meta.url);
const path = "src/app/api/reviews/[id]/reply/route.ts";

// Actual route with isolated ports: proves route admission and predicates,
// not PostgreSQL scheduling or deployed behavior.
function fixture(options = {}) {
  const actor = options.actor === undefined
    ? { id: "owner", banned: false, deletedAt: null } : options.actor;
  const state = { owner: "owner", active: true, reply: options.reply ?? null,
    notices: [], reads: 0, writes: 0, gateCalls: 0, sellerOwnerCalls: 0,
    sellerOwnerReviewReplyCalls: 0 };
  let bothRead;
  const barrier = new Promise((resolve) => { bothRead = resolve; });
  const prisma = { review: {
    findUnique: async ({ select }) => {
      state.reads++;
      if (options.missingReview) return null;
      const snapshot = { id: "review", sellerReply: state.reply };
      if (select.reviewerId) snapshot.reviewerId = options.reviewerId ?? "buyer";
      if (options.concurrent) {
        if (state.reads === 2) bothRead();
        await barrier;
      }
      return snapshot;
    },
  } };
  const dependencies = {
    "@clerk/nextjs/server": { auth: async () => ({ userId: options.signedOut ? null : "clerk-owner" }) },
    "@/lib/db": { prisma },
    "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { REVIEW: "review" } },
    "@/lib/notifications": {
      createNotification: async (notice) => {
        state.notices.push({ ...notice, saved: state.reply });
        // The service returns nothing if delivery failed.
        return options.unavailableNotice ? undefined : { id: "notice" };
      },
    },
    zod: require("zod"),
    "@/lib/sanitize": sanitize,
    "@/lib/reviewText": reviewText,
    "@/lib/profanity": { containsProfanity: () => ({ flagged: false }), containsSlur: () => false },
    "@/lib/profanityTelemetry": {},
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/requestBody": requestBody,
    "@/lib/privateResponse": { privateJson, privateResponse },
    "@/lib/httpStatus": { HTTP_STATUS },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection },
    "@/lib/userIdentityAccess": { userClerkGate: async (client, clerkId) => {
      state.gateCalls++;
      assert.equal(client, prisma);
      assert.equal(clerkId, "clerk-owner");
      return actor;
    } },
    "@/lib/sellerProfileOwnerAccess": {
      sellerOwnerCore: async (userId) => {
        state.sellerOwnerCalls++;
        assert.equal(userId, actor.id);
        if (options.inactiveSeller) return null;
        return { sellerProfileId: "seller" };
      },
      sellerOwnerReviewReply: async (userId, input) => {
        state.sellerOwnerReviewReplyCalls++;
        state.writes++;
        assert.equal(userId, actor.id);
        assert.equal(input.sellerProfileId, "seller");
        assert.equal(input.reviewId, "review");
        assert.equal(typeof input.reply, "string");
        if (options.changeBeforeWrite) options.changeBeforeWrite(state);
        if (
          state.reply !== null
          || state.owner !== actor.id
          || state.active !== true
        ) return false;
        state.reply = input.reply;
        return true;
      },
    },
    "@/lib/listingReviewHistoryAccess": {
      listingActorReviewContexts: async (userId, reviewIds) => {
        assert.equal(userId, actor.id);
        assert.deepEqual([...reviewIds], ["review"]);
        return [{
          reviewId: "review",
          sellerProfileId: options.foreignOwner ? "other-seller" : "seller",
        }];
      },
    },
  };
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, {
    exports, Date,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), "Unexpected dependency " + name);
      return dependencies[name];
    },
  }, { filename: path });
  return { state, post: (text = "Thanks for your review", headers = undefined) => exports.POST(
    new Request("https://example.test/api/reviews/review/reply", {
      method: "POST", body: JSON.stringify({ text }), headers,
    }), { params: Promise.resolve({ id: "review" }) },
  ) };
}

test("seller reply rejects explicit cross-origin requests before authentication or review reads", async () => {
  const subject = fixture();
  const response = await subject.post("Cross-origin reply", {
    origin: "https://attacker.example",
  });
  assert.equal(response.status, 403);
  assert.equal(subject.state.gateCalls, 0);
  assert.equal(subject.state.reads, 0);
  assert.equal(subject.state.writes, 0);
});

test("seller reply denies signed-out and unavailable actors before reading the review", async () => {
  for (const [options, status] of [
    [{ signedOut: true }, 401], [{ actor: null }, 403],
    [{ actor: { id: "owner", banned: true, deletedAt: null } }, 403],
    [{ actor: { id: "owner", banned: false, deletedAt: new Date() } }, 403],
  ]) {
    const subject = fixture(options);
    assert.equal((await subject.post()).status, status);
    assert.equal(subject.state.reads, 0);
    assert.equal(subject.state.writes, 0);
  }
});

test("reply requires an existing review, current owner, active seller and no saved reply", async () => {
  for (const [options, status] of [
    [{ missingReview: true }, 404], [{ foreignOwner: true }, 403],
    [{ inactiveSeller: true }, 403], [{ reply: "Existing reply" }, 409],
  ]) {
    const subject = fixture(options);
    assert.equal((await subject.post()).status, status);
    assert.equal(subject.state.writes, 0);
  }
});

test("an oversized normalized reply leaves the one reply available for a corrected draft", async () => {
  const subject = fixture();
  const refused = await subject.post("½" + "a".repeat(1997) + "!");
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /2,001.*2,000/);
  assert.equal(subject.state.sellerOwnerReviewReplyCalls, 0);
  assert.equal(subject.state.reply, null);
  const corrected = await subject.post("½" + "a".repeat(1996) + "🪵");
  assert.equal(corrected.status, 200);
  assert.equal(subject.state.reply, "1⁄2" + "a".repeat(1996) + "🪵");
  assert.equal(subject.state.writes, 1);
});

test("reply length validation preserves the raw limit and empty reply refusal", async () => {
  const subject = fixture();
  assert.equal((await subject.post(" " + "a".repeat(2000))).status, 400);
  assert.equal((await subject.post("   ")).status, 400);
  assert.equal(subject.state.writes, 0);
});

test("two admitted replies issue conditional writes and only one can succeed", async () => {
  const subject = fixture({ concurrent: true });
  const responses = await Promise.all([subject.post("First reply"), subject.post("Second reply")]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  assert.equal(subject.state.reads, 2);
  assert.equal(subject.state.writes, 2);
  assert.equal(subject.state.notices.length, 1);
  assert.equal(subject.state.notices[0].saved, subject.state.reply);
  assert.ok(["First reply", "Second reply"].includes(subject.state.reply));
  for (const response of responses) {
    assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal(response.headers.get("vary"), "Cookie");
  }
});

test("write refuses ownership, activity or existing-reply changes after the preflight", async () => {
  for (const changeBeforeWrite of [
    (state) => { state.owner = "replacement-owner"; },
    (state) => { state.active = false; },
    (state) => { state.reply = "Already saved"; },
  ]) {
    const subject = fixture({ changeBeforeWrite });
    assert.equal((await subject.post("Unauthorized overwrite")).status, 409);
    assert.notEqual(subject.state.reply, "Unauthorized overwrite");
    assert.deepEqual(subject.state.notices, []);
  }
});

test("active owner reply succeeds without a nested User lookup", async () => {
  const subject = fixture();
  const response = await subject.post();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(subject.state.gateCalls, 1);
  assert.equal(subject.state.sellerOwnerCalls, 1);
  assert.equal(subject.state.sellerOwnerReviewReplyCalls, 1);
  assert.equal(subject.state.reply, "Thanks for your review");
});

test("only the successful reply notifies its reviewer, using the exact private review destination", async () => {
  const subject = fixture({ reviewerId: "buyer-2", unavailableNotice: true });
  const reply = "A personal detail that should stay out of the bell";
  assert.equal((await subject.post(reply)).status, 200);
  assert.equal((await subject.post()).status, 409);
  assert.equal(subject.state.notices.length, 1);
  const { saved, ...notice } = subject.state.notices[0];
  assert.equal(saved, reply);
  assert.deepEqual(notice, {
    userId: "buyer-2", type: "REVIEW_REPLY",
    title: "A maker replied to your review",
    body: "Open My Reviews to read their reply.",
    link: "/account/reviews?review=review", dedupScope: "review",
    relatedUserId: "owner", sourceType: "review", sourceId: "review",
  });
});

test("a reply cannot raise a self-notice and refused replies raise none", async () => {
  for (const options of [
    { reviewerId: "owner" }, { foreignOwner: true }, { missingReview: true },
    { inactiveSeller: true }, { reply: "Existing" }, { signedOut: true },
  ]) {
    const subject = fixture(options);
    await subject.post();
    assert.deepEqual(subject.state.notices, []);
  }
});
