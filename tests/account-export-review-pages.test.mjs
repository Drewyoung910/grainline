import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { RENDERED_ACCOUNT_HEADER } from "../src/lib/renderedAccountPrecondition.ts";

const route = "src/app/api/account/export/route.ts";
const lib = (name, imports) => loadWithStubs(`src/lib/${name}.ts`, imports);

async function download({ count, omitLast = false, movedLast = false }) {
  const reviews = Array.from({ length: count }, (_, i) => ({ id: "r" + i, listingId: "l" + i }));
  const sizes = [];
  const errors = [];
  let audits = 0;
  const contexts = lib("listingReviewHistoryAccess", {
    "@/lib/textLength": lib("textLength"),
    "@prisma/client": { Prisma: { sql: (_, ids) => ids } },
    "@/lib/dbUserContext": { withDbUserContext: async (actor, fn) => {
      assert.equal(actor, "owner");
      return fn({ $queryRaw: async ids => {
        sizes.push(ids.length);
        return ids.filter(id => !omitLast || id !== reviews.at(-1).id).reverse().map(reviewId => ({
          reviewId,
          listingId: movedLast && reviewId === reviews.at(-1).id ? "moved" : "l" + reviewId.slice(1),
          listingTitle: "Title " + reviewId,
          sellerProfileId: "other-shop",
          listingPhotoUrl: null,
        }));
      } });
    } },
  });

  // Unrelated sections are empty. Use the real owner query, context decoder and JSON attachment.
  const emptySections = Object.fromEntries([...readFileSync(route, "utf8").matchAll(/from "(@\/lib\/[^"]+)"/g)]
    .map(([, name]) => [name, new Proxy({}, { get: () => async () => [] })]));
  const empty = { findMany: async () => [] };
  const { POST } = loadWithStubs(route, {
    ...emptySections,
    "@clerk/nextjs/server": { auth: async () => ({ userId: "viewer", factorVerificationAge: [1, -1] }) },
    "@/lib/ensureUser": { ensureUser: async () => ({ id: "owner", clerkId: "viewer" }), isAccountAccessError: () => false },
    "@/lib/userEmailAddressOwnerAccess": { ownerUserAccountEmailAddressState: async () => ({ rows: [] }) },
    "@/lib/sellerOwnerPrivateAccess": { sellerOwnerExportProfile: async () => null },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/audit": { logUserAuditAction: async () => ++audits },
    "@/lib/serverErrorLogger": { logServerError: error => errors.push(error.message) },
    "@/lib/requestOriginGuard": lib("requestOriginGuard"),
    "@/lib/accountExportFormat": lib("accountExportFormat", { "./privateResponse.ts": lib("privateResponse") }),
    "@/lib/accountExportPayload": lib("accountExportPayload"),
    "@/lib/accountExportReverification": lib("accountExportReverification"),
    "@/lib/privateResponse": lib("privateResponse"),
    "@/lib/httpStatus": lib("httpStatus"),
    "@/lib/renderedAccountPrecondition": { RENDERED_ACCOUNT_HEADER },
    "@/lib/listingReviewHistoryAccess": contexts,
    "@/lib/db": { prisma: { blogPost: empty, blogComment: empty, review: { findMany: async ({ where }) => {
      assert.deepEqual(where, { reviewerId: "owner" });
      return reviews;
    } } } },
  });
  const response = await POST(new Request("https://market.invalid/api/account/export", {
    method: "POST", headers: { Origin: "https://market.invalid", [RENDERED_ACCOUNT_HEADER]: "viewer" },
  }));
  return { response, audits, sizes, errors };
}

test("account download resolves all review titles beyond one context input limit", async () => {
  const { response, audits, sizes, errors } = await download({ count: 10_001 });
  assert.equal(response.status, 200, errors.join(", "));
  assert.equal(audits, 1);
  assert.deepEqual(sizes, [...Array(50).fill(200), 1]);
  const { reviews } = await response.json();
  assert.equal(reviews.length, 10_001);
  assert.ok(reviews.every((r, i) => r.id === "r" + i && r.listing.title === "Title " + r.id));
  assert.doesNotMatch(JSON.stringify(reviews), /other-shop/);
});

test("a missing title on the last page fails the whole account download", async () => {
  const { response, audits, sizes, errors } = await download({ count: 10_001, omitLast: true });
  assert.deepEqual(sizes, [...Array(50).fill(200), 1]);
  assert.deepEqual(errors, ["Account export Listing review history is incomplete"]);
  assert.equal(response.status, 500);
  assert.equal(response.headers.has("content-disposition"), false);
  assert.equal(audits, 0);
});

test("a different listing for the same review on the last page refuses the download", async () => {
  const { response, audits, sizes, errors } = await download({ count: 10_001, movedLast: true });
  assert.deepEqual(sizes, [...Array(50).fill(200), 1]);
  assert.equal(response.status, 500);
  assert.deepEqual(errors, ["Account export Listing review history is incomplete"]);
  assert.equal(response.headers.has("content-disposition"), false);
  assert.equal(audits, 0);
});
