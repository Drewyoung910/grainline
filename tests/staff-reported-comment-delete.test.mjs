import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

class KnownRequestError extends Error {
  constructor(code) { super(code); this.code = code; }
}

function desk({ allowed = true, staff = { id: "staff", role: "EMPLOYEE" }, auditFailure, missing = false } = {}) {
  const log = [];
  let comment = missing ? null : { id: "c1", approved: true, postId: "post", authorId: "author" };
  const tx = { blogComment: { async delete({ where }) {
    if (!comment || Object.entries(where).some(([key, value]) => comment[key] !== value)) throw new KnownRequestError("P2025");
    const gone = comment;
    comment = null;
    log.push("delete");
    return gone;
  } } };
  const { deleteReportedBlogComment: remove } = loadWithStubs("src/app/admin/reports/actions.ts", {
    "@prisma/client": { Prisma: { PrismaClientKnownRequestError: KnownRequestError } },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ratelimit": { safeRateLimit: async () => { log.push("limit"); return { success: allowed }; } },
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => { log.push("access"); return staff; } },
    "@/lib/dbUserContext": { withDbUserContext: async (id, work) => {
      assert.equal(id, "staff");
      const before = comment;
      try { return await work(tx); } catch (error) { comment = before; throw error; }
    } },
    "@/lib/notificationServiceAccess": { deleteBlogCommentNotificationServiceRows: async (client, id) => {
      assert.equal(client, tx);
      assert.equal(comment, null, "the database only clears alerts for a comment that is already gone");
      log.push("alerts " + id);
    } },
    "@/lib/audit": { logAdminActionOrThrow: async entry => {
      if (auditFailure) throw new Error("audit");
      assert.equal(entry.client, tx);
      assert.deepEqual([entry.action, entry.targetId, entry.metadata], ["DELETE_BLOG_COMMENT", "c1", { postId: "post", authorId: "author" }]);
      log.push("audit");
    } },
    "next/cache": { revalidatePath: path => log.push(path) },
  });
  return { remove, log, current: () => comment };
}

test("staff delete a published comment with its alerts and an audit row", async () => {
  const f = desk();
  assert.deepEqual(await f.remove("c1"), { ok: true });
  assert.equal(f.current(), null);
  assert.deepEqual(f.log, ["limit", "access", "delete", "alerts c1", "audit", "/admin/reports"]);
});

test("a second reviewer sees the finished state instead of an error", async () => {
  const f = desk({ missing: true });
  assert.deepEqual(await f.remove("c1"), { ok: true });
  assert.deepEqual(f.log, ["limit", "access", "/admin/reports"]);
});

test("a failed audit keeps the comment and says so", async () => {
  const f = desk({ auditFailure: true });
  const result = await f.remove("c1");
  assert.equal(result.ok, false);
  assert.match(result.error, /wasn't deleted/);
  assert.equal(f.current()?.id, "c1");
});

test("nothing is read or deleted without an allowance, a current PIN or a real ID", async () => {
  for (const [options, id, pattern] of [
    [{ allowed: false }, "c1", /Too many/], [{ staff: null }, "c1", /PIN/],
    [{}, "", /isn't available/], [{}, { id: "c1" }, /isn't available/],
  ]) {
    const f = desk(options);
    const result = await f.remove(id);
    assert.equal(result.ok, false);
    assert.match(result.error, pattern);
    assert.equal(f.current()?.id, "c1");
  }
});

async function reportCard(comments) {
  const Page = loadWithStubs(resolve("src/app/admin/reports/page.tsx"), {
    "next/link": { default: "a" },
    "@/components/ActionForm": { default: ({ children }) => children },
    "@/components/BlogStatusButton": { default: ({ children, confirm }) => `[${children}|${confirm}]` },
    "@/components/admin/ResolveReportButton": { ResolveReportButton: () => "Resolve" },
    "@/components/LocalDate": { default: () => "today" },
    "@/components/icons": { ChevronRight: () => null },
    "@/lib/sanitize": { truncateText: value => value },
    "./actions": { deleteReportedBlogComment() {} },
    "@/lib/adminPageAccess": { requireAdminPageAccess: () => ({ id: "staff", role: "EMPLOYEE" }) },
    "@/lib/userStaffAccess": { userStaffAdminLabels: () => [], userStaffReportLabels: () => [] },
    "@/lib/db": { prisma: { blogComment: { findMany: () => comments } } },
    "@/lib/userReportAccess": {
      userReportStaffOpenCount: () => 1,
      userReportStaffTopReporters: () => [],
      userReportStaffOpenPage: () => [{
        id: "report", reporterId: "a", reportedId: "b", reason: "OTHER", targetType: "BLOG_COMMENT", targetId: "c1",
        details: "", createdAt: new Date("2027-01-02"),
      }],
    },
  }).default;
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
}

test("the report card offers deletion only while the comment exists", async () => {
  const post = { slug: "story", status: "PUBLISHED", publishedAt: new Date("2026-12-01") };
  const html = await reportCard([{ id: "c1", body: "Rude text", post }]);
  assert.match(html, /Rude text/);
  assert.match(html, /\[Delete comment\|Delete this comment from the story\?/);
  const gone = await reportCard([]);
  assert.doesNotMatch(gone, /Delete comment/);
  assert.match(gone, /This comment has been deleted/);
});
