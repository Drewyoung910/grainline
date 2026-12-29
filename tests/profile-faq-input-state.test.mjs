import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sanitizeHtml from "sanitize-html";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.FAQ_INPUT_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
const normalization = loadWithStubs(source("src/lib/textNormalization.ts"));
const textLength = loadWithStubs(source("src/lib/textLength.ts"));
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
async function fixture({ avatar = false, SubmitButton, bio, storyBody } = {}) {
  const session = { userId: "clerk-fixture" }, admission = { success: true };
  const writes = [], profileWrites = [], profileInputs = [], invalidations = [], rates = [], ownerReads = [];
  const cleared = [], expired = [];
  let atLimit = false;
  const privateAccess = {
    sellerOwnerProfileEditorState: async () => ({
      displayName: "Oak", bio, storyBody, faqs: [], featuredListingIds: [], avatarImageUrl: avatar ? "https://example.test/avatar" : null,
    }),
    clearSellerOwnerAvatar: async (tx, input) => cleared.push([tx.userId, input.sellerProfileId]),
    updateSellerOwnerProfile: async (tx, input) => { profileInputs.push(input); profileWrites.push(tx.userId); return { duplicateDisplayName: false }; },
  };
  const drafts = loadWithStubs(source("src/lib/sellerProfileDrafts.ts"), {
    "@/lib/sanitize": sanitize, "@/lib/sellerProfileLimits": limits, "@/lib/sellerOwnerPrivateAccess": privateAccess,
    "@/lib/sellerFaqAccess": { createOwnerSellerFaq: async (tx, ...faq) => {
      writes.push([tx.userId, ...faq]);
      return { resultStatus: atLimit ? "LIMIT_REACHED" : "OK" };
    } },
  });
  const authCalls = [];
  const clerk = { auth: async () => { authCalls.push(session.userId); return { userId: session.userId }; } };
  const seller = loadWithStubs(source("src/lib/ensureSeller.ts"), {
    "@clerk/nextjs/server": clerk,
    "node:crypto": { randomUUID: () => "fixture" },
    "@/lib/sanitize": sanitize,
    "@/lib/userIdentityAccess": { userAccountByClerkId: async (_db, id) => ({
      id: id === "clerk-other" ? "other" : "actor", clerkId: id,
    }) },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerBootstrap: async userId => {
      ownerReads.push(userId);
      if (userId === "other") return { id: "shop-other", userId, displayName: "Maple" };
      return { id: session.shop ?? "seller", userId, displayName: "Oak" };
    } },
  });
  const loaded = loadWithStubs(source("src/app/dashboard/profile/page.tsx"), {
    "react/jsx-runtime": jsx,
    "@clerk/nextjs/server": clerk,
    "@/lib/ensureSeller": seller,
    "@prisma/client": { ListingStatus: { ACTIVE: "ACTIVE" } },
    "@/components/ActionForm": { default: "action-form", SubmitButton },
    "./RemoveAvatarButton": { default: "remove-avatar" },
    "next/server": { after: work => work() },
    "@/lib/checkoutSessionExpiry": { expireOpenCheckoutSessionsForSeller: async ({ sellerId }) => expired.push(sellerId) },
    "@/components/ShopFaqEditor": { default: "faq-editor" },
    "@/lib/sellerOwnerPrivateAccess": privateAccess,
    "@/lib/sellerProfileDrafts": drafts,
    "@/lib/sellerProfileLimits": limits,
    "@/lib/dbUserContext": { withDbUserContext: async (userId, work) => work({ userId }) },
    "@/lib/uploadPersistenceVerification": { filterVerifiedFirstPartyMediaUrlsForUser: async () => [] },
    "@/lib/sellerProfileText": loadWithStubs(source("src/lib/sellerProfileText.ts"), { "./sanitize": sanitize }),
    "@/lib/sellerShopSettingsInput": await import("../src/lib/sellerShopSettingsInput.ts"),
    "@/lib/listingOwnerAccess": { listingOwnerSummaryRows: async () => [] },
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
  authCalls.length = 0;
  return {
    removeAvatar: nodes(form).find(node => node.type === "remove-avatar")?.props.action,
    cleared, expired, authCalls,
    form, writes, profileWrites, profileInputs, invalidations, rates, ownerReads, session, admission,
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
function faqEditor(count = 0) {
  const faqs = Array.from({ length: count }, (_, i) => ({ id: "faq" + i, question: "Q" + i, answer: "A" + i }));
  const slots = [];
  let index, pending = false, focused = null;
  const effects = [], refs = new Set();
  const Editor = loadWithStubs(source("src/components/ShopFaqEditor.tsx"), {
    react: {
      useRef(initial) { return slots[index++] ??= { current: initial }; },
      useLayoutEffect(run) { effects.push(run); },
      useState(initial) {
        const i = index++;
        if (!(i in slots)) slots[i] = initial;
        return [slots[i], value => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
      },
    },
    "react/jsx-runtime": jsx, "react-dom": { useFormStatus: () => ({ pending }) },
    "@/lib/sellerProfileLimits": limits, "@/lib/textNormalization": normalization,
    "@/lib/textLength": textLength,
  }).default;
  function view() {
    index = 0;
    const tree = nodes(Editor({ faqs }));
    for (const ref of refs) ref.current = null;
    refs.clear();
    const target = node => node.props.id ?? node.props.role;
    if (!tree.some(node => target(node) === focused)) focused = null;
    for (const node of tree) {
      if (!node.props.ref || !target(node)) continue;
      refs.add(node.props.ref);
      node.props.ref.current = { focus() {
        if (node.type === "input" || node.props.tabIndex === -1) focused = target(node);
      } };
    }
    for (const run of effects.splice(0)) run();
    const button = label => tree.find(n => n.type === "button" && n.props.children === label)?.props;
    return {
      question: tree.find(n => n.props.id === "profile-faq-question")?.props,
      answer: tree.find(n => n.props.id === "profile-faq-answer")?.props,
      changes: tree.find(n => n.props.name === "faqChangesJson").props.value,
      add: button("Add FAQ"), button, focused,
    };
  }
  return {
    view,
    blur() { focused = null; },
    type(question, answer) {
      view().question.onChange({ target: { value: question } });
      view().answer.onChange({ target: { value: answer } });
    },
    pending(value) { pending = value; },
    enter(nativeEvent = {}) {
      let prevented = false;
      view().question.onKeyDown({ key: "Enter", nativeEvent, preventDefault() { prevented = true; } });
      return prevented;
    },
    save(form) {
      const data = new FormData();
      data.set("displayName", "Oak");
      data.set("faqChangesJson", view().changes);
      return form.props.action(null, data);
    },
  };
}

test("adding the last FAQ focuses the limit notice and removing it restores Question", () => {
  const editor = faqEditor(limits.SELLER_FAQ_LIMIT - 1);
  assert.equal(editor.view().focused, null);
  editor.type("Custom maple?", "Yes");
  editor.enter();
  const full = editor.view();
  assert.equal(full.question, undefined);
  assert.equal(full.focused, "status");
  assert.deepEqual(JSON.parse(full.changes).add, [{ question: "Custom maple?", answer: "Yes" }]);
  full.button("Remove").onClick({ detail: 0 });
  const next = editor.view();
  assert.equal(next.focused, "profile-faq-question");
  assert.equal(next.question.value, "");
  assert.deepEqual(JSON.parse(next.changes), { add: [], remove: [] });
});

test("keyboard removal of an unsaved FAQ focuses Question without replacing the next draft", () => {
  const editor = faqEditor();
  editor.type("Ash?", "Yes");
  editor.view().add.onClick();
  assert.equal(editor.view().focused, "profile-faq-question");
  editor.type("Cherry?", "Sometimes");
  editor.blur();
  editor.view().button("Remove").onClick({ detail: 0 });
  const next = editor.view();
  assert.equal(next.focused, "profile-faq-question");
  assert.equal(next.question.value, "Cherry?");
  assert.equal(next.answer.value, "Sometimes");
  assert.deepEqual(JSON.parse(next.changes).add, [{ question: "Cherry?", answer: "Sometimes" }]);
});

test("pointer removal and initially full FAQ lists do not take focus", () => {
  assert.equal(faqEditor(limits.SELLER_FAQ_LIMIT).view().focused, null);
  const editor = faqEditor();
  editor.type("Ash?", "Yes");
  editor.enter();
  editor.view();
  editor.blur();
  editor.view().button("Remove").onClick({ detail: 1 });
  assert.equal(editor.view().focused, null);
});

test("Undo never conceals the draft using the last FAQ slot", () => {
  const editor = faqEditor(limits.SELLER_FAQ_LIMIT);
  editor.view().button("Delete").onClick();
  editor.type("Replacement?", "Keep this");
  assert.equal(editor.view().button("Undo").disabled, true);
  assert.deepEqual(JSON.parse(editor.view().changes).add, [{ question: "Replacement?", answer: "Keep this" }]);
  editor.type("", "");
  assert.equal(editor.view().button("Undo").disabled, false);
  editor.view().button("Undo").onClick();
  assert.deepEqual(JSON.parse(editor.view().changes), { add: [], remove: [] });
});

test("an incomplete FAQ reaches Save profile validation and keeps the other field", async () => {
  const f = await fixture(), editor = faqEditor();
  editor.type("Delivery?", "   ");
  assert.equal((await editor.save(f.form)).ok, false);
  assert.deepEqual(f.profileWrites, []);
  assert.equal(editor.view().question.value, "Delivery?");
});

test("the FAQ fields wait for the pending save and keep their hidden input", () => {
  const editor = faqEditor();
  editor.type("Q", "A");
  const sent = editor.view().changes;
  editor.pending(true);
  assert.equal(editor.view().question.disabled, true);
  assert.equal(editor.view().answer.disabled, true);
  assert.equal(editor.view().changes, sent);
  editor.pending(false);
  assert.equal(editor.view().question.disabled, false);
  assert.equal(editor.view().answer.value, "A");
});

for (const [field, max] of [["question", 200], ["answer", 2000]]) {
  test(`FAQ keeps an expanded ${field} editable after Enter and a refused save`, async () => {
    const f = await fixture(), editor = faqEditor();
    const pair = { question: "Custom thickness?", answer: "Yes", [field]: "🪵".repeat(max - 2) + "½" };
    editor.type(pair.question, pair.answer);
    editor.enter();
    assert.equal((await editor.save(f.form)).ok, false);
    assert.deepEqual(f.writes, []);
    assert.equal(editor.view()[field].value, pair[field]);
    assert.equal(editor.view().add.disabled, true);
    assert.equal(editor.view()[field]["aria-invalid"], true);
    pair[field] = "🪵".repeat(max - 3) + "½";
    editor.type(pair.question, pair.answer);
    assert.equal(editor.view().add.disabled, false);
    editor.enter();
    assert.equal(editor.view()[field].value, "");
    assert.equal((await editor.save(f.form)).ok, true);
    assert.deepEqual(f.writes, [["actor", pair.question.normalize("NFKC"), pair.answer.normalize("NFKC")]]);
  });
}

test("FAQ Enter waits for text composition and the current save", () => {
  const editor = faqEditor();
  editor.type("納期は？", "３日");
  assert.equal(editor.enter({ isComposing: true }), false);
  assert.equal(editor.enter({ isComposing: false, keyCode: 229 }), false);
  editor.pending(true);
  editor.enter();
  assert.equal(editor.view().question.value, "納期は？");
  assert.equal(editor.view().answer.value, "３日");
  editor.pending(false);
  assert.equal(editor.enter(), true);
  assert.equal(editor.view().question.value, "");
  assert.equal(JSON.parse(editor.view().changes).add.length, 1);
});

test("invisible controls cannot move a blank FAQ into the read-only draft list", async () => {
  const f = await fixture(), editor = faqEditor();
  editor.type("Custom finish?", "\u200b\u2066");
  editor.enter();
  assert.equal((await editor.save(f.form)).ok, false);
  assert.equal(editor.view().add.disabled, true);
  assert.equal(editor.view().answer["aria-invalid"], true);
  assert.equal(editor.view().question.value, "Custom finish?");
  editor.type("Custom finish?", "Yes\u200b");
  editor.enter();
  assert.equal((await editor.save(f.form)).ok, true);
  assert.deepEqual(f.writes, [["actor", "Custom finish?", "Yes"]]);
});

test("FAQ fields describe their limits and preserve the full editable draft", async () => {
  const ShopFaqEditor = loadWithStubs(source("src/components/ShopFaqEditor.tsx"), {
    "react-dom": { useFormStatus: () => ({ pending: false }) }, "@/lib/sellerProfileLimits": limits,
    "@/lib/textNormalization": normalization, "@/lib/textLength": textLength,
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

test("a restored profile cannot save its text, FAQs or order availability into another shop", async () => {
  const f = await fixture();
  f.session.userId = "clerk-other";
  const result = await f.submit();
  assert.equal(result.ok, false);
  assert.match(result.error, /Reload/);
  assert.deepEqual(f.ownerReads, []);
  assert.deepEqual(f.profileInputs, []);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.expired, []);
  assert.deepEqual(f.invalidations, []);
});

test("a stale profile photo action cannot remove a different shop's photo", async () => {
  const f = await fixture({ avatar: true });
  f.session.userId = "clerk-other";
  const result = await f.removeAvatar();
  assert.equal(result.ok, false);
  assert.match(result.error, /Reload/);
  assert.deepEqual(f.ownerReads, []);
  assert.deepEqual(f.cleared, []);
  assert.deepEqual(f.invalidations, []);
});

test("the displayed shop can still update its profile and remove its own photo", async () => {
  const f = await fixture({ avatar: true });
  assert.equal((await f.submit()).ok, true);
  assert.deepEqual(f.profileWrites, ["actor"]);
  assert.deepEqual(f.expired, ["seller"]);
  assert.equal((await f.removeAvatar()).ok, true);
  assert.deepEqual(f.cleared, [["actor", "seller"]]);
  assert.deepEqual(f.authCalls, ["clerk-fixture", "clerk-fixture"], "one session per submitted action");
});

test("a different shop under the same sign-in cannot inherit a restored profile action", async () => {
  const f = await fixture({ avatar: true });
  f.session.shop = "replacement-shop";
  assert.equal((await f.submit()).ok, false);
  assert.equal((await f.removeAvatar()).ok, false);
  assert.deepEqual(f.profileInputs, []);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.cleared, []);
  assert.deepEqual(f.expired, []);
  assert.deepEqual(f.invalidations, []);
});

for (const [name, label] of [
  ["shippingPolicy", "Shipping policy"], ["returnPolicy", "Return policy"], ["customOrderPolicy", "Custom order policy"],
]) {
  test(`Profile keeps the full ${label.toLowerCase()} or refuses the save`, async () => {
    const f = await fixture(), form = new FormData(), suffix = " Pickup slot 10";
    const field = nodes(f.form).find(node => node.props.name === name);
    assert.equal(field.props.maxLength, 2000);
    form.set("displayName", "Oak");
    form.set(name, "Allow ½ day for packing. ".padEnd(field.props.maxLength - suffix.length, "x") + suffix);
    const result = await f.form.props.action(null, form);
    assert.deepEqual(f.profileInputs.map(row => row[name].slice(-suffix.length)), []);
    assert.ok(result.error?.includes(label));
    assert.equal(result.ok, false);
    assert.match(result.error, /2,?000/);
    assert.deepEqual(f.invalidations, []);
    const exact = form.get(name).replace("½", "1");
    form.set(name, exact);
    assert.deepEqual(await f.form.props.action(null, form), { ok: true });
    assert.equal(f.profileInputs[0][name], exact);
    form.set(name, "<b>Oak &amp; Cedar</b> · ½ day");
    assert.deepEqual(await f.form.props.action(null, form), { ok: true });
    assert.equal(f.profileInputs[1][name], "Oak & Cedar · 1⁄2 day");
    form.set(name, "");
    assert.deepEqual(await f.form.props.action(null, form), { ok: true });
    assert.equal(f.profileInputs[2][name], null);
  });
}

test("older line endings count once when a maker first opens the profile editor", async () => {
  const f = await fixture({ bio: "Oak\r\nshop", storyBody: "First\r\nSecond\r\nThird" });
  const CharCounter = loadWithStubs(source("src/components/CharCounter.tsx")).default;
  for (const [name, count] of [["bio", "8 / 500"], ["storyBody", "18 / 2000"]]) {
    const field = nodes(f.form).find(node => node.props.name === name);
    const html = renderToStaticMarkup(React.createElement(CharCounter, field.props));
    assert.ok(html.includes(count + "</p>"), name);
  }
});

test("multipart profile fields retain the last line of the bio, story and all three policies", async () => {
  const f = await fixture(), form = new FormData();
  form.set("displayName", "Oak");
  const short = "Oak\n".repeat(100) + "x".repeat(97) + "END";
  const long = "Oak\n".repeat(100) + "x".repeat(1597) + "END";
  const fields = { bio: short, storyBody: long, shippingPolicy: long, returnPolicy: long, customOrderPolicy: long };
  for (const [name, text] of Object.entries(fields)) form.set(name, text);
  const submitted = await new Response(form).formData();
  assert.equal(submitted.get("returnPolicy").length, 2100);
  assert.deepEqual(await f.form.props.action(null, submitted), { ok: true });
  for (const [name, text] of Object.entries(fields)) assert.equal(f.profileInputs[0][name], text, name);

  form.set("customOrderPolicy", long + "!");
  assert.equal((await f.form.props.action(null, await new Response(form).formData())).ok, false);
  assert.equal(f.profileInputs.length, 1);
});

test("the Profile form refuses a normalized tagline over 140 and accepts the exact boundary", async () => {
  const f = await fixture();
  const form = new FormData();
  form.set("displayName", "Work");
  form.set("tagline", "½".repeat(21) + "x".repeat(79));
  const denied = await f.form.props.action(null, form);
  assert.equal(denied.ok, false);
  assert.match(denied.error, /tagline.*140/i);
  assert.deepEqual(f.profileInputs, []);
  form.set("tagline", "½".repeat(20) + "x".repeat(80));
  assert.equal((await f.form.props.action(null, form)).ok, true);
  assert.equal(f.profileInputs[0].tagline, "1⁄2".repeat(20) + "x".repeat(80));
});

test("Save profile indicates progress until both the form and the action have settled", async () => {
  let actionPending = false, pending = false;
  const { SubmitButton } = loadWithStubs(source("src/components/ActionForm.tsx"), {
    react: { ...React, useContext: () => actionPending },
    "react-dom": { useFormStatus: () => ({ pending }) },
    "react/jsx-runtime": jsx,
  });
  const { form } = await fixture({ SubmitButton });
  const save = nodes(form).find(node => node.props?.children === "Save profile");
  const button = () => (save.type === SubmitButton ? SubmitButton(save.props) : save).props;
  assert.equal(button().type, "submit");
  assert.equal(Boolean(button().disabled), false);
  for ([pending, actionPending] of [[true, true], [false, true], [true, false]]) {
    assert.equal(button().children, "Saving…");
    assert.equal(button().disabled, true);
    assert.equal(button()["aria-busy"], true);
  }
  pending = actionPending = false;
  assert.equal(button().children, "Save profile");
  assert.equal(Boolean(button().disabled), false);
  assert.equal(button()["aria-busy"], undefined);
});

test("return policy has a persistent explanation that distinguishes damage from a normal return", async () => {
  const fields = nodes((await fixture()).form);
  const policy = fields.find(node => node.type === "textarea" && node.props.name === "returnPolicy");
  assert.ok(policy);
  const hintId = policy.props["aria-describedby"];
  assert.ok(hintId);
  const hint = fields.find(node => node.props.id === hintId);
  assert.ok(hint);
  assert.match(hint.props.children, /returns/i);
  assert.match(hint.props.children, /damage/i);
  assert.match(hint.props.children, /case/i);
  assert.doesNotMatch(policy.props.placeholder ?? "", /\d+ days/i);
});
