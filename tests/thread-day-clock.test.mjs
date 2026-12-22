import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as messageBodies from "../src/lib/messageBodies.ts";
import * as privateInput from "../src/lib/privateMessageAttachmentInput.ts";
import * as staffPresentation from "../src/lib/staffThreadMessagePresentation.ts";

const root = process.env.THREAD_DAY_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
const initialMessage = (createdAt, id = "message") => ({ id, senderId: "maker", recipientId: "buyer", body: "Fixture reply", createdAt });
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

// Actual ThreadMessages, MessageTime, subscriptions and calendar helper. The
// explicit React commit, scroll, clock, document and EventSource ports do not
// perform native hydration, a real overnight wait, message reads or network IO.
function fixture(t, now, zone = "America/Chicago") {
  const previousTZ = process.env.TZ;
  process.env.TZ = zone;
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const originals = Object.fromEntries(["window", "document", "fetch", "EventSource", "requestAnimationFrame", "ResizeObserver", "setTimeout", "clearTimeout"]
    .map(key => [key, globalThis[key]]));
  const timers = new Map(), hosts = [], streams = [], requests = [];
  let serial = 0, activeHost = null;
  const schedule = (fn, delay = 0) => { const id = ++serial; timers.set(id, { fn, due: Date.now() + delay }); return id; };
  globalThis.setTimeout = schedule;
  globalThis.clearTimeout = id => timers.delete(id);
  globalThis.window = { location: { origin: "https://fixture.invalid" }, matchMedia: () => ({ matches: false }), setTimeout: schedule, clearTimeout: globalThis.clearTimeout };
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  globalThis.fetch = async (...args) => { requests.push(args); throw new Error("No real message request is permitted"); };
  globalThis.requestAnimationFrame = fn => { fn(); return 1; };
  globalThis.EventSource = class {
    constructor(url) { this.url = url; this.closed = false; streams.push(this); }
    addEventListener() {}
    close() { this.closed = true; }
  };
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const effect = (fn, deps) => {
    const h = activeHost, index = h.cursor++;
    if (!same(h.slots[index]?.deps, deps)) {
      const cleanup = h.slots[index]?.cleanup;
      h.slots[index] = { deps };
      h.effects.push(() => { cleanup?.(); h.slots[index].cleanup = fn(); });
    }
  };
  const hooks = {
    Fragment: "fragment",
    useState(initial) {
      const h = activeHost, index = h.cursor++;
      if (!(index in h.slots)) h.slots[index] = typeof initial === "function" ? initial() : initial;
      return [h.slots[index], next => {
        if (!h.mounted) return;
        const value = typeof next === "function" ? next(h.slots[index]) : next;
        if (!Object.is(h.slots[index], value)) h.dirty = true;
        h.slots[index] = value;
      }];
    },
    useRef(initial) { const h = activeHost, index = h.cursor++; return h.slots[index] ??= { current: initial }; },
    useMemo(fn, deps) {
      const h = activeHost, index = h.cursor++;
      if (!same(h.slots[index]?.deps, deps)) h.slots[index] = { deps, value: fn() };
      return h.slots[index].value;
    },
    useCallback(fn, deps) { return hooks.useMemo(() => fn, deps); },
    useEffect: effect, useLayoutEffect: effect,
    useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot) {
      const h = activeHost, index = h.cursor++;
      const slot = h.slots[index] ??= {};
      const value = h.phase === "server" ? getServerSnapshot() : getSnapshot();
      slot.getSnapshot = getSnapshot; slot.value = value;
      if (h.phase === "client" && slot.subscribe !== subscribe) {
        h.effects.push(() => {
          slot.cleanup?.(); slot.subscribe = subscribe;
          slot.cleanup = subscribe(() => {
            if (h.mounted && !Object.is(slot.value, slot.getSnapshot())) { h.notifications += 1; h.dirty = true; }
          });
        });
      }
      return value;
    },
  };
  const inboxTime = loadWithStubs(source("src/lib/inboxTime.ts"));
  const timeModule = loadWithStubs(source("src/components/MessageTime.tsx"), {
    react: hooks, "react/jsx-runtime": jsx, "@/lib/inboxTime": inboxTime,
  });
  const Thread = loadWithStubs(source("src/components/ThreadMessages.tsx"), {
    react: hooks, "react/jsx-runtime": jsx, "next/link": { default: "link" },
    "@/lib/inboxTime": inboxTime, "@/components/MessageTime": timeModule,
    "@/lib/messageBodies": messageBodies, "@/lib/staffThreadMessagePresentation": staffPresentation,
    "@/lib/privateMessageAttachmentInput": privateInput,
    "@/lib/avatarInitials": { avatarInitials: () => "M" }, "@/lib/urlValidation": { isTrustedMediaUrl: () => false },
  }).default;
  function mount(Component, props, phase) {
    const h = { Component, props, phase, slots: [], effects: [], cursor: 0, mounted: true, dirty: true, notifications: 0, scrolls: [] };
    let scrollTop = 0;
    h.box = {
      scrollHeight: 1600, clientHeight: 500,
      get scrollTop() { return scrollTop; },
      set scrollTop(value) { scrollTop = value; h.scrolls.push(value); },
      addEventListener(name, fn) { if (name === "scroll") h.scroll = fn; },
      removeEventListener(name, fn) { if (name === "scroll" && fn === h.scroll) h.scroll = null; },
      scrollTo: options => { scrollTop = options.top; h.scrolls.push(options); },
    };
    h.render = () => {
      let turns = 0;
      do {
        assert.ok(++turns < 12, "controlled commits must settle");
        h.dirty = false; h.cursor = 0; activeHost = h;
        h.tree = h.Component(h.props); activeHost = null;
        if (h.phase === "client") {
          if (h.tree.props?.ref) h.tree.props.ref.current = h.box;
          while (h.effects.length) h.effects.shift()();
        } else h.effects.length = 0;
      } while (h.dirty);
      return h.tree;
    };
    h.unmount = () => {
      if (!h.mounted) return;
      h.mounted = false;
      for (const slot of [...h.slots].reverse()) slot?.cleanup?.();
    };
    h.labels = () => nodes(h.tree).filter(node => node.type === "li" && node.props.role === "presentation").map(text);
    hosts.push(h); h.render(); return h;
  }
  const f = {
    timers, streams, requests,
    thread: (initial, { liveUpdates = true, phase = "client" } = {}) => mount(Thread, { initial, convoId: "conversation-fixture", meId: "buyer", otherUser: { name: "Maker" }, liveUpdates }, phase),
    time: (date, phase = "client") => mount(timeModule.default, { date }, phase),
    advance(ms) {
      const target = Date.now() + ms;
      let turns = 0;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.due <= target).sort((a, b) => a[1].due - b[1].due)[0];
        if (!next) break;
        assert.ok(++turns < 20, "controlled timer queue must settle");
        t.mock.timers.setTime(next[1].due); timers.delete(next[0]); next[1].fn();
      }
      t.mock.timers.setTime(target);
      for (const h of hosts) if (h.mounted && h.dirty) h.render();
    },
  };
  t.after(() => {
    hosts.forEach(h => h.unmount());
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
    if (previousTZ === undefined) delete process.env.TZ; else process.env.TZ = previousTZ;
  });
  return f;
}

test("late images follow the newest message but the opening timer respects an early scroll up", (t) => {
  const f = fixture(t, "2026-12-08T05:59:30Z");
  let resized;
  globalThis.ResizeObserver = class {
    constructor(update) { resized = update; }
    observe() {}
    disconnect() { resized = null; }
  };
  const h = f.thread([initialMessage("2026-12-08T05:00:12Z")]);
  h.box.scrollHeight += 120;
  resized();
  assert.equal(h.box.scrollTop, h.box.scrollHeight);
  h.box.scrollTop = 300;
  h.scroll();
  h.box.scrollHeight += 140;
  resized();
  assert.equal(h.box.scrollTop, 300);
  f.advance(510);
  assert.equal(h.box.scrollTop, 300);
  h.box.scrollTop = h.box.scrollHeight - h.box.clientHeight;
  h.scroll();
  // A scroll already queued by the browser can run after a photo grows but
  // before ResizeObserver. The old bottom position is still the reader's intent.
  h.box.scrollHeight += 210;
  h.scroll();
  resized();
  assert.equal(h.box.scrollTop, h.box.scrollHeight);
  // Same race when returning from older messages with no intermediate event.
  h.box.scrollTop = 200;
  h.scroll();
  h.box.scrollTop = h.box.scrollHeight - h.box.clientHeight;
  h.box.scrollHeight += 180;
  h.scroll();
  resized();
  assert.equal(h.box.scrollTop, h.box.scrollHeight);
  h.unmount();
  assert.equal(resized, null);
  assert.equal(h.scroll, null);
});

test("only the newest saved own message has a Sent label, including after stream updates", t => {
  const f = fixture(t, "2026-12-08T05:59:30Z");
  const mine = { ...initialMessage("2026-12-08T05:00:12Z", "first"), senderId: "buyer", recipientId: "maker" };
  const h = f.thread([mine, initialMessage("2026-12-08T05:03:12Z", "reply")]);
  const sent = () => nodes(h.tree).filter(n => n.props?.["data-message-id"] && text(n).includes("· Sent"))
    .map(n => n.props["data-message-id"]);
  assert.deepEqual(sent(), ["first"]);
  const fresh = [
    { ...mine, id: "second", createdAt: "2026-12-08T05:04:12Z" },
    { ...mine, id: "system", createdAt: "2026-12-08T05:04:13Z", isSystemMessage: true },
  ];
  f.streams[0].onmessage({ data: JSON.stringify({ type: "messages", messages: fresh }) });
  h.render();
  assert.deepEqual(sent(), ["second"]);
  h.props.reviewParticipants = [{ id: "buyer", name: "Buyer" }, { id: "maker", name: "Maker" }];
  h.render();
  assert.deepEqual(sent(), [], "staff review must not suggest the reviewer sent a message");
});

test("an event queued on a closed stream cannot enter a different thread", t => {
  const f = fixture(t, "2026-12-08T05:59:30Z");
  const h = f.thread([initialMessage("2026-12-08T05:00:12Z")]);
  const previous = f.streams[0];
  h.props.convoId = "new-thread";
  h.props.initial = [initialMessage("2026-12-08T05:01:12Z", "new-thread-message")];
  h.render();
  assert.equal(previous.closed, true);
  const delayed = { ...initialMessage("2026-12-08T05:04:12Z", "old-reply"), readAt: "2026-12-08T05:04:13Z" };
  previous.onmessage({ data: JSON.stringify({ type: "messages", messages: [delayed] }) });
  h.render();
  const messageIds = () => nodes(h.tree).map(node => node.props?.["data-message-id"]).filter(Boolean);
  assert.deepEqual(messageIds(), ["new-thread-message"]);
  f.streams.at(-1).onmessage({ data: JSON.stringify({ type: "messages", messages: [{ ...delayed, id: "new-reply" }] }) });
  h.render();
  assert.deepEqual(messageIds(), ["new-thread-message", "new-reply"]);
  assert.equal(f.requests.length, 0);
});

test("a same-thread server refresh respects scrollback but a different thread opens at the latest", (t) => {
  const f = fixture(t, "2026-12-08T05:59:30Z");
  const h = f.thread([initialMessage("2026-12-08T05:00:12Z")], { liveUpdates: false });
  f.advance(600);
  h.box.scrollTop = 200;
  h.scroll();
  h.props.initial = h.props.initial.map(row => ({ ...row }));
  h.render();
  assert.equal(h.box.scrollTop, 200);
  h.props.convoId = "different";
  h.props.initial = [initialMessage("2026-12-08T05:01:12Z", "different-message")];
  h.render();
  assert.equal(h.box.scrollTop, h.box.scrollHeight);
});

for (const liveUpdates of [true, false]) {
  test(`${liveUpdates ? "live" : "read-only"} quiet thread updates Today at midnight without a message, read, reconnect or scroll`, t => {
    const f = fixture(t, "2026-12-08T05:59:30Z");
    const thread = f.thread([initialMessage("2026-12-08T05:00:12Z")], { liveUpdates });
    assert.deepEqual(thread.labels(), ["Today"]);
    f.advance(500);
    thread.box.scrollTop = 400;
    const scrolls = thread.scrolls.length, streams = f.streams.length;
    f.advance(30_500);
    assert.deepEqual(thread.labels(), ["Yesterday"]);
    assert.equal(thread.box.scrollTop, 400); assert.equal(thread.scrolls.length, scrolls);
    assert.equal(f.streams.length, streams); assert.ok(f.streams.every(stream => !stream.closed));
    assert.deepEqual(f.requests, []);
    const timeTexts = nodes(thread.tree).filter(node => node.type === "div" && node.props.className === "mt-1 px-1 text-[11px] text-neutral-500").map(text);
    assert.deepEqual(timeTexts, ["11:00 PM"]);
    assert.deepEqual(nodes(thread.tree).filter(node => node.props?.["data-message-id"]).map(node => node.props["data-message-id"]), ["message"]);
  });
}

test("inbox and thread share one midnight timer and both receive a quiet-day update", t => {
  const f = fixture(t, "2026-12-08T05:59:30Z");
  const thread = f.thread([initialMessage("2026-12-08T05:00:12Z")]);
  const inbox = f.time("2026-12-08T05:00:12Z");
  f.advance(500);
  assert.equal(f.timers.size, 1);
  assert.equal(text(inbox.tree), "11:00 PM");
  f.advance(30_500);
  assert.deepEqual(thread.labels(), ["Yesterday"]); assert.equal(text(inbox.tree), "Yesterday");
  assert.equal(thread.notifications, 1); assert.equal(inbox.notifications, 1); assert.equal(f.timers.size, 1);
});

test("unmounting the inbox keeps the shared clock alive for a remaining thread", t => {
  const f = fixture(t, "2026-12-08T05:59:30Z");
  const thread = f.thread([initialMessage("2026-12-08T05:00:12Z")]);
  const inbox = f.time("2026-12-08T05:00:12Z");
  f.advance(500); inbox.unmount();
  f.advance(30_500);
  assert.deepEqual(thread.labels(), ["Yesterday"]); assert.equal(inbox.notifications, 0);
  assert.equal(f.timers.size, 1); thread.unmount(); assert.equal(f.timers.size, 0);
});

test("unmounting the thread keeps the inbox clock, then the final subscriber clears it", t => {
  const f = fixture(t, "2026-12-08T05:59:30Z");
  const thread = f.thread([initialMessage("2026-12-08T05:00:12Z")]);
  const inbox = f.time("2026-12-08T05:00:12Z");
  f.advance(500); thread.unmount();
  assert.equal(f.timers.size, 1); f.advance(30_500);
  assert.equal(text(inbox.tree), "Yesterday"); assert.equal(thread.notifications, 0);
  inbox.unmount(); assert.equal(f.timers.size, 0); assert.ok(f.streams.every(stream => stream.closed));
});

test("multiple thread subscribers share the clock without resurrecting unmounted threads", t => {
  const f = fixture(t, "2026-12-08T05:59:30Z");
  const first = f.thread([initialMessage("2026-12-08T05:00:12Z")]);
  const second = f.thread([initialMessage("2026-12-08T05:00:12Z")]);
  f.advance(500); first.unmount(); f.advance(30_500);
  assert.deepEqual(second.labels(), ["Yesterday"]); assert.equal(first.notifications, 0);
  assert.equal(f.timers.size, 1); second.unmount(); assert.equal(f.timers.size, 0);
});

for (const [name, now, createdAt, hours] of [
  ["spring-forward", "2026-03-08T06:00:01Z", "2026-03-08T06:00:00Z", 23],
  ["fall-back", "2026-11-01T05:00:01Z", "2026-11-01T05:00:00Z", 25],
]) {
  test(`quiet thread changes at the next local midnight on a ${hours}-hour ${name} day`, t => {
    const f = fixture(t, now), thread = f.thread([initialMessage(createdAt)], { liveUpdates: false });
    f.advance(hours * 3_600_000 - 1);
    assert.deepEqual(thread.labels(), ["Today"]);
    f.advance(1);
    assert.deepEqual(thread.labels(), ["Yesterday"]);
    assert.equal(thread.notifications, 1); assert.deepEqual(f.requests, []);
  });
}

test("current thread calendar-day labels are already correct across spring DST", t => {
  const f = fixture(t, "2026-03-09T05:30:00Z");
  const thread = f.thread([
    initialMessage("2026-03-08T05:45:00Z", "two-days"),
    initialMessage("2026-03-08T17:00:00Z", "yesterday"),
    initialMessage("2026-03-09T05:10:00Z", "today"),
  ], { liveUpdates: false });
  assert.deepEqual(thread.labels(), ["Sat, Mar 7", "Yesterday", "Today"]);
});

test("server date grouping stays Chicago until hydration, then uses the viewer's zone", t => {
  const f = fixture(t, "2026-12-08T06:30:00Z", "UTC");
  const messages = [initialMessage("2026-12-08T01:00:00Z", "early"), initialMessage("2026-12-08T06:10:00Z", "late")];
  const server = f.thread(messages, { liveUpdates: false, phase: "server" });
  assert.deepEqual(server.labels(), ["Yesterday", "Today"]); assert.equal(f.timers.size, 0);
  // A fresh client host models the post-hydration snapshot, not React's native
  // hydration or commit protocol. Server/first-snapshot output remains stable.
  const viewer = f.thread(messages, { liveUpdates: false });
  assert.deepEqual(viewer.labels(), ["Today"]);
});

test("a new local year relabels yesterday without changing the stored message instant", t => {
  const f = fixture(t, "2027-01-01T05:59:30Z");
  const messages = [initialMessage("2027-01-01T05:00:00Z")], before = structuredClone(messages);
  const thread = f.thread(messages, { liveUpdates: false });
  f.advance(31_000);
  assert.deepEqual(thread.labels(), ["Yesterday"]); assert.deepEqual(messages, before);
});

test("file messages require parent-bound private metadata and never expose retired payloads", t => {
  const now = "2026-12-19T15:00:00Z";
  const f = fixture(t, now);
  const raw = JSON.stringify({ kind: "file", url: "https://retired.invalid/a.jpg" });
  const attachment = {
    id: "image_1",
    messageId: "valid",
    originalName: "photo.jpg",
    contentType: "image/jpeg",
    byteSize: 40,
  };
  const h = f.thread([
    { ...initialMessage(now, "old"), body: raw, kind: "file" },
    { ...initialMessage(now, "missing"), body: "Sent an attachment", kind: "file", attachment },
    { ...initialMessage(now, "valid"), body: "Sent an attachment", kind: "file", attachment },
    { ...initialMessage(now, "plain"), body: "Sent an attachment" },
  ]);
  assert.equal(text(h.tree).split("Attachment unavailable").length - 1, 2);
  assert.equal(text(h.tree).split("Sent an attachment").length - 1, 1);
  const urls = nodes(h.tree).flatMap(node => [node.props?.url, node.props?.href, node.props?.src]).filter(Boolean);
  assert.equal(urls.filter(url => url === "/api/messages/conversation-fixture/attachments/image_1").length, 1);
  assert.equal(urls.some(url => String(url).includes("retired.invalid")), false);
});

test("deleted structured messages never present stale context or actions", t => {
  const now = "2026-12-19T15:00:00Z";
  const f = fixture(t, now);
  const rows = ["file", "commission_interest_card", "custom_order_request", "custom_order_link"].map(kind => ({
    ...initialMessage(now, kind),
    kind,
    body: "[Message deleted]",
    contextListing: { id: "old", title: "Old context" },
    attachment: { id: "img", messageId: kind, originalName: "old.jpg", contentType: "image/jpeg", byteSize: 40 },
  }));
  const h = f.thread(rows);
  assert.equal(text(h.tree).split("[Message deleted]").length - 1, 4);
  assert.doesNotMatch(text(h.tree), /Old context|Custom order|Attachment unavailable/);
  assert.equal(nodes(h.tree).some(node => node.props?.href || node.props?.src), false);
});

test("unusable requests and invalid listing ids never offer dead actions", t => {
  const now = "2026-12-19T15:00:00Z";
  const f = fixture(t, now);
  const h = f.thread([
    { ...initialMessage(now, "commission"), body: '{"commissionId":".."}', kind: "commission_interest_card" },
    { ...initialMessage(now, "request"), body: "invalid", kind: "custom_order_request" },
    { ...initialMessage(now, "listing"), body: '{"listingId":"bad.id"}', kind: "custom_order_link" },
  ]);
  h.props.canCreateCustomListings = true;
  h.render();
  assert.equal(text(h.tree).split("Request details unavailable").length - 1, 2);
  assert.match(text(h.tree), /Custom listing link unavailable/);
  assert.equal(nodes(h.tree).some(node => node.props?.href), false);
});
