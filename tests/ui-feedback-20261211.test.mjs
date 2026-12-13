import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (path) => readFileSync(path, "utf8");

test("every enabled clickable control gets the pointer cursor from one base rule", () => {
  const css = source("src/app/globals.css");
  const base = css.slice(css.indexOf("Tailwind 4 no longer gives buttons a pointer"));
  assert.match(base, /button:not\(:disabled\):not\(\[aria-disabled="true"\]\)/u);
  assert.match(base, /\[role="button"\]:not\(\[aria-disabled="true"\]\)/u);
  assert.match(base, /cursor: pointer;/u);
  // It sits in the base layer, so a cursor-* utility can still override it.
  const layerStart = css.lastIndexOf("@layer base {", css.indexOf("Tailwind 4 no longer gives buttons a pointer"));
  assert.ok(layerStart > 0);
});

test("a click on the listing photo never leaves a keyboard focus frame", () => {
  const gallery = source("src/components/ListingGallery.tsx");
  assert.match(gallery, /onPointerDown=\{\(event\) => event\.currentTarget\.setAttribute\("data-pointer-focus", ""\)\}/u);
  assert.match(gallery, /data-\[pointer-focus\]:focus-visible:shadow-none/u);
  assert.match(gallery, /draggable=\{false\}/u);
});

test("the report menu button presses like the header icons", () => {
  const menu = source("src/components/BlockReportButton.tsx");
  assert.match(menu, /motion-safe:active:scale-\[0\.92\]/u);
  assert.match(menu, /\[@media\(hover:hover\)\]:hover:bg-neutral-900\/10/u);
});

test("the price line always shows a star and the average with the piece's reviews", () => {
  const panel = source("src/components/ListingPurchasePanel.tsx");
  assert.match(panel, /aria-label=\{`\$\{ratingDisplay\} out of 5 stars`\}/u);
  // Under three reviews: one star, the number, then the count.
  assert.match(panel, /\) : \(\s*<>\s*<span className="text-amber-500" aria-hidden="true">★<\/span>\s*\{ratingDisplay && \(/u);
});
