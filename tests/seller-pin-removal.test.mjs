import assert from "node:assert/strict";
import test from "node:test";
import * as settings from "../src/lib/sellerShopSettingsInput.ts";
import * as consent from "../src/lib/sellerExactMapConsent.ts";
import * as locality from "../src/lib/sellerLocationSearchState.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return tree?.props ? [tree, ...nodes(tree.props.children)] : [];
}

// Render the three controls with real callbacks. No live map, form submission or geocoding.
function pickup(defaults) {
  const state = [];
  let cursor, edited = 0;
  const react = {
    useRef(value) { return state[cursor++] ??= { current: value }; },
    useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
      return [state[i], value => { state[i] = value; }];
    },
    useMemo(fn) { return fn(); },
    useEffect() {},
  };
  const Section = loadWithStubs("src/components/SellerLocationSection.tsx", {
    react, "@/lib/sellerShopSettingsInput": settings, "@/lib/sellerExactMapConsent": consent,
    "./LocationPicker": { default: "picker" },
  }).default;
  const Picker = loadWithStubs("src/components/LocationPicker.tsx", {
    react, "@/lib/sellerShopSettingsInput": settings, "@/components/SellerLocationSearch": { default: "search" },
    "@/lib/formDraftChange": { notifyFormDraftChange() { edited++; } },
  }).default;
  const Search = loadWithStubs("src/components/SellerLocationSearch.tsx", {
    react, "@/lib/sellerLocationSearchState": locality,
  }).default;
  return () => {
    cursor = 0;
    const section = nodes(Section(defaults));
    const picker = nodes(Picker(section.find(n => n.type === "picker").props));
    const props = picker.find(n => n.type === "search").props;
    const search = nodes(Search(props));
    const form = new FormData();
    for (const { props: p } of [...section, ...picker]) {
      if (p.name && !p.disabled && (p.type !== "checkbox" || p.checked)) {
        form.set(p.name, p.type === "checkbox" ? "on" : p.value);
      }
    }
    const parsed = settings.parseSellerLocationInput({
      ...Object.fromEntries(form),
      publicMapOptIn: form.has("publicMapOptIn"),
      publicMapExactConsent: form.has("publicMapExactConsent"),
    });
    assert.equal(parsed.ok, true);
    return {
      setPublic: checked => section.find(n => n.props.name === "publicMapOptIn").props.onChange({ target: { checked } }),
      publicBox: section.find(n => n.props.name === "publicMapOptIn").props,
      publicDisabled: section.find(n => n.props.name === "publicMapOptIn").props.disabled,
      changeRadius: value => picker.find(n => n.props.type === "range").props.onChange({ target: { value } }),
      edited, parsed: parsed.value, fields: form, search, select: props.onSelect,
      input: search.find(n => n.type === "input").props,
      remove: search.find(n => n.type === "button" && n.props.children === "Remove pickup pin")?.props,
    };
  };
}

test("pin removal help explains the public map only while the maker opts in", () => {
  const help = view => view.search.find(n => n.props.id === view.remove["aria-describedby"]).props.children;
  const point = { defaultLat: 30, defaultLng: -97 };
  for (const exact of [false, true]) {
    const render = pickup({ ...point, defaultPublicMapOptIn: true, defaultPublicMapExactConsent: exact });
    const before = render();
    assert.match(help(before), /Clearing City and State won’t remove your pin from the public makers map/);
    assert.match(help(before), /Remove pickup pin, then Save settings/);
    assert.equal(before.parsed.publicMapExactConsent, exact);
    before.setPublic(false);
    assert.doesNotMatch(help(render()), /public makers map/);
    render().setPublic(true);
    assert.match(help(render()), /public makers map/);
    render().changeRadius("1");
    assert.doesNotMatch(help(render()), /public makers map/);
    render().remove.onClick({ detail: 1 });
    assert.equal(render().search.some(n => n.props.id === "pickup-remove-help"), false);
  }
});

test("private and missing pins never get a public pin warning", () => {
  for (const defaultRadiusMeters of [0, 500]) {
    const view = pickup({ defaultLat: 30, defaultLng: -97, defaultRadiusMeters })();
    const help = view.search.find(n => n.props.id === view.remove["aria-describedby"]);
    assert.match(help.props.children, /Save settings to remove the pin and radius/);
    assert.doesNotMatch(help.props.children, /public makers map/);
  }
  const absent = pickup({ defaultPublicMapOptIn: true })();
  assert.equal(absent.remove, undefined);
  assert.equal(absent.search.some(n => n.props.id === "pickup-remove-help"), false);
});

for (const exact of [true, false]) {
  test("a maker can remove a saved " + (exact ? "published pin" : "private radius") + " before saving", () => {
    const stored = { defaultLat: 30, defaultLng: -97, defaultRadiusMeters: exact ? 0 : 1609,
      defaultPublicMapOptIn: exact, defaultPublicMapExactConsent: exact };
    const render = pickup(stored);
    const before = render();
    assert.equal(before.parsed.publicMapExactConsent, exact);
    assert.equal(before.parsed.radiusMeters, stored.defaultRadiusMeters);
    assert.equal(before.remove?.type, "button", "the saved point needs an explicit non-submitting removal control");
    before.remove.onClick({ detail: 1 });
    const draft = render();
    assert.equal(draft.edited, 1);
    assert.equal(draft.remove, undefined);
    assert.deepEqual(draft.parsed, {
      lat: null, lng: null, radiusMeters: null, publicMapOptIn: false, publicMapExactConsent: false,
      publicMapExactConsentVersion: null, publicMapExactConsentLat: null, publicMapExactConsentLng: null,
    });
    assert.equal(draft.fields.has("allowLocalPickup"), false);
    assert.deepEqual(pickup(stored)().parsed, before.parsed, "discarding the draft leaves the saved point available");
    draft.select({ lat: 30, lng: -97 });
    const again = render();
    assert.equal(again.parsed.lat, 30);
    assert.equal(again.parsed.radiusMeters, 0);
    assert.equal(again.parsed.publicMapOptIn, false);
    assert.equal(again.parsed.publicMapExactConsent, false);
    assert.equal(again.parsed.publicMapExactConsentVersion, null);
  });
}

test("explicit pin removal rejects a late search result and keeps keyboard focus in search", async t => {
  const render = pickup({ defaultLat: 30, defaultLng: -97 });
  const old = globalThis.fetch;
  const lookup = Promise.withResolvers();
  globalThis.fetch = () => lookup.promise;
  t.after(() => { globalThis.fetch = old; });
  const edit = value => render().input.onChange({ target: { value } });
  edit("78701");
  edit("");
  assert.equal(render().parsed.lat, 30, "editing search text is not removal");
  edit("78701");
  render().input.onKeyDown({ key: "Enter", nativeEvent: {}, preventDefault() {} });
  const current = render();
  assert.ok(current.remove, "explicit removal is available during lookup");
  let focused = false;
  current.input.ref.current = { focus() { focused = true; } };
  current.remove.onClick({ detail: 0 });
  lookup.resolve({ ok: true, json: async () => ({ results: [{ label: "Old result", lat: 31, lng: -96 }] }) });
  await new Promise(resolve => setImmediate(resolve));
  const after = render();
  assert.ok(focused);
  assert.equal(after.input.value, "");
  assert.equal(after.parsed.lat, null);
  assert.ok(!after.search.some(n => n.props.children === "Old result"));
});

for (const meters of [1, 500, 804, 805, 1609, 2000, 8047]) {
  test(`an untouched ${meters} m private pickup area survives saving unrelated settings`, () => {
    const render = pickup({ defaultLat: 30, defaultLng: -97, defaultRadiusMeters: meters });
    const current = render();
    assert.equal(current.parsed.radiusMeters, meters);
    assert.equal(current.parsed.publicMapOptIn, false);
    assert.equal(current.publicDisabled, true);
    assert.equal(current.parsed.publicMapExactConsent, false);
    current.remove.onClick({ detail: 1 });
    assert.equal(render().parsed.radiusMeters, null);
  });
}

test("changing the radius deliberately still uses whole miles and requires a new opt-in", () => {
  const render = pickup({ defaultLat: 30, defaultLng: -97, defaultRadiusMeters: 500 });
  render().changeRadius("3");
  assert.equal(render().parsed.radiusMeters, 4828);
  assert.equal(render().publicDisabled, true);
  render().changeRadius("0");
  assert.equal(render().parsed.radiusMeters, 0);
  assert.equal(render().publicDisabled, false);
  assert.equal(render().parsed.publicMapOptIn, false);
  assert.equal(render().parsed.publicMapExactConsent, false);
});

// A finished form action resets the form to each field's default. Any field
// React controls must keep that default on its current value, or the next save
// quietly sends the value from when the page opened.
test("a map choice survives the form reset after a save", () => {
  for (const opted of [true, false]) {
    const render = pickup({ defaultLat: 30, defaultLng: -97, defaultPublicMapOptIn: opted });
    render().setPublic(!opted);
    const box = { defaultChecked: opted };
    render().publicBox.ref(box);
    assert.equal(box.defaultChecked, !opted);
  }
});

test("the ship-from State survives the form reset after a save", () => {
  const state = [];
  let cursor;
  const react = { useState(initial) {
    const i = cursor++;
    if (!(i in state)) state[i] = initial;
    return [state[i], value => { state[i] = value; }];
  } };
  const Fields = loadWithStubs("src/components/SellerShipFromAddressFields.tsx", {
    react, "@/lib/usStates": { US_STATES: [{ code: "OK", name: "Oklahoma" }, { code: "TX", name: "Texas" }], normalizeUsState: value => value },
  }).default;
  const list = () => { cursor = 0; return nodes(Fields({ defaults: { shipFromState: "TX" } })).find(n => n.props.name === "shipFromState").props; };
  const options = ["", "OK", "TX"].map(value => ({ value, defaultSelected: false }));
  const reset = () => { list().ref({ options }); return options.filter(o => o.defaultSelected).map(o => o.value); };
  assert.deepEqual(reset(), ["TX"]);
  list().onChange({ target: { value: "OK" } });
  assert.deepEqual(reset(), ["OK"]);
});
