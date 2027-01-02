import assert from "node:assert/strict";
import * as visibility from "../src/lib/blogVisibility.ts";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.BLOG_STATUS_FEEDBACK_SOURCE_ROOT ?? process.cwd();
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

// Actual page content, rendered form's bound action, guarded write and returned
// manager feedback. Auth/admission/Prisma/cache/redirect are explicit ports, not
// real account mutation, database races or Next navigation integration proof.
async function fixture(renderedStatus = "ARCHIVED", postFields = {}) {
  const session = { userId: "clerk-fixture" }, actor = { id: "author", role: "USER", banned: false, deletedAt: null };
  const state = { authorId: "author", status: renderedStatus, writeCount: 1, missing: false, allowed: true, missingActor: false };
  const writes = [], reads = [], invalidations = [], admissions = [];
  let searchInvalidations = 0;
  const loaded = loadWithStubs(resolve(root, "src/app/dashboard/blog/page.tsx"), {
    "react/jsx-runtime": jsx,
    "@/lib/blogVisibility": visibility,
    "next/link": { default: "link" },
    "next/navigation": { redirect: path => { const error = new Error("fixture redirect"); error.destination = path; throw error; } },
    "@clerk/nextjs/server": { auth: async () => session },
    "@/lib/userIdentityAccess": { userClerkGate: async () => state.missingActor ? null : actor },
    "@/lib/db": { prisma: { blogPost: {
      findUnique: async options => { reads.push(options); return state.missing ? null : { authorId: state.authorId, status: state.status }; },
      updateMany: async options => {
        writes.push(options);
        if (state.writeCount === 1) state.status = options.data.status;
        return { count: state.writeCount };
      },
      count: async () => 1,
      findMany: async ({ select }) => {
        const row = {
          id: "post", slug: "oak", title: "Oak story", status: state.status, type: "STANDARD",
          publishedAt: new Date("2026-12-01T00:00:00Z"), sellerProfileId: "shop",
          authorAccountActive: true, authorSellerPubliclyOrderable: true, ...postFields,
        };
        return [Object.fromEntries(Object.entries(row).filter(([key]) => select[key]))];
      },
    } } },
    "@/lib/ratelimit": { blogStatusRatelimit: "status-rate", safeRateLimit: async (...args) => { admissions.push(args); return { success: state.allowed }; } },
    "@/lib/queryParams": { parseBoundedPositiveIntParam: () => 1 },
    "@/lib/blog": { BLOG_TYPE_LABELS: { STANDARD: "Story" }, BLOG_TYPE_COLORS: { STANDARD: "" } },
    "@/components/ToastOnMount": { default: "toast-on-mount" },
    "next/cache": { revalidatePath: path => invalidations.push(path) },
    "@/lib/searchCache": { revalidateBlogSearchCaches: () => { searchInvalidations += 1; } },
  });
  async function manager(params = {}) {
    const shell = loaded.default({ searchParams: Promise.resolve(params) });
    const content = nodes(shell).find(node => typeof node.type === "function");
    assert.ok(content, "execute the actual manager content from the page's Suspense shell");
    return content.type(content.props);
  }
  const initial = await manager();
  const form = nodes(initial).find(node => node.type === "form");
  assert.ok(form?.props.action, "execute the actual bound status action from a rendered post card");
  return {
    state, session, actor, writes, reads, invalidations, admissions, initial,
    searchInvalidations: () => searchInvalidations,
    async submit() {
      try { await form.props.action(); assert.fail("status action must redirect"); }
      catch (error) { if (error.destination) return error.destination; throw error; }
    },
    async follow(destination) {
      const params = Object.fromEntries(new URL(destination, "https://fixture.local").searchParams);
      const tree = await manager(params), toasts = nodes(tree).filter(node => node.type === "toast-on-mount");
      return { tree, toasts };
    },
  };
}

for (const status of ["PUBLISHED", "DRAFT"]) {
  test(`stale Unarchive on an already ${status.toLowerCase()} post gives neutral current-state feedback without writing`, async () => {
    const f = await fixture(); f.state.status = status;
    const destination = await f.submit(), result = await f.follow(destination);
    assert.match(destination, /postAction=already-unarchived$/);
    assert.deepEqual(f.writes, []); assert.deepEqual(f.invalidations, []); assert.equal(f.searchInvalidations(), 0);
    assert.equal(f.state.status, status); assert.equal(result.toasts.length, 1);
    assert.equal(result.toasts[0].props.type, "info");
    assert.match(result.toasts[0].props.message, /no longer archived.*No changes were made/);
    assert.doesNotMatch(result.toasts[0].props.message, /restored as a draft/i);
    assert.equal(result.toasts[0].props.clearParam, "postAction");
    assert.ok(nodes(result.tree).some(node => node.type === "span" && text(node) === (status === "PUBLISHED" ? "Published" : "Draft")));
    const title = nodes(result.tree).find(node => node.type === "link" && text(node).includes("Oak story"));
    assert.equal(title.props.href, status === "PUBLISHED" ? "/blog/oak" : "/dashboard/blog/post/edit");
  });
}
test("ordinary Unarchive still performs exactly the guarded draft transition and reports that actual operation", async () => {
  const f = await fixture(), destination = await f.submit(), result = await f.follow(destination);
  assert.equal(destination, "/dashboard/blog?postAction=unarchived");
  assert.deepEqual(f.writes, [{ where: { id: "post", authorId: "author", status: "ARCHIVED" }, data: { status: "DRAFT" } }]);
  assert.deepEqual(f.invalidations, ["/dashboard/blog"]); assert.equal(f.searchInvalidations(), 1);
  assert.equal(result.toasts[0].props.message, "Post restored as a draft."); assert.equal(result.toasts[0].props.type, "success");
  assert.deepEqual(f.admissions, [["status-rate", "clerk-fixture"]]);
});
test("a competing change at the guarded Unarchive write remains a conflict, never false restoration feedback", async () => {
  const f = await fixture(); f.state.writeCount = 0;
  const destination = await f.submit(), result = await f.follow(destination);
  assert.equal(destination, "/dashboard/blog?postAction=conflict"); assert.equal(f.state.status, "ARCHIVED");
  assert.equal(f.writes.length, 1); assert.deepEqual(f.invalidations, []); assert.equal(f.searchInvalidations(), 0);
  assert.equal(result.toasts[0].props.type, "error"); assert.match(result.toasts[0].props.message, /changed before the update/);
});
for (const [name, arrange, destination, reads] of [
  ["expired session", f => { f.session.userId = null; }, "/sign-in", 0],
  ["rate refusal", f => { f.state.allowed = false; }, "/dashboard/blog?postAction=rate-limited", 0],
  ["missing account", f => { f.state.missingActor = true; }, "/sign-in", 0],
  ["banned account", f => { f.actor.banned = true; }, "/dashboard/blog?postAction=unavailable", 0],
  ["deleted account", f => { f.actor.deletedAt = new Date(); }, "/dashboard/blog?postAction=unavailable", 0],
  ["missing post", f => { f.state.missing = true; }, "/dashboard/blog?postAction=unavailable", 1],
  ["another author's post", f => { f.state.authorId = "someone-else"; }, "/dashboard/blog?postAction=unavailable", 1],
]) {
  test(`stale Unarchive retains ${name} refusal before status feedback or mutation`, async () => {
    const f = await fixture(); arrange(f);
    assert.equal(await f.submit(), destination); assert.equal(f.reads.length, reads);
    assert.deepEqual(f.writes, []); assert.deepEqual(f.invalidations, []); assert.equal(f.searchInvalidations(), 0);
  });
}
for (const status of ["DRAFT", "PUBLISHED"]) {
  test(`ordinary Archive of a ${status.toLowerCase()} post retains its guarded author/status write`, async () => {
    const f = await fixture(status), destination = await f.submit(), result = await f.follow(destination);
    assert.equal(destination, "/dashboard/blog?postAction=archived");
    assert.deepEqual(f.writes, [{ where: { id: "post", authorId: "author", status: { not: "ARCHIVED" } }, data: { status: "ARCHIVED" } }]);
    assert.equal(result.toasts[0].props.message, "Post archived."); assert.equal(result.toasts[0].props.type, "success");
    assert.equal(f.searchInvalidations(), 1);
  });
}
test("an already archived Archive remains idempotent and does not rewrite publication history", async () => {
  const f = await fixture("PUBLISHED"); f.state.status = "ARCHIVED";
  assert.equal(await f.submit(), "/dashboard/blog?postAction=archived");
  assert.deepEqual(f.writes, []); assert.deepEqual(f.invalidations, []); assert.equal(f.searchInvalidations(), 0);
});

test("a hidden post keeps Edit and Archive but neither link to its public page", async () => {
  for (const [fields, reason] of [
    [{ authorSellerPubliclyOrderable: false }, /shop.*orders/i],
    [{ authorAccountActive: false }, /account/i],
    [{ publishedAt: new Date("2099-10-10") }, /scheduled/i],
    [{ publishedAt: null }, /publish date/i],
  ]) {
    const f = await fixture("PUBLISHED", fields);
    const links = nodes(f.initial).filter(n => n.type === "link").map(n => n.props.href);
    assert.ok(!links.includes("/blog/oak"));
    assert.ok(links.includes("/dashboard/blog/post/edit"));
    assert.match(text(f.initial), reason);
    assert.doesNotMatch(text(f.initial), /Published Dec|View$/);
    assert.equal(f.writes.length, 0);
  }
});

test("reopening or having no linked shop restores both links without republishing", async () => {
  for (const fields of [{}, { sellerProfileId: null, authorSellerPubliclyOrderable: false }]) {
    const f = await fixture("PUBLISHED", fields);
    assert.equal(nodes(f.initial).filter(n => n.props?.href === "/blog/oak").length, 2);
    assert.match(text(f.initial), /Published/);
    assert.equal(f.writes.length, 0);
  }
});
