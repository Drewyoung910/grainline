"use client";
import * as React from "react";
import BlogCommentForm from "./BlogCommentForm";
import BlockReportButton from "./BlockReportButton";

interface Level3Reply {
  id: string;
  body: string;
  createdAt: Date | string;
  authorId: string;
  authorName: string | null;
  authorImageUrl: string | null;
  authorSellerAvatarUrl: string | null;
}

interface Reply {
  id: string;
  body: string;
  createdAt: Date | string;
  authorId: string;
  authorName: string | null;
  authorImageUrl: string | null;
  authorSellerAvatarUrl: string | null;
  replies?: Level3Reply[];
}

export default function BlogReplyToggle({
  slug,
  parentId,
  replies,
  isSignedIn,
  meId,
  viewerId,
}: {
  slug: string;
  parentId: string;
  replies: Reply[];
  isSignedIn: boolean;
  meId?: string | null;
  viewerId: string | null;
}) {
  // Toggle state for adding a level-2 reply to this level-1 comment
  const [showingRoot, setShowingRoot] = React.useState(false);
  // Opening a sibling must not unmount a draft or a reply still posting.
  const [openReplyIds, setOpenReplyIds] = React.useState<string[]>([]);

  if (replies.length === 0 && !isSignedIn) return null;

  return (
    <div className="pl-8 border-l border-neutral-300 mt-3 space-y-3">
      {/* Level-2 replies */}
      {replies.map((r) => {
        const rAvatarUrl = r.authorSellerAvatarUrl ?? r.authorImageUrl;
        return (
          <div key={r.id} id={`comment-${r.id}`} data-scroll-anchor className="space-y-2">
            {/* Level-2 reply content */}
            <div className="flex gap-3">
              {rAvatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={rAvatarUrl}
                  alt={r.authorName ?? ""}
                  className="h-7 w-7 rounded-full object-cover shrink-0 mt-0.5"
                />
              ) : (
                <div className="h-7 w-7 rounded-full bg-neutral-200 shrink-0 mt-0.5" />
              )}
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">{r.authorName ?? "User"}</span>
                  <span className="text-xs text-neutral-500">
                    {new Date(r.createdAt).toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    })}
                  </span>
                  {meId && meId !== r.authorId && (
                    <span className="ml-auto">
                      <BlockReportButton
                        key={JSON.stringify([viewerId, r.authorId, r.id])}
                        viewerId={viewerId}
                        targetUserId={r.authorId}
                        targetName={r.authorName ?? "this user"}
                        targetType="BLOG_COMMENT"
                        targetId={r.id}
                      />
                    </span>
                  )}
                </div>
                <p className="text-sm text-neutral-700 mt-0.5 whitespace-pre-wrap">{r.body}</p>
              </div>
            </div>

            {/* Level-3 replies (no Reply button) */}
            {r.replies && r.replies.length > 0 && (
              <div className="pl-10 border-l border-neutral-300 space-y-2">
                {r.replies.map((r3) => {
                  const r3AvatarUrl = r3.authorSellerAvatarUrl ?? r3.authorImageUrl;
                  return (
                    <div key={r3.id} id={`comment-${r3.id}`} data-scroll-anchor className="flex gap-3">
                      {r3AvatarUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={r3AvatarUrl}
                          alt={r3.authorName ?? ""}
                          className="h-6 w-6 rounded-full object-cover shrink-0 mt-0.5"
                        />
                      ) : (
                        <div className="h-6 w-6 rounded-full bg-neutral-200 shrink-0 mt-0.5" />
                      )}
                      <div className="flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium">{r3.authorName ?? "User"}</span>
                          <span className="text-xs text-neutral-500">
                            {new Date(r3.createdAt).toLocaleDateString("en-US", {
                              month: "short",
                              day: "numeric",
                              year: "numeric",
                            })}
                          </span>
                          {meId && meId !== r3.authorId && (
                            <span className="ml-auto">
                              <BlockReportButton
                                key={JSON.stringify([viewerId, r3.authorId, r3.id])}
                                viewerId={viewerId}
                                targetUserId={r3.authorId}
                                targetName={r3.authorName ?? "this user"}
                                targetType="BLOG_COMMENT"
                                targetId={r3.id}
                              />
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-neutral-700 mt-0.5 whitespace-pre-wrap">{r3.body}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Reply button for level-2 (creates level-3) */}
            {isSignedIn && (
              openReplyIds.includes(r.id) ? (
                <BlogCommentForm
                  key={meId}
                  slug={slug}
                  parentId={r.id}
                  placeholder="Write a reply…"
                  onCancel={() => setOpenReplyIds(ids => ids.filter(id => id !== r.id))}
                />
              ) : (
                <button
                  onClick={() => setOpenReplyIds(ids => ids.includes(r.id) ? ids : [...ids, r.id])}
                  className="text-xs text-neutral-500 hover:text-neutral-700 hover:underline pl-10"
                >
                  Reply
                </button>
              )
            )}
          </div>
        );
      })}

      {/* Reply button for level-1 (creates level-2) */}
      {isSignedIn && (
        showingRoot ? (
          <BlogCommentForm
            key={meId}
            slug={slug}
            parentId={parentId}
            placeholder="Write a reply…"
            onCancel={() => setShowingRoot(false)}
          />
        ) : (
          <button
            onClick={() => setShowingRoot(true)}
            className="text-xs text-neutral-500 hover:text-neutral-700 hover:underline"
          >
            Reply
          </button>
        )
      )}
    </div>
  );
}
