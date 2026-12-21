import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as http from "../src/lib/httpStatus.ts";
import * as responses from "../src/lib/privateResponse.ts";
import * as originGuard from "../src/lib/requestOriginGuard.ts";

const version = new Date(Date.now() - 1000);
const [a, b, c] = ["a", "b", "c"].map((name) => `https://images.example/${name}`);

function setup({ refreshFailures = [] } = {}) {
  let reads = 0;
  const refreshes = [];
  const refreshErrors = [];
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
    "@/lib/httpStatus": http,
    "@/lib/privateResponse": responses,
    "@/lib/requestOriginGuard": originGuard,
    "@/lib/db": { prisma },
    "@clerk/nextjs/server": { auth: () => ({ userId: "clerk" }) },
    "@/lib/userIdentityAccess": { userClerkGate: () => ({ id: "buyer" }) },
    "@/lib/requestBody": { readBoundedJson: (request) => request.json() },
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
    "@/lib/searchCache": {
      revalidateFeaturedMakerCaches: () => {
        refreshes.push("featured-makers");
        if (refreshFailures.includes("featured-makers")) throw new Error("featured cache unavailable");
      },
    },
    "next/cache": {
      revalidatePath: (path) => {
        refreshes.push(path);
        if (refreshFailures.includes(path)) throw new Error(`path cache unavailable: ${path}`);
      },
    },
    "@sentry/nextjs": {
      captureException: (_error, context) => refreshErrors.push(context),
    },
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
    refreshes,
    refreshErrors,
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

test("post-commit cache failures cannot turn confirmed edits or deletes into failed requests", async () => {
  const edit = setup({ refreshFailures: ["/account/reviews", "featured-makers"] });
  assert.equal((await edit.save()).status, 200);
  assert.deepEqual(edit.refreshes, ["/account/reviews", "featured-makers", "/listing/desk"]);
  assert.deepEqual(
    edit.refreshErrors.map((context) => context.tags.target),
    ["account-reviews", "featured-makers"],
  );

  const removal = setup({
    refreshFailures: ["featured-makers", "/listing/desk", "/account/reviews"],
  });
  assert.equal((await removal.remove()).status, 200);
  assert.deepEqual(removal.refreshes, ["featured-makers", "/listing/desk", "/account/reviews"]);
  assert.deepEqual(
    removal.refreshErrors.map((context) => context.tags.target),
    ["featured-makers", "listing", "account-reviews"],
  );
});
