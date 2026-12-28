import assert from "node:assert/strict";
import { test } from "node:test";
import { phraseCompletions, phraseFamily } from "../src/lib/searchSuggestionPresentation.ts";
import { pageSearchPhrases, rankSearchTags } from "../src/lib/searchTagMatches.ts";

test("W starts real phrases, Wal narrows them and whole words outrank interiors", () => {
  const tags = ["bowl", "walnut-bowl", "wall-clock", "walnut-bowls", "wood-box"];
  assert.deepEqual(phraseCompletions("W", tags), ["walnut bowl", "wall clock", "wood box"]);
  assert.deepEqual(phraseCompletions("Wal", tags), ["walnut bowl", "wall clock"]);
  assert.deepEqual(phraseCompletions("w", ["black walnut", "owl", "bowl"]), []);
  assert.deepEqual(phraseCompletions("owl", ["bowl", "owl clock"]), ["owl clock"]);
  assert.deepEqual(phraseCompletions("walnut", ["black walnut", "Walnut", "walnut-bowl"]), ["walnut bowl", "black walnut"]);
  assert.deepEqual(phraseCompletions("d", ["desk", "door", "drawer", "drill", "dowel"]), ["desk", "door", "drawer", "drill"]);
});

test("only complete query qualifiers and distinct parts can supply a phrase", () => {
  assert.deepEqual(phraseCompletions("walnut c", ["walnut desk", "oak chair", "walnut cutting board"]), ["walnut cutting board"]);
  assert.deepEqual(phraseCompletions("walnut chair", ["walnut desk", "oak chair"]), []);
  assert.deepEqual(phraseCompletions("oak 4", ["oak 48 inch", "oak 4 foot"]), ["oak 4 foot"]);
  assert.deepEqual(phraseCompletions("4 x 8", ["8 x 4", "8 x 4 x 8", "4 x 8 post"]), ["4 x 8 post"]);
  assert.deepEqual(phraseCompletions("table b", ["brackets for table", "table base"]), ["table base"]);
  assert.deepEqual(phraseCompletions("oak o", ["oak desk", "oak organizer"]), ["oak organizer"]);
  assert.deepEqual(phraseCompletions("walnut-desk", ["walnut desk"]), []);
  assert.deepEqual(phraseCompletions("d".repeat(81), ["d".repeat(82)]), []);
});

test("rank before limiting, keep valid source slugs and dedupe singular/plural families", () => {
  assert.equal(phraseFamily("Walnut-Shelves"), phraseFamily("walnut shelf"));
  assert.deepEqual(phraseCompletions("w", ["walnut desks", "walnut desk", "walnut shelves", "walnut shelf", "walnut desk lamp", "walnut cutting board"]),
    ["walnut desks", "walnut shelves", "walnut desk lamp", "walnut cutting board"]);
  assert.deepEqual(rankSearchTags("wal", ["wal nut", "wal_nut", "wal" + "x".repeat(22), "Walnut-Bowls", "walnut-bowl"]), ["Walnut-Bowls"]);
  assert.deepEqual(rankSearchTags("cutting bo", ["decor", "cutting-board"]), ["cutting-board"]);
  assert.deepEqual(rankSearchTags("walnut", ["walnut-desk", "walnut"]), ["walnut", "walnut-desk"]);
  assert.deepEqual(rankSearchTags("owl", ["bowl"]), []);
});

test("parts do not crowd out furniture and can be requested explicitly", () => {
  const tags = ["table-base", "table-legs", "brackets-for-table", "table-mat", "oak-table", "table-with-drawers"];
  assert.deepEqual(phraseCompletions("table", tags), ["table with drawers", "oak table", "table base", "table legs"]);
  assert.deepEqual(rankSearchTags("legs for table", tags), []);
  assert.deepEqual(rankSearchTags("legs for table", ["oak-table", "legs-for-table"]), ["legs-for-table"]);
  assert.deepEqual(rankSearchTags("walnut desk", ["walnut-desk-lamp", "walnut-writing-desk"]), ["walnut-writing-desk", "walnut-desk-lamp"]);
  assert.deepEqual(phraseCompletions("shelv", ["shelf brackets", "oak shelves", "floating shelf"]), ["oak shelves", "floating shelf", "shelf brackets"]);
});

test("a card offers its main piece without offering an included feature as a separate piece", () => {
  const fromCard = title => pageSearchPhrases([{ id: "a", title }]).split("|").filter(Boolean);
  assert.deepEqual(fromCard("Leash Holder with Shelf"), []);
  assert.deepEqual(fromCard("Small Ash Side Table with a Lower Shelf"), ["ash side table", "side table"]);
  assert.deepEqual(fromCard("Maple rolling pin with removable rings"), ["maple rolling pin", "rolling pin"]);
  assert.deepEqual(phraseCompletions("shel", fromCard("Set of 3 Floating Shelves")), ["floating shelves"]);
  assert.deepEqual(rankSearchTags("shel", ["floating-shelves"]), ["floating-shelves"]);
});

test("visible cards contribute a bounded vocabulary, not seller names, raw titles, parts or invented pairings", () => {
  const desk = { id: "local-only", title: "Walnut desk by Harper, #456" };
  const cards = [desk, desk, { id: "a", title: "Oak floating shelves" }, { id: "b", title: "Oak floating shelf" },
    { id: "c", title: "Desk lamp" }, { id: "d", title: "Legs for cedar table" }, { id: "e", title: "Brass shelf brackets" }];
  const words = pageSearchPhrases(cards).split("|");
  assert.deepEqual(words, ["floating shelf", "oak floating shelf", "desk", "desk lamp", "walnut desk"]);
  assert.deepEqual(phraseCompletions("W", words), ["walnut desk"]);
  assert.deepEqual(phraseCompletions("walnut chair", words), []);
  assert.deepEqual(pageSearchPhrases([]), "");
  assert.equal(pageSearchPhrases([{ id: "a", title: "White oak dining table – by Martin 123" }]), "dining table|oak dining table|white oak dining table");
  assert.equal(pageSearchPhrases([{ id: "b", title: "Walnut desk legs" }]), "");
});

test("visible phrases require a contiguous product and suppress unsupported details", () => {
  const sample = titles => pageSearchPhrases(titles.map((title, i) => ({ id: String(i), title })));
  assert.equal(sample(["Oak table base", "Oak desk leg", "Oak chair kits", "Oak shelf brackets", "Oak dresser hardware"]), "");
  assert.equal(sample(["Walnut desk by Oak Table Studio"]), "desk|walnut desk");
  assert.equal(sample(["Walnut", "Chair"]), "chair");
  assert.equal(sample(["Brass table lamp"]), "brass table lamp|table lamp");
  assert.deepEqual(phraseCompletions("black walnut", sample(["Black walnut floating shelves"]).split("|")), ["black walnut floating shelves"]);
  assert.equal(sample(["Cherry bench", "Brass bowl", "Cherry bench"]).split("|").length, 4);
  const many = ["oak", "walnut", "cherry", "maple", "elm", "birch", "pine", "alder"].flatMap(
    wood => ["bowl", "shelf", "table", "chair", "cabinet"].map(item => wood + " " + item),
  );
  assert.equal(sample(many).split("|").length, 32);
});

test("visible stand and booth listings suggest the product without pulling in accessories", () => {
  const sample = (...titles) => pageSearchPhrases(titles.map((title, i) => ({ id: String(i), title })));
  const choices = sample("Laptop stand for desk", "Fluted DJ Booth with Equipment Shelf and Cable Tray").split("|");
  assert.deepEqual(choices, ["dj booth", "laptop stand"]);
  assert.deepEqual(phraseCompletions("lap", choices), ["laptop stand"]);
  assert.deepEqual(phraseCompletions("booth", choices), ["dj booth"]);
  assert.equal(sample("Laptop stand brackets", "Covers for DJ booth", "Laptop bag for stand", "DJ controller for booth"), "bag");
});

test("a compound product can fill an unused material slot after direct matches", () => {
  const tags = ["walnut-writing-desk", "walnut-desk-lamp"];
  assert.deepEqual(rankSearchTags("walnut d", tags), ["walnut-desk-lamp", "walnut-writing-desk"]);
  assert.deepEqual(phraseCompletions("walnut d", tags), ["walnut desk lamp", "walnut writing desk"]);
  assert.deepEqual(phraseCompletions("walnut de", tags), ["walnut writing desk", "walnut desk lamp"]);
  const cards = pageSearchPhrases([{ id: "s", title: "Black walnut floating shelves" }]).split("|");
  assert.deepEqual(phraseCompletions("black walnut s", cards), ["black walnut floating shelves"]);
});

test("a compound requires the complete material and a distinct known product in one source", () => {
  const sources = ["walnut", "writing desk", "walnut desk legs", "walnut for desk", "walnut 4 desk"];
  assert.deepEqual(phraseCompletions("walnut d", sources), ["walnut desk legs"]);
  assert.deepEqual(phraseCompletions("wal d", ["walnut writing desk"]), []);
  assert.deepEqual(phraseCompletions("walnut w", ["walnut desk"]), []);
  assert.deepEqual(phraseCompletions("wal wal", ["walnut writing desk"]), []);
  assert.deepEqual(phraseCompletions("table b", ["table cutting board", "brackets for table"]), []);
  assert.deepEqual(rankSearchTags("walnut d", ["walnut_writing_desk"]), []);
});

test("an optional space needs a complete supplied label and leaves server ranking unchanged", () => {
  const sample = title => pageSearchPhrases([{ id: "x", title }]).split("|");
  assert.deepEqual(phraseCompletions("litterbox", sample("Walnut Litter Box Cabinet")), []);
  assert.deepEqual(phraseCompletions("PiCtUreFrame", sample("Oak Picture Frame")), ["picture frame"]);
  assert.deepEqual(phraseCompletions("coffeetable", ["coffee-table", "Coffee-Table"]), ["coffee table"]);
  assert.deepEqual(phraseCompletions("litterbox", ["litter-box", "litterbox-cover"]), ["litterbox cover"]);
  assert.deepEqual(phraseCompletions("litterbox", ["litter-box", "lit-terbox"]), []);
  assert.deepEqual(rankSearchTags("litterbox", ["litter-box"]), []);
});

test("a single unrecognized split or a known full term cannot supply a joined-word choice", () => {
  for (const [typed, labels] of [
    ["keyboard", ["key-board"]], ["cardboard", ["card-board", "card-board-box"]],
    ["bookshelf", ["book-shelf", "oak-book-shelf"]], ["nightstand", ["night-stand"]],
    ["litterbox", ["litter-box"]], ["litterbox", ["litter-box", "litter-box-cabinet"]],
    ["pictureframe", ["picture-frame", "pictureframe"]],
    ["pictureframe", ["picture-frame", "pic-tureframe"]],
  ]) assert.deepEqual(phraseCompletions(typed, labels), [], typed);
  assert.deepEqual(phraseCompletions("tvstand", ["tv-stand"]), ["tv stand"]);
  assert.deepEqual(phraseCompletions("coffeemug", ["coffee-mug"]), ["coffee mug"]);
  assert.deepEqual(phraseCompletions("walnutdesk", ["walnut-desk"]), ["walnut desk"]);
  assert.deepEqual(phraseCompletions("walnutdesk", ["walnut", "desk"]), []);
});

test("alternate names use one supplied phrase, preserving qualifiers and number", () => {
  const cards = pageSearchPhrases([{ id: "n", title: "Black Walnut Bedside Tables" }]).split("|");
  assert.deepEqual(phraseCompletions("Black walnut nightstands", cards), ["black walnut bedside tables"]);
  assert.deepEqual(phraseCompletions("SOFA", ["Couch", "couch"]), ["Couch"]);
  assert.deepEqual(phraseCompletions("couches", ["sofas", "sofa"]), ["sofas"]);
  assert.deepEqual(phraseCompletions("cutting board", ["chopping-board"]), ["chopping board"]);
  assert.deepEqual(rankSearchTags("sofa", ["couch"]), []);
});

test("alternate names never mix labels or drop an unmatched word", () => {
  for (const [q, labels] of [
    ["sofa", []], ["sofa", ["couch-cover"]], ["sof", ["couch"]],
    ["oak sofa", ["oak", "couch", "walnut couch"]], ["sofas", ["couch"]],
    ["sofa legs", ["couch"]], ["sofa in Austin", ["couch"]],
    ["sofa 48", ["couch-48"]], ["sofa $45", ["couch"]],
    ["nightstand", ["night-stand"]], ["bookshelf", ["book-shelf"]],
  ]) assert.deepEqual(phraseCompletions(q, labels), [], q);
});

test("alternate names only fill a spare slot behind every direct completion", () => {
  const direct = ["sofa-bed", "sofa-table", "oak-sofa", "sofa-cover"];
  for (const length of [1, 2, 3, 4]) {
    const input = direct.slice(0, length);
    const original = phraseCompletions("sofa", input);
    assert.equal(original.length, length);
    assert.deepEqual(phraseCompletions("sofa", ["couch", ...input]), [...original, "couch"].slice(0, 4));
  }
});

test("material spacing needs the whole supplied label, exactly one extra space and no direct hit", () => {
  const cards = (...titles) => pageSearchPhrases(titles.map((title, i) => ({ id: String(i), title }))).split("|");
  assert.deepEqual(phraseCompletions("Oak CuttingBoard", cards("Oak Cutting Board")), ["oak cutting board"]);
  assert.deepEqual(phraseCompletions("brass wallclocks", ["brass-wall-clocks"]), ["brass wall clocks"]);
  assert.deepEqual(rankSearchTags("brass wallclocks", ["brass-wall-clocks"]), []);
  assert.deepEqual(phraseCompletions("oak cuttingboard", ["oak-cutting-board", "oak-cuttingboard-set"]), ["oak cuttingboard set"]);
  for (const [typed, labels] of [
    ["oak cuttingboard", cards("Oak Desk", "Maple Cutting Board")],
    ["oak coffeetable", cards("Oak Coffee Table Legs")],
    ["oak coffeetable", ["oak-coffee-table", "oak-coffeetable"]],
    ["oak coffeetable", ["oak-coffee-table", "coffeetable"]],
    ["oak coffeetable", ["oak-coffee-table", "oak-cof-feetable"]],
    ["oak coffeetable", ["oak-coffee-table-cover"]],
    ["oaK coffeetable", ["oak-coffee-table"]],
    ["oak coffeetable", ["oak-coffee-tables"]],
    ["oak coffeetable near me", ["oak-coffee-table"]],
    ["oak bookshelf", ["oak-book-shelf"]],
    ["walnut ashtray", ["walnut-ash-tray"]],
    ["red oak keyboard", ["red-oak-key-board"]],
    ["custom deskpad", ["custom-desk-pad"]],
    ["oak walnutdesk", ["oak-walnut-desk"]],
    ["oak 48desk", ["oak-48-desk"]],
  ]) assert.deepEqual(phraseCompletions(typed, labels), [], typed);
});

test("partial joins keep a supplied compound visible from the first letter of its second word", () => {
  const labels = pageSearchPhrases([{ id: "x", title: "Walnut Cutting Board by Maple Works" }]).split("|");
  for (const prefix of ["", "walnut "]) {
    for (const suffix of ["b", "bo", "boa", "boar", "board"]) {
      const query = prefix + "cutting" + suffix;
      assert.deepEqual(phraseCompletions(query, labels), [prefix + "cutting board"], query);
      assert.deepEqual(rankSearchTags(query, ["cutting-board", "walnut-cutting-board"]), []);
    }
  }
  assert.deepEqual(phraseCompletions("Oak COFFEET", ["Oak-Coffee-Table", "oak coffee table"]), ["Oak Coffee Table"]);
  assert.deepEqual(phraseCompletions("brass wallcl", ["brass-wall-clock"]), ["brass wall clock"]);
});

test("partial joins yield to direct choices and require one known product with the same complete material", () => {
  const source = "oak-coffee-table";
  const direct = ["oak-coffeetable", "oak-coffeetime"];
  assert.deepEqual(phraseCompletions("oak coffeet", [source, ...direct]), ["oak coffeetable", "oak coffeetime"]);
  for (const other of ["oak-coffee-tables", "oak-cof-feetable", "oak-coffee-table-cover", "coffeetable", "oak-coffeet"]) {
    for (const labels of [[source, other], [other, source]]) {
      assert.deepEqual(phraseCompletions("oak coffeet", labels), [], other);
    }
  }
  for (const [typed, labels] of [
    ["oak coffeet", ["oak", "coffee-table", "walnut-coffee-table"]],
    ["oak coffeet", ["oak-coffee-table-cover"]],
    ["oak coffeet", pageSearchPhrases([{ id: "x", title: "Oak Coffee Table Legs" }]).split("|")],
    ["oak coffeetable", ["oak-coffee-tables"]],
    ["brass wallc", ["brass-wall-clock"]],
    ["walnutd", ["walnut-desk"]],
    ["custom coffeet", ["custom-coffee-table"]],
    ["litterb", ["litter-box"]],
  ]) assert.deepEqual(phraseCompletions(typed, labels), [], typed);
});

test("menu families keep the first supplied wording and do not collapse arbitrary tag slugs", () => {
  const tags = ["wallets", "wallet", "walker", "walkers", "walnut-table"];
  assert.deepEqual(rankSearchTags("Wal", tags), tags.slice(0, 4));
  assert.deepEqual(phraseCompletions("Wal", tags), ["wallets", "walker", "walkers", "walnut table"]);
  assert.deepEqual(phraseCompletions("Wal", ["walnut wallets"]), ["walnut wallets"]);
  assert.deepEqual(phraseCompletions("W", ["walnut bookcases", "walnut bookcase", "walnut bookcase legs"]),
    ["walnut bookcases", "walnut bookcase legs"]);
});
