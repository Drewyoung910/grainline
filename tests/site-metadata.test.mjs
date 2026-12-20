import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as siteMetadata from "../src/lib/siteMetadata.ts";

const { defaultOpenGraphImages } = siteMetadata;

describe("site metadata", () => {
  it("provides a complete public fallback image for nested Open Graph metadata", () => {
    assert.deepEqual(defaultOpenGraphImages(), [
      {
        url: "/og-image.jpg",
        width: 1200,
        height: 630,
        alt: "Grainline",
      },
    ]);
  });

  it("does not share mutable image arrays across metadata requests", () => {
    const first = defaultOpenGraphImages();
    const second = defaultOpenGraphImages();
    assert.notEqual(first, second);
  });

  it("keeps every public page that replaces Open Graph metadata on the shared fallback", () => {
    const pages = [
      "src/app/browse/page.tsx",
      "src/app/browse/[metroSlug]/page.tsx",
      "src/app/browse/[metroSlug]/[category]/page.tsx",
      "src/app/map/page.tsx",
      "src/app/makers/[metroSlug]/page.tsx",
      "src/app/tag/[slug]/page.tsx",
      "src/app/seller-handbook/page.tsx",
      "src/app/commission/[param]/page.tsx",
    ];

    for (const page of pages) {
      assert.match(
        readFileSync(page, "utf8"),
        /images:\s*defaultOpenGraphImages\(\)/u,
        `${page} must keep a public fallback social image`,
      );
    }
  });

  it("gives static public pages their own canonical social cards", () => {
    const routes = [
      "about",
      "accessibility",
      "blog",
      "commission",
      "help/shipping-and-returns",
      "help/trust-and-safety",
      "privacy",
      "security",
      "support",
      "terms",
      "why-grainline",
      "why-sell-on-grainline",
    ];

    for (const route of routes) {
      const { metadata } = loadWithStubs(`src/app/${route}/page.tsx`, {
        "@/lib/siteMetadata": siteMetadata,
      });
      const expectedTitle = typeof metadata.title === "string"
        ? `${metadata.title} | Grainline`
        : metadata.title.absolute;

      assert.equal(metadata.alternates.canonical, `https://thegrainline.com/${route}`);
      assert.equal(metadata.openGraph.type, "website");
      assert.equal(metadata.openGraph.siteName, "Grainline");
      assert.equal(metadata.openGraph.url, metadata.alternates.canonical);
      assert.equal(metadata.openGraph.title, expectedTitle);
      assert.equal(metadata.openGraph.description, metadata.description);
      assert.deepEqual(metadata.openGraph.images, defaultOpenGraphImages());
      assert.equal(metadata.twitter.card, "summary_large_image");
      assert.equal(metadata.twitter.title, expectedTitle);
      assert.equal(metadata.twitter.description, metadata.description);
      assert.deepEqual(metadata.twitter.images, ["/og-image.jpg"]);
    }
  });

  it("preserves the Seller Handbook's deliberate article card copy", () => {
    const { metadata } = loadWithStubs("src/app/seller-handbook/page.tsx", {
      "@/lib/siteMetadata": siteMetadata,
    });

    assert.equal(metadata.openGraph.type, "article");
    assert.notEqual(metadata.openGraph.description, metadata.description);
    assert.deepEqual(metadata.openGraph.images, defaultOpenGraphImages());
  });
});
