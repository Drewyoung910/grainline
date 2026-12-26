import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as textLength from "../src/lib/textLength.ts";

const { adminAuditLogAccountDeletionCandidates } = loadWithStubs("src/lib/adminAuditLogAccess.ts", {
  "@prisma/client": { Prisma: { sql: (strings, ...values) => ({ strings, values }) } },
  "@/lib/textLength": textLength,
});

function input(targetIds) {
  return {
    sideEffectId: "effect_1",
    claimGeneration: 1n,
    claimToken: "0f8fad5b-d9cb-469f-a165-70867728950e",
    userId: "user_1",
    targetIds,
    referenceValues: ["user_1", "clerk_1", "seller_1"],
    afterId: null,
  };
}

test("account deletion passes every listing a maker owns to the audit search", async () => {
  for (const listings of [0, 14, 15, 600]) {
    const targetIds = ["user_1", "seller_1", ...Array.from({ length: listings }, (_, i) => `listing_${i}`)];
    const queries = [];
    const client = { $queryRaw: async (query) => { queries.push(query); return []; } };
    assert.deepEqual(await adminAuditLogAccountDeletionCandidates(client, input(targetIds)), []);
    assert.equal(queries.length, 1);
    assert.deepEqual(queries[0].values.find((value) => Array.isArray(value)), targetIds);
  }
});

test("the audit search still refuses a malformed account scope", async () => {
  const client = { $queryRaw: async () => assert.fail("must not query") };
  for (const targetIds of [[], ["seller_1"], ["user_1", ""], ["user_1", "x".repeat(256)]]) {
    await assert.rejects(adminAuditLogAccountDeletionCandidates(client, input(targetIds)), RangeError);
  }
});
