import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import * as analytics from "@vercel/analytics";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as paths from "../src/lib/analyticsPath.ts";

const flag = "NEXT_PUBLIC_SITE_ANALYTICS_ENABLED";
const origin = "https://thegrainline.com";
const url = origin + "/browse";
const key = "grainline:vercel-pageviews:v1";

function fixture(t) {
  const values = new Map();
  const old = process.env[flag];
  const oldEnv = process.env.NODE_ENV;
  const scripts = [];
  const browser = Object.assign(new EventTarget(), {
    location: new URL(url), navigator: {},
    localStorage: {
      getItem: (k) => values.get(k) ?? null,
      setItem: (k, v) => values.set(k, v),
      removeItem: (k) => values.delete(k),
    },
  });
  const doc = {
    referrer: "",
    head: { querySelector: () => scripts[0] ?? null, appendChild: (el) => scripts.push(el) },
    createElement: (name) => ({ name, dataset: {} }),
  };
  globalThis.window = browser;
  globalThis.document = doc;
  process.env.NODE_ENV = "production";
  process.env[flag] = "true";
  t.after(() => {
    if (old === undefined) delete process.env[flag];
    else process.env[flag] = old;
    if (oldEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = oldEnv;
    delete globalThis.window;
    delete globalThis.document;
  });

  let subscribe;
  let effect;
  const modules = {
    react: { ...React, useEffect: fn => { effect = fn; }, useSyncExternalStore: (sub, snapshot) => {
      subscribe = sub;
      return snapshot();
    } },
    "@/lib/analyticsPath": paths,
    "@vercel/analytics": analytics,
    "next/navigation": {
      usePathname: () => browser.location.pathname,
      useSearchParams: () => browser.location.searchParams,
    },
  };
  const pref = loadWithStubs("src/lib/analyticsPreference.ts", modules);
  modules["@/lib/analyticsPreference"] = pref;
  const Site = loadWithStubs("src/components/SiteAnalytics.tsx", modules).default;
  const Control = loadWithStubs("src/components/AnalyticsPreference.tsx", modules).default;
  const prepare = () => {
    effect = undefined;
    const node = Site();
    if (node) node.type(node.props);
    return effect;
  };
  // Exercise real injection and pageview dispatch against an inert document.
  const render = () => {
    const before = browser.vaq?.length ?? 0;
    prepare()?.();
    return browser.vaq?.slice(before).find(([kind]) => kind === "beforeSend")?.[1] ?? null;
  };
  const control = () => renderToStaticMarkup(React.createElement(Control));
  return { values, browser, doc, pref, render, prepare, control, scripts, subscribe: (fn) => subscribe(fn) };
}

test("no prompt when disabled or GPC, with withdrawal only for a previous grant", (t) => {
  const { values, browser, control, pref, render, scripts } = fixture(t);
  for (const gpc of [false, true]) {
    process.env[flag] = String(gpc);
    browser.navigator.globalPrivacyControl = gpc;
    assert.match(control(), /id="analytics-choice"/);
    assert.doesNotMatch(control(), /<button|Help us understand|allow page counts/i);
    values.set(key, "allow");
    assert.match(control(), /Clear saved permission/);
    assert.doesNotMatch(control(), /Allow page counts/);
    assert.equal(render(), null);
    assert.equal(pref.setAnalyticsChoice(false), true);
    assert.doesNotMatch(control(), /<button/);
  }
  assert.deepEqual(scripts, []);
});

test("default off even with existing permission, preview off, no grant or analytics on disabled builds", (t) => {
  const { browser, pref, render, control, values } = fixture(t);
  values.set(key, "allow");
  for (const setting of [undefined, "false", "1", "TRUE"]) {
    if (setting === undefined) delete process.env[flag];
    else process.env[flag] = setting;
    assert.equal(render(), null);
    assert.doesNotMatch(control(), /Allow page counts/);
    assert.equal(pref.setAnalyticsChoice(true), false);
  }
  process.env[flag] = "true";
  browser.location = new URL("https://preview.example/browse");
  assert.equal(render(), null);
  assert.equal(pref.setAnalyticsChoice(false), true);
  assert.equal(values.size, 0);
});

test("require positive consent and send only a clean, matching page view through the installed SDK", (t) => {
  const { render, pref, values, browser, control, scripts } = fixture(t);
  assert.equal(render(), null);
  assert.equal(values.size, 0);
  assert.match(control(), /Off for this browser/);
  values.set(key, "yes");
  assert.equal(render(), null);
  assert.equal(pref.setAnalyticsChoice(true), true);
  assert.deepEqual([...values], [[key, "allow"]]);
  assert.match(control(), /On for this browser/);
  assert.ok(render());
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].src, "/_vercel/insights/script.js");
  assert.equal(scripts[0].dataset.disableAutoTrack, "1");
  const [[hook, send], [kind, view]] = browser.vaq;
  assert.equal(hook, "beforeSend");
  assert.equal(kind, "pageview");
  assert.deepEqual(view, { path: "/browse", route: "/browse" });
  assert.deepEqual(send({ type: "pageview", url, extra: "private" }), { type: "pageview", url });
  assert.equal(send({ type: "event", url }), null);
  assert.equal(send({ type: "pageview", url: origin + "/about" }), null);
  assert.equal(send({ type: "pageview", url: url + "?private" }), null);
});

test("a retained callback fails closed on navigation, signal change, loss of consent and private referrers", (t) => {
  const { render, browser, doc, pref, values, control } = fixture(t);
  pref.setAnalyticsChoice(true);
  const send = render();
  const event = { type: "pageview", url };
  for (const path of ["/listing/a", "/admin", "/cart", "/messages/id", "/sign-in", "/browse?key=browse", "/browse#private"]) {
    browser.location = new URL(origin + path);
    assert.equal(render(), null);
    assert.equal(send(event), null);
    assert.equal(send({ ...event, url: browser.location.href }), null);
  }
  browser.location = new URL(url);
  doc.referrer = origin + "/account/orders/private?name=example";
  assert.equal(render(), null);
  assert.equal(send(event), null);
  doc.referrer = origin + "/";
  assert.deepEqual(send(event), event);
  browser.navigator.globalPrivacyControl = true;
  assert.equal(render(), null);
  assert.match(control(), /Global Privacy Control/);
  assert.equal(pref.setAnalyticsChoice(true), false);
  assert.equal(send(event), null);
  assert.equal(pref.setAnalyticsChoice(false), true);
  browser.navigator.globalPrivacyControl = false;
  assert.equal(send(event), null);
  pref.setAnalyticsChoice(true);
  values.clear(); // another tab, before this tab has received the storage event
  assert.equal(send(event), null);
});

test("same-tab, cross-tab and page restoration changes notify subscribers and detach cleanly", (t) => {
  const { pref, browser, render, subscribe } = fixture(t);
  render();
  const observed = [];
  const unsubscribe = subscribe(() => observed.push(pref.analyticsChoice()));
  pref.setAnalyticsChoice(true);
  browser.localStorage.removeItem(key);
  browser.dispatchEvent(new Event("storage"));
  browser.navigator.globalPrivacyControl = true;
  browser.dispatchEvent(new Event("pageshow"));
  unsubscribe();
  browser.dispatchEvent(new Event("pageshow"));
  assert.deepEqual(observed, ["on", "off", "gpc"]);
});

test("denied storage, failed grant and failed withdrawal never enable sending in this tab", (t) => {
  const { browser, render, pref, values } = fixture(t);
  const denied = () => { throw new Error("browser storage unavailable"); };
  browser.localStorage.setItem = denied;
  assert.equal(pref.setAnalyticsChoice(true), false);
  assert.equal(render(), null);
  values.set(key, "allow");
  const send = render();
  browser.localStorage.removeItem = denied;
  assert.equal(pref.setAnalyticsChoice(false), false);
  assert.equal(send({ type: "pageview", url }), null);
  assert.equal(render(), null);
  browser.localStorage.removeItem = (k) => values.delete(k);
  assert.equal(pref.setAnalyticsChoice(false), true);
  Object.defineProperty(browser, "localStorage", { get: denied });
  assert.equal(pref.analyticsChoice(), "unavailable");
  assert.equal(render(), null);
});

test("recheck the actual browser at the last step before loading or queuing anything", (t) => {
  const { prepare, browser, pref, scripts, doc } = fixture(t);
  pref.setAnalyticsChoice(true);
  for (const path of ["/cart", "/admin", "/listing/a", "/messages", "/account/settings", "/about",
    "/dashboard/sales", "/browse?q=private", "/browse#token", "/sign-in/verify", "/unreviewed/fixture"]) {
    browser.location = new URL(url);
    const run = prepare();
    browser.location = new URL(origin + path);
    run();
  }
  browser.location = new URL(url);
  const signalChanged = prepare();
  browser.navigator.globalPrivacyControl = true;
  signalChanged();
  browser.navigator.globalPrivacyControl = false;
  const referrerChanged = prepare();
  doc.referrer = origin + "/messages/example";
  referrerChanged();
  doc.referrer = "";
  const withdrawn = prepare();
  pref.setAnalyticsChoice(false);
  withdrawn();
  assert.deepEqual(scripts, []);
  assert.equal(browser.vaq, undefined);
});

test("returning from checkout reuses one script and queues only exact eligible pages", t => {
  const { render, browser, pref, scripts } = fixture(t);
  pref.setAnalyticsChoice(true);
  const send = render();
  browser.location = new URL(origin + "/cart");
  assert.equal(render(), null);
  assert.equal(send({ type: "pageview", url }), null);
  assert.equal(send({ type: "vital", url }), null);
  browser.location = new URL(origin + "/about");
  render();
  assert.equal(scripts.length, 1);
  assert.deepEqual(browser.vaq.filter(([kind]) => kind === "pageview").map(([, data]) => data),
    [{ path: "/browse", route: "/browse" }, { path: "/about", route: "/about" }]);
  assert.equal(send({ type: "pageview", url }), null);
});

test("a no-op browser storage write cannot confirm a grant or keep counting after withdrawal", t => {
  const { browser, pref, render, values, control } = fixture(t);
  browser.localStorage.setItem = () => {};
  assert.equal(pref.setAnalyticsChoice(true), false);
  assert.equal(render(), null);
  values.set(key, "allow");
  const send = render();
  browser.localStorage.removeItem = () => {};
  assert.equal(pref.setAnalyticsChoice(false), false);
  assert.equal(pref.analyticsChoice(), "unavailable");
  assert.equal(send({ type: "pageview", url }), null);
  assert.match(control(), /Clear saved permission/);
  browser.localStorage.removeItem = k => values.delete(k);
  assert.equal(pref.setAnalyticsChoice(false), true);
  assert.equal(pref.analyticsChoice(), "off");
});

test("a grant that cannot be verified is withdrawn before a later read", t => {
  const { browser, pref, render, values } = fixture(t);
  const read = browser.localStorage.getItem;
  browser.localStorage.setItem = (k, v) => {
    values.set(k, v);
    browser.localStorage.getItem = () => {
      browser.localStorage.getItem = read;
      throw new Error("read unavailable");
    };
  };
  assert.equal(pref.setAnalyticsChoice(true), false);
  assert.equal(values.has(key), false);
  assert.equal(render(), null);
});
