import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as queue from "../src/lib/workshopQueue.ts";
import * as query from "../src/lib/queryParams.ts";

test("Listings offers one local CSV check outside the editor, except during package review", async () => {
  const Marker = () => null;
  const Page = loadWithStubs("src/app/dashboard/listings/(manage)/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "fixture" }) },
    "@/lib/ensureSeller": { ensureSeller: async () => ({ me: { id: "maker" }, seller: { id: "shop" } }) },
    "@/lib/workshopQueue": queue, "@/lib/queryParams": query,
    "@/lib/workshopData": { readWorkshopListingsPage: async () => ({
      summary: { statusCounts: {}, inStock: 0 }, rows: [], page: 1, totalPages: 1,
    }) },
    "@/lib/stockNotificationAccess": { sellerStockNotificationCounts: async () => new Map() },
    "@/components/ListingCsvDisclosure": { default: Marker },
  }).default;
  const panels = async params => {
    const tree = await Page({ searchParams: Promise.resolve(params) });
    return React.Children.toArray(tree.props.children).filter(child => child.type === Marker);
  };
  const ordinary = await panels({});
  assert.equal(ordinary.length, 1);
  assert.deepEqual(ordinary[0].props, {});
  assert.equal((await panels({ setup: "packages" })).length, 0);
});

const data = value => new TextEncoder().encode(value).buffer;
const header = "title,price_usd,listing_type,stock_quantity,description,tags";
const sample = header + '\n"<b>Tray</b>",28,IN_STOCK,2,,"Cold glaze,Cold-glaze"\n=2+2,10,MADE_TO_ORDER,,One,wood';

test("CSV preserves source lines, flags changed tags and uses ordinary validation without creating anything", async () => {
  const { previewListings, columns } = await import("../src/lib/listingCsvPreview.ts");
  assert.equal(columns.length, 20);
  const rows = previewListings(data("\ufeff" + sample.replace("Tray", "Tray,\r\nsmall")));
  assert.deepEqual(rows.map(r => r.line), [2, 4]);
  assert.match(rows[0].notes.join(" "), /manual review.*Cold glaze.*cold-glaze.*duplicates tag 1/);
  assert.match(rows[0].errors.join(" "), /duplicate/);
  assert.deepEqual(rows[1].errors, []);
  const check = tail => previewListings(data("title,price_usd,listing_type,stock_quantity,processing_min_days,processing_max_days,package_weight_lb,row_key\n" + tail));
  const [first, second, valid] = check("Box,0,IN_STOCK,0,,,501,x\nCase,2,MADE_TO_ORDER,,4,2,1,x\nTray,48.50,MADE_TO_ORDER,,1,3,1,y");
  assert.match(first.errors.join(" "), /price_usd.*stock quantity.*Package.*row_key/);
  assert.match(second.errors.join(" "), /minimum cannot exceed.*row_key/);
  assert.deepEqual(valid.errors, []);
  assert.throws(() => previewListings(data(header + '\n"unfinished')), /line 2/);
  assert.throws(() => previewListings(data(header + ",tags\n1")), /twice/);
  assert.throws(() => previewListings(data(header + ",photo_url\n1")), /Unknown heading/);
  assert.throws(() => previewListings(data(header + "\n1".repeat(1001))), /1,?000/);
  assert.throws(() => previewListings(Uint8Array.of(255).buffer), /UTF-8/);
});

test("CSV title suggestions keep separate keys, physical lines and independent errors", async () => {
  const { previewListings } = await import("../src/lib/listingCsvPreview.ts");
  const check = lines => previewListings(data("title,price_usd,listing_type,row_key,description\n" + lines.join("\n")));
  const [first, second, third, distinct, missing] = check([
    'Oak tray,28,MADE_TO_ORDER,a,"Two\nlines"',
    "<b>Oak tray</b>,42,MADE_TO_ORDER,b,Large",
    "Oak tray,48,MADE_TO_ORDER,c,Wide",
    "Oak tray with handles,42,MADE_TO_ORDER,d,Large",
    "<b></b>,42,MADE_TO_ORDER,e,Large",
  ]);
  assert.deepEqual([first.line, second.line, third.line], [2, 4, 5]);
  assert.equal(second.title, "<b>Oak tray</b>");
  assert.deepEqual([first.key, second.key, third.key], ["a", "b", "c"]);
  assert.deepEqual([first, second, third, distinct].flatMap(row => row.errors), []);
  assert.match(second.notes.join(" "), /listing form.*Oak tray.*title.*line 2/i);
  assert.match(third.notes.join(" "), /Same title as line 2/i);
  assert.deepEqual([...first.notes, ...distinct.notes], []);
  assert.match(missing.errors.join(" "), /Enter a title/);
  assert.deepEqual(missing.notes, []);
  assert.deepEqual(check(["Oak tray,28,MADE_TO_ORDER,a,Small"])[0].notes, []);
});

test("a meta description that expands on save keeps missing and repeated title feedback", async () => {
  const { previewListings } = await import("../src/lib/listingCsvPreview.ts");
  const meta = "Hand thrown ".repeat(12) + "clay bowl 8½ in.";
  assert.equal(meta.length, 160);
  const [, missing, repeated] = previewListings(data([
    "title,price_usd,listing_type,meta_description",
    "Bowl,25,MADE_TO_ORDER,",
    ",25,MADE_TO_ORDER," + meta,
    "<b>Bowl</b>,25,MADE_TO_ORDER," + meta,
  ].join("\n")));
  for (const row of [missing, repeated]) {
    assert.match(row.errors.join(" "), /Meta description must fit within 160/);
  }
  assert.ok(missing.errors.includes("Enter a title."), "missing title error was hidden");
  assert.match(repeated.notes.join(" "), /Same title as line 2/);
});

test("CSV reports description errors even when the title is too long", async () => {
  const { previewListings } = await import("../src/lib/listingCsvPreview.ts");
  const meta = "Hand thrown ".repeat(12) + "clay bowl 8½ in.";
  const input = data([
    "title,price_usd,listing_type,description,meta_description",
    "x".repeat(101) + ",25,MADE_TO_ORDER,Stoneware," + meta,
    "½".repeat(51) + ",25,MADE_TO_ORDER," + "½".repeat(1700) + "," + meta,
  ].join("\n"));
  for (const prefill of [false, true]) {
    const [long, expanded] = previewListings(input, prefill);
    assert.deepEqual(long.errors, [
      "title — Use at most 100 characters.",
      "meta_description — Meta description must fit within 160 characters. Some characters expand when saved.",
    ]);
    assert.deepEqual(expanded.errors, [
      "title — Title must fit within 150 characters. Some characters expand when saved.",
      "description — Description must fit within 5000 characters. Some characters expand when saved.",
      "meta_description — Meta description must fit within 160 characters. Some characters expand when saved.",
    ]);
    assert.equal(long.text, undefined);
    assert.equal(expanded.text, undefined);
  }
});

test("CSV bounds individual cells before parsing materials or displaying row identifiers", async () => {
  const { previewListings, SheetError } = await import("../src/lib/listingCsvPreview.ts");
  const base = "title,price_usd,listing_type,row_key,materials\nTray,35,MADE_TO_ORDER,";
  const key = "🪵".repeat(8192);
  assert.equal(previewListings(data(base + key + ",oak"))[0].key, key);
  for (const tail of [key + "x,oak", 'row,"' + ",".repeat(8193) + '"']) {
    assert.throws(() => previewListings(data(base + tail)), error =>
      error instanceof SheetError && /line 2.*8,192/.test(error.message));
  }
  assert.match(previewListings(data(base + ",".repeat(10000)))[0].errors[0], /columns/);
});

test("local preview finds original lines and discards earlier reads on replacement or account reset", async () => {
  const csv = await import("../src/lib/listingCsvPreview.ts");
  const cells = [];
  let cursor, mount, focus = 0;
  const panel = loadWithStubs("src/components/ListingCsvPreview.tsx", {
    react: {
      useRef(value) { const i = cursor++; return cells[i] ??= { current: value }; },
      useState(value) { const i = cursor++; return [cells[i] ??= value, next => { cells[i] = next; }]; },
      useEffect(fn) { mount = fn; },
    },
    "@/lib/listingCsvPreview": csv,
    "@/lib/localAccountState": { LOCAL_ACCOUNT_STATE_CLEARED_EVENT: "switch" },
  }).default;
  let onUseRowAction;
  const render = () => { cursor = 0; return panel({ onUseRowAction }); };
  const children = node => Array.isArray(node) ? node.flatMap(children)
    : node?.props ? [node, ...children(node.props.children)] : [];
  const find = (type, label) => children(render()).find(n => n.type === type && [n.props.type, n.props.children].includes(label)).props;
  const html = () => renderToStaticMarkup(render());
  const choose = file => {
    const currentTarget = { value: "local", files: file ? [file] : [] };
    find("input", "file").onChange({ currentTarget });
    assert.equal(currentTarget.value, "");
  };
  const submit = async text => { choose({ size: text.length, arrayBuffer: async () => data(text) }); await Promise.resolve(); };
  const events = new EventTarget();
  const before = globalThis.window;
  try {
    globalThis.window = events;
    render();
    assert.equal(find("input", "file").disabled, true);
    const unmount = mount();
    assert.equal(find("input", "file").disabled, false);
    assert.match(html(), /Nothing is uploaded.*photo.*Download blank template/);
    assert.doesNotMatch(html(), /<form|<input[^>]+ name=|type="submit"/);
    let finish;
    const late = new Promise(resolve => { finish = resolve; });
    choose({ size: 1, arrayBuffer: () => late });
    await submit(sample);
    finish(data(sample.replace("Tray", "old")));
    await Promise.resolve();
    assert.match(html(), /2 checked.*1 with errors.*&lt;b&gt;Tray&lt;\/b&gt;.*=2\+2/);
    assert.doesNotMatch(html(), /<b>|old&lt;|<form|type="submit"/);
    assert.doesNotMatch(html(), /Use line/);
    const selected = [];
    onUseRowAction = (text, line) => selected.push({ text, line });
    const button = () => children(render()).find(n => n.type === "button" && n.props.children?.[0] === "Use line ").props;
    await submit(sample);
    assert.match(html(), /Use line 3/);
    assert.doesNotMatch(html(), /Use line 2/);
    const previous = button();
    assert.equal(previous.type, "button");
    await submit(sample.replace("=2+2,10", "杯,.5"));
    previous.onClick();
    assert.equal(selected.length, 0, "a previous file cannot select the same line in its replacement");
    const fresh = button();
    fresh.onClick();
    assert.deepEqual(selected, [{
      line: 3, text: { title: "杯", price: ".5", description: "One", materials: "", metaDescription: "" },
    }]);
    find("button", "Clear preview").onClick();
    fresh.onClick();
    await submit(sample);
    const switched = button();
    events.dispatchEvent(new Event("switch"));
    switched.onClick();
    assert.equal(selected.length, 1);
    // One quoted newline puts the twelfth listing on physical line 14.
    await submit([
      header, 'Plate 14,12,IN_STOCK,1,"Two\nlines",',
      ...Array.from({ length: 10 }, (_, i) => "Oak plate " + i + ",15,IN_STOCK,1,,"),
      "Oak bowl,24.50,IN_STOCK,1,Large,", "Oak bowl,0,IN_STOCK,1,,", "14,33,IN_STOCK,1,,",
    ].join("\n"));
    const search = value => find("input", "search").onChange({ currentTarget: { value } });
    assert.match(html(), /Find by title or line number/, "a maker can locate physical line 14 beyond the first page");
    assert.doesNotMatch(html(), /<form|<input[^>]+ name=|type="submit"/);
    search("oak");
    find("button", "Next rows").onClick();
    assert.match(html(), /Showing 11–12 of 12.*Use line 14.*Line 15/);
    search("  BoWL ");
    assert.match(html(), /14 checked.*1 with errors.*Showing 1–2 of 2.*Use line 14.*Line 15/);
    assert.doesNotMatch(html(), /Next rows|Use line 15/);
    find("input", "checkbox").onChange({ currentTarget: { checked: true } });
    assert.match(html(), /Showing 1–1 of 1.*Line 15/);
    search("14");
    assert.match(html(), /No matching rows/);
    assert.doesNotMatch(html(), /Showing|Use line|<li\b/);
    find("input", "checkbox").onChange({ currentTarget: { checked: false } });
    assert.match(html(), /Showing 1–3 of 3.*Plate 14.*Use line 14.*Use line 16/, "numeric text also finds titles");
    search("#14");
    assert.match(html(), /Showing 1–1 of 1.*Line 14.*24\.50.*USD.*Use line 14/);
    assert.doesNotMatch(html(), /Plate 14|Line 15/);
    assert.equal(selected.length, 1, "search never prefills a row");
    button().onClick();
    assert.deepEqual(selected[1], {
      line: 14, text: { title: "Oak bowl", price: "24.50", description: "Large", materials: "", metaDescription: "" },
    });
    search("#3");
    assert.match(html(), /No matching rows/);
    search("");
    assert.match(html(), /Showing 1–10 of 14.*Plate 14/);
    search("#14");
    assert.match(html(), /Use line 14/);
    onUseRowAction = undefined;
    await submit(sample);
    assert.equal(find("input", "search").value, "");
    assert.match(html(), /Showing 1–2 of 2/);
    search("tray");
    assert.match(html(), /Showing 1–1 of 1.*Tray/);
    assert.doesNotMatch(html(), /Use line/);
    search("");
    find("input", "checkbox").onChange({ currentTarget: { checked: true } });
    assert.doesNotMatch(html(), /=2\+2/);
    const repeated = Array.from({ length: 11 }, (_, i) =>
      "\n" + (i === 10 ? "<b>Plate0</b>" : "Plate" + i) + ",15,IN_STOCK,1,Large,");
    await submit(header + repeated.join(""));
    assert.match(html(), /11 checked.*0 with errors/);
    find("button", "Next rows").onClick();
    assert.match(html(), /Line 12.*&lt;b&gt;Plate0&lt;\/b&gt;.*listing form.*Plate0.*Same title as line 2/i);
    assert.doesNotMatch(html(), /<b>|<form|type="submit"/);
    const long = "x".repeat(2001);
    await submit(header + repeated.slice(0, 10).join("") +
      "\n<b>Plate0</b>,15,IN_STOCK,1," + long + ",\n,15,IN_STOCK,1," + long + ",");
    find("button", "Next rows").onClick();
    const later = html();
    assert.match(later, /12 checked.*2 with errors.*Line 12.*Same title as line 2.*Line 13.*Untitled.*Enter a title/);
    assert.equal(later.match(/description — Use at most 2000/g)?.length, 2);
    assert.doesNotMatch(later, /blank description/);
    await submit(header + Array.from({ length: 11 }, (_, i) => "\nPlate" + i + ",15,IN_STOCK,1,,").join(""));
    assert.doesNotMatch(html(), /Tray|Plate10/);
    assert.doesNotMatch(html(), /Same title as line 2/i);
    find("button", "Next rows").onClick();
    assert.match(html(), /Plate10/);
    find("input", "file").ref.current = { focus: () => { focus++; } };
    find("button", "Clear preview").onClick();
    assert.equal(focus, 1);
    assert.doesNotMatch(html(), /Plate/);
    for (const event of ["switch", "pagehide"]) {
      await submit(sample);
      events.dispatchEvent(new Event(event));
      assert.doesNotMatch(html(), /Tray/);
      choose({ size: 1, arrayBuffer: async () => data(sample) });
      events.dispatchEvent(new Event(event));
      await Promise.resolve();
      assert.doesNotMatch(html(), /Tray|Checking listings/);
    }
    await submit(sample);
    choose({ size: 1, arrayBuffer: async () => data(sample) });
    unmount();
    await Promise.resolve();
    assert.doesNotMatch(html(), /Tray/);
    cells.length = 0;
    render();
    const remounted = mount();
    assert.doesNotMatch(html(), /Tray/);
    choose({ size: csv.maxBytes + 1, arrayBuffer: assert.fail });
    assert.match(html(), /Split the file/);
    await submit("title,price_usd,listing_type,row_key\nTray,28,MADE_TO_ORDER,<img>");
    assert.match(html(), /&lt;img&gt;/);
    assert.doesNotMatch(html(), /<img/);
    await submit(header + '\n"unfinished');
    assert.match(html(), /Unclosed quoted field/);
    assert.doesNotMatch(html(), /Tray/);
    choose(null);
    assert.doesNotMatch(html(), /Split the file|Unclosed quoted field/);
    remounted();
  } finally {
    if (before === undefined) delete globalThis.window;
    else globalThis.window = before;
  }
});

test("only an open CSV disclosure mounts the checker, including an opening before hydration", async () => {
  const Panel = () => "Loaded panel";
  let opened = false, mount, load, loads = 0;
  const native = { current: { open: false } };
  const Disclosure = loadWithStubs("src/components/ListingCsvDisclosure.tsx", {
    react: {
      useState: () => [opened, value => { opened = value; }],
      useEffect: fn => { mount = fn; },
      useRef: () => native,
    },
    "next/dynamic": { default: (loader, options) => {
      assert.equal(options.ssr, false);
      load = loader;
      return options.loading;
    } },
    "./ListingCsvPreview": { then(resolve, reject) {
      if (++loads === 1) resolve({ default: Panel });
      else reject(Error("checker unavailable"));
    } },
  }).default;
  const render = () => renderToStaticMarkup(Disclosure());
  function toggle(open) {
    native.current.open = open;
    Disclosure().props.onToggle({ currentTarget: native.current });
  }
  const closed = render();
  assert.match(closed, /<summary[^>]*>Check listings from a CSV/);
  assert.doesNotMatch(closed, /Loading CSV|type="file"/);
  mount();
  assert.equal(render(), closed);
  assert.equal(loads, 0);
  toggle(true);
  assert.match(render(), /Loading CSV checker/);
  assert.equal((await load()).default, Panel);
  toggle(false);
  assert.equal(render(), closed);
  native.current.open = true;
  mount();
  assert.match(render(), /Loading CSV checker/);
  assert.match(renderToStaticMarkup(React.createElement(await load())), /Couldn’t load the CSV checker/);
});

test("listing type labels from the form and template validate the same row without importing stock", async () => {
  const { previewListings } = await import("../src/lib/listingCsvPreview.ts");
  const columns = "title,price_usd,listing_type,stock_quantity,ships_within_days,processing_min_days,processing_max_days";
  const check = (type, extra, fill = true) => previewListings(data(columns + "\nDesk,123.45," + type + "," + extra), fill)[0];
  for (const [canonical, label, good, bad] of [
    ["IN_STOCK", "In Stock", "3,2,,", ["0,2,,", "3,2,4,7"]],
    ["MADE_TO_ORDER", "Made to Order", ",,3,5", ["1,,3,5", ",2,3,5", ",,8,4"]],
  ]) {
    const expected = check(canonical, good);
    assert.deepEqual(expected.errors, []);
    assert.deepEqual(Object.keys(expected.text).sort(), ["description", "materials", "metaDescription", "price", "title"]);
    for (const value of [label, "  " + label.toLowerCase() + " ", label.replaceAll(" ", "-")]) {
      assert.deepEqual(check(value, good), expected);
      assert.deepEqual(check(value, good, false), check(canonical, good, false));
      for (const extra of bad) {
        const invalid = check(value, extra);
        assert.ok(invalid.errors.length);
        assert.deepEqual(invalid.errors, check(canonical, extra).errors);
        assert.equal(invalid.text, undefined);
      }
    }
  }
  for (const type of ["Stock", "Made", "Not in stock", "In stock soon", "Made to order?", "In--stock", "In/stock"]) {
    const row = check(type, "2,1,,");
    assert.ok(row.errors.length, type);
    assert.equal(row.text, undefined);
  }
});
