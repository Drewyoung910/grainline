import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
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
function text(tree) {
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  if (Array.isArray(tree)) return tree.map(text).join("");
  return tree && typeof tree === "object" ? text(tree.props?.children) : "";
}

// Execute the real page and its actual form action/sanitizers, not an extracted
// copy. Auth, rate admission, owner reads/write and cache invalidation are
// explicit non-live ports; this is not database-policy or native form proof.
async function fixture() {
  const session = { userId: "clerk-fixture" }, admission = { success: true };
  const writes = [], invalidations = [], rates = [], ownerReads = [];
  let atLimit = false;
  const loaded = loadWithStubs(source("src/app/dashboard/profile/page.tsx"), {
    "react/jsx-runtime": jsx,
    "@clerk/nextjs/server": { auth: async () => session },
    "@/lib/ensureSeller": { ensureSeller: async () => {
      ownerReads.push(true);
      return { me: { id: "actor" }, seller: { id: "seller", userId: "actor", displayName: "Oak" } };
    } },
    "@prisma/client": { ListingStatus: { ACTIVE: "ACTIVE" } },
    "@/components/ActionForm": { default: "action-form", SubmitButton: "submit-button" },
    "@/lib/sellerOwnerPrivateAccess": { sellerOwnerProfileEditorState: async () => ({ faqs: [], featuredListingIds: [] }) },
    "@/lib/listingOwnerAccess": { listingOwnerSummaryRows: async () => [] },
    "@/lib/publicPaths": { publicSellerPath: id => `/seller/${id}` },
    "@/lib/sanitize": sanitize,
    "@/lib/ratelimit": { sellerProfileRatelimit: "profile-rate", safeRateLimit: async (...args) => { rates.push(args); return admission; } },
    "@/lib/profanity": { containsSlur: value => value.includes("fixture-refused"), SHOP_TEXT_SLUR_MESSAGE: "Please edit the shop language." },
    "@/lib/sellerFaqAccess": { createOwnerSellerFaq: async (...args) => {
      writes.push(args);
      return { resultStatus: atLimit ? "LIMIT_REACHED" : "OK" };
    } },
    "next/cache": { revalidatePath: path => invalidations.push(path) },
    "next/navigation": { redirect: path => { throw new Error(`Unexpected redirect: ${path}`); } },
  });
  const tree = await loaded.default({ searchParams: Promise.resolve({}) });
  const question = nodes(tree).find(node => node.props?.id === "profile-faq-question");
  assert.ok(question, "the actual profile page must render its FAQ field");
  const form = nodes(tree).find(node => node.type === "action-form" && nodes(node).includes(question));
  assert.ok(form?.props.action, "call the rendered FAQ action, not another profile action");
  ownerReads.length = 0;
  return {
    tree, form, writes, invalidations, rates, ownerReads, session, admission,
    setAtLimit: () => { atLimit = true; },
    async submit(question = "Can you match a finish?", answer = "Yes, please send a sample.") {
      const data = new FormData(); data.set("question", question); data.set("answer", answer);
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
    assert.deepEqual(f.writes, []); assert.deepEqual(f.invalidations, []);
    assert.deepEqual(f.rates, [["profile-rate", "clerk-fixture"]]);
  });
}
test("FAQ accepts both exact text boundaries without changing either value", async () => {
  const f = await fixture(), question = "q".repeat(200), answer = "a".repeat(2000);
  assert.deepEqual(await f.submit(question, answer), { ok: true });
  assert.deepEqual(f.writes, [["actor", question, answer]]);
  assert.deepEqual(f.invalidations, ["/dashboard/profile", "/seller/seller"]);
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
  assert.deepEqual(f.writes, []); assert.deepEqual(f.invalidations, []);
});
test("FAQ rechecks sign-in and rate admission when submitting the rendered form", async () => {
  const f = await fixture(); f.session.userId = null;
  assert.match((await f.submit()).error, /Sign in again/);
  assert.deepEqual(f.rates, []); assert.deepEqual(f.ownerReads, []);
  f.session.userId = "clerk-fixture"; f.admission.success = false;
  assert.match((await f.submit()).error, /Too many profile updates/);
  assert.deepEqual(f.ownerReads, []); assert.deepEqual(f.writes, []);
});
test("FAQ preserves the owner-authority cap refusal without announcing a save", async () => {
  const f = await fixture(); f.setAtLimit();
  assert.match((await f.submit()).error, /up to 20 FAQs/);
  assert.equal(f.writes.length, 1); assert.deepEqual(f.invalidations, []);
});
test("FAQ fields describe their limits and preserve the full editable draft", async () => {
  const f = await fixture();
  for (const [id, limit] of [["profile-faq-question", /200 characters/], ["profile-faq-answer", /2,000 characters/]]) {
    const field = nodes(f.tree).find(node => node.props?.id === id);
    assert.equal(typeof field.props["aria-describedby"], "string", "the field must name its limit guidance");
    const hint = nodes(f.tree).find(node => node.props?.id === field.props["aria-describedby"]);
    assert.ok(hint, "limit guidance is associated with its field"); assert.match(text(hint), limit);
    assert.equal(field.props.required, true);
    // A UTF-16 native maxLength would silently clip pastes and exclude valid
    // Unicode text before the normalized code-point check can explain a refusal.
    assert.equal(field.props.maxLength, undefined);
  }
  assert.equal(f.form.props.preserveOnError, true);
});
