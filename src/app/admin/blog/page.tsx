// src/app/admin/blog/page.tsx
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import { BLOG_TYPE_LABELS, BLOG_TYPE_COLORS } from "@/lib/blog";
import { createNotification } from "@/lib/notifications";
import { logAdminActionOrThrow } from "@/lib/audit";
import { truncateText } from "@/lib/sanitize";
import { adminActionRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import AdminPinGate from "@/components/AdminPinGate";
import { NOTIFICATION_SOURCE_TYPES } from "@/lib/notificationSources";
import { withDbUserContext } from "@/lib/dbUserContext";
import { deleteBlogCommentNotificationServiceRows } from "@/lib/notificationServiceAccess";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { userStaffAdminLabels } from "@/lib/userStaffAccess";
import DeleteCommentButton from "./DeleteCommentButton";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";

async function requireAdmin() {
  const { userId } = await auth();
  if (!userId) redirect("/");
  const { success } = await safeRateLimit(adminActionRatelimit, userId);
  if (!success) redirect("/");
  const me = await userClerkGate(prisma, userId);
  if (!me || me.banned || me.deletedAt || (me.role !== "EMPLOYEE" && me.role !== "ADMIN")) redirect("/");
  return me;
}

async function approveComment(commentId: string) {
  "use server";
  const me = await requireAdmin();
  if (typeof commentId !== "string" || !commentId.trim()) return revalidatePath("/admin/blog");
  const approved = await withDbUserContext(me.id, async (tx) => {
    const result = await tx.blogComment.updateMany({
      where: { id: commentId, approved: false },
      data: { approved: true },
    });
    if (result.count === 0) return result;
    if (result.count !== 1) throw new Error("Unexpected blog comment approval count");
    await logAdminActionOrThrow({
      client: tx,
      adminId: me.id,
      action: "APPROVE_BLOG_COMMENT",
      targetType: "BLOG_COMMENT",
      targetId: commentId,
    });
    return result;
  });
  if (approved.count !== 1) return revalidatePath("/admin/blog");

  // Send notification now that the comment is approved
  try {
    const comment = await prisma.blogComment.findUnique({
      where: { id: commentId },
      select: {
        body: true,
        parentId: true,
        authorId: true,
        post: { select: { slug: true, title: true, authorId: true } },
      },
    });
    if (comment) {
      const [commenter] = await userStaffAdminLabels(getOrderStaffReadClient(), {
        actorId: me.id,
        userIds: [comment.authorId],
      });
      const commenterName = commenter?.name ?? "Someone";
      if (comment.parentId) {
        // Reply — notify the parent comment author
        const parent = await prisma.blogComment.findUnique({
          where: { id: comment.parentId },
          select: { authorId: true },
        });
        if (parent && parent.authorId !== comment.authorId) {
          await createNotification({
            userId: parent.authorId,
            type: "BLOG_COMMENT_REPLY",
            title: `${commenterName} replied to your comment`,
            body: truncateText(comment.body, 60),
            link: `/blog/${comment.post.slug}#comment-${commentId}`,
            dedupScope: commentId,
            sourceType: NOTIFICATION_SOURCE_TYPES.BLOG_COMMENT,
            sourceId: commentId,
            relatedUserId: comment.authorId,
          });
        }
      } else {
        // Top-level comment — notify the post author
        if (comment.post.authorId && comment.post.authorId !== comment.authorId) {
          await createNotification({
            userId: comment.post.authorId,
            type: "NEW_BLOG_COMMENT",
            title: `${commenterName} commented on your post`,
            body: truncateText(comment.body, 60),
            link: `/blog/${comment.post.slug}#comment-${commentId}`,
            dedupScope: commentId,
            sourceType: NOTIFICATION_SOURCE_TYPES.BLOG_COMMENT,
            sourceId: commentId,
            relatedUserId: comment.authorId,
          });
        }
      }
    }
  } catch (error) {
    Sentry.captureException(error, {
      level: "warning",
      tags: { source: "admin_blog_comment_approval_notification" },
      extra: { commentId },
    });
  }

  revalidatePath("/admin/blog");
}

async function deleteComment(commentId: string) {
  "use server";
  const me = await requireAdmin();
  await withDbUserContext(me.id, async (tx) => {
    // This action belongs to the pending queue. Another reviewer may
    // already have approved or removed this comment.
    const deleted = await tx.blogComment.delete({
      where: { id: commentId, approved: false },
      select: {
        id: true,
        postId: true,
        authorId: true,
      },
    }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") return null;
      throw error;
    });
    if (!deleted) return;
    await deleteBlogCommentNotificationServiceRows(tx, deleted.id);
    await logAdminActionOrThrow({
      client: tx,
      adminId: me.id,
      action: "DELETE_BLOG_COMMENT",
      targetType: "BLOG_COMMENT",
      targetId: deleted.id,
      metadata: { postId: deleted.postId, authorId: deleted.authorId },
    });
  });
  revalidatePath("/admin/blog");
}

// The admin menu's Blog badge counts every unapproved comment; this queue shows
// the oldest PENDING_COMMENT_LIMIT, so the heading says when more are waiting.
const PENDING_COMMENT_LIMIT = 30;

const ADMIN_POSTS_PAGE_SIZE = 50;

export default async function AdminBlogPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string }>;
}) {
  const staff = await requireAdminPageAccess();
  if (!staff) return <AdminPinGate />;
  const totalPosts = await prisma.blogPost.count();
  const postPages = Math.max(1, Math.ceil(totalPosts / ADMIN_POSTS_PAGE_SIZE));
  const postPage = Math.min(parseBoundedPositiveIntParam((await searchParams)?.page, 1, 1000), postPages);
  const posts = await prisma.blogPost.findMany({
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    skip: (postPage - 1) * ADMIN_POSTS_PAGE_SIZE,
    take: ADMIN_POSTS_PAGE_SIZE,
    select: {
      id: true, slug: true, title: true, type: true, status: true,
      publishedAt: true, authorId: true,
      _count: { select: { comments: { where: { approved: false } } } },
    },
  });

  const pendingCommentRows = await prisma.blogComment.findMany({
    where: { approved: false },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: PENDING_COMMENT_LIMIT + 1,
    select: {
      id: true, body: true, createdAt: true,
      authorId: true,
      post: { select: { title: true, slug: true } },
    },
  });
  const pendingCommentQueueFull = pendingCommentRows.length > PENDING_COMMENT_LIMIT;
  const pendingComments = pendingCommentRows.slice(0, PENDING_COMMENT_LIMIT);
  const commentAuthorLabels = await userStaffAdminLabels(getOrderStaffReadClient(), {
    actorId: staff.id,
    userIds: [
      ...pendingComments.map((comment) => comment.authorId),
      ...posts.map((post) => post.authorId).filter((id): id is string => Boolean(id)),
    ],
  });
  const commentAuthorById = new Map(commentAuthorLabels.map((label) => [label.id, label]));

  const now = new Date();

  // A PUBLISHED post still 404s publicly while it is scheduled or its author
  // account is deleted, so those rows get a reason instead of a dead View link.
  function postViewControl(post: {
    slug: string;
    status: string;
    publishedAt: Date | null;
    authorId: string | null;
  }) {
    if (post.status !== "PUBLISHED") return null;
    const notPublicReason = !post.publishedAt
      ? "Not public: no publish date"
      : post.publishedAt > now
        ? "Not public: scheduled"
        : post.authorId && commentAuthorById.get(post.authorId)?.deletedAt
          ? "Not public: author deleted"
          : null;
    if (notPublicReason) {
      return <span className="text-xs text-neutral-500">{notPublicReason}</span>;
    }
    return (
      <Link href={`/blog/${post.slug}`} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm">
        View
      </Link>
    );
  }

  const STATUS_COLORS: Record<string, string> = {
    DRAFT: "bg-neutral-100 text-neutral-600",
    PUBLISHED: "bg-green-100 text-green-800",
    ARCHIVED: "bg-stone-100 text-stone-600",
  };

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-semibold">Blog</h1>
      </div>

      {/* Pending comments */}
      {pendingComments.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold mb-3">
            Pending Comments
            <span className="ml-2 inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
              {pendingCommentQueueFull ? `${PENDING_COMMENT_LIMIT}+` : pendingComments.length}
            </span>
          </h2>
          {pendingCommentQueueFull && (
            <p className="-mt-1 mb-3 text-sm text-neutral-500">
              Showing the oldest {PENDING_COMMENT_LIMIT}. The Blog badge in the admin menu shows the full
              count; approve or delete these to load more.
            </p>
          )}
          <div className="space-y-3">
            {pendingComments.map((c) => (
              <div key={c.id} className="card-section p-4 space-y-2">
                <div className="flex items-start justify-between gap-4">
                  <div className="text-xs text-neutral-500">
                    <span className="font-medium text-neutral-700">
                      {commentAuthorById.get(c.authorId)?.name ?? commentAuthorById.get(c.authorId)?.email ?? "Unknown"}
                    </span>
                    {" on "}
                    <Link href={`/blog/${c.post.slug}`} target="_blank" rel="noopener noreferrer" className="underline">
                      {c.post.title}
                    </Link>
                    {" · "}
                    {new Date(c.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                  </div>
                  <div className="flex gap-2 shrink-0">
                    <form action={approveComment.bind(null, c.id)}>
                      <button type="submit" className="btn btn-success btn-sm">
                        Approve
                      </button>
                    </form>
                    <DeleteCommentButton action={deleteComment.bind(null, c.id)} />
                  </div>
                </div>
                <p className="text-sm text-neutral-700 whitespace-pre-wrap">{c.body}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* All posts */}
      <section>
        <h2 className="text-lg font-semibold mb-3">All Posts ({totalPosts})</h2>
        {posts.length === 0 ? (
          <div className="card-section p-8 text-neutral-500 text-sm">No posts yet.</div>
        ) : (
          <ul className="divide-y border rounded-xl overflow-hidden">
            {posts.map((p) => (
              <li key={p.id} className="flex items-center gap-4 px-4 py-3 bg-white hover:bg-neutral-50">
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 mb-0.5">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${BLOG_TYPE_COLORS[p.type]}`}>
                      {BLOG_TYPE_LABELS[p.type]}
                    </span>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_COLORS[p.status] ?? ""}`}>
                      {p.status.charAt(0) + p.status.slice(1).toLowerCase()}
                    </span>
                    {p._count.comments > 0 && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                        {p._count.comments} pending
                      </span>
                    )}
                  </div>
                  <div className="font-medium truncate">{p.title}</div>
                  <div className="text-xs text-neutral-500">
                    by {p.authorId
                      ? commentAuthorById.get(p.authorId)?.name ?? commentAuthorById.get(p.authorId)?.email ?? "Former author"
                      : "Former author"}
                    {p.publishedAt && ` · ${new Date(p.publishedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`}
                  </div>
                </div>
                <div className="flex gap-2 shrink-0">
                  {postViewControl(p)}
                </div>
              </li>
            ))}
          </ul>
        )}
        {postPages > 1 && (
          <nav aria-label="Post pages" className="mt-4 flex items-center justify-center gap-3 text-sm">
            {postPage > 1 && (
              <Link href={`/admin/blog?page=${postPage - 1}`} className="btn btn-secondary btn-sm">Newer</Link>
            )}
            <span className="text-neutral-500">Page {postPage} of {postPages}</span>
            {postPage < postPages && (
              <Link href={`/admin/blog?page=${postPage + 1}`} className="btn btn-secondary btn-sm">Older</Link>
            )}
          </nav>
        )}
      </section>
    </div>
  );
}
