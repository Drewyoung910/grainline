// src/app/api/blog/[slug]/comments/route.ts
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { userClerkGate, userIdByClerkId } from "@/lib/userIdentityAccess";
import { auth } from "@clerk/nextjs/server";
import { blogCommentRatelimit, getIP, safeRateLimit, rateLimitResponse, searchRatelimit } from "@/lib/ratelimit";
import { containsProfanity } from "@/lib/profanity";
import { captureProfanityFlag } from "@/lib/profanityTelemetry";
import { sanitizeText } from "@/lib/sanitize";
import { codePointLength } from "@/lib/textLength";
import { publicBlogPostWhere } from "@/lib/blogVisibility";
import {
  BLOG_NESTED_REPLY_COMMENT_LIMIT,
  BLOG_REPLY_COMMENT_LIMIT,
  TOP_LEVEL_BLOG_COMMENT_LIMIT,
} from "@/lib/blogCommentLimits";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { publicReviewerName } from "@/lib/reviewAuthorPrivacy";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { getBlockedUserIdsFor } from "@/lib/blocks";
import { z } from "zod";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";

const AUTHOR_SNAPSHOT_SELECT = {
  authorId: true,
  authorName: true,
  authorImageUrl: true,
  authorSellerProfilePresent: true,
  authorSellerAvatarUrl: true,
} as const;

const CommentSchema = z.object({
  body: z.string().min(1).max(2000),
  parentId: z.string().min(1).optional(),
});

const BLOG_COMMENT_BODY_MAX_BYTES = 24 * 1024;

export const runtime = "nodejs";

function visibleBlogCommentWhere(blockedUserIds: string[]) {
  return {
    approved: true,
    authorAccountActive: true,
    ...(blockedUserIds.length > 0 ? { authorId: { notIn: blockedUserIds } } : {}),
  };
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const { slug } = await params;

  const { success, reset } = await safeRateLimit(searchRatelimit, getIP(req));
  if (!success) return privateResponse(rateLimitResponse(reset, "Too many comment reads."));

  const post = await prisma.blogPost.findFirst({
    where: publicBlogPostWhere({ slug }),
    select: { id: true, authorId: true },
  });
  if (!post) return privateJson({ comments: [] });

  const { userId } = await auth();
  let blockedUserIds: string[] = [];
  if (userId) {
    const me = await userIdByClerkId(prisma, userId);
    if (me) {
      blockedUserIds = [...await getBlockedUserIdsFor(me.id)];
      if (post.authorId && blockedUserIds.includes(post.authorId)) {
        return privateJson({ comments: [] });
      }
    }
  }

  const commentVisibilityWhere = visibleBlogCommentWhere(blockedUserIds);

  const comments = await prisma.blogComment.findMany({
    where: { ...commentVisibilityWhere, postId: post.id, parentId: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: TOP_LEVEL_BLOG_COMMENT_LIMIT,
    select: {
      id: true,
      body: true,
      createdAt: true,
      ...AUTHOR_SNAPSHOT_SELECT,
      replies: {
        where: commentVisibilityWhere,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: BLOG_REPLY_COMMENT_LIMIT,
        select: {
          id: true,
          body: true,
          createdAt: true,
          ...AUTHOR_SNAPSHOT_SELECT,
          replies: {
            where: commentVisibilityWhere,
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: BLOG_NESTED_REPLY_COMMENT_LIMIT,
            select: {
              id: true,
              body: true,
              createdAt: true,
              ...AUTHOR_SNAPSHOT_SELECT,
            },
          },
        },
      },
    },
  });

  function authorFromSnapshot(row: {
    authorId: string;
    authorName: string | null;
    authorImageUrl: string | null;
    authorSellerProfilePresent: boolean;
    authorSellerAvatarUrl: string | null;
  }) {
    return {
      name: publicReviewerName(row.authorName, "User"),
      imageUrl: row.authorImageUrl,
      sellerProfile: row.authorSellerProfilePresent
        ? { avatarImageUrl: row.authorSellerAvatarUrl }
        : null,
    };
  }

  const mapped = comments.map((c) => ({
    id: c.id,
    body: c.body,
    createdAt: c.createdAt,
    author: authorFromSnapshot(c),
    avatarUrl: c.authorSellerAvatarUrl ?? c.authorImageUrl,
    replies: c.replies.map((r) => ({
      id: r.id,
      body: r.body,
      createdAt: r.createdAt,
      author: authorFromSnapshot(r),
      avatarUrl: r.authorSellerAvatarUrl ?? r.authorImageUrl,
      replies: r.replies.map((r3) => ({
        id: r3.id,
        body: r3.body,
        createdAt: r3.createdAt,
        author: authorFromSnapshot(r3),
        avatarUrl: r3.authorSellerAvatarUrl ?? r3.authorImageUrl,
      })),
    })),
  }));

  return privateJson({ comments: mapped });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  if (getExplicitCrossOriginPostRejection(req)) {
    return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
  }
  const { slug } = await params;
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });

  const me = await userClerkGate(prisma, userId);
  if (!me) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  if (me.banned || me.deletedAt) return privateJson({ error: "Account is suspended" }, { status: HTTP_STATUS.FORBIDDEN });

  const { success: rlOk, reset } = await safeRateLimit(blogCommentRatelimit, me.id);
  if (!rlOk) return privateResponse(rateLimitResponse(reset, "Too many comments."));

  const post = await prisma.blogPost.findFirst({
    where: publicBlogPostWhere({ slug }),
    select: { id: true, authorId: true, title: true },
  });
  if (!post) return privateJson({ error: "Not found" }, { status: HTTP_STATUS.NOT_FOUND });
  // Same rule as GET: a block either way hides the post and its comments.
  const blockedUserIds = await getBlockedUserIdsFor(me.id);
  if (post.authorId && blockedUserIds.has(post.authorId)) {
    return privateJson({ error: "Not found" }, { status: HTTP_STATUS.NOT_FOUND });
  }

  let parsed;
  try {
    parsed = CommentSchema.parse(await readBoundedJson(req, BLOG_COMMENT_BODY_MAX_BYTES));
  } catch (e) {
    if (isRequestBodyTooLargeError(e)) {
      return privateJson({ error: "Request body too large" }, { status: HTTP_STATUS.PAYLOAD_TOO_LARGE });
    }
    if (isInvalidJsonBodyError(e)) {
      return privateJson({ error: "Invalid JSON" }, { status: HTTP_STATUS.BAD_REQUEST });
    }
    if (e instanceof z.ZodError) {
      return privateJson({ error: "Invalid input", details: e.issues }, { status: HTTP_STATUS.BAD_REQUEST });
    }
    throw e;
  }
  const text = sanitizeText(parsed.body.trim());
  if (!text) return privateJson({ error: "Comment is empty" }, { status: HTTP_STATUS.BAD_REQUEST });
  const { parentId } = parsed;

  // Profanity check (log-only — does not block submission)
  {
    const profanityResult = containsProfanity(text);
    if (profanityResult.flagged) {
      captureProfanityFlag({
        source: "blog_comment",
        matchCount: profanityResult.matches.length,
        extra: { slug, parentId },
      });
    }
  }

  // BlogComment.body is limited to 2,000 characters after normalization.
  const length = codePointLength(text);
  if (length > 2000) {
    return privateJson(
      { error: `Some symbols expand when saved. Your comment would be ${length.toLocaleString("en-US")} characters. Shorten it to 2,000 or fewer.` },
      { status: HTTP_STATUS.BAD_REQUEST },
    );
  }

  // Validate parent and determine effective parentId for depth enforcement
  let effectiveParentId: string | null = null;

  if (parentId) {
    const parent = await prisma.blogComment.findUnique({
      where: { id: parentId },
      select: {
        id: true,
        postId: true,
        parentId: true,
        approved: true,
        authorAccountActive: true,
        authorId: true,
      },
    });
    if (
      !parent ||
      parent.postId !== post.id ||
      !parent.approved ||
      parent.authorAccountActive !== true ||
      blockedUserIds.has(parent.authorId)
    ) {
      return privateJson({ error: "Invalid parent comment" }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    if (parent.parentId === null) {
      // Parent is level 1 → new comment becomes level 2
      effectiveParentId = parent.id;
    } else {
      // Parent is level 2 or deeper → check grandparent
      const grandparent = await prisma.blogComment.findUnique({
        where: { id: parent.parentId },
        select: {
          id: true,
          parentId: true,
          postId: true,
          approved: true,
          authorAccountActive: true,
        },
      });
      if (
        !grandparent ||
        grandparent.postId !== post.id ||
        !grandparent.approved ||
        grandparent.authorAccountActive !== true
      ) {
        return privateJson({ error: "Invalid parent comment" }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      if (grandparent.parentId === null) {
        // Grandparent is level 1, parent is level 2 → new comment becomes level 3
        effectiveParentId = parent.id;
      } else {
        // Already at level 3 or deeper → flatten to level 3 by attaching to parent's parent (level 2)
        effectiveParentId = parent.parentId;
      }
    }
  }

  const comment = await prisma.blogComment.create({
    data: { postId: post.id, authorId: me.id, body: text, approved: false, parentId: effectiveParentId },
    select: { id: true, body: true, createdAt: true, approved: true },
  });

  // Notifications are sent when the comment is approved by admin (see admin/blog/page.tsx),
  // not here — unapproved comments should not trigger notifications.

  return privateJson({ comment }, { status: HTTP_STATUS.CREATED });
}
