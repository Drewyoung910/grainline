import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.BLOG_AUTHOR_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const paths = loadWithStubs(source("src/lib/publicPaths.ts"));
const author = { id: "maker-oak", userId: "maker-user", displayName: "Oak Workshop", tagline: "Made by hand", bannerImageUrl: null, avatarImageUrl: null, ownerImageUrl: null };
const canonical = paths.publicBlogAuthorPath(author.id, author.displayName);
const slug = canonical.split("/").at(-1);
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function text(tree) {
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  if (Array.isArray(tree)) return tree.map(text).join("");
  return tree && typeof tree === "object" ? text(tree.props?.children) : "";
}
// Actual async metadata/page, path/query/public-visibility helpers. React's
// request memoization, DB reads, auth and redirects are explicit ports, not a
// database-policy or native server-render proof. Each fixture is a new request.
function fixture({ total = 13, blocked = false, visibleAuthor = author } = {}) {
  const counts = [], reads = [], projections = [], redirects = [];
  const signal = (kind, href) => { const result = Object.assign(new Error(kind), { kind, href }); redirects.push(result); throw result; };
  const blogVisibility = loadWithStubs(source("src/lib/blogVisibility.ts"), { "@prisma/client": { BlogPostStatus: { PUBLISHED: "PUBLISHED" } } });
  const loaded = loadWithStubs(source("src/app/blog/author/[slug]/page.tsx"), {
    react: { cache: fn => {
      const memo = new Map();
      return (...args) => { const key = JSON.stringify(args); if (!memo.has(key)) memo.set(key, fn(...args)); return memo.get(key); };
    } },
    "react/jsx-runtime": jsx, "next/link": { default: "a" },
    "next/navigation": {
      notFound: () => signal("not-found"),
      permanentRedirect: href => signal("permanent", href),
      redirect: href => signal("temporary", href),
    },
    "@/lib/db": { prisma: { blogPost: {
      count: async options => { counts.push(options); return total; },
      findMany: async options => { reads.push(options); return []; },
    } } },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "fixture-clerk-id" }) },
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: "viewer" }) },
    "@/lib/blocks": { getBlockedUserIdsFor: async () => new Set(blocked ? [author.userId] : []) },
    "@/lib/sellerProfilePublicAccess": { sellerPublicBlogAuthor: async id => { projections.push(id); return visibleAuthor; } },
    "@/lib/publicPaths": paths,
    "@/lib/queryParams": loadWithStubs(source("src/lib/queryParams.ts")),
    "@/lib/blogVisibility": blogVisibility,
    "@/lib/blog": { BLOG_TYPE_COLORS: {}, BLOG_TYPE_LABELS: {} },
  });
  const props = (page, routeSlug = slug) => ({ params: Promise.resolve({ slug: routeSlug }), searchParams: Promise.resolve({ page }) });
  return {
    counts, reads, projections, redirects,
    metadata: (page, routeSlug) => loaded.generateMetadata(props(page, routeSlug)),
    page: (page, routeSlug) => loaded.default(props(page, routeSlug)),
  };
}

test("author pagination: metadata identifies the actual final page instead of an unavailable requested page", async () => {
  const f = fixture(), metadata = await f.metadata("500");
  assert.equal(metadata.alternates.canonical, `https://thegrainline.com${canonical}?page=2`);
  assert.match(metadata.title.absolute, /Page 2 \| Grainline$/);
  assert.equal(metadata.openGraph.url, metadata.alternates.canonical);
  assert.equal(metadata.openGraph.title, metadata.title.absolute);
  assert.equal(metadata.twitter.title, metadata.title.absolute);
});
test("author pagination: an over-range request temporarily redirects before reading a misleading slice", async () => {
  const f = fixture();
  await assert.rejects(f.page("500"), error => error.kind === "temporary" && error.href === `${canonical}?page=2`);
  assert.equal(f.reads.length, 0);
});
test("author pagination: obsolete author slugs and over-range pages resolve in one temporary hop", async () => {
  const f = fixture();
  await assert.rejects(f.page("500", `${author.id}--old-name`), error => error.kind === "temporary" && error.href === `${canonical}?page=2`);
  assert.equal(f.redirects.length, 1); assert.equal(f.reads.length, 0);
});
test("author pagination: a normal second page shares its public count with metadata and keeps deterministic reads", async () => {
  const f = fixture(), metadata = await f.metadata("2"), tree = await f.page("2");
  assert.equal(f.counts.length, 1); assert.equal(f.projections.length, 1);
  assert.equal(f.reads.length, 1); assert.equal(f.reads[0].skip, 12); assert.equal(f.reads[0].take, 12);
  assert.deepEqual(f.reads[0].orderBy, [{ publishedAt: "desc" }, { id: "desc" }]);
  assert.deepEqual(f.counts[0].where.AND[1], { sellerProfileId: author.id });
  assert.deepEqual(f.reads[0].where.AND[1], { sellerProfileId: author.id });
  assert.equal(f.reads[0].where, f.counts[0].where, "count and slice retain the same visibility cutoff");
  assert.equal(f.counts[0].where.AND[0].status, "PUBLISHED");
  assert.equal(f.counts[0].where.AND[0].authorAccountActive, true);
  assert.deepEqual(f.counts[0].where.AND[0].OR, [
    { sellerProfileId: null }, { authorSellerPubliclyOrderable: true },
  ]);
  assert.equal(f.counts[0].where.AND[0].publishedAt.not, null);
  assert.ok(f.counts[0].where.AND[0].publishedAt.lte instanceof Date);
  assert.equal(metadata.alternates.canonical, `https://thegrainline.com${canonical}?page=2`);
  assert.ok(nodes(tree).some(node => node.type === "nav" && text(node).includes("Page 2 of 2")));
});
test("author pagination: a single-page author clamps metadata and redirects without adding page=1", async () => {
  const f = fixture({ total: 1 }), metadata = await f.metadata("500");
  assert.equal(metadata.alternates.canonical, `https://thegrainline.com${canonical}`);
  assert.doesNotMatch(metadata.title.absolute, /Page/);
  await assert.rejects(f.page("500"), error => error.kind === "temporary" && error.href === canonical);
});
test("author pagination: an author losing all public posts has no indexable metadata and retains page not-found", async () => {
  const f = fixture({ total: 0 });
  assert.deepEqual(await f.metadata("2"), { robots: { index: false, follow: true } });
  await assert.rejects(f.page("2"), error => error.kind === "not-found");
  assert.equal(f.counts.length, 1); assert.equal(f.reads.length, 0);
});
test("author pagination: blocked viewers still stop before count, post read or either canonical redirect", async () => {
  const f = fixture({ blocked: true });
  await assert.rejects(f.page("500", `${author.id}--old-name`), error => error.kind === "not-found");
  assert.equal(f.counts.length, 0); assert.equal(f.reads.length, 0);
  assert.deepEqual(f.redirects.map(item => item.kind), ["not-found"]);
});
test("author pagination: a canonical first page and malformed page retain ordinary first-page behavior", async () => {
  const f = fixture(), tree = await f.page("not-a-page"), metadata = await f.metadata("not-a-page");
  assert.equal(f.redirects.length, 0); assert.equal(f.reads[0].skip, 0);
  assert.equal(metadata.alternates.canonical, `https://thegrainline.com${canonical}`);
  assert.ok(nodes(tree).some(node => node.type === "nav" && text(node).includes("Page 1 of 2")));
});
test("author pagination: an ordinary renamed first-page slug retains its permanent canonical redirect", async () => {
  const f = fixture();
  await assert.rejects(f.page("1", `${author.id}--old-name`), error => error.kind === "permanent" && error.href === canonical);
  assert.equal(f.reads.length, 0);
});
test("author pagination: a page that becomes available in a new request is not pinned to an old count", async () => {
  const f = fixture({ total: 25 }), metadata = await f.metadata("3"); await f.page("3");
  assert.equal(metadata.alternates.canonical, `https://thegrainline.com${canonical}?page=3`);
  assert.equal(f.redirects.length, 0); assert.equal(f.reads[0].skip, 24);
});
test("author pagination: unavailable authors and invalid route IDs keep their existing denial behavior", async () => {
  const f = fixture({ visibleAuthor: null });
  assert.deepEqual(await f.metadata("1"), { robots: { index: false, follow: true } });
  await assert.rejects(f.page("1"), error => error.kind === "not-found"); assert.equal(f.counts.length, 0);
  const invalid = fixture(); assert.deepEqual(await invalid.metadata("1", "!"), {});
  await assert.rejects(invalid.page("1", "!"), error => error.kind === "not-found");
  assert.equal(invalid.projections.length, 0); assert.equal(invalid.reads.length, 0);
});
