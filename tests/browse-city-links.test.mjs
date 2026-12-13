import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as locationDisplay from "../src/lib/locationDisplay.ts";

const Link = ({ href, children }) => createElement("a", { href }, children);
const Directory = loadWithStubs("src/components/BrowseCityLinks.tsx", {
  "next/link": { default: Link },
  "@/lib/locationDisplay": locationDisplay,
}).default;
const parent = { id: "metro", slug: "st-louis-mo", name: "St. Louis", state: "MO", parentMetroId: null };
const child = { id: "city", slug: "st-peters-mo", name: "St. Peters", state: "Missouri", parentMetroId: parent.id };
const render = (...metros) => renderToStaticMarkup(createElement(Directory, { metros }));

test("a listed suburb stays reachable when the parent has no public result", () => {
  assert.equal(render(), "");
  const html = render(child);
  assert.ok(html.includes('href="/browse/st-peters-mo">St. Peters, MO</a>'));
  assert.ok(!html.includes(parent.slug));
});

test("a suburb of a visible metro appears once under it even if returned first", () => {
  const html = render(child, parent);
  assert.deepEqual([...html.matchAll(/<a href="([^"]+)">([^<]+)/g)].map((match) => match.slice(1)), [
    ["/browse/st-louis-mo", "St. Louis, MO"],
    ["/browse/st-peters-mo", "St. Peters"],
  ]);
});
