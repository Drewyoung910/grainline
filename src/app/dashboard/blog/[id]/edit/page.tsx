// src/app/dashboard/blog/[id]/edit/page.tsx
import { redirect, notFound } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import { BLOG_BODY_MAX_CHARS, blogFeaturedSelectionError, calculateReadingTime } from "@/lib/blog";
import { BlogPostType } from "@prisma/client";
import BlogPostForm from "@/components/BlogPostForm";
import { normalizeBlogCoverImageUrl, normalizeBlogVideoUrl } from "@/lib/blogInput";
import { syncBlogPostDirectUploadReferences } from "@/lib/directUploadLifecycle";
import { sanitizeText, truncateText } from "@/lib/sanitize";
import { normalizeTags } from "@/lib/tags";
import { revalidateBlogSearchCaches } from "@/lib/searchCache";
import { captureProfanityFlag } from "@/lib/profanityTelemetry";
import { parseUpdateBlogStatus } from "@/lib/blogStatusInput";
import { fanOutBlogPostToFollowers } from "@/lib/followerBlogNotifications";
import { sellerOwnerBlogEditor } from "@/lib/sellerProfileOwnerAccess";
import { listingsWithCovers, verifiedBlogFeaturedListingIds } from "@/lib/blogFeaturedListingAccess";
import type { Metadata } from "next";

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function EditBlogPostPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");

  const me = await userClerkGate(prisma, userId);
  if (!me) redirect("/sign-in");
  if (me.banned || me.deletedAt) redirect("/dashboard");

  const post = await prisma.blogPost.findUnique({
    where: { id },
      select: {
        id: true, slug: true, title: true, body: true, excerpt: true,
        materialDisclosure: true,
        metaDescription: true, coverImageUrl: true, videoUrl: true,
      type: true, status: true, tags: true, featuredListingIds: true,
      authorId: true, updatedAt: true,
    },
  });
  if (!post || post.authorId !== me.id) return notFound();

  const openedAt = post.updatedAt.getTime();
  const isStaff = me.role === "EMPLOYEE" || me.role === "ADMIN";

  const seller = await sellerOwnerBlogEditor(me.id);

  async function updateBlogPost(_prevState: unknown, formData: FormData) {
    "use server";
    const { userId: uid } = await auth();
    if (!uid) redirect("/sign-in");
    const author = await userClerkGate(prisma, uid);
    if (!author) redirect("/sign-in");
    if (author.banned || author.deletedAt) return { ok: false, error: "Account is suspended." };

    const existing = await prisma.blogPost.findUnique({
      where: { id },
      select: {
        authorId: true,
        status: true,
        publishedAt: true,
        slug: true,
        sellerProfileId: true,
        coverImageUrl: true,
        updatedAt: true,
      },
    });
    if (!existing || existing.authorId !== author.id) return { ok: false, error: "Post not found." };

    if (existing.updatedAt.getTime() !== openedAt) {
      return { ok: false, error: "This post changed after you opened it. Copy your edits before reloading the latest version." };
    }

    const isStaffUser = author.role === "EMPLOYEE" || author.role === "ADMIN";

    // Refuse rather than silently cut: a cut body loses the article's ending
    // with no warning, and the form keeps the draft on an error.
    const fullTitle = sanitizeText(String(formData.get("title") ?? "").trim());
    const fullBody = sanitizeText(String(formData.get("body") ?? "").trim());
    if (Array.from(fullTitle).length > 200) {
      return { ok: false, error: "The title is over 200 characters. Shorten it and save again." };
    }
    if (Array.from(fullBody).length > BLOG_BODY_MAX_CHARS) {
      return {
        ok: false,
        error: `The post is over ${BLOG_BODY_MAX_CHARS.toLocaleString("en-US")} characters. Shorten it or split it into two posts, then save again.`,
      };
    }
    const title = truncateText(fullTitle, 200);
    const body = truncateText(fullBody, BLOG_BODY_MAX_CHARS);
    const materialDisclosure =
      truncateText(sanitizeText(String(formData.get("materialDisclosure") ?? "").trim()), 500) || null;
    const excerpt = truncateText(sanitizeText(String(formData.get("excerpt") ?? "").trim()), 200) || null;
    const metaDescription = truncateText(sanitizeText(String(formData.get("metaDescription") ?? "").trim()), 160) || null;
    let coverImageUrl: string | null = null;
    let videoUrl: string | null = null;
    try {
      coverImageUrl = await normalizeBlogCoverImageUrl(formData.get("coverImageUrl"), uid, existing.coverImageUrl, author.id);
      videoUrl = normalizeBlogVideoUrl(formData.get("videoUrl"));
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "One of the media URLs is invalid.",
      };
    }
    const type = (formData.get("type") as BlogPostType) ?? "STANDARD";
    const newStatus = parseUpdateBlogStatus(formData.get("status"));
    if (!newStatus) return { ok: false, error: "That blog status is not available." };
    const tagsRaw = String(formData.get("tags") ?? "").trim();
    const tags = tagsRaw ? normalizeTags(tagsRaw.split(",")) : [];
    const featuredListingIds = formData.getAll("featuredListingIds").map(String).filter(Boolean);
    const selectionError = blogFeaturedSelectionError(featuredListingIds);
    if (selectionError) return { ok: false, error: selectionError };

    if (!title || !body) return { ok: false, error: "Title and body are required." };

    const { containsProfanity } = await import("@/lib/profanity");
    const profCheck = containsProfanity(`${title} ${excerpt ?? ""} ${materialDisclosure ?? ""} ${body} ${tags.join(" ")}`);
    if (profCheck.flagged) {
      captureProfanityFlag({
        source: "blog_update",
        matchCount: profCheck.matches.length,
        extra: { clerkUserId: uid, postId: id, status: newStatus },
      });
      if (newStatus === "PUBLISHED") {
        return { ok: false, error: "This post needs edits before it can be published." };
      }
    }

    const allowedTypes: BlogPostType[] = isStaffUser
      ? Object.values(BlogPostType)
      : ["STANDARD", "BEHIND_THE_BUILD"];
    if (!allowedTypes.includes(type)) return { ok: false, error: "That blog post type is not available for this account." };

    const readingTimeMinutes = calculateReadingTime(body);
    const verifiedFeaturedListingIds = await verifiedBlogFeaturedListingIds({
      actorUserId: author.id,
      isStaff: isStaffUser,
      listingIds: featuredListingIds,
    });
    if (verifiedFeaturedListingIds.length !== new Set(featuredListingIds).size) {
      return { ok: false, error: "A selected listing is no longer available. Remove it from the selection and try again." };
    }

    // `publishedAt` is the first-publication timestamp. Keep it when a post is
    // archived/drafted so re-publishing cannot look like a brand-new post.
    const transitioningToPublished = newStatus === "PUBLISHED" && existing.status !== "PUBLISHED";
    const isFirstPublish = transitioningToPublished && existing.publishedAt === null;
    let publishedAt: Date | null | undefined = undefined;
    if (transitioningToPublished) {
      // The 3-a-day publishing allowance is charged on a post's first
      // publication only (a new draft doesn't charge it). Putting an
      // already-published post back up is a status change, budgeted like
      // Archive and Unarchive.
      const { safeRateLimit, blogCreateRatelimit, blogStatusRatelimit } = await import("@/lib/ratelimit");
      const { success: rlOk } = await safeRateLimit(
        isFirstPublish ? blogCreateRatelimit : blogStatusRatelimit,
        author.id,
      );
      if (!rlOk) {
        return {
          ok: false,
          error: isFirstPublish
            ? "You can publish up to 3 blog posts per day."
            : "Too many status changes. Try again in a few minutes.",
        };
      }
      if (isFirstPublish) {
        publishedAt = new Date();
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const claimed = await tx.blogPost.updateMany({
        where: {
          id,
          authorId: author.id,
          status: existing.status,
          updatedAt: existing.updatedAt,
        },
        data: {
          title,
          body,
          materialDisclosure,
          excerpt,
          metaDescription,
          coverImageUrl,
          videoUrl,
          type,
          status: newStatus,
          tags,
          featuredListingIds: verifiedFeaturedListingIds,
          readingTimeMinutes,
          ...(publishedAt !== undefined ? { publishedAt } : {}),
        },
      });
      if (claimed.count === 0) return null;
      await syncBlogPostDirectUploadReferences({
        client: tx,
        userId: author.id,
        blogPostId: id,
      });
      return tx.blogPost.findUnique({
        where: { id },
        select: { id: true, slug: true, sellerProfileId: true },
      });
    });
    if (!updated) return { ok: false, error: "Post changed while saving. Refresh and try again." };

    if (existing.status === "PUBLISHED" || newStatus === "PUBLISHED") {
      revalidateBlogSearchCaches();
    }

    // Notify followers only on the first-ever publish, not on archive/republish.
    const publishedSellerProfileId = updated.sellerProfileId;
    if (isFirstPublish && publishedSellerProfileId) {
      after(async () => {
        try {
          await fanOutBlogPostToFollowers({
            postId: updated.id,
            sellerProfileId: publishedSellerProfileId,
          });
        } catch (error) {
          Sentry.captureException(error, {
            level: "warning",
            tags: { source: "blog_update_follower_notification" },
            extra: { postId: id, sellerProfileId: publishedSellerProfileId },
          });
        }
      });
    }

    redirect("/dashboard/blog");
  }

  return (
    <main className="max-w-3xl mx-auto p-8">
      <h1 className="font-display page-title mb-6">Edit Post</h1>
      <BlogPostForm
        action={updateBlogPost}
        isStaff={isStaff}
        allowArchive
        listings={seller ? await listingsWithCovers(me.id, seller.listings) : []}
        submitLabel="Save changes"
        defaultValues={{
          title: post.title,
          type: post.type,
          coverImageUrl: post.coverImageUrl ?? "",
          videoUrl: post.videoUrl ?? "",
          body: post.body,
          materialDisclosure: post.materialDisclosure ?? "",
          excerpt: post.excerpt ?? "",
          metaDescription: post.metaDescription ?? "",
          tags: post.tags.join(", "),
          featuredListingIds: post.featuredListingIds,
          status: post.status,
          slug: post.slug,
        }}
      />
    </main>
  );
}
