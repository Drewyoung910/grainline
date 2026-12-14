import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const source = (path) => resolve(process.cwd(), path);
const limits = loadWithStubs(source("src/lib/sellerProfileLimits.ts"));

// The real draft reader and saver, with the database operations as ports.
function drafts({ stored = [], ineligible = [], limitReached = false, refuse = () => false } = {}) {
  const calls = [];
  const featured = new Set(stored);
  const loaded = loadWithStubs(source("src/lib/sellerProfileDrafts.ts"), {
    "@/lib/sellerProfileLimits": limits,
    "@/lib/sanitize": { sanitizeText: (value) => value.trim(), sanitizeRichText: (value) => value.trim() },
    "@/lib/sellerFaqAccess": {
      createOwnerSellerFaq: async (tx, question, answer) => { calls.push(["add", question, answer]); return { resultStatus: limitReached ? "LIMIT_REACHED" : "OK" }; },
      removeOwnerSellerFaq: async (tx, id) => { calls.push(["remove", id]); return 1; },
    },
    "@/lib/sellerOwnerPrivateAccess": {
      toggleSellerOwnerFeaturedListing: async (tx, { listingId }) => {
        calls.push(["toggle", listingId]);
        const removing = featured.has(listingId);
        if (refuse(listingId) || (!removing && ineligible.includes(listingId))) return { applied: false, featured: false };
        for (const id of ineligible) featured.delete(id);
        if (removing) featured.delete(listingId);
        else if (featured.size < 6) featured.add(listingId);
        else return { applied: false, featured: false };
        return { applied: true, featured: featured.has(listingId) };
      },
    },
  });
  const form = ({ faq, before, hidden, chosen = [] }) => {
    const data = new FormData();
    if (faq) data.set("faqChangesJson", JSON.stringify(faq));
    if (hidden) data.set("featuredHiddenIdsBefore", JSON.stringify(hidden));
    if (before) data.set("featuredListingIdsBefore", JSON.stringify(before));
    for (const id of chosen) data.append("featuredListingIds", id);
    return data;
  };
  return {
    ...loaded, calls, featured, form,
    save: (read, savedFaqs = []) => loaded.saveSellerProfileDrafts({}, {
      sellerProfileId: "seller", drafts: read.drafts, saved: {
        faqs: savedFaqs, featuredListingIds: stored,
        eligibleListingIds: [...stored, ...read.drafts.listingsToFeature].filter(id => !ineligible.includes(id)),
      },
    }),
  };
}

test("shop profile: a form without draft fields (an older tab) changes no FAQ or featured listing", () => {
  const f = drafts();
  const read = f.readSellerProfileDrafts(f.form({}));
  assert.equal(read.ok, true);
  assert.equal(f.hasSellerProfileDrafts(read.drafts), false);
});

test("shop profile: saving sends only what changed, so another window's picks survive", async () => {
  const f = drafts({ stored: ["kept", "dropped", "from-another-window"] });
  const read = f.readSellerProfileDrafts(f.form({ before: ["kept", "dropped"], chosen: ["kept", "new"] }));
  await f.save(read);
  assert.deepEqual(f.calls, [["toggle", "dropped"], ["toggle", "new"]]);
  assert.deepEqual([...f.featured], ["kept", "from-another-window", "new"]);
});

test("shop profile: a listing already in the wanted state is never toggled back", async () => {
  const f = drafts({ stored: ["already"] });
  await f.save(f.readSellerProfileDrafts(f.form({ before: ["gone"], chosen: ["already"] })));
  assert.deepEqual(f.calls, []);
  assert.deepEqual([...f.featured], ["already"]);
});

test("shop profile: a featured piece the maker can't see makes room, never one they chose", async () => {
  const f = drafts({ stored: ["a", "b", "c", "d", "hidden-1", "hidden-2"], ineligible: ["hidden-1", "hidden-2"] });
  await f.save(f.readSellerProfileDrafts(f.form({ before: ["a", "b", "c", "d"], hidden: ["hidden-1", "hidden-2"], chosen: ["a", "b", "c", "d", "e"] })));
  assert.deepEqual([...f.featured], ["a", "b", "c", "d", "e"]);
  assert.deepEqual(f.calls, [["toggle", "e"]]);
});

test("shop profile: a refused draft throws, so the whole save rolls back", async () => {
  const full = drafts({ limitReached: true });
  const faq = full.readSellerProfileDrafts(full.form({ faq: { add: [{ question: "Q", answer: "A" }], remove: [] } }));
  await assert.rejects(full.save(faq), (error) => error instanceof full.SellerProfileDraftRefusal && /up to 20 FAQs/.test(error.message));
  const f = drafts({ refuse: () => true });
  await assert.rejects(
    f.save(f.readSellerProfileDrafts(f.form({ before: [], chosen: ["sold"] }))),
    (error) => error instanceof f.SellerProfileDraftRefusal,
  );
});

test("shop profile: repeating a save whose answer was lost doesn't add the FAQ twice", async () => {
  const f = drafts();
  const read = f.readSellerProfileDrafts(f.form({ faq: { add: [{ question: "Q", answer: "A" }], remove: ["old"] } }));
  await f.save(read, [{ id: "saved", question: "Q", answer: "A" }]);
  assert.deepEqual(f.calls, [["remove", "old"]]);
});

test("shop profile: too many picks and altered fields are refused before any write", () => {
  const f = drafts();
  const seven = Array.from({ length: 7 }, (_, index) => `listing-${index}`);
  assert.match(f.readSellerProfileDrafts(f.form({ before: [], chosen: seven })).error, /up to 6 listings/);
  assert.equal(f.readSellerProfileDrafts(f.form({ before: [], chosen: ["not an id"] })).ok, false);
  assert.equal(f.readSellerProfileDrafts(f.form({ faq: { add: "x", remove: [] } })).ok, false);
  assert.equal(f.readSellerProfileDrafts(f.form({ faq: { add: [], remove: Array(21).fill("a") } })).ok, false);
  const broken = new FormData();
  broken.set("faqChangesJson", "{");
  assert.equal(f.readSellerProfileDrafts(broken).ok, false);
  assert.deepEqual(f.calls, []);
});

test("shop profile: a stale form cannot evict another window's sixth pick", async () => {
  const before = ["a", "b", "c", "d", "e"];
  const f = drafts({ stored: [...before, "other"] });
  const read = f.readSellerProfileDrafts(f.form({ before, chosen: [...before, "f"] }));
  await assert.rejects(f.save(read), f.SellerProfileDraftRefusal);
  assert.deepEqual(f.calls, []);
});

test("shop profile: reject malformed FAQ values and ambiguous snapshots", () => {
  const f = drafts();
  for (const question of [{}, ["text"], 42, true]) {
    const data = f.form({ faq: { add: [{ question, answer: "A" }], remove: [] } });
    assert.equal(f.readSellerProfileDrafts(data).ok, false);
  }
  for (const name of ["faqChangesJson", "featuredListingIdsBefore", "featuredHiddenIdsBefore"]) {
    const data = f.form({ faq: { add: [], remove: [] }, before: [] });
    data.set(name, name === "faqChangesJson" ? '{"add":[],"remove":[]}' : '[]');
    data.append(name, "broken");
    assert.equal(f.readSellerProfileDrafts(data).ok, false);
  }
});

test("shop profile: a hidden listing that is visible again cannot be displaced", async () => {
  const before = ["a", "b", "c", "d", "e"];
  const f = drafts({ stored: [...before, "restored"] });
  const read = f.readSellerProfileDrafts(f.form({ before, hidden: ["restored"], chosen: [...before, "f"] }));
  await assert.rejects(f.save(read), f.SellerProfileDraftRefusal);
  assert.deepEqual(f.calls, []);
});

test("shop profile: an unavailable addition cannot evict even an eligible replacement", async () => {
  const before = ["a", "b", "c", "d", "e"];
  const f = drafts({ stored: [...before, "old"], ineligible: ["old", "sold"] });
  const read = f.readSellerProfileDrafts(f.form({ before, hidden: ["old"], chosen: [...before, "sold"] }));
  await assert.rejects(f.save(read), f.SellerProfileDraftRefusal);
  assert.deepEqual(f.calls, []);
});

test("one save adds an identical cleaned FAQ only once and keeps distinct answers", async () => {
  const f = drafts();
  const faq = { question: "Finish?", answer: "Oil" };
  const read = f.readSellerProfileDrafts(f.form({ faq: {
    remove: [], add: [faq, { ...faq, answer: " Oil " }, { ...faq, answer: "Wax" }],
  } }));
  await f.save(read);
  assert.deepEqual(f.calls, [["add", "Finish?", "Oil"], ["add", "Finish?", "Wax"]]);
});
