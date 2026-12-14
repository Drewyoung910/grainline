import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const source = readFileSync("src/app/sitemap.ts", "utf8");

describe("sitemap entry limit guardrails", () => {
  it("keeps legal-page sitemap lastmod values aligned to visible legal dates", () => {
    const terms = readFileSync("src/app/terms/page.tsx", "utf8");
    const privacy = readFileSync("src/app/privacy/page.tsx", "utf8");

    for (const [name, page] of [["TERMS", terms], ["PRIVACY", privacy]]) {
      const displayed = /Last Updated: ([A-Za-z]+ \d{1,2}, \d{4})/.exec(page)?.[1];
      assert.ok(displayed, name + " must show its revision date");
      const iso = new Date(displayed + " 00:00:00 UTC").toISOString();
      assert.ok(source.includes(`const ${name}_ROUTE_LAST_MODIFIED = new Date("${iso}")`), name + " sitemap date");
    }
    assert.match(source, /url: `\$\{BASE_URL\}\/terms`, lastModified: TERMS_ROUTE_LAST_MODIFIED/);
    assert.match(source, /url: `\$\{BASE_URL\}\/privacy`, lastModified: PRIVACY_ROUTE_LAST_MODIFIED/);
  });

  it("keeps the static base chunk bounded without packing dynamic row sources into it", () => {
    assert.match(source, /SITEMAP_ENTRY_LIMIT/);
    assert.match(source, /function assertSitemapEntryLimit/);
    assert.match(source, /Sitemap entry limit exceeded/);
    assert.match(source, /assertSitemapEntryLimit\(\[/);
    assert.doesNotMatch(source, /\]\.slice\(0, SITEMAP_ENTRY_LIMIT\)/);
    assert.doesNotMatch(source, /function limitSitemapEntries/);
    assert.doesNotMatch(source, /\.\.\.sellerRoutes/);
    assert.doesNotMatch(source, /\.\.\.customerPhotoRoutes/);
    assert.doesNotMatch(source, /\.\.\.blogRoutes/);
    assert.doesNotMatch(source, /\.\.\.commissionRoutes/);
  });

  it("keeps every large dynamic source on first-class sitemap chunks", () => {
    assert.match(source, /sitemapChunkCount\(await sitemapSourceCounts\(\)\)/);
    assert.match(source, /const requestedId = await sitemapRequestId\(id\)/);
    assert.match(source, /sitemapChunkForId\(requestedId, await sitemapSourceCounts\(\)\)/);
    assert.match(source, /chunk\.kind === "sellers"/);
    assert.match(source, /chunk\.kind === "customerPhotos"/);
    assert.match(source, /chunk\.kind === "blogPosts"/);
    assert.match(source, /chunk\.kind === "commissions"/);
    assert.match(source, /if \(requestedId > 0\) \{/);
    assert.match(source, /skip: chunk\.rowSkip/);
    assert.match(source, /take: chunk\.rowTake/);
  });

  it("keeps dynamic sitemap entries behind public visibility predicates", () => {
    assert.match(source, /import \{ publicBlogPostWhere \} from "@\/lib\/blogVisibility"/);
    assert.match(source, /import \{ publicListingWhere \} from "@\/lib\/listingVisibility"/);
    assert.match(source, /from "@\/lib\/sellerProfilePublicAccess"/);
    assert.doesNotMatch(source, /activeSellerProfileWhere/);
    assert.match(source, /sellerPublicSitemapPage\(\s*"SELLERS"/s);
    assert.match(source, /sellerPublicSitemapPage\(\s*"CUSTOMER_PHOTOS"/s);
    assert.match(source, /where: publicBlogPostWhere\(\)/);
    assert.match(source, /publicCommissionRequestSitemapPage\(\s*chunk\.rowSkip,\s*chunk\.rowTake/s);
    assert.match(source, /where: publicListingWhere\(\)/);
    assert.match(source, /where: publicListingWhere\(\{\s*metroId: \{ not: null \}/s);
    assert.match(source, /where: publicListingWhere\(\{\s*cityMetroId: \{ not: null \}/s);
  });
});
