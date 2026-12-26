import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as locationState from "../src/lib/sellerLocationSearchState.ts";
import { sellerLocationPoint } from "../src/lib/sellerShopSettingsInput.ts";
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

function pickupSearch(t) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = url => new Promise(resolve => calls.push({ url, resolve }));
  t.after(() => { globalThis.fetch = original; });

  const state = [];
  let cursor = 0;
  const selected = [];
  const Search = loadWithStubs("src/components/SellerLocationSearch.tsx", {
    "@/lib/sellerLocationSearchState": locationState,
    react: {
      useRef(initial) { return state[cursor++] ??= { current: initial }; },
      useState(initial) {
        const index = cursor++;
        state[index] ??= initial;
        return [state[index], next => { state[index] = next; }];
      },
    },
  }).default;
  function render() {
    cursor = 0;
    return Search({ onSelect: result => selected.push(result) });
  }
  const markup = () => renderToStaticMarkup(render());
  const field = () => render().props.children[0].props.children.find(child => child.type === "input").props;
  const edit = value => field().onChange({ target: { value } });
  const enter = (nativeEvent = {}) => {
    let prevented = false;
    field().onKeyDown({ key: "Enter", nativeEvent, preventDefault() { prevented = true; } });
    return prevented;
  };

  return { calls, render, markup, edit, enter, selected };
}

test("pickup lookup keeps invalid input local and drops a late result after editing", async t => {
  const { calls, markup, edit, enter } = pickupSearch(t);
  edit("123 Main Street, Austin, TX");
  assert.equal(enter(), true);
  assert.equal(calls.length, 0);
  assert.match(markup(), /role="status"[^>]*>Enter a US city/u);

  edit("Austin, Texas");
  assert.match(markup(), /role="status"[^>]*><\/p>/u, "editing clears the message but keeps the live region available");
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

test("keyboard pickup search keeps focus during lookup and announces how many matches appeared", async t => {
  const f = pickupSearch(t);
  f.edit("78701");
  const button = () => f.render().props.children[0].props.children.find(child => child.type === "button").props;
  button().onClick();
  assert.equal(button().disabled, false, "keep the focused Search button mounted and focusable");
  assert.equal(button()["aria-disabled"], true);
  button().onClick();
  assert.equal(f.calls.length, 1);
  f.calls[0].resolve({ ok: true, json: async () => ({ results: [{ label: "One" }, { label: "Two" }] }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(f.markup(), /role="status"[^>]*>2 matches/u);
});

for (const detail of [0, 1]) {
  test(`pickup selection removes the results and restores focus only for keyboard activation (detail ${detail})`, async t => {
    const f = pickupSearch(t), result = { label: "Austin, TX", lat: 30, lng: -97 };
    f.edit("78701"); f.enter();
    f.calls[0].resolve({ ok: true, json: async () => ({ results: [result] }) });
    await new Promise(resolve => setImmediate(resolve));
    const tree = f.render();
    const button = tree.props.children[0].props.children.find(child => child.type === "button").props;
    let focused = false;
    if (button.ref) button.ref.current = { focus() { focused = true; } };
    tree.props.children.at(-1).props.children[0].props.onClick({ detail });
    assert.deepEqual(f.selected, [result]);
    assert.equal(focused, detail === 0);
    assert.match(f.markup(), /role="status"[^>]*>[^<]*pickup area/i);
    assert.doesNotMatch(f.markup(), /Map moved|drag the pin|>Austin, TX</i);
  });
}

test("shop settings only suggest dragging when the picker displays a pin", () => {
  const Picker = loadWithStubs("src/components/LocationPicker.tsx", {
    "@/lib/sellerShopSettingsInput": { sellerLocationPoint },
    "@/components/SellerLocationSearch": { default: () => null },
  }).default;
  const saved = { defaultLat: 30, defaultLng: -97 };
  const markup = props => renderToStaticMarkup(React.createElement(Picker, props));
  assert.doesNotMatch(page, /Drag the pin or click the map/i);
  assert.doesNotMatch(markup({}), /drag the pin/i);
  assert.doesNotMatch(markup({ ...saved, defaultRadiusMeters: 1609 }), /drag the pin/i);
  assert.match(markup(saved), /drag the pin/i);
});
