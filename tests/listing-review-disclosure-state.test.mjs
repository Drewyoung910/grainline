import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.REVIEW_DISCLOSURE_SOURCE_ROOT ?? process.cwd();
const { codePointLength, graphemePreviewEnd } = loadWithStubs(resolve(root, "src/lib/textLength.ts"));
const description = text => ({ text, previewEnd: graphemePreviewEnd(text, 300) });
const jsx = { jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }) };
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

// Real client callbacks/state with explicit hook commits, unique useId and
// response/router ports; no DOM/AT, staff decision, review vote or API write.
function fixture(t, path, exportName = "default") {
  const requests = [], toasts = [], pushes = [];
  let active, ids = 0, refreshes = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject }));
  t.after(() => { globalThis.fetch = previousFetch; });
  if (exportName === "SellerReplyForm") {
    const previous = globalThis.document;
    const body = {};
    globalThis.document = { body, activeElement: body };
    t.after(() => { if (previous) globalThis.document = previous; else delete globalThis.document; });
  }
  const hooks = {
    useEffect(run, deps) {
      const index = active.cursor++, previous = active.slots[index];
      if (!previous || !deps || deps.some((dep, i) => !Object.is(dep, previous[i]))) active.effects.push(run);
      active.slots[index] = deps;
    },
    useState(initial) {
      const owner = active, index = owner.cursor++;
      if (!(index in owner.slots)) owner.slots[index] = typeof initial === "function" ? initial() : initial;
      return [owner.slots[index], value => {
        const next = typeof value === "function" ? value(owner.slots[index]) : value;
        if (!Object.is(next, owner.slots[index])) { owner.slots[index] = next; owner.dirty = true; }
      }];
    },
    useRef(current) { return active.slots[active.cursor++] ??= { current }; },
    useId() { const index = active.cursor++; return active.slots[index] ??= `review-disclosure-${++ids}`; },
  };
  const Component = loadWithStubs(resolve(root, path), {
    react: hooks, "react/jsx-runtime": jsx,
    "@/lib/textLength": { codePointLength },
    "next/navigation": { useRouter: () => ({ refresh: () => { refreshes += 1; }, push: path => pushes.push(path) }) },
    "@/components/Toast": { useToast: () => ({ toast: (...args) => toasts.push(args) }) },
    "@/components/RollingNumber": { default: "rolling-count" },
    "@/lib/signInHere": { signInPathForCurrentPage: () => "/sign-in?redirect_url=%2Flisting%2Fpiece%23reviews" },
  })[exportName];
  return {
    requests, toasts, pushes, refreshes: () => refreshes,
    mount(props) {
      const owner = { slots: [], props, tree: null };
      owner.render = () => {
        for (let turn = 0; turn < 10; turn += 1) {
          active = owner; owner.cursor = 0; owner.dirty = false; owner.effects = []; owner.tree = Component(owner.props);
          if (owner.dirty) continue;
          if (exportName === "SellerReplyForm") {
            for (const node of nodes(owner.tree)) {
              if (node.props?.ref) node.props.ref.current = { focus() {
                if (node.props.disabled) return;
                document.activeElement = this;
                owner.focused = node.type === "textarea" ? node.type : text(node);
              } };
            }
          }
          owner.effects.forEach(run => run());
          return owner.tree;
        }
        assert.fail("disclosure fixture did not settle");
      };
      owner.button = label => {
        const found = nodes(owner.tree).find(node => node.type === "button" && text(node) === label);
        assert.ok(found, `actual ${label} control exists`); return found;
      };
      owner.click = label => { owner.button(label).props.onClick(); owner.render(); };
      owner.render(); return owner;
    },
    async answer(owner, { ok = true, status = ok ? 200 : 503, data = {}, network = false } = {}) {
      const request = requests.at(-1); assert.ok(request);
      if (network) request.reject(new Error("Controlled response failure"));
      else request.resolve({ ok, status, json: async () => data });
      await new Promise(resolve => setImmediate(resolve)); owner.render();
    },
  };
}

test("long mobile descriptions expose a stable controlled paragraph through expand/collapse", t => {
  const f = fixture(t, "src/components/DescriptionExpander.tsx"), full = "Oak grain. ".repeat(40);
  const owner = f.mount(description(full)), trigger = owner.button("Read more");
  assert.equal(trigger.props["aria-expanded"], false); assert.equal(trigger.props.type, "button");
  const id = trigger.props["aria-controls"]; assert.ok(id);
  assert.equal(text(nodes(owner.tree).find(node => node.props?.id === id)), `${full.slice(0, 300)}…`);
  owner.click("Read more");
  assert.equal(owner.button("Show less").props["aria-expanded"], true);
  assert.equal(owner.button("Show less").props["aria-controls"], id);
  assert.equal(text(nodes(owner.tree).find(node => node.props?.id === id)), full);
  owner.click("Show less"); assert.equal(owner.button("Read more").props["aria-expanded"], false);
  assert.equal(f.requests.length, 0);
});
test("short and exact-limit descriptions still omit an unnecessary control", t => {
  const f = fixture(t, "src/components/DescriptionExpander.tsx");
  for (const value of ["", "Short description", "x".repeat(300), "🪵".repeat(300)]) {
    const owner = f.mount(description(value)); assert.equal(nodes(owner.tree).some(node => node.type === "button"), false);
    assert.ok(nodes(owner.tree).filter(node => node.type === "p").every(node => text(node) === value));
  }
});
test("mobile listing previews keep the last visible character intact", t => {
  const f = fixture(t, "src/components/DescriptionExpander.tsx");
  for (const glyph of ["🪵", "e\u0301", "👩🏽‍🎨"]) {
    const start = "x".repeat(299) + glyph;
    const owner = f.mount(description(start + " oak"));
    const id = owner.button("Read more").props["aria-controls"];
    const preview = () => text(nodes(owner.tree).find(node => node.props?.id === id));
    assert.equal(preview(), start + "…");
    owner.click("Read more");
    assert.equal(preview(), start + " oak");
  }
});
test("multiple description instances have distinct IDs that remain stable on rerender", t => {
  const f = fixture(t, "src/components/DescriptionExpander.tsx"), props = description("x".repeat(301));
  const first = f.mount(props), second = f.mount(props), id = first.button("Read more").props["aria-controls"];
  assert.ok(id); assert.notEqual(id, second.button("Read more").props["aria-controls"]);
  first.render(); assert.equal(first.button("Read more").props["aria-controls"], id);
});

const helpfulProps = { reviewId: "review", initialCount: 2, initiallyVoted: false, canVote: true, signedIn: true };

function helpfulSurface(t) {
  const client = fixture(t, "src/components/ReviewItemClient.tsx", "HelpfulButton");
  const row = { id: "review", reviewerId: "writer", reviewerAccountActive: true, photos: [], createdAt: new Date(), ratingX2: 9 };
  const { default: Reviews } = loadWithStubs(resolve(root, "src/components/ReviewsSection.tsx"), {
    "react/jsx-runtime": jsx,
    "@/components/ReviewItemClient": { HelpfulButton: "helpful" },
    "@/lib/queryParams": { LISTING_REVIEW_MAX_PAGE: 1000 },
    "@/lib/db": { prisma: { review: {
      groupBy: async () => [{ ratingX2: 9, _count: { _all: 1 } }],
      findFirst: async () => null, count: async () => 1, findMany: async () => [row],
    } } },
    "@/lib/reviewVoteAccess": { ownerReviewVoteIds: async id => new Set(id === "reader" ? [row.id] : []) },
  });
  let key, owner;
  async function show(meId, count = 2) {
    row.helpfulCount = count;
    const section = await Reviews({ listingId: "oak", meId, viewerIsSeller: false });
    const button = nodes(section).find(node => node.type === "helpful");
    // Same review row in the same listing. A changed child key starts fresh hooks.
    if (!owner || key !== button.key) owner = client.mount(button.props);
    else { owner.props = button.props; owner.render(); }
    key = button.key;
    return owner;
  }
  return { ...client, show };
}

test("a first sign-in adopts that reader's confirmed Helpful selection", async t => {
  const f = helpfulSurface(t);
  const guest = await f.show(null);
  assert.equal(guest.tree.props["aria-pressed"], false);
  const reader = await f.show("reader", 3);
  assert.equal(reader.tree.props["aria-pressed"], true);
  assert.equal(nodes(reader.tree).find(node => node.type === "rolling-count").props.value, 3);
  assert.equal(f.requests.length, 0);
});

test("Helpful keeps pending and unknown votes locked across counts, then allows guest sign-in", async t => {
  const f = helpfulSurface(t);
  const reader = await f.show("reader");
  reader.click("Helpful");
  const pending = await f.show("reader", 3);
  assert.equal(pending.tree.props["aria-busy"], true);
  await f.answer(pending, { network: true });
  const uncertain = await f.show("reader", 4);
  assert.equal(uncertain.tree.props.disabled, true);
  await uncertain.tree.props.onClick();
  const guest = await f.show(null, 4);
  await guest.tree.props.onClick();
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.pushes, ["/sign-in?redirect_url=%2Flisting%2Fpiece%23reviews"]);
  assert.equal(guest.tree.props["aria-pressed"], false);
});

test("Helpful exposes both initial selected and unselected states without changing count rendering", t => {
  const f = fixture(t, "src/components/ReviewItemClient.tsx", "HelpfulButton");
  for (const initiallyVoted of [false, true]) {
    const owner = f.mount({ ...helpfulProps, initiallyVoted });
    assert.equal(owner.tree.props["aria-pressed"], initiallyVoted);
    assert.equal(nodes(owner.tree).find(node => node.type === "rolling-count").props.value, 2);
  }
});
test("Helpful pressed state follows the authoritative response for add and removal", async t => {
  const f = fixture(t, "src/components/ReviewItemClient.tsx", "HelpfulButton"), owner = f.mount(helpfulProps);
  void owner.tree.props.onClick(); await f.answer(owner, { data: { ok: true, voted: true, helpfulCount: 7 } });
  assert.equal(owner.tree.props["aria-pressed"], true);
  assert.equal(nodes(owner.tree).find(node => node.type === "rolling-count").props.value, 7);
  void owner.tree.props.onClick(); await f.answer(owner, { data: { ok: true, voted: false, helpfulCount: 4 } });
  assert.equal(owner.tree.props["aria-pressed"], false);
  assert.equal(nodes(owner.tree).find(node => node.type === "rolling-count").props.value, 4);
});
test("Helpful indicates pending work without changing selection before confirmation", async t => {
  const f = fixture(t, "src/components/ReviewItemClient.tsx", "HelpfulButton"), owner = f.mount(helpfulProps);
  void owner.tree.props.onClick(); owner.render();
  const pending = { busy: owner.tree.props["aria-busy"], disabled: owner.tree.props.disabled, selected: owner.tree.props["aria-pressed"] };
  await f.answer(owner, { data: { ok: true, voted: true, helpfulCount: 3 } });
  assert.deepEqual(pending, { busy: true, disabled: true, selected: false });
  assert.equal(owner.tree.props["aria-busy"], undefined);
});
test("a definite Helpful refusal retains the confirmed count and remains retryable", async t => {
  const f = fixture(t, "src/components/ReviewItemClient.tsx", "HelpfulButton"), owner = f.mount({ ...helpfulProps, initiallyVoted: true });
  void owner.tree.props.onClick();
  await f.answer(owner, { ok: false, status: 400, data: { error: "Try again later" } });
  assert.equal(owner.tree.props.title, "Marked helpful"); assert.equal(owner.tree.props.disabled, false);
  assert.equal(nodes(owner.tree).find(node => node.type === "rolling-count").props.value, 2);
  assert.deepEqual(f.toasts.at(-1), ["Try again later", "error"]);
});
test("Helpful eligibility and signed-out navigation remain unchanged", async t => {
  const f = fixture(t, "src/components/ReviewItemClient.tsx", "HelpfulButton");
  const ineligible = f.mount({ ...helpfulProps, canVote: false });
  await ineligible.tree.props.onClick(); assert.equal(ineligible.tree.props.disabled, true); assert.equal(f.requests.length, 0);
  const guest = f.mount({ ...helpfulProps, signedIn: false, canVote: false });
  await guest.tree.props.onClick(); assert.deepEqual(f.pushes, ["/sign-in?redirect_url=%2Flisting%2Fpiece%23reviews"]);
  assert.equal(f.requests.length, 0);
});

test("rapid Helpful taps send one toggle and malformed success locks until refresh", async t => {
  const f = fixture(t, "src/components/ReviewItemClient.tsx", "HelpfulButton");
  const owner = f.mount(helpfulProps);
  const click = owner.tree.props.onClick;
  void click(); void click();
  assert.equal(f.requests.length, 1);
  await f.answer(owner, { data: { ok: true, voted: "yes", helpfulCount: 5 } });
  assert.equal(owner.tree.props["aria-pressed"], false);
  assert.equal(owner.tree.props.disabled, true);
  assert.match(owner.tree.props.title, /Refresh/);
});

test("an ambiguous Helpful failure keeps the confirmed count and blocks a reverse toggle", async t => {
  const f = fixture(t, "src/components/ReviewItemClient.tsx", "HelpfulButton");
  const owner = f.mount(helpfulProps);
  void owner.tree.props.onClick();
  await f.answer(owner, { network: true });
  assert.equal(owner.tree.props["aria-pressed"], false);
  assert.equal(nodes(owner.tree).find(node => node.type === "rolling-count").props.value, 2);
  assert.equal(owner.tree.props.disabled, true);
  await owner.tree.props.onClick();
  assert.equal(f.requests.length, 1);
});

test("maker replies send once, preserve drafts on refusal, and refresh only after confirmation", async t => {
  const f = fixture(t, "src/components/ReviewItemClient.tsx", "SellerReplyForm");
  const owner = f.mount({ reviewId: "review", canReply: true });
  owner.click("Reply as maker");
  nodes(owner.tree).find(node => node.type === "textarea").props.onChange({ target: { value: "Thank you" } });
  owner.render();
  const post = owner.button("Post reply").props.onClick;
  void post(); void post();
  assert.equal(f.requests.length, 1);
  await f.answer(owner, { ok: false, status: 400, data: { error: "Please revise" } });
  assert.match(text(owner.tree), /Please revise/);
  assert.equal(f.refreshes(), 0);
  assert.equal(nodes(owner.tree).find(node => node.type === "textarea").props.value, "Thank you");
  void owner.button("Post reply").props.onClick();
  await f.answer(owner, { data: { ok: true } });
  assert.equal(f.refreshes(), 1);
  assert.match(text(owner.tree), /Reply posted/);
});

test("an ambiguous maker reply cannot be posted again from the stale form", async t => {
  const f = fixture(t, "src/components/ReviewItemClient.tsx", "SellerReplyForm");
  const owner = f.mount({ reviewId: "review", canReply: true });
  owner.click("Reply as maker");
  nodes(owner.tree).find(node => node.type === "textarea").props.onChange({ target: { value: "Thank you" } });
  owner.render();
  void owner.button("Post reply").props.onClick();
  await f.answer(owner, { network: true });
  assert.match(text(owner.tree), /Check the review before posting again/);
  assert.equal(owner.button("Post reply").props.disabled, true);
  await owner.button("Post reply").props.onClick();
  assert.equal(f.requests.length, 1);
});

const cases = [
  { label: "Reject", path: "src/components/ReviewListingButtons.tsx", export: "ReviewListingButtons", props: { listingId: "listing", reviewedAt: "version" }, field: "reject-reason-listing" },
  { label: "Ban", path: "src/components/BanUserButton.tsx", export: "BanUserButton", props: { userId: "person", isBanned: false, userName: "Public user" }, field: "ban-reason-person" },
  { label: "Undo", path: "src/components/UndoActionButton.tsx", export: "UndoActionButton", props: { logId: "log", canUndo: true }, field: "undo-reason-log" },
];
for (const config of cases) {
  test(`${config.label}: disclosure state and panel identity survive open, cancel and reopen`, t => {
    const f = fixture(t, config.path, config.export), owner = f.mount(config.props);
    assert.equal(owner.button(config.label).props["aria-expanded"], false);
    assert.equal(owner.button(config.label).props["aria-controls"], undefined, "no dangling controlled ID when panel is absent");
    assert.equal(owner.button(config.label).props.type, "button");
    owner.click(config.label);
    const id = owner.button(config.label).props["aria-controls"]; assert.ok(id);
    assert.equal(owner.button(config.label).props["aria-expanded"], true);
    assert.equal(nodes(owner.tree).find(node => node.type === "form").props.id, id);
    owner.click("Cancel"); assert.equal(owner.button(config.label).props["aria-expanded"], false);
    owner.click(config.label); assert.equal(owner.button(config.label).props["aria-controls"], id);
    assert.equal(f.requests.length, 0, "opening/canceling is not a staff action");
  });
  test(`${config.label}: repeated instances, even for one entity, have different panel IDs`, t => {
    const f = fixture(t, config.path, config.export), first = f.mount(config.props), second = f.mount(config.props);
    first.click(config.label); second.click(config.label);
    const id = first.button(config.label).props["aria-controls"]; assert.ok(id);
    assert.notEqual(second.button(config.label).props["aria-controls"], id);
  });
  test(`${config.label}: required rationale, local draft and cancellation stay unchanged`, t => {
    const f = fixture(t, config.path, config.export), owner = f.mount(config.props); owner.click(config.label);
    const field = nodes(owner.tree).find(node => node.type === "textarea" && node.props.id === config.field); assert.ok(field);
    assert.equal(nodes(owner.tree).find(node => node.type === "button" && node.props.type === "submit").props.disabled, true);
    field.props.onChange({ target: { value: "Existing required reason" } }); owner.render();
    assert.equal(nodes(owner.tree).find(node => node.type === "textarea").props.value, "Existing required reason");
    owner.click("Cancel"); owner.click(config.label);
    assert.equal(nodes(owner.tree).find(node => node.type === "textarea").props.value, "");
    assert.equal(f.requests.length, 0); assert.equal(f.refreshes(), 0);
  });
}

test("maker reply focuses only on request and keeps an unfinished draft through Escape and Close", t => {
  const f = fixture(t, "src/components/ReviewItemClient.tsx", "SellerReplyForm");
  const owner = f.mount({ reviewId: "review", canReply: true });
  const field = () => nodes(owner.tree).find(node => node.type === "textarea")?.props;
  assert.equal(owner.focused, undefined);
  owner.click("Reply as maker");
  assert.equal(owner.focused, "textarea");
  field().onChange({ target: { value: "Draft in progress" } });
  owner.focused = "elsewhere";
  owner.render();
  assert.equal(owner.focused, "elsewhere");
  let dismissed = 0;
  const escape = nativeEvent => {
    owner.tree.props.onKeyDown({ key: "Escape", nativeEvent, preventDefault() {}, stopPropagation() { dismissed++; } });
    owner.render();
  };
  escape({ isComposing: true });
  escape({ keyCode: 229 });
  assert.equal(field().value, "Draft in progress");
  escape({ keyCode: 27 });
  assert.equal(dismissed, 1);
  assert.equal(owner.focused, "Continue reply");
  owner.click("Continue reply");
  assert.equal(owner.focused, "textarea");
  assert.equal(field().value, "Draft in progress");
  owner.click("Close");
  assert.equal(owner.focused, "Continue reply");
  assert.equal(f.requests.length, 0);
});

for (const [outcome, response] of [
  ["network interruption", { network: true }],
  ["reply conflict", { ok: false, status: 409, data: { error: "Reply already posted" } }],
]) {
  test("after a " + outcome + " the maker can copy the whole draft without posting it again", async t => {
    const f = fixture(t, "src/components/ReviewItemClient.tsx", "SellerReplyForm");
    const owner = f.mount({ reviewId: "review", canReply: true });
    const field = () => nodes(owner.tree).find(node => node.type === "textarea")?.props;
    const draft = "a".repeat(1998) + "🪵";
    owner.click("Reply as maker");
    field().onChange({ target: { value: draft } });
    owner.render();
    owner.click("Post reply");
    assert.equal(owner.button("Close").props.disabled, true);
    owner.tree.props.onKeyDown?.({ key: "Escape", nativeEvent: {} });
    owner.render();
    assert.equal(field().disabled, true);
    await f.answer(owner, response);
    assert.equal(Boolean(field().disabled), false);
    assert.equal(field().readOnly, true);
    const error = nodes(owner.tree).find(node => node.props?.role === "alert");
    assert.ok(error.props.id && field()["aria-describedby"].split(" ").includes(error.props.id));
    owner.click("Close");
    owner.click("View unconfirmed reply");
    assert.equal(owner.focused, "textarea");
    assert.equal(field().value, draft);
    assert.equal(field().readOnly, true);
    assert.equal(owner.button("Post reply").props.disabled, true);
    owner.click("Post reply");
    assert.equal(f.requests.length, 1);
    assert.equal(f.refreshes(), 0);
  });
}

test("maker reply validation returns focus to the editable draft without stealing another field's focus", async t => {
  const f = fixture(t, "src/components/ReviewItemClient.tsx", "SellerReplyForm");
  const owner = f.mount({ reviewId: "review", canReply: true });
  const field = () => nodes(owner.tree).find(node => node.type === "textarea").props;
  owner.click("Reply as maker");
  field().onChange({ target: { value: "½".repeat(667) } });
  owner.render();
  const refusal = { ok: false, status: 400, data: { error: "Shorten your reply." } };
  owner.click("Post reply");
  owner.focused = undefined;
  document.activeElement = document.body;
  await f.answer(owner, refusal);
  assert.equal(owner.focused, "textarea");
  assert.equal(Boolean(field().readOnly || field().disabled), false);
  owner.click("Post reply");
  document.activeElement = {};
  owner.focused = "other";
  await f.answer(owner, refusal);
  assert.equal(owner.focused, "other");
  field().onChange({ target: { value: "Thanks" } });
  owner.render();
  owner.click("Post reply");
  assert.deepEqual(JSON.parse(f.requests.at(-1).options.body), { text: "Thanks" });
  await f.answer(owner, { data: { ok: true } });
  assert.equal(f.refreshes(), 1);
});

test("maker replies count supplementary characters once without clipping a long draft", async t => {
  const f = fixture(t, "src/components/ReviewItemClient.tsx", "SellerReplyForm");
  const owner = f.mount({ reviewId: "review", canReply: true });
  const field = () => nodes(owner.tree).find(node => node.type === "textarea").props;
  owner.click("Reply as maker");
  const full = "a".repeat(1999) + "🪵";
  field().onChange({ target: { value: full + "!" } });
  owner.render();
  assert.equal(field().value, full + "!");
  assert.equal(field()["aria-invalid"], true);
  assert.equal(owner.button("Post reply").props.disabled, true);
  owner.click("Post reply");
  assert.equal(f.requests.length, 0);
  field().onChange({ target: { value: full } });
  owner.render();
  assert.ok(field().maxLength == null || field().maxLength >= full.length);
  assert.match(text(owner.tree), /2,000 \/ 2,000/);
  assert.equal(Boolean(field()["aria-invalid"]), false);
  assert.equal(owner.button("Post reply").props.disabled, false);
  owner.click("Post reply");
  assert.deepEqual(JSON.parse(f.requests[0].options.body), { text: full });
  await f.answer(owner, { data: { ok: true } });
  assert.equal(f.refreshes(), 1);
});

for (const clear of [true, false]) {
  test("Ban: keep the lock and latest server row through a late success, intermediate clear " + clear, async t => {
    const f = fixture(t, "src/components/BanUserButton.tsx", "BanUserButton");
    const owner = f.mount({ userId: "member", userName: "Member", isBanned: true, bannedAtMs: 1 });
    const update = time => {
      owner.props = { ...owner.props, isBanned: time !== null, bannedAtMs: time };
      owner.render();
    };
    owner.click("Unban");
    const reason = () => nodes(owner.tree).find(n => n.type === "textarea")?.props;
    reason().onChange({ target: { value: "First decision" } });
    owner.render();
    const submit = nodes(owner.tree).find(n => n.type === "form").props.onSubmit;
    submit({ preventDefault() {} });
    submit({ preventDefault() {} });
    owner.render();
    assert.equal(reason().disabled, true);
    if (clear) {
      update(null);
      assert.equal(owner.button("Ban").props.disabled, true);
      assert.equal(reason(), undefined);
    }
    update(2);
    assert.equal(owner.button("Unban").props.disabled, true);
    assert.equal(reason(), undefined);
    await f.answer(owner, { data: { ok: true, warning: "Check shop settings." } });
    update(2);
    assert.equal(owner.button("Unban").props.disabled, false);
    assert.deepEqual(f.requests.map(r => r.options.method), ["DELETE"]);
    assert.deepEqual(f.toasts, [["Check shop settings.", "info"]]);
    assert.equal(f.refreshes(), 1);
  });
}

test("Ban: confirming the updated account leaves a later reason intact until a different ban arrives", async t => {
  const f = fixture(t, "src/components/BanUserButton.tsx", "BanUserButton");
  const owner = f.mount({ userId: "member", userName: "Member", isBanned: true, bannedAtMs: 1 });
  const reason = () => nodes(owner.tree).find(n => n.type === "textarea")?.props;
  owner.click("Unban");
  reason().onChange({ target: { value: "Initial decision" } });
  owner.render();
  nodes(owner.tree).find(n => n.type === "form").props.onSubmit({ preventDefault() {} });
  await f.answer(owner, { data: { ok: true } });
  owner.click("Ban");
  reason().onChange({ target: { value: "Later draft" } });
  owner.render();
  owner.props = { ...owner.props, isBanned: false, bannedAtMs: null };
  owner.render();
  assert.equal(reason().value, "Later draft");
  assert.equal(owner.button("Confirm ban").props.disabled, false);
  owner.props = { ...owner.props, isBanned: true, bannedAtMs: 2 };
  owner.render();
  assert.equal(reason(), undefined);
  assert.equal(owner.button("Unban").props.disabled, false);
  assert.equal(f.requests.length, 1);
});
