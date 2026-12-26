import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import test from "node:test";
import { Prisma } from "@prisma/client";
import sanitizeHtml from "sanitize-html";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.BLOG_ALLOWANCE_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
const blog = loadWithStubs(source("src/lib/blog.ts"));
const normalization = loadWithStubs(source("src/lib/textNormalization.ts"));
const sanitize = loadWithStubs(source("src/lib/sanitize.ts"), { "sanitize-html": { default: sanitizeHtml }, "./textNormalization.ts": normalization });
const statuses = { DRAFT: "DRAFT", PUBLISHED: "PUBLISHED", ARCHIVED: "ARCHIVED" };
const types = Object.fromEntries(["STANDARD", "BEHIND_THE_BUILD", "MAKER_SPOTLIGHT", "GIFT_GUIDE", "WOOD_EDUCATION"].map(value => [value, value]));
const ids = Array.from({ length: 7 }, (_, index) => `listing-${index + 1}`);
const ATTEMPT = "rl:blog_create_attempt", PUBLISH = "rl:blog_create", DRAFT = "rl:blog_draft";
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}

// Execute actual limiter configuration, safeRateLimit and its fail-closed/key
// policy. An in-memory admission port replaces Upstash/Redis, not its network,
// rolling-window timing, distributed concurrency or actual account state.
function limiterFixture() {
  const calls = [], unavailable = new Set(), spent = new Map(), logs = [];
  class Limiter {
    static slidingWindow(cap, window) { return { cap, window }; }
    constructor(options) { this.options = options; }
    async limit(key) {
      const { prefix, limiter } = this.options;
      calls.push({ prefix, key });
      if (unavailable.has(prefix)) throw new Error("fixture provider unavailable");
      const budget = `${prefix}:${key}`, count = (spent.get(budget) ?? 0) + 1;
      spent.set(budget, count);
      return { success: count <= limiter.cap, reset: 123456789 };
    }
  }
  const policy = loadWithStubs(source("src/lib/ratelimitPolicy.ts"), {
    "node:crypto": { createHash }, "./serverErrorLogger.ts": { logServerError: (...args) => logs.push(args) },
  });
  const loaded = loadWithStubs(source("src/lib/ratelimit.ts"), {
    "@upstash/ratelimit": { Ratelimit: Limiter }, "@upstash/redis": { Redis: class {} },
    "@/lib/env": { requiredProductionEnv: () => "fixture-not-a-credential" }, "@/lib/ratelimitPolicy": policy,
  });
  return { loaded, calls, logs, unavailable, count: prefix => calls.filter(call => call.prefix === prefix).length };
}

// Actual nested create action, field/media normalizers, featured-ID authority
// and limiter code; DB, media verification, auth, profanity verdicts, upload
// sync, cache invalidation and after() scheduling are explicit non-live ports.
function uniqueError(meta) {
  return new Prisma.PrismaClientKnownRequestError("fixture unique conflict", {
    code: "P2002", clientVersion: Prisma.prismaVersion.client, meta,
  });
}
function adapterConflict(fields) {
  return uniqueError({
    modelName: "BlogPost",
    driverAdapterError: {
      name: "DriverAdapterError",
      cause: { originalCode: "23505", kind: "UniqueConstraintViolation", constraint: { fields } },
    },
  });
}
async function fixture({
  role = "USER", missingSellerAtSubmit = false, writeFailure = false, collisions = 0,
  collision = uniqueError({ target: ["slug"] }), syncFailure, occupied = 0,
} = {}) {
  const rates = limiterFixture(), writes = [], slugReads = [], mediaReads = [], featuredReads = [], scheduled = [];
  const session = { userId: "fixture-clerk" }, actor = { id: "actor", role, banned: false, deletedAt: null };
  let sellerReads = 0;
  const attemptedSlugs = [];
  const media = loadWithStubs(source("src/lib/blogInput.ts"), {
    "@/lib/sanitize": sanitize, "@/lib/textLength": loadWithStubs(source("src/lib/textLength.ts")),
    "@/lib/blogVideo": loadWithStubs(source("src/lib/blogVideo.ts")),
    "@/lib/uploadRules": loadWithStubs(source("src/lib/uploadRules.ts")),
    "@/lib/uploadPersistenceVerification": { verifyFirstPartyMediaUrlForPersistence: async args => { mediaReads.push(args); return { ok: false }; } },
  });
  const authority = loadWithStubs(source("src/lib/blogFeaturedListingAccess.ts"), {
    "@/lib/blog": blog, "@prisma/client": { ListingStatus: { ACTIVE: "ACTIVE" } },
    "@/lib/listingOwnerAccess": { listingOwnerSummaryRows: async (...args) => { featuredReads.push(args); return ids.map(id => ({ id, photos: [] })); } },
    "@/lib/listingPublicCatalogAccess": { listingPublicCatalogPage: async (...args) => { featuredReads.push(args); return { listings: ids.map(id => ({ id })) }; } },
  });
  async function transaction(callback) {
    const post = await callback({ blogPost: { create: async ({ data }) => {
      attemptedSlugs.push(data.slug);
      if (writeFailure) throw new Error("fixture storage offline");
      if (attemptedSlugs.length <= collisions) throw collision;
      return { id: `post-${writes.length}`, ...data };
    } } });
    writes.push(post);
    return post;
  }
  const signal = href => { throw Object.assign(new Error("redirect"), { redirect: href }); };
  const loaded = loadWithStubs(source("src/app/dashboard/blog/new/page.tsx"), {
    "react/jsx-runtime": jsx, "next/navigation": { redirect: signal },
    "@clerk/nextjs/server": { auth: async () => session },
    "@/lib/userIdentityAccess": { userClerkGate: async () => actor },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerBlogEditor: async () => {
      sellerReads += 1;
      return missingSellerAtSubmit && sellerReads > 1 ? null : { sellerProfileId: "seller", listings: ids.map(id => ({ id, title: id })) };
    } },
    "@prisma/client": { BlogPostType: types, BlogAuthorType: { MAKER: "MAKER", STAFF: "STAFF" }, Prisma },
    "@/lib/blog": blog, "@/lib/sanitize": sanitize, "@/lib/blogInput": media,
    "@/lib/tags": loadWithStubs(source("src/lib/tags.ts"), { "./textNormalization.ts": normalization }),
    "@/lib/blogStatusInput": loadWithStubs(source("src/lib/blogStatusInput.ts"), { "@prisma/client": { BlogPostStatus: statuses } }),
    "@/components/BlogPostForm": { default: "blog-form" }, "@/lib/ratelimit": rates.loaded,
    "@/lib/profanity": { containsProfanity: value => ({ flagged: value.includes("fixture-flagged-content"), matches: [] }) },
    "@/lib/profanityTelemetry": { captureProfanityFlag: () => {} },
    "@/lib/blogFeaturedListingAccess": authority,
    "@/lib/db": { prisma: {
      blogPost: { findUnique: async options => {
        slugReads.push(options);
        return slugReads.length <= occupied ? { id: "taken" } : null;
      } },
      $transaction: transaction,
    } },
    "@/lib/directUploadLifecycle": { syncBlogPostDirectUploadReferences: async () => { if (syncFailure) throw syncFailure; } },
    "@/lib/searchCache": { revalidateBlogSearchCaches: () => {} },
    "next/server": { after: callback => scheduled.push(callback) },
  });
  const tree = await loaded.default(), action = nodes(tree).find(node => node.type === "blog-form").props.action;
  featuredReads.length = 0; // the editor's cover photos; only what saving reads is counted below
  return {
    rates, writes, slugReads, mediaReads, featuredReads, scheduled, session, actor,
    attemptedSlugs, createAttempts: () => attemptedSlugs.length,
    async submit(overrides = {}) {
      const data = new FormData(), values = { title: "Oak build", body: "An oak build story", type: "STANDARD", status: "PUBLISHED", ...overrides };
      for (const [key, value] of Object.entries(values)) {
        if (Array.isArray(value)) for (const item of value) data.append(key, item);
        else data.set(key, value);
      }
      try { return await action(null, data); } catch (error) { if (error.redirect) return { redirect: error.redirect }; throw error; }
    },
  };
}

for (const [name, overrides, message] of [
  ["long body", { body: "x".repeat(50_001) }, /50,000 characters/],
  ["long title", { title: "x".repeat(201) }, /200 characters/],
  ["long disclosure", { materialDisclosure: "½" + "x".repeat(499) }, /disclosure.*500/i],
  ["long excerpt", { excerpt: "½" + "x".repeat(199) }, /excerpt.*200/i],
  ["long meta description", { metaDescription: "½" + "x".repeat(159) }, /meta description.*160/i],
  ["empty title after sanitizing", { title: "<b> </b>" }, /Title and body are required/],
  ["empty body", { body: " " }, /Title and body are required/],
  ["unsupported video", { videoUrl: "https://example.com/movie" }, /valid YouTube or Vimeo/],
  ["unverified cover", { coverImageUrl: "https://example.com/cover.jpg" }, /uploaded Grainline image/],
  ["unavailable maker type", { type: "GIFT_GUIDE" }, /not available for this account/],
  ["publish-time content refusal", { body: "fixture-flagged-content" }, /needs edits/],
]) {
  test(`blog allowance: ${name} refusal does not spend daily publication capacity`, async () => {
    const f = await fixture(), result = await f.submit(overrides);
    assert.equal(result.ok, false); assert.match(result.error, message);
    assert.equal(f.rates.count(PUBLISH), 0, "a field refusal must not spend a daily admission");
    assert.equal(f.rates.count(ATTEMPT), 1); assert.equal(f.writes.length, 0); assert.equal(f.slugReads.length, 0);
  });
}
test("blog allowance: three overlong refusals leave the corrected article publishable", async () => {
  const f = await fixture();
  for (let index = 0; index < 3; index += 1) assert.match((await f.submit({ body: "x".repeat(50_001) })).error, /50,000/);
  assert.deepEqual(await f.submit(), { redirect: "/dashboard/blog" });
  assert.equal(f.writes.length, 1); assert.equal(f.rates.count(PUBLISH), 1); assert.equal(f.rates.count(ATTEMPT), 4);
});
test("blog allowance: valid publication remains capped at three and stops before slug probing on denial", async () => {
  const f = await fixture();
  for (let index = 0; index < 3; index += 1) assert.deepEqual(await f.submit(), { redirect: "/dashboard/blog" });
  assert.match((await f.submit()).error, /publish up to 3 blog posts/);
  assert.equal(f.writes.length, 3); assert.equal(f.slugReads.length, 3);
  assert.equal(f.rates.count(PUBLISH), 4); assert.equal(f.rates.count(DRAFT), 0);
});
test("blog allowance: draft validation uses attempts but not the daily draft or publishing admission", async () => {
  const f = await fixture(), result = await f.submit({ status: "DRAFT", body: " " });
  assert.match(result.error, /Title and body/);
  assert.equal(f.rates.count(DRAFT), 0); assert.equal(f.rates.count(PUBLISH), 0); assert.equal(f.rates.count(ATTEMPT), 1);
});
test("blog allowance: twenty drafts and three publications retain separate existing daily budgets", async () => {
  const f = await fixture();
  for (let index = 0; index < 20; index += 1) assert.deepEqual(await f.submit({ status: "DRAFT" }), { redirect: "/dashboard/blog" });
  assert.match((await f.submit({ status: "DRAFT" })).error, /a lot of drafts/);
  for (let index = 0; index < 3; index += 1) assert.deepEqual(await f.submit(), { redirect: "/dashboard/blog" });
  assert.match((await f.submit()).error, /publish up to 3/);
  assert.equal(f.writes.length, 23); assert.equal(f.rates.count(DRAFT), 21); assert.equal(f.rates.count(PUBLISH), 4);
});
test("blog allowance: attempt exhaustion rejects before media, eligibility, slug or daily admission work", async () => {
  const f = await fixture();
  for (let index = 0; index < 60; index += 1) assert.match((await f.submit({ body: "" })).error, /Title and body/);
  const result = await f.submit({ coverImageUrl: "https://example.com/not-read.jpg", featuredListingIds: [ids[0]] });
  assert.match(result.error, /Too many save attempts/);
  assert.equal(f.rates.count(ATTEMPT), 61); assert.equal(f.rates.count(PUBLISH), 0);
  assert.equal(f.mediaReads.length, 0); assert.equal(f.featuredReads.length, 0); assert.equal(f.slugReads.length, 0); assert.equal(f.writes.length, 0);
});
for (const prefix of [ATTEMPT, PUBLISH, DRAFT]) {
  test(`blog allowance: ${prefix} service failure stays closed without blaming the user's quota`, async () => {
    const f = await fixture(); f.rates.unavailable.add(prefix);
    const result = await f.submit({ status: prefix === DRAFT ? "DRAFT" : "PUBLISHED" });
    assert.equal(result.ok, false); assert.match(result.error, /temporarily unavailable/);
    assert.doesNotMatch(result.error, /Too many|up to 3|a lot of drafts/);
    assert.equal(f.writes.length, 0); assert.equal(f.slugReads.length, 0); assert.equal(f.rates.logs.length, 1);
  });
}
test("blog allowance: one daily admission covers bounded slug collision retries", async () => {
  const f = await fixture({ collisions: 2 });
  assert.deepEqual(await f.submit(), { redirect: "/dashboard/blog" });
  assert.equal(f.createAttempts(), 3); assert.equal(f.writes.length, 1); assert.equal(f.rates.count(PUBLISH), 1);
});
test("blog allowance: adapter slug conflicts retry new transactions with one admission and one fanout", async () => {
  const f = await fixture({ collisions: 2, collision: adapterConflict(["slug"]) });
  assert.deepEqual(await f.submit(), { redirect: "/dashboard/blog" });
  assert.deepEqual(f.attemptedSlugs, ["oak-build", "oak-build-2", "oak-build-3"]);
  assert.equal(f.rates.count(PUBLISH), 1);
  assert.equal(f.writes.length, 1);
  assert.equal(f.scheduled.length, 1);
});
test("blog allowance: only a slug conflict from creating the post can retry", async () => {
  for (const collision of [
    adapterConflict(["id"]), adapterConflict(["id", "slug"]), adapterConflict(undefined),
    uniqueError({ target: ["id"] }), uniqueError({ modelName: "Other", target: ["slug"] }),
  ]) {
    const f = await fixture({ collisions: 1, collision });
    await assert.rejects(f.submit(), error => error === collision);
    assert.equal(f.createAttempts(), 1);
    assert.equal(f.writes.length, 0);
  }
  const syncFailure = adapterConflict(["slug"]);
  const f = await fixture({ syncFailure });
  await assert.rejects(f.submit(), error => error === syncFailure);
  assert.equal(f.createAttempts(), 1);
  assert.equal(f.writes.length, 0);
  assert.equal(f.scheduled.length, 0);
});
test("blog allowance: retries stop at five creates or the last suffix, whichever comes first", async () => {
  for (const [occupied, attempts] of [[0, 5], [99, 1], [100, 0]]) {
    const f = await fixture({ occupied, collisions: 6, collision: adapterConflict(["slug"]) });
    assert.match((await f.submit()).error, /unique blog slug/);
    assert.equal(f.createAttempts(), attempts);
    assert.equal(f.slugReads.length, Math.min(100, occupied + 1));
    if (occupied === 99) assert.deepEqual(f.attemptedSlugs, ["oak-build-100"]);
    assert.equal(f.rates.count(PUBLISH), 1);
    assert.equal(f.writes.length, 0);
    assert.equal(f.scheduled.length, 0);
  }
});
test("blog allowance: a storage failure remains an admission, without a new quota refund/replay protocol", async () => {
  const f = await fixture({ writeFailure: true });
  await assert.rejects(f.submit(), /fixture storage offline/);
  assert.equal(f.rates.count(PUBLISH), 1); assert.equal(f.writes.length, 0);
});
test("blog allowance: a maker profile disappearing before submission does not spend publication capacity", async () => {
  const f = await fixture({ missingSellerAtSubmit: true }), result = await f.submit();
  assert.match(result.error, /Create a maker profile/); assert.equal(f.rates.count(PUBLISH), 0); assert.equal(f.writes.length, 0);
});
test("blog allowance: over-cap featured selections refuse before daily admission", async () => {
  const f = await fixture(), result = await f.submit({ featuredListingIds: ids });
  assert.equal(result.ok, false); assert.match(result.error, /Choose up to 6/);
  assert.equal(f.rates.count(PUBLISH), 0); assert.equal(f.featuredReads.length, 0); assert.equal(f.writes.length, 0);
});
test("blog allowance: staff publication uses the same validation/budget and retains staff author identity", async () => {
  const f = await fixture({ role: "ADMIN" });
  assert.deepEqual(await f.submit({ type: "GIFT_GUIDE", featuredListingIds: ids.slice(0, 6) }), { redirect: "/dashboard/blog" });
  assert.equal(f.rates.count(PUBLISH), 1); assert.equal(f.writes[0].authorType, "STAFF");
  assert.equal(f.writes[0].authorId, "actor"); assert.equal(f.writes[0].sellerProfileId, null);
  assert.deepEqual(f.writes[0].featuredListingIds, ids.slice(0, 6));
});
test("blog allowance: missing session and inactive account still stop before any limiter or post write", async () => {
  const signedOut = await fixture(); signedOut.session.userId = null;
  assert.deepEqual(await signedOut.submit(), { redirect: "/sign-in" });
  assert.equal(signedOut.rates.calls.length, 0); assert.equal(signedOut.writes.length, 0);
  const inactive = await fixture(); inactive.actor.banned = true;
  assert.match((await inactive.submit()).error, /Account is suspended/);
  assert.equal(inactive.rates.calls.length, 0); assert.equal(inactive.writes.length, 0);
});
test("blog allowance: limiter configuration keeps attempts separate without changing daily limits or key hashing", async () => {
  const f = await fixture(), { loaded } = f.rates;
  assert.deepEqual(loaded.blogCreateAttemptRatelimit?.options.limiter, { cap: 60, window: "60 m" });
  assert.deepEqual(loaded.blogCreateRatelimit.options.limiter, { cap: 3, window: "24 h" });
  assert.deepEqual(loaded.blogDraftRatelimit.options.limiter, { cap: 20, window: "24 h" });
  await f.submit();
  assert.deepEqual(f.rates.calls.map(call => call.prefix), [ATTEMPT, PUBLISH]);
  assert.ok(f.rates.calls.every(call => /^sha256:[a-f0-9]{64}$/.test(call.key)));
  assert.equal(f.rates.calls[0].key, f.rates.calls[1].key);
});
