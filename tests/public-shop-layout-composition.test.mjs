import assert from "node:assert/strict";
import test from "node:test";
import { publicShopLayoutFixture } from "./helpers/public-shop-layout-fixture.mjs";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

test("actual shop page keeps banner and section bar outside the capped content column", async () => {
  const Tabs = () => null;
  const shop = await publicShopLayoutFixture(process.env.PROOF_SOURCE_ROOT ?? process.cwd(), {
    "@/components/SectionTabs": { default: Tabs },
  });
  assert.equal(shop.type, "main");
  assert.equal(shop.props.className, "w-full");
  const children = shop.props.children.flat(Infinity).filter(Boolean);
  const tabs = children.find((node) => node.type === Tabs);
  assert.ok(tabs, "tabs must be a direct sibling of the constrained listing content, not nested inside it");
  assert.deepEqual(tabs.props.sections.map(({ id }) => id), ["shop", "about", "policies"]);
  const hero = children.find((node) => node.type === "section");
  const banner = hero.props.children[0];
  assert.match(banner.props.className, /\bw-full\b/);
  assert.doesNotMatch(banner.props.className, /-mx-|rounded/);
  const content = children.find((node) => node.props?.className?.includes("pb-12"));
  assert.match(content.props.className, /max-w-\[1600px\]/);
});

test("actual root content wrapper does not re-constrain the full-width shop page", () => {
  const Root = loadWithStubs("src/app/layout.tsx", {
    "./globals.css": {},
    "next/font/google": { Geist: () => ({ variable: "geist" }), Newsreader: () => ({ variable: "newsreader" }) },
  }).default;
  const marker = "artificial-shop-page";
  const tree = Root({ children: marker });
  function find(node) {
    if (!node || typeof node !== "object") return null;
    if (node.props?.id === "main-content") return node;
    for (const child of [node.props?.children].flat(Infinity)) {
      const result = find(child);
      if (result) return result;
    }
    return null;
  }
  const content = find(tree);
  assert.equal(content.props.children, marker);
  assert.doesNotMatch(content.props.className, /max-w-|\bpx-|\bmx-/);
});
