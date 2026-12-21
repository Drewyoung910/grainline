import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.REVIEW_DISCLOSURE_SOURCE_ROOT ?? process.cwd();
const { graphemePreviewEnd } = loadWithStubs(resolve(root, "src/lib/textLength.ts"));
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
  const hooks = {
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
          active = owner; owner.cursor = 0; owner.dirty = false; owner.tree = Component(owner.props);
          if (!owner.dirty) return owner.tree;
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
