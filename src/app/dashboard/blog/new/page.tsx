// src/app/dashboard/blog/new/page.tsx
import { redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import { BLOG_BODY_MAX_CHARS, blogFeaturedSelectionError, generateSlug, calculateReadingTime } from "@/lib/blog";
import { BlogPostType, BlogAuthorType, Prisma } from "@prisma/client";
import BlogPostForm from "@/components/BlogPostForm";
import { normalizeBlogCoverImageUrl, normalizeBlogVideoUrl } from "@/lib/blogInput";
import { syncBlogPostDirectUploadReferences } from "@/lib/directUploadLifecycle";
import { sanitizeText, truncateText } from "@/lib/sanitize";
import { normalizeTags } from "@/lib/tags";
import { revalidateBlogSearchCaches } from "@/lib/searchCache";
import { captureProfanityFlag } from "@/lib/profanityTelemetry";
import { parseCreateBlogStatus } from "@/lib/blogStatusInput";
import { fanOutBlogPostToFollowers } from "@/lib/followerBlogNotifications";
import { sellerOwnerBlogEditor } from "@/lib/sellerProfileOwnerAccess";
import { listingsWithCovers, verifiedBlogFeaturedListingIds } from "@/lib/blogFeaturedListingAccess";
import type { Metadata } from "next";

export const metadata: Metadata = { robots: { index: false, follow: false } };

function isBlogSlugCollision(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") return false;
  if (error.meta?.modelName !== undefined && error.meta.modelName !== "BlogPost") return false;

  // The PostgreSQL adapter reports the fields on the driver error. Older
  // clients put them in target. An unidentified unique conflict must surface.
  const adapter = error.meta?.driverAdapterError as {
    cause?: { kind?: unknown; constraint?: { fields?: unknown } };
  } | undefined;
  const fields = error.meta?.target ?? (adapter?.cause?.kind === "UniqueConstraintViolation"
    ? adapter.cause.constraint?.fields
    : undefined);
  return Array.isArray(fields) && fields.length === 1 && fields[0] === "slug";
}

export default async function NewBlogPostPage() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/blog/new");

  const me = await userClerkGate(prisma, userId);
  if (!me) redirect("/sign-in");
  if (me.banned || me.deletedAt) redirect("/dashboard");

  const isStaff = me.role === "EMPLOYEE" || me.role === "ADMIN";

  // For makers: fetch their seller profile + listings for featured listing checkboxes
  const seller = await sellerOwnerBlogEditor(me.id);
  if (!isStaff && !seller) redirect("/dashboard");

  async function createBlogPost(_prevState: unknown, formData: FormData) {
    "use server";
    const { userId: uid } = await auth();
    if (!uid) redirect("/sign-in");
    const author = await userClerkGate(prisma, uid);
    if (!author) redirect("/sign-in");
    if (author.banned || author.deletedAt) return { ok: false, error: "Account is suspended." };

    const isStaffUser = author.role === "EMPLOYEE" || author.role === "ADMIN";

    const { safeRateLimit, blogCreateAttemptRatelimit, blogCreateRatelimit, blogDraftRatelimit } = await import("@/lib/ratelimit");
    const attemptLimit = await safeRateLimit(blogCreateAttemptRatelimit, author.id);
    if (!attemptLimit.success) {
      return {
        ok: false,
        error: attemptLimit.unavailable
          ? "Saving is temporarily unavailable. Please try again shortly."
          : "Too many save attempts. Try again in a few minutes.",
      };
    }

    const status = parseCreateBlogStatus(formData.get("status"));
    if (!status) return { ok: false, error: "That blog status is not available." };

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
      coverImageUrl = await normalizeBlogCoverImageUrl(formData.get("coverImageUrl"), uid, undefined, author.id);
      videoUrl = normalizeBlogVideoUrl(formData.get("videoUrl"));
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "One of the media URLs is invalid.",
      };
    }
    const type = (formData.get("type") as BlogPostType) ?? "STANDARD";
    const tagsRaw = String(formData.get("tags") ?? "").trim();
    const tags = tagsRaw ? normalizeTags(tagsRaw.split(",")) : [];
    const featuredListingIds = formData.getAll("featuredListingIds").map(String).filter(Boolean);
    const selectionError = blogFeaturedSelectionError(featuredListingIds);
    if (selectionError) return { ok: false, error: selectionError };

    if (!title || !body) return { ok: false, error: "Title and body are required." };

    // Profanity check. Drafts may be saved for editing, but public posts fail closed.
    const { containsProfanity } = await import("@/lib/profanity");
    const profCheck = containsProfanity(`${title} ${excerpt ?? ""} ${materialDisclosure ?? ""} ${body} ${tags.join(" ")}`);
    if (profCheck.flagged) {
      captureProfanityFlag({
        source: "blog_create",
        matchCount: profCheck.matches.length,
        extra: { clerkUserId: uid, status },
      });
      if (status === "PUBLISHED") {
        return { ok: false, error: "This post needs edits before it can be published." };
      }
    }

    // Validate type
    const allowedTypes: BlogPostType[] = isStaffUser
      ? Object.values(BlogPostType)
      : ["STANDARD", "BEHIND_THE_BUILD"];
    if (!allowedTypes.includes(type)) return { ok: false, error: "That blog post type is not available for this account." };

    const sellerForAuthor = !isStaffUser
      ? await sellerOwnerBlogEditor(author.id)
      : null;
    if (!isStaffUser && !sellerForAuthor) {
      return { ok: false, error: "Create a maker profile before publishing blog posts." };
    }
    const sellerProfileId = sellerForAuthor?.sellerProfileId ?? null;
    const verifiedFeaturedListingIds = await verifiedBlogFeaturedListingIds({
      actorUserId: author.id,
      isStaff: isStaffUser,
      listingIds: featuredListingIds,
    });

    // Field/media/type refusals do not spend a daily admission. Keep it before
    // slug probing and the write, including all collision retries. Publishing
    // an existing draft still uses Edit's first-publication allowance.
    const dailyLimit = await safeRateLimit(
      status === "PUBLISHED" ? blogCreateRatelimit : blogDraftRatelimit,
      author.id,
    );
    if (!dailyLimit.success) {
      return {
        ok: false,
        error: dailyLimit.unavailable
          ? "Saving is temporarily unavailable. Please try again shortly."
          : status === "PUBLISHED"
            ? "You can publish up to 3 blog posts per day."
            : "You've started a lot of drafts today. Try again tomorrow.",
      };
    }

    // Generate unique slug
    let baseSlug = generateSlug(title);
    if (!baseSlug) baseSlug = "post";
    let slug = baseSlug;
    let attempt = 2;
    while (await prisma.blogPost.findUnique({ where: { slug }, select: { id: true } })) {
      if (attempt > 100) return { ok: false, error: "Could not generate a unique blog slug." };
      slug = `${baseSlug}-${attempt++}`;
    }

    const readingTimeMinutes = calculateReadingTime(body);
    const authorType: BlogAuthorType = isStaffUser ? "STAFF" : "MAKER";

    let newPost;
    for (let createAttempt = 0; createAttempt < 5; createAttempt += 1) {
      let creatingPost = false;
      try {
        newPost = await prisma.$transaction(async (tx) => {
          creatingPost = true;
          const created = await tx.blogPost.create({
            data: {
              slug,
              title,
              body,
              materialDisclosure,
              excerpt,
              metaDescription,
              coverImageUrl,
              videoUrl,
              type,
              status,
              tags,
              featuredListingIds: verifiedFeaturedListingIds,
              readingTimeMinutes,
              authorType,
              authorId: author.id,
              sellerProfileId,
              publishedAt: status === "PUBLISHED" ? new Date() : null,
            },
          });
          creatingPost = false;
          await syncBlogPostDirectUploadReferences({
            client: tx,
            userId: author.id,
            blogPostId: created.id,
            requireAllTracked: Boolean(coverImageUrl),
          });
          return created;
        });
        break;
      } catch (error) {
        if (creatingPost && isBlogSlugCollision(error)) {
          if (attempt > 100) return { ok: false, error: "Could not generate a unique blog slug." };
          slug = `${baseSlug}-${attempt++}`;
          continue;
        }
        throw error;
      }
    }
    if (!newPost) return { ok: false, error: "Could not generate a unique blog slug." };

    if (status === "PUBLISHED") {
      revalidateBlogSearchCaches();
    }

    // Notify followers of makers when a new post is published
    if (status === "PUBLISHED" && sellerProfileId) {
      after(async () => {
        try {
          await fanOutBlogPostToFollowers({ postId: newPost.id, sellerProfileId });
        } catch (error) {
          Sentry.captureException(error, {
            level: "warning",
            tags: { source: "blog_create_follower_notification" },
            extra: { postId: newPost.id, sellerProfileId },
          });
        }
      });
    }

    redirect("/dashboard/blog");
  }

  return (
    <main className="mx-auto max-w-3xl space-y-6 px-4 py-8 sm:px-8">
      <div>
        <h1 className="font-display page-title">New Blog Post</h1>
        <p className="mt-1 text-sm text-neutral-500">
          Share build notes, project stories, and educational posts with buyers.
        </p>
      </div>
      <section className="card-section p-6">
        <BlogPostForm
          action={createBlogPost}
          isStaff={isStaff}
          listings={seller ? await listingsWithCovers(me.id, seller.listings) : []}
          submitLabel="Create Post"
        />
      </section>
    </main>
  );
}
