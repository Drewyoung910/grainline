import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const source = (path) => resolve(process.cwd(), path);
const limits = loadWithStubs(source("src/lib/sellerProfileLimits.ts"));
const { movedItem, nearestSlot, shiftedIndex } = loadWithStubs(source("src/lib/sortableGrid.ts"));

test("photo sorting: the neighbours' places while dragging match the order after release", () => {
  const list = ["a", "b", "c", "d", "e"];
  for (let from = 0; from < list.length; from += 1) {
    for (let over = 0; over < list.length; over += 1) {
      const after = movedItem(list, from, over);
      list.forEach((item, index) => assert.equal(after[shiftedIndex(index, from, over)], item, `${from} to ${over}`));
    }
  }
  assert.deepEqual(list, ["a", "b", "c", "d", "e"], "the original list is untouched");
  assert.deepEqual(movedItem(list, 1, 9), list, "an impossible place changes nothing");
});

test("photo sorting: the opening is the place closest to the photo in hand", () => {
  const slots = [0, 110, 220].map((left) => ({ left, top: 0, width: 100, height: 125 }));
  assert.equal(nearestSlot(slots, 50, 60), 0);
  assert.equal(nearestSlot(slots, 106, 60), 1);
  assert.equal(nearestSlot(slots, 900, 60), 2);
});

// The real draft reader and saver, with the database operations as ports.
function drafts({ stored = [], limitReached = false, refuse = () => false } = {}) {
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
        if (refuse(listingId) || (!featured.has(listingId) && featured.size >= 6)) return { applied: false, featured: false };
        if (!featured.delete(listingId)) featured.add(listingId);
        return { applied: true, featured: featured.has(listingId) };
      },
    },
  });
  const form = ({ faq, before, chosen = [] }) => {
    const data = new FormData();
    if (faq) data.set("faqChangesJson", JSON.stringify(faq));
    if (before) data.set("featuredListingIdsBefore", JSON.stringify(before));
    for (const id of chosen) data.append("featuredListingIds", id);
    return data;
  };
  return {
    ...loaded, calls, featured, form,
    save: (read, savedFaqs = []) => loaded.saveSellerProfileDrafts({}, {
      sellerProfileId: "seller", drafts: read.drafts, saved: { faqs: savedFaqs, featuredListingIds: stored },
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
  const f = drafts({ stored: ["a", "b", "c", "d", "hidden-1", "hidden-2"] });
  await f.save(f.readSellerProfileDrafts(f.form({ before: ["a", "b", "c", "d"], chosen: ["a", "b", "c", "d", "e"] })));
  assert.deepEqual([...f.featured], ["a", "b", "c", "d", "hidden-2", "e"]);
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

test("sliders: a link option can't start the browser's own drag, which cancelled the slide", () => {
  const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
  const react = {
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useRef: (initial) => ({ current: initial }), useEffect() {}, useLayoutEffect() {},
  };
  const SegmentedControl = loadWithStubs(source("src/components/SegmentedControl.tsx"), {
    react, "react/jsx-runtime": jsx, "next/link": { default: "a" }, "next/navigation": { useRouter: () => ({}) },
  }).default;
  const tree = SegmentedControl({ label: "Filter", value: "all", options: [{ value: "all", label: "All", href: "/a" }, { value: "sold", label: "Sold", href: "/b" }] });
  const links = [tree.props.children].flat(2).filter((node) => node?.type === "a");
  assert.equal(links.length, 2);
  assert.ok(links.every((link) => link.props.draggable === false));
  let prevented = false;
  tree.props.onDragStart({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
});

test("Workshop: orders to fulfill show the first piece, and keep the icon when it has no photo", () => {
  const { workshopAttentionRows } = loadWithStubs(source("src/lib/workshopQueue.ts"));
  const base = { ordersToShip: 1, orderNames: ["Keepsake box"], unreadMessages: 0, underReview: 0, rejected: 0, lowStock: [] };
  const photo = workshopAttentionRows({ ...base, orderImageUrl: "https://cdn.example/box.jpg" }).find((row) => row.key === "orders");
  assert.equal(photo.imageUrl, "https://cdn.example/box.jpg");
  const none = workshopAttentionRows(base).find((row) => row.key === "orders");
  assert.equal(none.imageUrl, null);
  assert.equal(none.icon, "truck");
});
