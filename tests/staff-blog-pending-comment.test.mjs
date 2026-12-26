import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  return node?.props ? [node, ...nodes(node.props.children)] : [];
}

class KnownRequestError extends Error {
  constructor(code) { super(code); this.code = code; }
}

// Run the actual two actions from the same rendered pending card. Filter
// matching and the no-row Prisma exception are synthetic, with no database.
async function card({ deleteFailure, auditFailure } = {}) {
  const audit = [], cleanup = [], refreshes = [], notifications = [];
  let comment = {
    id: "comment", approved: false, postId: "post", authorId: "author", body: "Pending text",
    createdAt: new Date("2026-12-21"), post: { slug: "article", title: "Article", authorId: "writer" },
  };
  const matches = where => comment && Object.entries(where).every(([key, value]) => comment[key] === value);
  const tx = { blogComment: {
    async updateMany({ where, data }) {
      if (!matches(where)) return { count: 0 };
      comment = { ...comment, ...data };
      return { count: 1 };
    },
    async delete({ where }) {
      if (deleteFailure) throw deleteFailure;
      if (!matches(where)) throw new KnownRequestError("P2025");
      const previous = comment;
      comment = null;
      return previous;
    },
  } };
  const actor = { id: "staff", role: "EMPLOYEE" };
  const Page = loadWithStubs(resolve("src/app/admin/blog/page.tsx"), {
    "@prisma/client": { Prisma: { PrismaClientKnownRequestError: KnownRequestError } },
    "@clerk/nextjs/server": { auth: () => ({ userId: "staff-auth" }) },
    "@/lib/adminPageAccess": { requireAdminPageAccess: () => actor },
    "@/lib/userIdentityAccess": { userClerkGate: () => actor },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/queryParams": { parseBoundedPositiveIntParam: () => 1 },
    "@/lib/userStaffAccess": { userStaffAdminLabels: () => [] },
    "@/lib/db": { prisma: {
      blogPost: { count: () => 0, findMany: () => [] },
      blogComment: { findMany: ({ where }) => matches(where) ? [comment] : [], findUnique: () => comment },
    } },
    "@/lib/dbUserContext": { withDbUserContext: (id, operation) => {
      assert.equal(id, actor.id);
      return operation(tx);
    } },
    "@/lib/audit": { logAdminActionOrThrow(entry) {
      assert.equal(entry.client, tx);
      if (auditFailure) throw auditFailure;
      audit.push(entry.action);
    } },
    "@/lib/notifications": { createNotification: ({ sourceId }) => notifications.push(sourceId) },
    "@/lib/notificationServiceAccess": { deleteBlogCommentNotificationServiceRows(client, id) {
      assert.equal(client, tx);
      cleanup.push(id);
    } },
    "next/cache": { revalidatePath: path => { refreshes.push(path); } },
    "./DeleteCommentButton": { default: "delete-slot" },
  }).default;
  const tree = nodes(await Page({}));
  const approve = tree.find(n => n.type === "form").props.action;
  const remove = tree.find(n => n.type === "delete-slot").props.action;
  return { approve, remove, current: () => comment, audit, cleanup, refreshes, notifications };
}

test("stale pending deletion leaves an approved comment and its notification intact", async () => {
  const f = await card();
  await f.approve();
  await f.remove();
  assert.equal(f.current()?.approved, true);
  assert.deepEqual(f.audit, ["APPROVE_BLOG_COMMENT"]);
  assert.deepEqual(f.notifications, ["comment"]);
  assert.deepEqual(f.cleanup, []);
  assert.deepEqual(f.refreshes, ["/admin/blog", "/admin/blog"]);
});

test("a pending deletion runs cleanup and audit once and refreshes on a repeated click", async () => {
  const f = await card();
  await f.remove();
  await f.remove();
  assert.equal(f.current(), null);
  assert.deepEqual(f.cleanup, ["comment"]);
  assert.deepEqual(f.audit, ["DELETE_BLOG_COMMENT"]);
  assert.deepEqual(f.refreshes, ["/admin/blog", "/admin/blog"]);
});

test("a stale approval after deletion refreshes without a second audit or notification", async () => {
  const f = await card();
  await f.remove();
  await f.approve();
  assert.equal(f.current(), null);
  assert.deepEqual(f.notifications, []);
  assert.deepEqual(f.audit, ["DELETE_BLOG_COMMENT"]);
  assert.deepEqual(f.refreshes, ["/admin/blog", "/admin/blog"]);
});

test("only a missing row from the delete itself is a stale decision", async () => {
  for (const input of [{ deleteFailure: new KnownRequestError("P2003") }, { auditFailure: new KnownRequestError("P2025") }]) {
    const f = await card(input);
    await assert.rejects(f.remove(), input.deleteFailure ?? input.auditFailure);
    assert.deepEqual(f.refreshes, []);
  }
});
