import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as locationState from "../src/lib/sellerLocationSearchState.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const page = readFileSync("src/app/dashboard/seller/page.tsx", "utf8");
const picker = readFileSync("src/components/LocationPicker.tsx", "utf8");
test("shop settings preserve unsaved edits and pass only address defaults to the client", () => {
  assert.match(page, /<ActionForm action=\{updateSellerProfile\}[^>]*preserveOnError/u);
  assert.doesNotMatch(page, /SellerShipFromAddressFields defaults=\{currentRow/u);
  assert.match(page, /<SellerShipFromAddressFields\s+defaults=\{\{/u);
  assert.match(page, /shipFromPhone: currentRow\?\.shipFromPhone/u);
});

test("the visual map center is never submitted as an unsaved seller location", () => {
  assert.match(picker, /const \[pos, setPos\] = useState<\[number, number\] \| null>/u);
  assert.match(picker, /name="lat" value=\{pos\?\.\[0\] \?\? ""\}/u);
  assert.match(picker, /name="lng" value=\{pos\?\.\[1\] \?\? ""\}/u);
  assert.match(picker, /name="radiusMeters" value=\{pos \? meters : ""\}/u);
});

test("location search does not render a nested form inside shop settings", () => {
  const SellerLocationSearch = loadWithStubs("src/components/SellerLocationSearch.tsx", {
    "@/lib/sellerLocationSearchState": locationState,
  }).default;
  const html = renderToStaticMarkup(
    React.createElement(
      "form",
      null,
      React.createElement(SellerLocationSearch, { onSelect() {} }),
    ),
  );
  assert.equal((html.match(/<form(?:\s|>)/gu) ?? []).length, 1);
  assert.match(html, /role="search"/u);
  assert.match(html, /type="button"/u);
});

test("pickup lookup keeps invalid input local and drops a late result after editing", async t => {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = url => new Promise(resolve => calls.push({ url, resolve }));
  t.after(() => { globalThis.fetch = original; });

  const state = [];
  let cursor = 0;
  const searchId = { current: 0 };
  const Search = loadWithStubs("src/components/SellerLocationSearch.tsx", {
    "@/lib/sellerLocationSearchState": locationState,
    react: {
      useRef: () => searchId,
      useState(initial) {
        const index = cursor++;
        state[index] ??= initial;
        return [state[index], next => { state[index] = next; }];
      },
    },
  }).default;
  function render() {
    cursor = 0;
    return Search({ onSelect: () => {} });
  }
  const markup = () => renderToStaticMarkup(render());
  const field = () => render().props.children[0].props.children.find(child => child.type === "input").props;
  const edit = value => field().onChange({ target: { value } });
  const enter = (nativeEvent = {}) => {
    let prevented = false;
    field().onKeyDown({ key: "Enter", nativeEvent, preventDefault() { prevented = true; } });
    return prevented;
  };

  edit("123 Main Street, Austin, TX");
  assert.equal(enter(), true);
  assert.equal(calls.length, 0);
  assert.match(markup(), /role="status"[^>]*>Enter a US city/u);

  edit("Austin, Texas");
  assert.doesNotMatch(markup(), /role="status"/u);
  assert.equal(enter({ isComposing: true }), false);
  assert.equal(enter({ keyCode: 229 }), false);
  assert.equal(calls.length, 0);
  assert.equal(enter(), true);
  assert.equal(calls[0].url, "/api/seller/location/search?q=Austin%2C%20TX");

  edit("78701");
  assert.equal(enter(), true);
  assert.equal(calls[1].url, "/api/seller/location/search?q=78701");
  calls[1].resolve({ ok: true, json: async () => ({ results: [{ label: "Current" }] }) });
  calls[0].resolve({ ok: true, json: async () => ({ results: [{ label: "Old" }] }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(markup(), />Current</u);
  assert.doesNotMatch(markup(), />Old</u);
});
