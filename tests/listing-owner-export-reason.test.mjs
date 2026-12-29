import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const listing = {
  id: "item", title: "Cup", description: "", priceCents: 1000, priceVersion: 1,
  currency: "USD", status: "REJECTED", videoUrl: null, isPrivate: false, listingType: "IN_STOCK",
  stockQuantity: 1, processingTimeMinDays: null, processingTimeMaxDays: null, shipsWithinDays: null,
  category: null, tags: [], packagedWeightGrams: null, packagedLengthCm: null, packagedWidthCm: null,
  packagedHeightCm: null, reservedForUserId: null, customOrderConversationId: null, metaDescription: null,
  materials: [], productLengthIn: null, productWidthIn: null, productHeightIn: null,
  createdAt: new Date(0), updatedAt: new Date(0), photos: [], variantGroups: [],
};

function reader(rows) {
  return loadWithStubs("src/lib/listingOwnerAccess.ts", {
    "@prisma/client": {
      Category: {}, ListingStatus: { REJECTED: "REJECTED", ACTIVE: "ACTIVE" },
      ListingType: { IN_STOCK: "IN_STOCK" }, Prisma: { TransactionIsolationLevel: { RepeatableRead: "repeatable" } },
    },
    "@/lib/textLength": loadWithStubs("src/lib/textLength.ts"),
    "@/lib/dbUserContext": {
      withDbUserContext(actor, read, options) {
        assert.equal(options.isolationLevel, "repeatable");
        return read({ $queryRaw: async (sql, before, id, limit) => {
          assert.deepEqual([before, id, limit], [null, null, 100]);
          const query = sql.join("?");
          assert.match(query, /FROM public\.grainline_listing_owner_action_state\(page\.id\)/);
          assert.match(query, /detail\."listingId" = page\.id/);
          assert.match(query, /detail\.status = 'REJECTED'/);
          assert.match(query, /detail\."archivedAt" IS NULL/);
          assert.match(query, /detail\."rejectionReason" NOT LIKE 'Removed by Grainline staff\.%'/);
          return rows[actor] ?? [];
        } });
      },
    },
  }).listingOwnerExportRows;
}

test("owner export adds only that maker's current rejection message", async () => {
  const read = reader({
    first: [{ ...listing, sellerRejectionReason: "Add dimensions", staffNote: "private", reviewerId: "hidden" }],
    second: [{ ...listing, id: "other", sellerRejectionReason: "Add materials" }],
    missing: [{ ...listing, sellerRejectionReason: null, rejectionReason: "unrelated raw field" }],
  });
  assert.deepEqual(await read("first"), [{ ...listing, rejectionReason: "Add dimensions" }]);
  assert.deepEqual(await read("second"), [{ ...listing, id: "other", rejectionReason: "Add materials" }]);
  assert.deepEqual(await read("missing"), [listing]);
  assert.deepEqual(await read("unrelated"), []);
});

test("owner export rejects stale or malformed rejection projections", async () => {
  for (const extra of [
    { status: "ACTIVE", sellerRejectionReason: "old reason" },
    { sellerRejectionReason: "x".repeat(1001) },
    { sellerRejectionReason: { staffNote: "private" } },
  ]) {
    await assert.rejects(reader({ first: [{ ...listing, ...extra }] })("first"), /invalid row/);
  }
});
