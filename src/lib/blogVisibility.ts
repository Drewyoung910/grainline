import { BlogPostStatus, Prisma } from "@prisma/client";

type PublicBlogAuthorPresentationSource = Readonly<{
  authorName: string | null;
  authorImageUrl: string | null;
  authorSellerName: string | null;
  authorSellerAvatarUrl: string | null;
}>;

export function publicBlogAuthorPresentation(
  source: PublicBlogAuthorPresentationSource,
  fallbackName: string,
) {
  return Object.freeze({
    name: source.authorSellerName ?? source.authorName ?? fallbackName,
    imageUrl: source.authorSellerAvatarUrl ?? source.authorImageUrl ?? null,
  });
}

// Match the existing public reader using the same fields on the manager's row.
// This only explains visibility. Public queries must still use publicBlogPostWhere.
export function publishedPostHiddenReason(post: {
  publishedAt: Date | null;
  authorAccountActive: boolean;
  sellerProfileId: string | null;
  authorSellerPubliclyOrderable: boolean;
}, now: Date) {
  if (!post.publishedAt) return "No publish date";
  if (post.publishedAt > now) return "Scheduled";
  if (!post.authorAccountActive) return "Author account unavailable";
  if (post.sellerProfileId !== null && !post.authorSellerPubliclyOrderable) {
    return "Hidden while the shop is not taking orders";
  }
  return null;
}

export function publicBlogPostWhere(extra: Prisma.BlogPostWhereInput = {}): Prisma.BlogPostWhereInput {
  return {
    AND: [
      {
        status: BlogPostStatus.PUBLISHED,
        publishedAt: { not: null, lte: new Date() },
        authorAccountActive: true,
        OR: [
          { sellerProfileId: null },
          { authorSellerPubliclyOrderable: true },
        ],
      },
      extra,
    ],
  };
}
