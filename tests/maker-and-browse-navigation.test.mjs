import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { flattenExtensions } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import * as internal from "../src/lib/internalReturnUrl.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

test("About sends new makers through the Workshop signup path and existing members to the dashboard", async () => {
  for (const userId of [null, "member"]) {
    const auth = async () => ({ userId });
    const About = loadWithStubs("src/app/about/page.tsx", {
      "@clerk/nextjs/server": { auth },
      "next/link": { default: "a" },
      "@/lib/sellerProfilePublicAccess": { sellerPublicMarketplaceCounts: async () => ({ activeSellerCount: 1 }) },
    }).default;
    const html = renderToStaticMarkup(await About());
    const target = html.match(/href="([^"]+)"[^>]*>Become a Maker<\/a>/)?.[1];
    assert.equal(target, userId ? "/dashboard" : "/become-a-maker");
    const join = loadWithStubs("src/app/become-a-maker/page.tsx", {
      "@clerk/nextjs/server": { auth },
      "@/lib/internalReturnUrl": internal,
      "next/navigation": { redirect: path => { throw new Error(path); } },
    }).default;
    await assert.rejects(join(), { message: userId ? "/dashboard" : "/sign-up?redirect_url=%2Fdashboard" });
  }
});

test("a single link handler keeps editing in the story and uses HTTPS for bare domains", () => {
  let extensions;
  const stop = new Error("editor captured");
  const Editor = loadWithStubs("src/components/MarkdownToolbar.tsx", {
    react: { useRef: () => ({ current: null }), useState: value => [value], useEffect() {} },
    "@/components/Toast": { useToast: () => ({}) },
    "@tiptap/starter-kit": { default: StarterKit },
    "@tiptap/extension-link": { default: Link },
    "@tiptap/react": { useEditor: options => { extensions = options.extensions; throw stop; } },
  }).default;
  assert.throws(() => Editor({ value: "" }), stop);
  const links = flattenExtensions(extensions.filter(item => item?.name === "starterKit" || item?.name === "link")).filter(item => item.name === "link");
  assert.equal(links.length, 1);
  assert.equal(links[0].options.openOnClick, false);
  assert.equal(links[0].options.defaultProtocol, "https");
});

test("the optional Browse row keeps local history after an unavailable or malformed response", async t => {
  const previous = globalThis.window;
  globalThis.window = new EventTarget();
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  const notices = [], writes = [];
  let request, start, loading;
  t.mock.method(globalThis, "fetch", () => request);
  const Recent = loadWithStubs("src/components/RecentlyViewed.tsx", {
    react: {
      useEffect(effect) { start = effect; },
      useState(initial) { return [initial, next => { if (typeof next === "boolean") loading = next; }]; },
    },
    "@/lib/localAccountState": { LOCAL_ACCOUNT_STATE_CLEARED_EVENT: "cleared" },
    "@/lib/recentlyViewed": { getRecentlyViewed: () => ["item"], setRecentlyViewed: ids => writes.push(ids) },
    "@/components/Toast": { useToast: () => ({ toast: message => notices.push(message) }) },
  }).default;
  for (const response of [new Response(null, { status: 503 }), new Response("invalid"), Response.json({}), Response.json({ listings: [], ids: [] })]) {
    assert.equal(Recent(), null);
    request = Promise.resolve(response);
    const stop = start();
    assert.equal(loading, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(loading, false);
    stop();
  }
  assert.deepEqual(notices, []);
  assert.deepEqual(writes, [[]], "only the confirmed empty result prunes history");
  let resolveRequest;
  request = new Promise(resolve => { resolveRequest = resolve; });
  Recent();
  const stop = start();
  globalThis.window.dispatchEvent(new Event("cleared"));
  resolveRequest(Response.json({ listings: [{ id: "old" }], ids: ["old"] }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [[]]);
  assert.equal(loading, false);
  stop();
});
