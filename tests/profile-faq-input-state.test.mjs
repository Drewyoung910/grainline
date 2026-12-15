import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import React from "react";
import { Prisma } from "@prisma/client";
import { renderToStaticMarkup } from "react-dom/server";
import sanitizeHtml from "sanitize-html";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.FAQ_INPUT_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
const normalization = loadWithStubs(source("src/lib/textNormalization.ts"));
const sanitize = loadWithStubs(source("src/lib/sanitize.ts"), {
  "sanitize-html": { default: sanitizeHtml }, "./textNormalization.ts": normalization,
});
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
const limits = loadWithStubs(source("src/lib/sellerProfileLimits.ts"));

// Execute the real page, its Save profile action and the real draft reader and
// saver, not extracted copies. Auth, rate admission, owner reads/writes and
// cache invalidation are explicit non-live ports; this is not database-policy
// or native form proof.
async function fixture({ stored = [], active = [], lookup, publicCards = [], concurrentFaq = null, conflict = null } = {}) {
  const cardReads = [], toggles = [];
  const session = { userId: "clerk-fixture" }, admission = { success: true };
  const writes = [], profileWrites = [], profileInputs = [], invalidations = [], rates = [], ownerReads = [];
  let atLimit = false;
  const attempts = [], snapshots = [];
  const retry = loadWithStubs(source("src/lib/transactionRetry.ts"), { "@prisma/client": { Prisma } });
  const context = loadWithStubs(source("src/lib/dbUserContext.ts"), {
    "@/lib/dbUserContextState": loadWithStubs(source("src/lib/dbUserContextState.ts")),
    "@/lib/transactionRetry": retry,
    "@/lib/db": { prisma: {
      async $transaction(work, options) {
        const tx = {
          async $queryRaw(parts, userId) {
            assert.match(parts.join("?"), /set_config\('app.user_id'/);
            tx.userId = userId;
            return [{ user_id: userId }];
          },
        };
        attempts.push({ tx, options });
        const result = await work(tx);
        if (conflict) throw conflict;
        if (concurrentFaq && attempts.length === 1) {
          throw Object.assign(new Error("concurrent write"), { code: "40001" });
        }
        return result;
      },
    } },
  });
  const privateAccess = {
    sellerOwnerProfileEditorState: async () => ({ displayName: "Oak", faqs: [], featuredListingIds: stored }),
    readSellerOwnerProfileEditorState: async (tx, sellerId) => {
      assert.equal(tx, attempts.at(-1).tx);
      assert.equal(tx.userId, "actor");
      assert.equal(sellerId, "seller");
      snapshots.push(tx);
      const faqs = concurrentFaq && attempts.length > 1 ? [concurrentFaq] : [];
      return { displayName: "Oak", faqs, featuredListingIds: stored };
    },
    toggleSellerOwnerFeaturedListing: async (tx, { sellerProfileId, listingId }) => {
      toggles.push([tx.userId, sellerProfileId, listingId]);
      return { applied: true, featured: !stored.includes(listingId) };
    },
    updateSellerOwnerProfile: async (tx, input) => { profileInputs.push(input); profileWrites.push(tx.userId); return { duplicateDisplayName: false }; },
  };
  const drafts = loadWithStubs(source("src/lib/sellerProfileDrafts.ts"), {
    "@/lib/sanitize": sanitize, "@/lib/sellerProfileLimits": limits, "@/lib/sellerOwnerPrivateAccess": privateAccess,
    "@/lib/sellerFaqAccess": { createOwnerSellerFaq: async (tx, ...faq) => {
      writes.push([tx.userId, ...faq]);
      return { resultStatus: atLimit ? "LIMIT_REACHED" : "OK" };
    } },
  });
  const loaded = loadWithStubs(source("src/app/dashboard/profile/page.tsx"), {
    "react/jsx-runtime": jsx,
    "@clerk/nextjs/server": { auth: async () => session },
    "@/lib/ensureSeller": { ensureSeller: async () => {
      ownerReads.push(true);
      return { me: { id: "actor" }, seller: { id: "seller", userId: "actor", displayName: "Oak" } };
    } },
    "@prisma/client": { ListingStatus: { ACTIVE: "ACTIVE" } },
    "@/components/ActionForm": { default: "action-form" },
    "@/components/FeaturedListingEditor": { default: "featured-editor" },
    "@/components/ShopFaqEditor": { default: "faq-editor" },
    "@/lib/sellerOwnerPrivateAccess": privateAccess,
    "@/lib/sellerProfileDrafts": drafts,
    "@/lib/sellerProfileLimits": limits,
    "@/lib/dbUserContext": context,
    "@/lib/transactionRetry": retry,
    "@/lib/uploadPersistenceVerification": { filterVerifiedFirstPartyMediaUrlsForUser: async () => [] },
    "@/lib/sellerProfileText": { SELLER_PROFILE_TEXT_LIMITS: {}, cleanSellerProfileRichText: () => null },
    "@/lib/sellerShopSettingsInput": await import("../src/lib/sellerShopSettingsInput.ts"),
    "@/lib/sellerProfilePublicAccess": { sellerPublicListingCards: lookup, sellerListingCardsInContext: async (tx, ids) => {
      assert.equal(tx, snapshots.at(-1));
      cardReads.push([tx.userId, ids]);
      return publicCards;
    } },
    "@/lib/listingOwnerAccess": { listingOwnerSummaryRows: async () => active },
    "@/lib/publicPaths": { publicSellerPath: id => `/seller/${id}` },
    "@/lib/sanitize": sanitize,
    "@/lib/ratelimit": { sellerProfileRatelimit: "profile-rate", safeRateLimit: async (...args) => { rates.push(args); return admission; } },
    "@/lib/profanity": { containsSlur: value => value.includes("fixture-refused"), SHOP_TEXT_SLUR_MESSAGE: "Please edit the shop language." },
    "next/cache": { revalidatePath: path => invalidations.push(path) },
    "next/navigation": { redirect: path => { throw new Error(`Unexpected redirect: ${path}`); } },
  });
  const tree = await loaded.default({ searchParams: Promise.resolve({}) });
  const form = nodes(tree).find(node => node.type === "action-form" && nodes(node).some(child => child.type === "faq-editor"));
  assert.ok(form?.props.action, "the FAQs sit inside the Save profile form");
  ownerReads.length = 0;
  return {
    form, writes, profileWrites, profileInputs, attempts, snapshots, invalidations, rates, ownerReads, session, admission, cardReads, toggles,
    setAtLimit: () => { atLimit = true; },
    async submit(question = "Can you match a finish?", answer = "Yes, please send a sample.") {
      const data = new FormData(); data.set("displayName", "Oak");
      data.set("faqChangesJson", JSON.stringify({ add: [{ question, answer }], remove: [] }));
      return form.props.action(null, data);
    },
  };
}

for (const [name, question, answer, message] of [
  ["question", "q".repeat(201), "A complete answer", /question.*200 characters/],
  ["answer", "A question", "a".repeat(2001), /answer.*2,000 characters/],
  ["Unicode question", "🪵".repeat(201), "A complete answer", /question.*200 characters/],
  ["Unicode answer", "A question", "🪵".repeat(2001), /answer.*2,000 characters/],
  ["normalized question", "ﬃ".repeat(67), "A complete answer", /question.*200 characters/],
]) {
  test(`FAQ refuses an over-limit ${name} without silently writing a prefix`, async () => {
    const f = await fixture(), result = await f.submit(question, answer);
    assert.equal(result.ok, false); assert.match(result.error, message);
    assert.deepEqual(f.writes, []); assert.deepEqual(f.profileWrites, []); assert.deepEqual(f.invalidations, []);
    assert.deepEqual(f.rates, [["profile-rate", "clerk-fixture"]]);
  });
}
test("FAQ accepts both exact text boundaries without changing either value", async () => {
  const f = await fixture(), question = "q".repeat(200), answer = "a".repeat(2000);
  assert.deepEqual(await f.submit(question, answer), { ok: true });
  assert.deepEqual(f.writes, [["actor", question, answer]]);
  assert.deepEqual(f.profileWrites, ["actor"], "the profile and its FAQs save together");
  assert.deepEqual(f.invalidations, ["/dashboard/profile", "/seller/seller", "/"]);
});
test("FAQ limits count Unicode characters rather than splitting surrogate pairs", async () => {
  const f = await fixture(), question = "🪵".repeat(200), answer = "🪵".repeat(2000);
  assert.deepEqual(await f.submit(question, answer), { ok: true });
  assert.deepEqual(f.writes, [["actor", question, answer]]);
});
test("FAQ measures sanitized, normalized text and retains safe ampersands/newlines", async () => {
  const f = await fixture(), question = "q".repeat(200), answer = "a".repeat(2000);
  assert.deepEqual(await f.submit(` <b>${question}</b> `, ` <p>${answer}</p> `), { ok: true });
  assert.deepEqual(f.writes, [["actor", question, answer]]);
  assert.deepEqual(await f.submit("Oak &amp; Iron?", "First line\nSecond line"), { ok: true });
  assert.deepEqual(f.writes[1], ["actor", "Oak & Iron?", "First line\nSecond line"]);
});
test("FAQ can be corrected after refusal and only the corrected value is written", async () => {
  const f = await fixture();
  assert.equal((await f.submit("A question", "a".repeat(2001))).ok, false);
  assert.equal((await f.submit("A question", "A shorter complete answer")).ok, true);
  assert.deepEqual(f.writes, [["actor", "A question", "A shorter complete answer"]]);
  assert.equal(f.form.props.preserveOnError, true);
});
test("FAQ keeps empty-field and content refusals before owner writes", async () => {
  const f = await fixture();
  for (const [question, answer] of [["<b> </b>", "Answer"], ["Question", "<p> </p>"]]) {
    assert.match((await f.submit(question, answer)).error, /both a question and an answer/);
  }
  assert.match((await f.submit("Question", "fixture-refused")).error, /edit the shop language/);
  assert.deepEqual(f.writes, []); assert.deepEqual(f.profileWrites, []); assert.deepEqual(f.invalidations, []);
});
test("FAQ rechecks sign-in and rate admission when submitting the rendered form", async () => {
  const f = await fixture(); f.session.userId = null;
  await assert.rejects(f.submit(), /Unexpected redirect: \/sign-in/);
  assert.deepEqual(f.rates, []); assert.deepEqual(f.ownerReads, []);
  f.session.userId = "clerk-fixture"; f.admission.success = false;
  assert.match((await f.submit()).error, /Too many profile updates/);
  assert.deepEqual(f.ownerReads, []); assert.deepEqual(f.writes, []);
});
test("FAQ preserves the owner-authority cap refusal without announcing a save", async () => {
  const f = await fixture(); f.setAtLimit();
  assert.match((await f.submit()).error, /up to 20 FAQs/);
  assert.equal(f.writes.length, 1); assert.deepEqual(f.profileWrites, [], "a refused FAQ saves nothing else either");
  assert.deepEqual(f.invalidations, []);
});
test("FAQ fields describe their limits and preserve the full editable draft", async () => {
  const ShopFaqEditor = loadWithStubs(source("src/components/ShopFaqEditor.tsx"), {
    "react-dom": { useFormStatus: () => ({ pending: false }) }, "@/lib/sellerProfileLimits": limits,
  }).default;
  const html = renderToStaticMarkup(React.createElement(ShopFaqEditor, { faqs: [{ id: "kept", question: "Kept?", answer: "Yes" }] }));
  for (const [id, limit] of [["profile-faq-question", "200 characters"], ["profile-faq-answer", "2,000 characters"]]) {
    const field = new RegExp(`<(?:input|textarea)[^>]*id="${id}"[^>]*>`).exec(html)?.[0];
    assert.ok(field, `${id} is rendered`);
    const hintId = /aria-describedby="([^"]+)"/.exec(field)?.[1];
    assert.match(html, new RegExp(`id="${hintId}"[^>]*>[^<]*${limit}`), "limit guidance is associated with its field");
    // A UTF-16 native maxLength would silently clip pastes and exclude valid
    // Unicode text before the normalized code-point check can explain a refusal.
    assert.doesNotMatch(field, /maxlength/i);
    assert.doesNotMatch(field, /required/, "an untouched FAQ never blocks saving the profile");
  }
  assert.match(html, /name="faqChangesJson" value="{&quot;add&quot;:\[\],&quot;remove&quot;:\[\]}"/, "opening the page changes nothing");
  assert.equal((await fixture()).form.props.preserveOnError, true);
});

test("Save profile rechecks the owner and visibility of the proposed featured listings", async () => {
  const before = ["a", "b", "c", "d", "e"];
  const stored = [...before, "hidden"];
  for (const owner of [null, "other", "seller"]) {
    const publicCards = before.map(listingId => ({ listingId, sellerProfileId: "seller" }));
    if (owner) publicCards.push({ listingId: "new", sellerProfileId: owner });
    const f = await fixture({ stored, publicCards });
    const data = new FormData();
    data.set("displayName", "Oak");
    data.set("featuredListingIdsBefore", JSON.stringify(before));
    data.set("featuredHiddenIdsBefore", JSON.stringify(["hidden"]));
    for (const id of [...before, "new"]) data.append("featuredListingIds", id);
    const result = await f.form.props.action(null, data);
    assert.deepEqual(f.cardReads, [["actor", [...stored, "new"]]]);
    assert.equal(result.ok, owner === "seller");
    if (owner === "seller") {
      assert.deepEqual(f.toggles, [["actor", "seller", "new"]]);
      assert.deepEqual(f.profileWrites, ["actor"]);
      assert.ok(f.invalidations.includes("/seller/seller"));
      assert.ok(f.invalidations.includes("/"));
    } else {
      assert.deepEqual(f.toggles, []);
      assert.deepEqual(f.profileWrites, []);
      assert.deepEqual(f.invalidations, []);
    }
  }
});

test("Save profile refuses incomplete FAQ drafts without updating the shop", async () => {
  for (const [question, answer] of [[" ", "answer"], ["question", " "]]) {
    const f = await fixture();
    assert.match((await f.submit(question, answer)).error, /both a question and an answer/);
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.profileWrites, []);
    assert.deepEqual(f.cardReads, []);
  }
});

test("a concurrent profile save rereads FAQs before replaying only the database work", async () => {
  const faq = { id: "earlier", question: "Finish?", answer: "Oil" };
  const f = await fixture({ concurrentFaq: faq });
  assert.deepEqual(await f.submit(faq.question, faq.answer), { ok: true });
  assert.equal(f.attempts.length, 2);
  assert.equal(f.snapshots.length, 2);
  assert.notEqual(f.snapshots[0], f.snapshots[1]);
  for (const attempt of f.attempts) assert.equal(attempt.options.isolationLevel, "Serializable");
  assert.deepEqual(f.writes, [["actor", faq.question, faq.answer]], "only the aborted attempt tried to insert");
  assert.equal(f.rates.length, 1);
  assert.equal(f.ownerReads.length, 1);
  assert.equal(f.invalidations.filter(path => path === "/seller/seller").length, 1);
});

test("saving profile fields alone needs no draft snapshot or stronger isolation", async () => {
  const f = await fixture();
  const data = new FormData();
  data.set("displayName", "Oak");
  assert.deepEqual(await f.form.props.action(null, data), { ok: true });
  assert.equal(f.attempts.length, 1);
  assert.equal(f.attempts[0].options.isolationLevel, undefined);
  assert.deepEqual(f.snapshots, []);
  assert.deepEqual(f.profileWrites, ["actor"]);
});

test("repeated conflicts preserve profile input without announcing a save", async () => {
  const f = await fixture({ conflict: Object.assign(new Error("write conflict"), { code: "40001" }) });
  const result = await f.submit();
  assert.equal(result.ok, false);
  assert.match(result.error, /try saving again/);
  assert.equal(f.form.props.preserveOnError, true);
  assert.equal(f.snapshots.length, 3);
  assert.equal(f.rates.length, 1);
  assert.deepEqual(f.invalidations, []);
});

test("unknown save failures are not replayed as transaction conflicts", async () => {
  const f = await fixture({ conflict: new Error("connection lost") });
  await assert.rejects(f.submit(), /connection lost/);
  assert.equal(f.attempts.length, 1);
  assert.deepEqual(f.invalidations, []);
});

test("the profile picker bounds simultaneous reads, keeps order and never shows foreign cards", async () => {
  const active = Array.from({ length: 501 }, (_, i) => ({ id: "piece-" + i, title: "Piece", photos: [] }));
  let pending = 0, peak = 0;
  const pages = [];
  const lookup = async (viewer, ids) => {
    assert.equal(viewer, "actor");
    pages.push(ids.length);
    peak = Math.max(peak, ++pending);
    await new Promise(resolve => setImmediate(resolve));
    pending--;
    return ids.map(listingId => ({ listingId, sellerProfileId: listingId === "piece-4" ? "other" : "seller" }));
  };
  const { form } = await fixture({ active, lookup, stored: ["piece-4", "piece-500"] });
  const editor = nodes(form).find(node => node.type === "featured-editor");
  assert.deepEqual(pages, [100, 100, 100, 100, 100, 1]);
  assert.ok(peak <= 2, "one editor started " + peak + " simultaneous transactions");
  assert.deepEqual(editor.props.featuredIds, ["piece-500"]);
  assert.deepEqual(editor.props.listings.map(l => l.id), active.map(l => l.id).filter(id => id !== "piece-4"));
  await assert.rejects(fixture({ active, lookup: async () => { throw new Error("card read failed"); } }), /card read failed/);
});

test("removing picks rechecks eligibility even when there are no additions", async () => {
  const stored = ["sold", "archived", "kept"];
  const f = await fixture({ stored, publicCards: [{ listingId: "kept", sellerProfileId: "seller" }] });
  const data = new FormData();
  data.set("displayName", "Oak");
  data.set("featuredListingIdsBefore", JSON.stringify(stored));
  data.append("featuredListingIds", "kept");
  assert.equal((await f.form.props.action(null, data)).ok, true);
  assert.deepEqual(f.cardReads, [["actor", stored]]);
  assert.deepEqual(f.toggles, [["actor", "seller", "sold"]]);
});

test("an enabled blank gift-wrap price is saved as explicit free wrapping", async () => {
  for (const [enabled, price, cents] of [[true, "", 0], [true, "0", 0], [true, "4.50", 450], [false, "", null]]) {
    const f = await fixture();
    const data = new FormData();
    data.set("displayName", "Oak");
    if (enabled) data.set("offersGiftWrapping", "on");
    data.set("giftWrappingPriceCents", price);
    assert.deepEqual(await f.form.props.action(null, data), { ok: true });
    assert.equal(f.profileInputs[0].offersGiftWrapping, enabled);
    assert.equal(f.profileInputs[0].giftWrappingPriceCents, cents);
  }
});
