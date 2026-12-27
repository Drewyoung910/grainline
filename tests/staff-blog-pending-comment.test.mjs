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
async function card({ deleteFailure, auditFailure, commentId = "comment", approvalCount = 1 } = {}) {
  const audit = [], cleanup = [], refreshes = [], notifications = [];
  const updates = [];
  let comment = {
    id: commentId, approved: false, postId: "post", authorId: "author", body: "Pending text",
    createdAt: new Date("2026-12-21"), post: { slug: "article", title: "Article", authorId: "writer" },
  };
  const matches = where => comment && Object.entries(where).every(([key, value]) => comment[key] === value);
  const tx = { blogComment: {
    async updateMany({ where, data }) {
      updates.push(where);
      if (!matches(where)) return { count: 0 };
      comment = { ...comment, ...data };
      return { count: approvalCount };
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
    "@/lib/dbUserContext": { withDbUserContext: async (id, operation) => {
      assert.equal(id, actor.id);
      const before = comment;
      try { return await operation(tx); }
      catch (error) { comment = before; throw error; }
    } },
    "@/lib/audit": { logAdminActionOrThrow(entry) {
      assert.equal(entry.client, tx);
      assert.equal(entry.targetId, commentId);
      assert.equal(entry.adminId, actor.id);
      assert.equal(entry.targetType, "BLOG_COMMENT");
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
  return { approve, remove, updates, current: () => comment, audit, cleanup, refreshes, notifications };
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

test("approval requires a nonblank text identifier before the pending update", async () => {
  for (const commentId of [null, 123, "", "  "]) {
    const f = await card({ commentId });
    await f.approve();
    assert.deepEqual(f.updates, []);
    assert.equal(f.current().approved, false);
    assert.deepEqual(f.audit, []);
    assert.deepEqual(f.notifications, []);
  }
});

test("an unexpected approval count or failed audit aborts the same transaction", async () => {
  for (const input of [{ approvalCount: 2 }, { auditFailure: new Error("Audit unavailable") }]) {
    const f = await card(input);
    await assert.rejects(f.approve(), input.auditFailure ?? /approval count/i);
    assert.equal(f.current().approved, false);
    assert.deepEqual(f.audit, []);
    assert.deepEqual(f.notifications, []);
    assert.deepEqual(f.refreshes, []);
  }
});

test("a repeated approval audits and notifies only once", async () => {
  const f = await card();
  await f.approve();
  await f.approve();
  assert.equal(f.current().approved, true);
  assert.deepEqual(f.audit, ["APPROVE_BLOG_COMMENT"]);
  assert.deepEqual(f.notifications, ["comment"]);
  assert.deepEqual(f.refreshes, ["/admin/blog", "/admin/blog"]);
});
