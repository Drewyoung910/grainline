import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { z } from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as http from "../src/lib/httpStatus.ts";
import * as responses from "../src/lib/privateResponse.ts";
import * as originGuard from "../src/lib/requestOriginGuard.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import * as profanity from "../src/lib/profanity.ts";
import * as requestBody from "../src/lib/requestBody.ts";
import * as reviewText from "../src/lib/reviewText.ts";

const version = new Date(Date.now() - 1000);
const [a, b, c] = ["a", "b", "c"].map((name) => `https://images.example/${name}`);

function setup() {
  let reads = 0;
  const review = {
    id: "r",
    reviewerId: "buyer",
    listingId: "desk",
    createdAt: version,
    updatedAt: version,
    reviewerAccountActive: true,
    sellerReplyAt: null,
  };
  const writes = [];
  const tx = {
    review: {
      deleteMany: ({ where }) => {
        if (review.id !== where.id || where.reviewerId !== review.reviewerId || where.updatedAt !== review.updatedAt) {
          return { count: 0 };
        }
        writes.push("removed");
        review.id = null;
        return { count: 1 };
      },
      updateMany: ({ where, data }) => {
        const { createdAt, ...filters } = where;
        if (review.createdAt < createdAt.gte || Object.entries(filters).some(([key, value]) => review[key] !== value)) {
          return { count: 0 };
        }
        writes.push(data);
        Object.assign(review, data);
        return { count: 1 };
      },
    },
    reviewPhoto: Object.fromEntries(["update", "create", "deleteMany"].map((method) => [
      method,
      (args) => writes.push({ [method]: args }),
    ])),
  };
  const prisma = {
    review: { findUnique: () => { reads += 1; return { ...review }; } },
    reviewPhoto: {
      findMany: () => [a, b].map((url, sortOrder) => ({ id: String(sortOrder), url, sortOrder })),
    },
    $transaction: (run) => run(tx),
  };
  const { PATCH, DELETE } = loadWithStubs("src/app/api/reviews/[id]/route.ts", {
    zod: { z },
    "@/lib/sanitize": sanitize,
    "@/lib/reviewText": reviewText,
    "@/lib/profanity": profanity,
    "@/lib/httpStatus": http,
    "@/lib/privateResponse": responses,
    "@/lib/requestOriginGuard": originGuard,
    "@/lib/db": { prisma },
    "@clerk/nextjs/server": { auth: () => ({ userId: "clerk" }) },
    "@/lib/userIdentityAccess": { userClerkGate: () => ({ id: "buyer" }) },
    "@/lib/requestBody": requestBody,
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/listingReviewHistoryAccess": {
      listingActorReviewContexts: () => [{ listingId: "desk", sellerProfileId: "maker" }],
    },
    "@/lib/uploadPersistenceVerification": {
      filterVerifiedFirstPartyMediaUrlsForUser: ({ urls }) => urls,
    },
    "@/lib/directUploadLifecycle": {
      syncReviewDirectUploadReferences: () => writes.push("sync"),
    },
    "@/lib/sellerRatingSummary": {
      refreshSellerRatingSummary: () => writes.push("summary"),
    },
    "@/lib/searchCache": { revalidateFeaturedMakerCaches: () => {} },
    "next/cache": { revalidatePath: () => {} },
  });
  const save = (patch = {}, headers = undefined) => PATCH(
    new Request("https://example.test/api/reviews/r", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ ratingX2: 7, expectedUpdatedAt: version.toISOString(), ...patch }),
    }),
    { params: Promise.resolve({ id: "r" }) },
  );
  const remove = (stamp = version.toISOString(), headers = undefined) => DELETE(
    new Request("https://example.test/api/reviews/r", {
      method: "DELETE",
      headers: { ...(stamp ? { "X-Review-Version": stamp } : {}), ...headers },
    }),
    { params: Promise.resolve({ id: "r" }) },
  );
  return {
    review,
    writes,
    save,
    prisma,
    remove,
    reads: () => reads,
  };
}

test("review edits and deletes reject explicit cross-origin requests before all reads and writes", async () => {
  const edit = setup();
  assert.equal((await edit.save({}, { origin: "https://attacker.example" })).status, 403);
  assert.equal(edit.reads(), 0);
  assert.deepEqual(edit.writes, []);

  const removal = setup();
  assert.equal((await removal.remove(version.toISOString(), { origin: "https://attacker.example" })).status, 403);
  assert.equal(removal.reads(), 0);
  assert.deepEqual(removal.writes, []);
});
test("two tabs can only advance the same review version once", async () => {
  const { save, writes } = setup();
  const results = await Promise.all([save(), save({ photos: [a, b] })]);
  assert.deepEqual(results.map((response) => response.status).sort(), [200, 409]);
  assert.equal(writes.filter((write) => write === "summary").length, 1);
  const next = (await results.find((response) => response.ok).json()).updatedAt;
  assert.ok(Date.parse(next) > +version);
  assert.equal((await save({ expectedUpdatedAt: next, photos: [a, b] })).status, 200);
});

test("late replies, expired windows, and inactive reviewers stop all edit side effects", async () => {
  for (const change of [
    { sellerReplyAt: new Date() },
    { createdAt: new Date(0) },
    { reviewerAccountActive: false },
  ]) {
    const { review, writes, save, prisma } = setup();
    const begin = prisma.$transaction;
    prisma.$transaction = (run) => {
      Object.assign(review, change);
      return begin(run);
    };
    assert.equal((await save({ photos: [] })).status, 409);
    assert.deepEqual(writes, []);
  }
});

test("outdated and ambiguous edits do not change reviews", async () => {
  const { save, writes } = setup();
  assert.equal((await save({ expectedUpdatedAt: undefined })).status, 428);
  assert.equal((await save({ expectedUpdatedAt: new Date(0).toISOString() })).status, 409);
  assert.equal((await save({ photos: [], photoUrls: [a] })).status, 400);
  assert.equal((await save({ photos: [a, a] })).status, 400);
  assert.deepEqual(writes, []);
});

test("an expanded comment cannot change photos or advance the edit version until shortened", async () => {
  const { save, review, writes } = setup();
  const tooLong = "½" + "a".repeat(1997) + "!";
  const refused = await save({ comment: tooLong, photos: [] });
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /2,001.*2,000/);
  assert.deepEqual(writes, []);
  assert.equal(review.updatedAt, version);
  const corrected = await save({ comment: "½" + "a".repeat(1996) + "🪵" });
  assert.equal(corrected.status, 200);
  assert.equal(review.comment, "1⁄2" + "a".repeat(1996) + "🪵");
});

test("omitting a comment preserves it and explicit null or whitespace still clears it", async () => {
  for (const [patch, expected] of [[{}, "Original"], [{ comment: null }, null], [{ comment: "  " }, null]]) {
    const { save, review } = setup();
    review.comment = "Original";
    assert.equal((await save(patch)).status, 200);
    assert.equal(review.comment, expected);
  }
});

test("the raw edit limit is unchanged and stale edits still get the conflict message", async () => {
  const { save, writes } = setup();
  assert.equal((await save({ comment: " " + "a".repeat(2000) })).status, 400);
  const stale = await save({ comment: "½" + "a".repeat(1998), expectedUpdatedAt: new Date(0).toISOString() });
  assert.equal(stale.status, 409);
  assert.deepEqual(writes, []);
});

test("photo edits preserve retained IDs and only delete explicitly removed photos", async () => {
  const { save, writes } = setup();
  assert.equal((await save({ photos: [b, c] })).status, 200);
  assert.deepEqual(writes.slice(1), [
    { update: { where: { id: "1" }, data: { sortOrder: 0 } } },
    { create: { data: { reviewId: "r", url: c, sortOrder: 1 } } },
    { deleteMany: { where: { reviewId: "r", id: { in: ["0"] } } } },
    "sync",
    "summary",
  ]);
});

test("a stale delete cannot remove an edit or reply, even during the transaction", async () => {
  const { remove, writes, review, prisma } = setup();
  assert.equal((await remove(null)).status, 428);
  assert.equal((await remove(new Date(0).toISOString())).status, 409);
  const begin = prisma.$transaction;
  prisma.$transaction = (run) => {
    review.updatedAt = new Date(+version + 1);
    return begin(run);
  };
  assert.equal((await remove()).status, 409);
  assert.deepEqual(writes, []);
});

test("two deletes refresh maker ratings exactly once", async () => {
  const { remove, writes } = setup();
  const results = await Promise.all([remove(), remove()]);
  assert.deepEqual(results.map((response) => response.status).sort(), [200, 409]);
  assert.deepEqual(writes, ["removed", "summary"]);
});

test("confirmed edits keep separate listing and account return targets", () => {
  const composer = readFileSync(new URL("../src/components/ReviewComposer.tsx", import.meta.url), "utf8");
  assert.match(composer, /const history = url\.pathname === "\/account\/reviews"/);
  assert.match(composer, /const editId = url\.searchParams\.get\("redit"\)/);
  assert.match(composer, /const returnToReview = history\s*\? editId === existing!\.id && url\.searchParams\.getAll\("redit"\)\.length === 1\s*: editId === "1"/);
  assert.match(
    composer,
    /if \(returnToReview\) \{[\s\S]*?url\.searchParams\.delete\("redit"\);[\s\S]*?url\.hash = history \? "review-" \+ existing!\.id : "reviews";[\s\S]*?router\.replace\([\s\S]*?\}[\s\S]*?router\.refresh\(\);/,
  );
});

test("only the owner of an already replied-to review receives the reply lock code", async () => {
  const { save, review, writes } = setup();
  review.sellerReplyAt = new Date();
  const reply = await save();
  assert.equal(reply.status, 403);
  assert.equal((await reply.json()).code, "REVIEW_REPLY_LOCKED");
  review.reviewerId = "another";
  const foreign = await save();
  assert.equal(foreign.status, 404);
  assert.equal((await foreign.json()).code, undefined);
  review.reviewerId = "buyer";
  review.sellerReplyAt = null;
  review.createdAt = new Date(0);
  const expired = await save();
  assert.equal(expired.status, 403);
  assert.equal((await expired.json()).code, undefined);
  assert.deepEqual(writes, []);
});
