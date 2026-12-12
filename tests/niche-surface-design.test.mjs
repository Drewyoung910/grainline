import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const root = new URL("../", import.meta.url);

function source(path) {
  return readFileSync(new URL(path, root), "utf8");
}

describe("niche surfaces use the shared visual contract", () => {
  it("keeps support and legal utility content on warm pages with white section cards", () => {
    for (const path of ["src/app/support/page.tsx", "src/app/legal/data-request/page.tsx"]) {
      const page = source(path);
      // The warm page colour comes from the root layout.
      assert.match(page, /<section className="card-section p-6/);
      assert.match(page, /<h2 className="mb-2 font-display text-2xl font-medium/);
      assert.doesNotMatch(page, /bg-stone-50|bg-white/);
    }

    assert.match(
      source("src/components/SupportRequestForm.tsx"),
      // Shared primary button with a compact, animated trailing chevron.
      /className="group btn btn-primary inline-flex items-center gap-1"[\s\S]*<ChevronRight size=\{16\}/,
    );
  });

  it("gives every footer page the same header, width and heading weight", () => {
    for (const path of [
      "about", "accessibility", "help/shipping-and-returns", "help/trust-and-safety",
      "legal/data-request", "privacy", "security", "seller-handbook", "support", "terms",
    ].map((name) => `src/app/${name}/page.tsx`)) {
      const page = source(path);
      assert.match(page, /<PublicPageHeader/, path);
      assert.doesNotMatch(page, /<h1/, `${path} must not style its own title`);
      // `hover:prose-a:` lights every link whenever the text is hovered.
      assert.doesNotMatch(page, /hover:prose-a:/, path);
    }
    // Card titles stay in the body typeface; the serif is for h1 and h2.
    for (const path of ["src/app/why-grainline/page.tsx", "src/app/why-sell-on-grainline/page.tsx"]) {
      assert.doesNotMatch(source(path), /<h3 className="[^"]*font-display/, path);
    }
  });

  it("keeps error and offline actions on the six-pixel control radius", () => {
    for (const path of [
      "src/app/not-found.tsx",
      "src/app/error.tsx",
      "src/app/browse/error.tsx",
      "src/app/offline/page.tsx",
    ]) {
      const page = source(path);
      assert.doesNotMatch(page, /className="[^"]*rounded-lg[^\"]*(?:px-|py-)/);
      assert.doesNotMatch(page, /className="rounded border/);
    }
  });

  it("limits handbook display typography to second-level headings", () => {
    const handbook = source("src/app/seller-handbook/page.tsx");
    assert.match(handbook, /prose-h2:font-display/);
    assert.doesNotMatch(handbook, /prose-headings:font-display/);
  });
});
