import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function scenario(snapshot, options = {}) {
  const tx = {}, events = [];
  const methods = {
    async toggleSellerOwnerFeaturedListing(client, { sellerProfileId, listingId }) {
      assert.equal(client, tx);
      assert.equal(sellerProfileId, "shop");
      events.push(listingId);
      if (listingId === "first") return { applied: !options.refuseFirst, featured: false };
      if (listingId === "new") return { applied: !options.refuseNew, featured: !options.refuseNew };
      return { applied: false, featured: Boolean(options.conflict) };
    },
    async sellerOwnerProfileEditorStateInTransaction(client, id) {
      assert.equal(client, tx);
      assert.equal(id, "shop");
      events.push("verify");
      return snapshot && { featuredListingIds: snapshot };
    },
  };
  const { saveSellerProfileDrafts, SellerProfileDraftRefusal } = loadWithStubs("src/lib/sellerProfileDrafts.ts", {
    "@/lib/sellerOwnerPrivateAccess": methods,
  });
  const save = () => saveSellerProfileDrafts(tx, {
    sellerProfileId: "shop",
    saved: { faqs: [], featuredListingIds: ["first", "second", "third", "vacation"] },
    drafts: {
      faqIdsToRemove: [], faqsToAdd: [],
      listingsToUnfeature: ["first", "second", "third"], listingsToFeature: ["new"],
    },
  });
  return { events, save, SellerProfileDraftRefusal };
}

test("an unexpected removal during save asks for a refresh without claiming six slots are full", async () => {
  const f = scenario([]);
  await assert.rejects(f.save(), error => {
    assert.ok(error instanceof f.SellerProfileDraftRefusal);
    assert.match(error.message, /featured listings changed/i);
    assert.doesNotMatch(error.message, /six/i);
    return true;
  });
  assert.deepEqual(f.events, ["first", "second", "verify"]);
});

test("one verified prune satisfies only the removals it already performed", async () => {
  const f = scenario(["vacation", "other-tab"]);
  await f.save();
  assert.deepEqual(f.events, ["first", "second", "verify", "new"]);
});

for (const [label, snapshot, options, events] of [
  ["first removal refused", ["vacation"], { refuseFirst: true }, ["first"]],
  ["conflicting toggle", ["vacation"], { conflict: true }, ["first", "second"]],
  ["owner unavailable", null, {}, ["first", "second", "verify"]],
  ["pick remains", ["vacation", "second"], {}, ["first", "second", "verify"]],
  ["unrequested loss", [], {}, ["first", "second", "verify"]],
  ["new addition refused", ["vacation"], { refuseNew: true }, ["first", "second", "verify", "new"]],
]) {
  test("featured save still refuses when " + label, async () => {
    const f = scenario(snapshot, options);
    await assert.rejects(f.save(), f.SellerProfileDraftRefusal);
    assert.deepEqual(f.events, events);
  });
}
