import test from "node:test";
import { parseSmartSearch } from "../src/lib/smartSearch.ts";
import * as areaTools from "../src/lib/searchAreas.ts";
import * as pending from "../src/lib/browsePendingQuery.ts";
import assert from "node:assert/strict";
const { areaChoices, selectedAreaHref } = areaTools;
const { editBrowseQuery, browseQueryHref } = pending;
import { parseBoundedDecimalParam } from "../src/lib/queryParams.ts";
import { rememberRecentSearch } from "../src/lib/recentSearches.ts";
import { normalizeSearchSuggestionQuery } from "../src/lib/searchSuggestionState.ts";

// Public place labels only. All points are invented test numbers.
const areas = [
  { slug: "austin-tx", name: "Austin", state: "TX", lat: 0.123, lng: -0.237 },
  { slug: "round-rock-tx", name: "Round Rock", state: "Texas", lat: 0, lng: 0 },
  { slug: "portland-or", name: "Portland", state: "OR", lat: 0.2, lng: 0.2 },
  { slug: "portland-me", name: "Portland", state: "Maine", lat: -0.2, lng: -0.2 },
];
const text = "coat rack in Austin";
test("no implicit choice, no change to an ordinary literal query", () => {
  assert.equal(selectedAreaHref(text, null, areas), null);
  assert.equal(normalizeSearchSuggestionQuery(text), text);
  assert.deepEqual(areaChoices(text, []), []);
});
test("a selected Austin row uses the existing Browse contract", () => {
  const [picked] = areaChoices(text, areas);
  assert.equal(picked.label, "Shops within 50 mi of Austin, TX");
  const href = selectedAreaHref(text,picked,areas);
  assert.equal(href,"/browse?q=coat+rack&lat=0.12&lng=-0.24&radius=50&area=austin-tx");
  const params=new URL(href, "https://browse.invalid").searchParams;
  assert.equal(parseBoundedDecimalParam(params.get('lat'),-90,90),0.12);
  assert.equal(parseBoundedDecimalParam(params.get('lng'),-180,180),-0.24);
  assert.equal(parseBoundedDecimalParam(params.get('radius'),1,500),50);
  assert.deepEqual(rememberRecentSearch(text,href,null),[{term:text,href:null}]);
  const tail=params.toString()+'&tag=oak&tag=maple&view=list&page=2';
  assert.equal(browseQueryHref(editBrowseQuery(tail,{ removeKeys:['lat','lng','radius','area'] })),
    '/browse?q=coat+rack&tag=oak&tag=maple&view=list');
});
test("requires an exact city and an exact state when provided", () => {
  for(const value of ["stool IN Austin, Texas", "stool near Austin TX", "stool in Austin,tx", "stool in  AUSTIN  "])
    assert.deepEqual(areaChoices(value,areas).map(row=>row.slug),["austin-tx"]);
  assert.equal(areaChoices("stool in Round Rock, TX",areas)[0].slug,"round-rock-tx");
  for(const value of ["stool in Aust","stool in Austin, MN","stool in North Austin","stool in Austin, ZZ","stool in Round","stool in Austin style","Austin","in Austin"])
    assert.deepEqual(areaChoices(value,areas),[],value);
});
test("same-name cities stay separate, no default, conflicting labels suppressed", () => {
  const phrase="wooden stool in Portland";
  const options = areaChoices(phrase,areas);
  assert.deepEqual(options.map(row=>row.label),["Shops within 50 mi of Portland, OR","Shops within 50 mi of Portland, ME"]);
  assert.equal(selectedAreaHref(phrase,null,areas),null);
  assert.equal(areaChoices(phrase+', ME',areas)[0].slug,'portland-me');
  assert.equal(selectedAreaHref(phrase,options[1],areas),"/browse?q=wooden+stool&lat=-0.20&lng=-0.20&radius=50&area=portland-me");
  assert.deepEqual(areaChoices(text,[...areas,{...areas[0],slug:'other-tx'}]),[]);
});
test("ignore origin, delivery, quoted phrases and non-location text", () => {
  for(const value of ["table made in Austin","made in Austin","handmade in Austin","bowl carved in Austin","ship to Austin","box delivered in Austin","pickup near Austin","table in stock","lamp in oak","wooden map of Austin",'"table in Austin"','oak in Austin or Portland','oak in Austin\u0000'])
    assert.deepEqual(areaChoices(value,areas),[],value);
});
test("reject stale selections, missing data and invalid area centers", () => {
  const [picked]=areaChoices(text,areas);
  assert.equal(selectedAreaHref("oak shelf in Austin",picked,areas),null);
  assert.equal(selectedAreaHref(text,picked,[]),null);
  assert.deepEqual(areaChoices(text,[{...areas[0],lat:NaN}]),[]);
  assert.deepEqual(areaChoices(text,[{...areas[0],lng:181}]),[]);
  assert.equal(selectedAreaHref(text,{...picked,slug:'other'},areas),null);
});
test("product words cannot inject filters and overlong inputs cannot imply a city", () => {
  const raw='oak & cherry + ash in Austin';
  assert.equal(selectedAreaHref(raw,areaChoices(raw,areas)[0],areas),"/browse?q=oak+%26+cherry+%2B+ash&lat=0.12&lng=-0.24&radius=50&area=austin-tx");
  const tooLong = 'a'.repeat(70)+' in Austin style';
  assert.ok(normalizeSearchSuggestionQuery(tooLong).endsWith('Austin'));
  assert.deepEqual(areaChoices(tooLong,areas),[]);
});

test("an explicit area choice keeps the precise price and stock without a guessed category", () => {
  const term = "walnut bowl under $49.95 in stock in Austin";
  const [choice] = areaChoices(term, areas);
  const href = selectedAreaHref(term, choice, areas);
  const p = new URL(href, "https://browse.invalid").searchParams;
  assert.deepEqual(Object.fromEntries(p), {
    q: "walnut bowl", max: "49.95", type: "IN_STOCK", lat: "0.12", lng: "-0.24", radius: "50", area: "austin-tx",
  });
  const cleared = editBrowseQuery(p.toString(), {removeKeys: ["lat", "lng", "radius", "area"]});
  assert.deepEqual(Object.fromEntries(new URLSearchParams(cleared)), {
    q: "walnut bowl", max: "49.95", type: "IN_STOCK",
  });
});
test("never offer the opposite of a negated or conflicting place", () => {
  for (const query of ["oak bench not in Austin", "desk near Portland or in Austin", "chair in Dallas in Austin"])
    assert.deepEqual(areaChoices(query, areas), [], query);
});

test("filters without product words still apply only after choosing an area", () => {
  const raw = "under $49.95 in stock near Austin";
  const [choice] = areaChoices(raw, areas);
  const href = selectedAreaHref(raw, choice, areas);
  assert.deepEqual(Object.fromEntries(new URL(href, "https://example.test").searchParams), {
    max: "49.95", type: "IN_STOCK", lat: "0.12", lng: "-0.24", radius: "50", area: "austin-tx",
  });
});

function areaEdit(initial) {
  const owner = pending.createBrowsePendingQuery(initial);
  const pendingParamsRef = { current: initial };
  const pushed = [];
  // Exercise the pending query transformation separately from the desktop
  // and phone controls covered by browse-filter-reset-ownership.
  function choose(slug) {
    const area = areaTools.publicAreas(areas).find(a => a.slug === slug);
    if (!area) return;
    const current = pendingParamsRef.current;
    const next = editBrowseQuery(current, { changes: areaTools.browseAreaChanges(current, area) });
    pushed.push(next);
    pendingParamsRef.current = owner.request(next);
  }
  return { owner, pushed, pendingParamsRef, choose };
}

test("a Browse-only city change uses pending filters and Back restores the earlier center", () => {
  const initial = "q=oak&lat=0&lng=0&radius=25&area=round-rock-tx&tag=oak&page=3";
  const { owner, pushed, pendingParamsRef, choose } = areaEdit(initial);
  choose("absent");
  assert.deepEqual(pushed, []);
  const changed = initial + "&category=KITCHEN&tag=maple&min=5&max=49.95&type=IN_STOCK&ships=2&rating=4&sort=newest&view=list";
  pendingParamsRef.current = owner.request(changed);
  choose("austin-tx");
  assert.equal(pushed.length, 1);
  const next = new URLSearchParams(pushed[0]);
  assert.equal(next.has("page"), false);
  assert.deepEqual(next.getAll("tag"), ["oak", "maple"]);
  assert.deepEqual(Object.fromEntries(next), {
    q: "oak", lat: "0.12", lng: "-0.24", radius: "50", area: "austin-tx",
    tag: "maple", category: "KITCHEN", min: "5", max: "49.95", type: "IN_STOCK",
    ships: "2", rating: "4", sort: "newest", view: "list",
  });
  assert.equal(owner.synchronize(changed), pushed[0]);
  pendingParamsRef.current = owner.reset(initial);
  choose("portland-me");
  assert.equal(pushed[1], "q=oak&lat=-0.20&lng=-0.20&radius=50&area=portland-me&tag=oak");
});

for (const [words, expected] of [
  ["under $50", { max: "50" }],
  ["in stock", { type: "IN_STOCK" }],
  ["made to order", { type: "MADE_TO_ORDER" }],
]) {
  test("a single filter plus a chosen area is meaningful: " + words, () => {
    const raw = words + " in Austin";
    const [choice] = areaChoices(raw, areas);
    const href = selectedAreaHref(raw, choice, areas);
    assert.deepEqual(Object.fromEntries(new URL(href, "https://example.test").searchParams), {
      ...expected, lat: "0.12", lng: "-0.24", radius: "50", area: "austin-tx",
    });
  });
}

test("the explicit area keeps validated product alternatives and exact budgets", () => {
  for (const [term, expected] of [
    ["table or desk under $500 in stock in Austin", { q: "table or desk", max: "500", type: "IN_STOCK" }],
    ["No knots walnut table $400 or less near Austin", { q: "No knots walnut table", max: "400" }],
    ["table or desk $399.95 or less near Austin", { q: "table or desk", max: "399.95" }],
  ]) {
    const [choice] = areaChoices(term, areas);
    assert.ok(choice, term);
    assert.equal(selectedAreaHref(term, null, areas), null);
    const href = new URL(selectedAreaHref(term, choice, areas), "https://browse.invalid");
    assert.deepEqual(Object.fromEntries(href.searchParams), {
      ...expected, lat: "0.12", lng: "-0.24", radius: "50", area: "austin-tx",
    });
  }
});

test("a conflicting place or price is never resolved by an alternative product", () => {
  for (const term of [
    "table or desk under $500 not in Austin", "table or desk under $500 in Austin or Portland",
    "table or desk near Portland or in Austin", "table or desk under $500 in Portland near Austin",
    "table or desk under $500 or $600 in Austin", "desk under $400 or more near Austin",
    "desk under $400 or less shipped near Austin", "desk under $400 or less outside Austin",
  ]) {
    assert.deepEqual(areaChoices(term, areas), [], term);
  }
});

for (const [term, expected] of [
  ["Table or desk under $244.99 in stock in Austin", { q: "Table or desk", max: "244.99", type: "IN_STOCK" }],
  ["Table or desk $244.99 to $245.01 in stock in Austin", { q: "Table or desk", min: "244.99", max: "245.01", type: "IN_STOCK" }],
  ["Walnut Table in Austin", { q: "Walnut Table" }],
  ["under $245 in Austin", { max: "245" }],
]) {
  test("matching city chosen on Browse after Enter: " + term, () => {
    const { pendingParamsRef, choose, pushed } = areaEdit("q=old");
    pendingParamsRef.current = new URLSearchParams({ q: term, page: "3", view: "list", rating: "4" }) + "&tag=oak&tag=elm";
    choose("austin-tx");
    const next = new URLSearchParams(pushed[0]);
    assert.deepEqual(next.getAll("tag"), ["oak", "elm"]);
    next.delete("tag");
    assert.deepEqual(Object.fromEntries(next), {
      ...expected, view: "list", rating: "4", lat: "0.12", lng: "-0.24", radius: "50", area: "austin-tx",
    });
  });
}

test("a city change cannot override pending filters, infer a different place or change maker provenance", () => {
  for (const [q, rest, expected] of [
    ["tray under $500 in Austin", { max: "49.95" }, "tray under $500"],
    ["tray made to order in Austin", { ships: "2" }, "tray made to order"],
    ["in stock in Austin", { type: "MADE_TO_ORDER" }, "in stock"],
    ["oak in Portland", {}, "oak in Portland"],
    ["oak made in Austin", {}, "oak made in Austin"],
    ["oak near Austin", { max: "40", category: "KITCHEN", sort: "price_asc" }, "oak"],
  ]) {
    const { choose, pushed } = areaEdit(new URLSearchParams({ q, ...rest }).toString());
    choose("austin-tx");
    assert.deepEqual(Object.fromEntries(new URLSearchParams(pushed[0])), {
      q: expected, ...rest, lat: "0.12", lng: "-0.24", radius: "50", area: "austin-tx",
    });
  }
});

for (const [term, expected] of [
  // Keep the existing separator when stripping it would turn a product
  // description into a manufacturing origin before the filters see it.
  ["oak bowls hand turned under $75 each in stock near Austin", { q: "oak bowls hand turned each", max: "75", type: "IN_STOCK" }],
  ["oak bowls hand turned in stock, under $75 each near Austin", { q: "oak bowls hand turned each", max: "75", type: "IN_STOCK" }],
  ["cutting boards ready made under $50 each in Austin", { q: "cutting boards ready made each", max: "50" }],
  ["walnut flags hand carved under 100 dollars in Austin", { q: "walnut flags hand carved dollars", max: "100" }],
  ["ring under 50 dollars each near Austin", { q: "ring", max: "50" }],
  ["ring under $49.95 USD each in stock in Austin", { q: "ring", max: "49.95", type: "IN_STOCK" }],
  ["ring under 50 dollars, near Austin", { q: "ring", max: "50" }],
  ["ring under $50 each, near Austin", { q: "ring", max: "50" }],
  ["ring handmade under 50 dollars each in Austin", { q: "ring handmade dollars each", max: "50" }],
  ["lamp under 75 dollars in Austin", { q: "lamp", max: "75" }],
  ["lamp under 75 bucks in Austin", { q: "lamp", max: "75" }],
  ["table under $75 USD near Austin", { q: "table", max: "75" }],
  ["under 75 bucks in Austin", { max: "75" }],
  ["cutting board under $50 each near Austin", { q: "cutting board", max: "50" }],
  ["cutting board under $49.95 each in stock in Austin", { q: "cutting board", max: "49.95", type: "IN_STOCK" }],
  ["under $500 in Austin", { max: "500" }],
  ["under $49.95 near Austin, TX", { max: "49.95" }],
  ["desk under $100 daily in stock in Austin", { q: "desk under $100 daily", type: "IN_STOCK" }],
  ["desk $50-$100 annually in stock near Austin", { q: "desk $50-$100 annually", type: "IN_STOCK" }],
  ["table or desk under $500 in Austin", { q: "table or desk", max: "500" }],
  ["Table OR desk under $500 near Austin Texas", { q: "Table OR desk", max: "500" }],
  ["in stock in Austin", { type: "IN_STOCK" }],
  ["made to order in Austin", { type: "MADE_TO_ORDER" }],
]) {
  test("Browse city after the actual Enter filter split: " + term, () => {
    const smart = parseSmartSearch(term);
    assert.ok(smart?.explicitFilter);
    const initial = new URL(smart.enterHref, "https://browse.invalid").searchParams;
    assert.equal(initial.has("area"), false);
    const { choose, pushed } = areaEdit(initial.toString());
    choose("austin-tx");
    const result = Object.fromEntries(new URLSearchParams(pushed[0]));
    assert.deepEqual(result, { ...expected, lat: "0.12", lng: "-0.24", radius: "50", area: "austin-tx" });
    const direct = selectedAreaHref(term, areaChoices(term, areas)[0], areas);
    assert.deepEqual(result, Object.fromEntries(new URL(direct, "https://browse.invalid").searchParams));
  });
}

test("a picked city respects a revised price and drops relevance only with empty keywords", () => {
  for (const q of ["table or desk in Austin", "in Austin"]) {
    const { choose, pushed, pendingParamsRef } = areaEdit("q=old&max=500");
    pendingParamsRef.current = new URLSearchParams({ q, min: "100", max: "250", sort: "relevant", page: "2" }) + "&tag=oak&tag=elm";
    choose("austin-tx");
    const next = new URLSearchParams(pushed[0]);
    assert.deepEqual(next.getAll("tag"), ["oak", "elm"]);
    next.delete("tag");
    assert.deepEqual(Object.fromEntries(next), {
      ...(q.startsWith("table") ? { q: "table or desk", sort: "relevant" } : {}),
      min: "100", max: "250", lat: "0.12", lng: "-0.24", radius: "50", area: "austin-tx",
    });
  }
});

test("only a matching Browse selection with the necessary filter can consume a residual city", () => {
  for (const q of ["in Austin", "table or desk in Austin"]) {
    assert.deepEqual(areaChoices(q, areas), []);
    for (const search of ["", "&max=0", "&max=no", "&max=50&max=90", "&max=200000", "&type=other", "&type=IN_STOCK&type=MADE_TO_ORDER"]) {
      const { choose, pushed } = areaEdit(new URLSearchParams({ q }) + search);
      choose("austin-tx");
      assert.equal(new URLSearchParams(pushed[0]).get("q"), q);
    }
  }
  for (const q of ["table made in Austin", "made in Austin", "not in Austin", "table or desk not in Austin",
    "table or desk outside Austin", "delivered in Austin", "in Austin, MN", "in Portland",
    "in Austin or Portland", "table or desk near Portland in Austin", "table or desk in Austin style"]) {
    const { choose, pushed } = areaEdit(new URLSearchParams({ q, max: "500" }).toString());
    choose("austin-tx");
    assert.equal(new URLSearchParams(pushed[0]).get("q"), q);
  }
});

for (const words of [
  "Oak table under 47.875 inches wide", "Oak table less than 48-inch wide",
  "Oak table under 48” wide", "Alder cabinet under 4' wide", "Alder cabinet under 4’ wide",
]) {
  test("a size stays in the search and never competes with a separate price: " + words, () => {
    for (const budget of ["", " under $499.95"]) {
      const raw = words + budget + " in stock in Austin";
      const smart = parseSmartSearch(raw);
      const nearby = selectedAreaHref(raw, areaChoices(raw, areas)[0], areas);
      assert.ok(smart && nearby);
      for (const [href, local] of [[smart.enterHref, false], [smart.href, false], [nearby, true]]) {
        const params = new URL(href, "https://example.test").searchParams;
        assert.equal(params.get("max"), budget ? "499.95" : null);
        assert.equal(params.get("type"), "IN_STOCK");
        assert.equal(params.get("area"), local ? "austin-tx" : null);
        assert.equal(params.get("q"), local ? words : words + " in Austin");
      }
    }
  });
}

test("recognizing a precise dimension still refuses a fractional-cent ceiling", () => {
  const raw = "Oak table under 47.875 inches wide under $499.955 in stock in Austin";
  const smart = parseSmartSearch(raw);
  const nearby = selectedAreaHref(raw, areaChoices(raw, areas)[0], areas);
  assert.ok(smart && nearby);
  for (const href of [smart.enterHref, smart.href, nearby]) {
    const params = new URL(href, "https://example.test").searchParams;
    assert.equal(params.get("max"), null);
    assert.ok(params.get("q").includes("$499.955"));
  }
});

for (const size of ["48 in. wide", "48 in wide", "24 in. tall", "10 IN long", "12 in. high", "16 in deep"]) {
  test("an inch measurement keeps the explicit city choice for " + size, () => {
    const words = "oak cabinet under " + size;
    const term = words + " under $499.95 in stock in Austin";
    const choices = areaChoices(term, areas);
    assert.equal(choices.length, 1);
    const href = selectedAreaHref(term, choices[0], areas);
    const expected = { q: words, max: "499.95", type: "IN_STOCK", lat: "0.12", lng: "-0.24", radius: "50", area: "austin-tx" };
    assert.deepEqual(Object.fromEntries(new URL(href, "https://browse.invalid").searchParams), expected);

    const enter = new URL(parseSmartSearch(term).enterHref, "https://browse.invalid").searchParams;
    assert.equal(enter.has("area"), false);
    assert.equal(enter.get("q"), words + " in Austin");
    const { choose, pushed } = areaEdit(enter.toString());
    choose("austin-tx");
    assert.deepEqual(Object.fromEntries(new URLSearchParams(pushed[0])), expected);
  });
}

test("measurements cannot resolve conflicting cities, shipping or origin", () => {
  for (const q of [
    "table 48 in. wide made in Austin",
    "table 48 in wide in Portland near Austin",
    "table 48 in. wide not in Austin",
    "table 48 in. wide ships in Austin",
    "table in wide style near Austin",
    "table 48 in Portland in Austin",
    "table 48 in. wide in Austin or Round Rock",
    "table 48 in. wide near Austin in Austin",
  ]) assert.deepEqual(areaChoices(q, areas), [], q);
});

test("ready-to-ship availability survives an explicit city choice from the header or Browse", () => {
  for (const join of ["in Austin", "near Austin", "in austin", "in Austin, TX"]) {
    const input = "walnut table under $500 ready to ship " + join;
    const [choice] = areaChoices(input, areas);
    assert.equal(choice?.slug, "austin-tx", input);
    const href = selectedAreaHref(input, choice, areas);
    const params = new URL(href, "https://browse.invalid").searchParams;
    assert.deepEqual(Object.fromEntries(params), {
      q: "walnut table", max: "500", type: "IN_STOCK", lat: "0.12", lng: "-0.24", radius: "50", area: "austin-tx",
    });
    const smart = parseSmartSearch(input);
    const pending = smart ? smart.enterHref.split("?")[1] : new URLSearchParams({ q: input }).toString();
    const changes = areaTools.browseAreaChanges(pending, areas[0]);
    const merged = new URLSearchParams(pending);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) merged.delete(key);
      else merged.set(key, value);
    }
    assert.deepEqual(Object.fromEntries(merged), Object.fromEntries(params));
    assert.equal(selectedAreaHref(input, null, areas), null);
    assert.equal(selectedAreaHref(input, choice, []), null);
    const edited = areaTools.browseAreaChanges(new URLSearchParams({ q: input, max: "60" }).toString(), areas[0]);
    assert.equal(edited.q, "walnut table under $500 ready to ship");
    assert.equal(edited.max, undefined);
  }
});

test("a filter-only city is opt-in and competing centers stay distinct", () => {
  const input = "ready to ship near Portland";
  const choices = areaChoices(input, areas);
  assert.deepEqual(choices.map(row => row.slug), ["portland-or", "portland-me"]);
  const href = selectedAreaHref(input, choices[1], areas);
  const params = new URL(href, "https://browse.invalid").searchParams;
  assert.deepEqual(Object.fromEntries(params), {
    type: "IN_STOCK", lat: "-0.20", lng: "-0.20", radius: "50", area: "portland-me",
  });
});

test("a seasonal term only becomes a place when a visitor selects an active center", () => {
  const input = "desk under $500 ready to ship in spring";
  const centers = [{ ...areas[0], name: "Spring", slug: "spring-tx" }];
  const [choice] = areaChoices(input, centers);
  assert.equal(choice.label, "Shops within 50 mi of Spring, TX");
  assert.equal(parseSmartSearch(input), null);
  assert.equal(selectedAreaHref(input, null, centers), null);
  assert.equal(selectedAreaHref(input + "time", choice, centers), null);
});

test("shipping times, ambiguous text and ordinary shipping requests stay literal", () => {
  for (const suffix of ["in 2 days", "in Two Days", "in two weeks", "in Two Weeks", "in an hour", "in May", "in Spring",
    "in spring", "in may", "in march", "in Tomorrow", "in One Hour", "in winter",
    "within 3 days", "by Friday", "in stock", "in a box", "in oak", "in austin"]) {
    const input = "walnut table under $500 ready to ship " + suffix;
    assert.equal(parseSmartSearch(input), null, input);
  }
  for (const input of ["ready to ship in Two Days", "ready to ship in May", "ready to ship in spring",
    "ship in Austin", "desk shipped near Austin", "desk ready to ship in two weeks in Austin",
    "desk not ready to ship in Austin", "desk made to order ready to ship near Austin",
    "tray pickup ready to ship in Austin", "tray ship to Austin", "bowl ready to ship in stock in Austin"]) {
    assert.deepEqual(areaChoices(input, areas), [], input);
  }
});

test("a supported stock token is not an extra place before an explicit city", () => {
  for (const [input, q, max] of [
    ["in-stock lamp under $49.95 in Austin", "lamp", "49.95"],
    ["oak cuttingboard under $500 in-stock near Austin", "oak cuttingboard", "500"],
    ["lamp under $49.95 in  stock in Austin, TX", "lamp", "49.95"],
  ]) {
    const [choice] = areaChoices(input, areas);
    assert.equal(choice?.slug, "austin-tx", input);
    assert.equal(selectedAreaHref(input, null, areas), null);
    assert.equal(selectedAreaHref(input + " style", choice, areas), null);
    assert.equal(selectedAreaHref(input, choice, []), null);
    const href = selectedAreaHref(input, choice, areas);
    assert.deepEqual(Object.fromEntries(new URL(href, "https://browse.invalid").searchParams), {
      q, max, type: "IN_STOCK", lat: "0.12", lng: "-0.24", radius: "50", area: "austin-tx",
    });
    const pending = new URLSearchParams({ q: input, max: "20", type: "MADE_TO_ORDER" });
    const edited = areaTools.browseAreaChanges(pending.toString(), areas[0]);
    assert.equal(edited.q, choice.words);
    assert.equal(edited.max, undefined);
    assert.equal(edited.type, undefined);
  }
});

test("a hyphen cannot resolve a competing place, origin, delivery, compound or stock request", () => {
  for (const words of [
    "desk-in-stock under $100", "desk in-stock-room", "desk in-stock in Dallas", "lamp not in-stock",
    "tray in-stock delivered", "box made in-stock", "in-stock lamp made to order",
    "in-stock lamp in stock", "lamp in-stock ready to ship", "lamp in-stock in-stock",
  ]) assert.deepEqual(areaChoices(words + " in Austin", areas), [], words);
});

test("the selected city keeps an explicit minimum and availability", () => {
  const text = "walnut desk over $500 in stock in Austin";
  const [choice] = areaChoices(text, areas);
  const params = new URL(selectedAreaHref(text, choice, areas), "https://example.test").searchParams;
  assert.equal(params.get("area"), "austin-tx");
  assert.equal(params.get("min"), "500.01");
  assert.equal(params.get("type"), "IN_STOCK");
  assert.equal(params.get("q"), "walnut desk");
  assert.equal(params.has("category"), false);
  assert.equal(params.has("max"), false);
});
