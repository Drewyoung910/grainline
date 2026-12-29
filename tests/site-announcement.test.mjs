import { createElement } from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const source = {
  mode: "published", id: "jan-maintenance", message: "Maintenance begins at 8 pm CT.",
  startsAt: "2027-01-08T18:00:00Z", expiresAt: "2027-01-09T02:00:00Z",
};

test("the root puts one configured notice between the header and content, and none when disabled", () => {
  const Header = () => null;
  const Banner = () => null;
  const Providers = () => null;
  let notice = null;
  const Root = loadWithStubs("src/app/layout.tsx", {
    "next/font/google": { Geist: () => ({}), Newsreader: () => ({}) },
    "@/components/Header": { default: Header },
    "@/components/SiteAnnouncement": { default: Banner },
    "@/components/Providers": { Providers },
    "@/lib/siteAnnouncement": { getSiteAnnouncement: () => notice },
  }).default;
  const children = () => Root({ children: "page" }).props.children.props.children
    .find(child => child.type === Providers).props.children.filter(Boolean);
  assert.equal(children().some(child => child.type === Banner), false);
  notice = source;
  const mounted = children();
  assert.equal(mounted.filter(child => child.type === Banner).length, 1);
  const position = mounted.findIndex(child => child.type === Banner);
  assert.equal(mounted[position - 1].type, Header);
  assert.equal(mounted[position].props.notice, notice);
  assert.equal(mounted[position + 1].props.id, "main-content");
  assert.equal(mounted[position + 1].props.children, "page");
});

const { getSiteAnnouncement } = loadWithStubs("src/lib/siteAnnouncement.ts");

test("preview is local only and published copy requires a valid UTC interval and plain text", () => {
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = "production";
    assert.equal(getSiteAnnouncement(null), null);
    for (const edit of [
      { mode: "preview" }, { mode: "hidden" }, { id: "" }, { id: "../other" },
      { message: " " }, { message: "<b>HTML</b>" }, { message: "a\u202Eb" }, { message: "A".repeat(161) },
      { startsAt: "2027-01-08T18:00:00" }, { expiresAt: "2027-02-29T00:00:00Z" },
      { expiresAt: source.startsAt }, { startsAt: source.expiresAt }, { expiresAt: "" },
      { expiresAt: [source.expiresAt] },
    ]) assert.equal(getSiteAnnouncement({ ...source, ...edit }), null);
    const published = getSiteAnnouncement(source);
    assert.equal(published.start, Date.parse(source.startsAt));
    assert.equal(published.end, Date.parse(source.expiresAt));
    process.env.NODE_ENV = "development";
    assert.equal(getSiteAnnouncement({ ...source, mode: "preview" }).mode, "preview");
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

function component(react) {
  return loadWithStubs("src/components/SiteAnnouncement.tsx", {
    ...(react && { react }),
    "next/navigation": { usePathname: () => "/" },
    "@/components/icons": { X: () => null },
  }).default;
}

test("the server never flashes an announcement before checking the clock and local dismissal", () => {
  const Banner = component();
  assert.equal(renderToStaticMarkup(createElement(Banner, { notice: getSiteAnnouncement(source) })), "");
});

test("schedule is inclusive at start, exclusive at expiry, and rechecked on restore and dismissal", (t) => {
  const notice = getSiteAnnouncement(source);
  const browser = new EventTarget();
  const saved = new Map();
  const page = new EventTarget();
  let now = notice.start - 1;
  let timer;
  let visible;
  let store;
  let dismissed;
  const local = {
    getItem: key => saved.get(key),
    setItem: (key, value) => saved.set(key, value),
  };
  const globals = { window: browser, document: page, localStorage: local };
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  browser.setTimeout = (fn, delay) => { timer = { fn, delay }; };
  browser.clearTimeout = () => { timer = null; };
  t.mock.method(Date, "now", () => now);
  const Banner = component({
    useCallback: fn => fn,
    useState: () => [dismissed, value => { dismissed = value; }],
    useSyncExternalStore: (subscribe, read) => {
      store = { subscribe, read };
      return read();
    },
  });
  const render = (overrides = {}) => Banner({ notice: { ...notice, ...overrides } });
  const preview = render({ mode: "preview" });
  assert.match(renderToStaticMarkup(preview), /Preview/);
  assert.equal(render(), null);
  const cleanup = store.subscribe(() => { visible = store.read(); });
  assert.equal(timer.delay, 1);
  now++;
  timer.fn();
  assert.equal(visible, true);
  assert.equal(timer.delay, notice.end - notice.start);
  const banner = render();
  const html = renderToStaticMarkup(banner);
  assert.match(html, /aria-label="Site announcement"/);
  assert.match(html, /role="status"/);
  assert.match(html, /aria-label="Dismiss announcement"/);
  assert.ok(html.includes(source.message));
  assert.doesNotMatch(html, /<a\b/);
  const dismiss = banner.props.children.props.children.find(child => child.type === "button");
  dismiss.props.onClick({ currentTarget: {} });
  assert.equal(render(), null);
  dismissed = null; // Simulate a new mount.
  browser.dispatchEvent(new Event("storage"));
  assert.equal(visible, false);
  assert.equal(render(), null);
  assert.ok(render({ id: "next" }));
  assert.ok(render({ mode: "preview" }));
  saved.clear();
  now = notice.end;
  browser.dispatchEvent(new Event("pageshow"));
  assert.equal(visible, false);
  assert.equal(timer, null);
  assert.equal(render(), null);
  assert.equal(render({ mode: "preview" }), null);
  cleanup();
  now = notice.start - 3_000_000_000;
  render();
  const stop = store.subscribe(() => {});
  assert.equal(timer.delay, 2_147_483_647);
  stop();
  assert.equal(timer, null);
});
