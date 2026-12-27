import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as publicPosts from "../src/lib/blogVisibility.ts";
import * as queryParams from "../src/lib/queryParams.ts";
import * as searchState from "../src/lib/searchQueryState.ts";
import * as siteMetadata from "../src/lib/siteMetadata.ts";

const href = "https://thegrainline.com/api/blog?format=rss";
const article = {
  id: "post_1", slug: "the-oak-tray", title: "Oak & ash", status: "PUBLISHED",
  publishedAt: new Date("2023-10-12T03:04:05Z"), authorAccountActive: true, sellerProfileId: null,
  body: "private-body", authorId: "account-secret", authorName: "private-name",
  excerpt: "no-excerpt", coverImageUrl: "https://private.invalid/image",
};

function fixture(rows, { limited = false, signedIn = false } = {}) {
  let reads = 0;
  const { GET } = loadWithStubs("src/app/api/blog/route.ts", {
    "next/server": { NextResponse: Response },
    "@prisma/client": { BlogPostType: {} },
    "@clerk/nextjs/server": { auth: () => ({ userId: signedIn ? "viewer" : null }) },
    "@/lib/ensureUser": { ensureUserByClerkId: () => ({ id: "viewer" }) },
    "@/lib/blocks": { getBlockedIdsFor: id => ({
      blockedUserIds: new Set(id ? ["blocked-author"] : []),
      blockedSellerIds: id ? ["blocked-shop"] : [],
    }) },
    "@/lib/ratelimit": {
      safeRateLimit: () => ({ success: !limited }), getIP: () => "fixture",
      rateLimitResponse: () => new Response(null, { status: 429 }),
    },
    "@/lib/blogVisibility": publicPosts, "@/lib/queryParams": queryParams, "@/lib/searchQueryState": searchState,
    "@/lib/db": { prisma: { blogPost: {
      count: () => rows.length,
      findMany: ({ where, orderBy, skip, take }) => {
        reads++;
        const [visibility, filters] = where.AND;
        assert.deepEqual(visibility, {
          status: "PUBLISHED", authorAccountActive: true, publishedAt: { not: null, lte: visibility.publishedAt.lte },
          OR: [{ sellerProfileId: null }, { authorSellerPubliclyOrderable: true }],
        });
        assert.ok(visibility.publishedAt.lte instanceof Date);
        assert.deepEqual(orderBy, [{ publishedAt: "desc" }, { id: "desc" }]);
        assert.equal(skip, 0);
        assert.equal(take, 12);
        assert.deepEqual(filters, signedIn ? {
          authorId: { notIn: ["blocked-author"] },
          OR: [{ sellerProfileId: null }, { sellerProfileId: { notIn: ["blocked-shop"] } }],
        } : {});
        return rows.filter(p => p.status === visibility.status && p.publishedAt && p.publishedAt <= visibility.publishedAt.lte
          && p.authorAccountActive && (!p.sellerProfileId || p.authorSellerPubliclyOrderable)
          && !filters.authorId?.notIn.includes(p.authorId)
          && !filters.OR?.[1].sellerProfileId.notIn.includes(p.sellerProfileId))
          .sort((a, b) => b.publishedAt - a.publishedAt || b.id.localeCompare(a.id)).slice(skip, skip + take);
      },
    } } },
  });
  return { read: (url = href) => GET({ nextUrl: new URL(url) }), reads: () => reads };
}

test("Blog advertises the public feed and keeps its own canonical URL", () => {
  const { metadata } = loadWithStubs("src/app/blog/page.tsx", { "@/lib/siteMetadata": siteMetadata });
  assert.equal(metadata.alternates.canonical, "https://thegrainline.com/blog");
  assert.equal(metadata.alternates.types?.["application/rss+xml"], href);
});

test("RSS reuses current public and viewer filters, including when an author unpublishes", async () => {
  const maker = { ...article, id: "shop", slug: "maker", sellerProfileId: "maker", authorSellerPubliclyOrderable: true };
  const hidden = [{ status: "DRAFT" }, { publishedAt: null }, { publishedAt: new Date("2120-01-01") },
    { authorAccountActive: false }, { sellerProfileId: "paused", authorSellerPubliclyOrderable: false },
    { authorId: "blocked-author" }, { sellerProfileId: "blocked-shop", authorSellerPubliclyOrderable: true }];
  const f = fixture([maker, ...hidden.map((p, i) => ({ ...article, ...p, slug: "hidden-" + i }))], { signedIn: true });
  const response = await f.read();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type"), /^application\/rss\+xml; charset=utf-8$/i);
  assert.match(response.headers.get("Cache-Control"), /\bno-store\b/);
  const xml = await response.text();
  assert.match(xml, /<link>https:\/\/thegrainline\.com\/blog\/maker<\/link>/);
  assert.doesNotMatch(xml, /hidden-|private|account-secret|no-excerpt/);
  maker.status = "DRAFT";
  assert.doesNotMatch(await (await f.read()).text(), /<item>/);
  assert.equal(f.reads(), 2);
});

test("RSS escapes titles and uses the published UTC date and a stable story identifier", async () => {
  const p = { ...article, title: "Oak & <ash> \"A\" 'B' 🪵 \u0000\ud800" };
  const f = fixture([p, ...["../draft", "https://wrong.invalid/", "old?secret=yes", "#private", ""]
    .map((slug, i) => ({ ...article, id: "bad-" + i, slug }))]);
  const xml = await (await f.read(href + "&page=9&tag=private&type=unrelated")).text();
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<title>Oak &amp; &lt;ash&gt; &quot;A&quot; &apos;B&apos; 🪵<\/title>/);
  assert.match(xml, /<pubDate>Thu, 12 Oct 2023 03:04:05 GMT<\/pubDate>/);
  assert.match(xml, /<link>https:\/\/thegrainline\.com\/blog\/the-oak-tray<\/link>/);
  assert.equal(xml.match(/<item>/g)?.length, 1);
  assert.doesNotMatch(xml, /private|wrong\.invalid|secret|unrelated|draft/);
  const guid = value => value.match(/<guid isPermaLink="false">([^<]+)<\/guid>/)?.[1];
  assert.ok(guid(xml));
  p.slug = "another-title";
  assert.equal(guid(await (await f.read()).text()), guid(xml));
});

test("RSS keeps the newest 12 and the existing request limit while JSON remains the default", async () => {
  const f = fixture(Array.from({ length: 13 }, (_, i) => ({ ...article, id: "p" + (10 + i), slug: "post-" + (10 + i) })));
  const xml = await (await f.read()).text();
  assert.equal(xml.match(/<item>/g)?.length, 12);
  assert.ok(xml.indexOf("/post-22") < xml.indexOf("/post-11"));
  assert.doesNotMatch(xml, /\/post-10/);
  assert.equal((await (await f.read("https://thegrainline.com/api/blog")).json()).posts.length, 12);
  const limited = fixture([], { limited: true });
  assert.equal((await limited.read()).status, 429);
  assert.equal(limited.reads(), 0);
});
