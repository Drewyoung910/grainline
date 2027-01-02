// src/app/dashboard/blog/page.tsx
import { redirect } from "next/navigation";
import Link from "next/link";
import { Plus } from "@/components/icons";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import { revalidatePath } from "next/cache";
import { publishedPostHiddenReason } from "@/lib/blogVisibility";
import { BLOG_TYPE_LABELS, BLOG_TYPE_COLORS } from "@/lib/blog";
import BlogStatusButton from "@/components/BlogStatusButton";
import ToastOnMount from "@/components/ToastOnMount";
import { blogStatusRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { revalidateBlogSearchCaches } from "@/lib/searchCache";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { BlogManagerSkeleton } from "@/components/SellerRouteSkeletons";
import { Suspense } from "react";
import type { Metadata } from "next";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

export const metadata: Metadata = { robots: { index: false, follow: false } };
const PAGE_SIZE = 20;

async function archivePost(postId: string) {
  "use server";
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { success } = await safeRateLimit(blogStatusRatelimit, userId);
  if (!success) redirect("/dashboard/blog?postAction=rate-limited");
  const me = await userClerkGate(prisma, userId);
  if (!me) redirect("/sign-in");
  if (me.banned || me.deletedAt) redirect("/dashboard/blog?postAction=unavailable");

  const post = await prisma.blogPost.findUnique({ where: { id: postId }, select: { authorId: true, status: true } });
  if (!post || post.authorId !== me.id) redirect("/dashboard/blog?postAction=unavailable");
  if (post.status === "ARCHIVED") redirect("/dashboard/blog?postAction=archived");

  const archived = await prisma.blogPost.updateMany({
    where: { id: postId, authorId: me.id, status: { not: "ARCHIVED" } },
    data: { status: "ARCHIVED" },
  });
  if (archived.count !== 1) redirect("/dashboard/blog?postAction=conflict");
  revalidatePath("/dashboard/blog");
  revalidateBlogSearchCaches();
  redirect("/dashboard/blog?postAction=archived");
}

async function unarchivePost(postId: string) {
  "use server";
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { success } = await safeRateLimit(blogStatusRatelimit, userId);
  if (!success) redirect("/dashboard/blog?postAction=rate-limited");
  const me = await userClerkGate(prisma, userId);
  if (!me) redirect("/sign-in");
  if (me.banned || me.deletedAt) redirect("/dashboard/blog?postAction=unavailable");

  const post = await prisma.blogPost.findUnique({
    where: { id: postId },
    select: { authorId: true, status: true },
  });
  if (!post || post.authorId !== me.id) redirect("/dashboard/blog?postAction=unavailable");
  if (post.status !== "ARCHIVED") redirect("/dashboard/blog?postAction=already-unarchived");

  const unarchived = await prisma.blogPost.updateMany({
    where: { id: postId, authorId: me.id, status: "ARCHIVED" },
    // Restoring to draft keeps publication explicit and ensures every future
    // publish runs through the current moderation and rate-limit gates.
    data: { status: "DRAFT" },
  });
  if (unarchived.count !== 1) redirect("/dashboard/blog?postAction=conflict");
  revalidatePath("/dashboard/blog");
  revalidateBlogSearchCaches();
  redirect("/dashboard/blog?postAction=unarchived");
}

export default function DashboardBlogPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string; postAction?: string }>;
}) {
  return (
    <Suspense fallback={<BlogManagerSkeleton />}>
      <DashboardBlogContent searchParams={searchParams} />
    </Suspense>
  );
}

async function DashboardBlogContent({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string; postAction?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/blog");
  const params = searchParams ? await searchParams : {};

  const me = await userClerkGate(prisma, userId);
  if (!me) redirect("/sign-in");

  const requestedPage = parseBoundedPositiveIntParam(params.page, 1, 1000);
  const totalPosts = await prisma.blogPost.count({ where: { authorId: me.id } });
  const totalPages = Math.max(1, Math.ceil(totalPosts / PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages);

  const posts = await prisma.blogPost.findMany({
    where: { authorId: me.id },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    select: {
      id: true, slug: true, title: true, type: true, status: true,
      publishedAt: true, readingTimeMinutes: true,
      authorAccountActive: true, sellerProfileId: true, authorSellerPubliclyOrderable: true,
    },
  });

  const now = new Date();
  const cards = posts.map(post => ({
    ...post,
    hiddenReason: post.status === "PUBLISHED" ? publishedPostHiddenReason(post, now) : null,
  }));

  const STATUS_COLORS: Record<string, string> = {
    DRAFT: "bg-neutral-100 text-neutral-600",
    PUBLISHED: "bg-green-100 text-green-800",
    ARCHIVED: "bg-stone-100 text-stone-600",
  };

  return (
    <main className="max-w-7xl mx-auto p-8">
      {params.postAction === "archived" && (
        <ToastOnMount message="Post archived." type="success" clearParam="postAction" />
      )}
      {params.postAction === "unarchived" && (
        <ToastOnMount message="Post restored as a draft." type="success" clearParam="postAction" />
      )}
      {params.postAction === "already-unarchived" && (
        <ToastOnMount
          message="That post is no longer archived. No changes were made."
          type="info"
          clearParam="postAction"
        />
      )}
      {params.postAction === "rate-limited" && (
        <ToastOnMount
          message="Too many post changes. Please wait a moment and try again."
          type="error"
          clearParam="postAction"
        />
      )}
      {params.postAction === "unavailable" && (
        <ToastOnMount
          message="That post is no longer available."
          type="error"
          clearParam="postAction"
        />
      )}
      {params.postAction === "conflict" && (
        <ToastOnMount
          message="That post changed before the update completed. Please try again."
          type="error"
          clearParam="postAction"
        />
      )}
      <WorkspacePageHeader
        title="Blog"
        description={me.role === "EMPLOYEE" || me.role === "ADMIN" ? "Staff posts" : "Stories from your workshop."}
        actions={
          <Link href="/dashboard/blog/new" className="btn btn-primary btn-sm gap-1.5">
            <Plus size={16} />
            New post
          </Link>
        }
      />

      {posts.length === 0 ? (
        <div className="card-section p-10 text-center text-neutral-500">
          No posts yet.{" "}
          <Link href="/dashboard/blog/new" className="underline text-neutral-700">
            Write your first post
          </Link>
        </div>
      ) : (
        <ul className="divide-y divide-neutral-100 card-section">
          {cards.map((p) => (
            <li key={p.id} className="flex flex-col items-stretch gap-3 bg-white px-4 py-3 hover:bg-neutral-50 sm:flex-row sm:items-center sm:gap-4">
              <Link
                href={p.status === "PUBLISHED" && !p.hiddenReason ? `/blog/${p.slug}` : `/dashboard/blog/${p.id}/edit`}
                className="flex-1 min-w-0 rounded-md focus:outline-none focus:ring-2 focus:ring-neutral-300"
              >
                <div className="flex flex-wrap items-center gap-2 mb-0.5">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${BLOG_TYPE_COLORS[p.type]}`}>
                    {BLOG_TYPE_LABELS[p.type]}
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${p.hiddenReason ? STATUS_COLORS.DRAFT : STATUS_COLORS[p.status]}`}>
                    {p.hiddenReason ? "Not public" : p.status.charAt(0) + p.status.slice(1).toLowerCase()}
                  </span>
                </div>
                <div className="font-medium truncate">{p.title}</div>
                <div className="text-xs text-neutral-500 mt-0.5">
                  {p.hiddenReason ?? (p.status === "PUBLISHED" && p.publishedAt
                    ? `Published ${new Date(p.publishedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Chicago" })}`
                    : p.publishedAt
                      ? `Not visible now · first published ${new Date(p.publishedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Chicago" })}`
                      : "Not published yet")}
                  {p.readingTimeMinutes ? ` · ${p.readingTimeMinutes} min read` : ""}
                </div>
              </Link>
              <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto sm:shrink-0">
                {p.status === "PUBLISHED" && !p.hiddenReason && (
                  <Link
                    href={`/blog/${p.slug}`}
                    className="btn btn-secondary btn-sm justify-center pointer-coarse:min-h-11"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    View
                  </Link>
                )}
                <Link
                  href={`/dashboard/blog/${p.id}/edit`}
                  className="btn btn-secondary btn-sm justify-center pointer-coarse:min-h-11"
                >
                  Edit
                </Link>
                {p.status === "ARCHIVED" ? (
                  <form action={unarchivePost.bind(null, p.id)}>
                    <BlogStatusButton
                      confirm="Unarchive this post?"
                      pendingLabel="Unarchiving…"
                      className="btn btn-secondary btn-sm justify-center pointer-coarse:min-h-11"
                    >
                      Unarchive
                    </BlogStatusButton>
                  </form>
                ) : (
                  <form action={archivePost.bind(null, p.id)}>
                    <BlogStatusButton
                      confirm="Archive this post?"
                      pendingLabel="Archiving…"
                      className="btn btn-secondary btn-sm justify-center pointer-coarse:min-h-11"
                    >
                      Archive
                    </BlogStatusButton>
                  </form>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {totalPages > 1 && (
        <div className="mt-8 flex items-center justify-center gap-4">
          {page > 1 && (
            <Link
              href={`/dashboard/blog?page=${page - 1}`}
              className="btn btn-secondary btn-sm"
            >
              Previous
            </Link>
          )}
          <span className="text-sm text-neutral-600">
            Page {page} of {totalPages}
          </span>
          {page < totalPages && (
            <Link
              href={`/dashboard/blog?page=${page + 1}`}
              className="btn btn-secondary btn-sm"
            >
              Next
            </Link>
          )}
        </div>
      )}
    </main>
  );
}
