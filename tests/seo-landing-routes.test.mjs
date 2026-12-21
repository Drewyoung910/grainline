import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("SEO landing route guardrails", () => {
  it("adds a canonical listing tag page backed by public listing visibility", () => {
    const page = source("src/app/tag/[slug]/page.tsx");

    assert.match(page, /normalizeTag\(rawSlug\)/);
    assert.match(page, /const requestedPage = catalogPageNumber\(sp\.page\)/);
    assert.match(page, /permanentRedirect\(catalogPageHref\(publicTagPath\(tag\), requestedPage\)\)/);
    assert.match(page, /listingPublicCatalogCount\(null, \{ tag \}\)/);
    assert.match(page, /readCatalogSlice\([\s\S]*\{ tag, sort: "quality" \}/);
    assert.match(page, /catalogPageNeedsRedirect\(sp\.page, catalogPage\.page\)/);
    assert.match(page, /listingRows\.length > 0[\s\S]*sellerPublicListingCards\(meDbId, listingRows\.map/);
    assert.match(page, /getSellerRatingMap/);
    assert.match(page, /ListingCard/);
    assert.doesNotMatch(page, /status: "ACTIVE"/);
  });

  it("adds a canonical maker blog-author page without trusting slug-only identifiers", () => {
    const page = source("src/app/blog/author/[slug]/page.tsx");

    assert.match(page, /import \{ cache \} from "react"/);
    assert.match(page, /const getPublicBlogAuthor = cache\(sellerPublicBlogAuthor\)/);
    assert.match(page, /extractRouteId\(slug\)/);
    assert.match(page, /publicBlogAuthorPath\(author\.id, author\.displayName\)/);
    assert.doesNotMatch(page, /prisma\.sellerProfile|activeSellerProfileWhere/);
    // The request-cached context keeps count and slice on one visibility cutoff.
    assert.match(page, /const getPublicAuthorPostContext = cache\(async \(sellerProfileId: string\) =>/);
    assert.match(page, /const where = publicBlogPostWhere\(\{ sellerProfileId \}\)/);
    assert.match(page, /return \{ where, total: await prisma\.blogPost\.count\(\{ where \}\) \}/);
    assert.match(page, /const \{ where, total \} = await getPublicAuthorPostContext\(author\.id\)/);
    assert.match(page, /prisma\.blogPost\.findMany\(\{\s*where,/);
    assert.match(page, /getBlockedUserIdsFor\(meDbId\)/);
    assert.ok(
      page.indexOf("getBlockedUserIdsFor(meDbId)") < page.indexOf("permanentRedirect("),
      "blocked author viewers should 404 before canonical slug redirects",
    );
    assert.match(page, /const requestedPage = parseBoundedPositiveIntParam\(sp\.page, 1, 500\)/);
    assert.match(page, /const page = Math\.min\(requestedPage, totalPages\)/);
    assert.match(page, /const canonicalHref = `\$\{canonicalPath\}\$\{page > 1 \? `\?page=\$\{page\}` : ""\}`/);
    assert.match(page, /if \(requestedPage !== page\) redirect\(canonicalHref\)/);
    assert.match(page, /if \(`\/blog\/author\/\$\{slug\}` !== canonicalPath\) permanentRedirect\(canonicalHref\)/);
    assert.doesNotMatch(page, /sellerProfileId: slug/);
  });

  it("wires discoverable author and tag links to canonical landing routes", () => {
    assert.match(source("src/components/BlogSearchBar.tsx"), /publicBlogAuthorPath\(s\.sellerProfileId, s\.label\)/);
    assert.match(source("src/app/blog/[slug]/page.tsx"), /publicBlogAuthorPath\(post\.sellerProfileId, authorName\)/);
    assert.match(source("src/app/listing/[id]/page.tsx"), /href=\{publicTagPath\(t\.toLowerCase\(\)\)\}/);
    assert.match(source("src/middleware.ts"), /"\/tag\(\.\*\)"/);
  });

  it("keeps tag and author sitemap additions capped in the base sitemap", () => {
    const sitemap = source("src/app/sitemap.ts");

    assert.match(sitemap, /const TAG_LANDING_SITEMAP_LIMIT = 100/);
    assert.match(sitemap, /const BLOG_AUTHOR_LANDING_SITEMAP_LIMIT = 100/);
    assert.match(sitemap, /const BLOG_AUTHOR_LANDING_SOURCE_LIMIT = 500/);
    assert.match(sitemap, /getPopularListingTags\(TAG_LANDING_SITEMAP_LIMIT\)/);
    assert.match(sitemap, /sellerPublicBlogAuthorSitemap\(\s*BLOG_AUTHOR_LANDING_SOURCE_LIMIT,\s*BLOG_AUTHOR_LANDING_SITEMAP_LIMIT/s);
    assert.match(sitemap, /publicTagPath\(tag\)/);
    assert.match(sitemap, /publicBlogAuthorPath\(author\.id, author\.displayName\)/);
    assert.match(sitemap, /assertSitemapEntryLimit\(\[/);
  });
});
