// src/components/ReviewItemClient.tsx
"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";
import { signInPathForCurrentPage } from "@/lib/signInHere";
import RollingNumber from "@/components/RollingNumber";

// The reviews stream in after the browser has already looked for a #reviews
// anchor, so "View review" links landed at the top of the listing. Scroll once
// when the section mounts.
export function ReviewsAnchorScroll() {
  React.useEffect(() => {
    if (window.location.hash !== "#reviews") return;
    document.getElementById("reviews")?.scrollIntoView();
  }, []);
  return null;
}

export function HelpfulButton({
  reviewId,
  initialCount,
  initiallyVoted,
  canVote,
  signedIn,
}: {
  reviewId: string;
  initialCount: number;
  initiallyVoted: boolean;
  /** Eligible to vote (signed in, not the seller, not the reviewer). */
  canVote: boolean;
  /** Whether the viewer is signed in at all. Signed-out viewers click to
   * sign-in instead of getting a silently-disabled button. */
  signedIn: boolean;
}) {
  const [count, setCount] = React.useState(initialCount);
  const [voted, setVoted] = React.useState(initiallyVoted);
  const [loading, setLoading] = React.useState(false);
  const { toast } = useToast();
  const router = useRouter();

  async function toggle() {
    if (loading) return;
    if (!signedIn) {
      router.push(signInPathForCurrentPage());
      return;
    }
    if (!canVote) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/reviews/${reviewId}/vote`, { method: "POST" });
      if (res.status === 401) {
        // Signed out since the page loaded.
        router.push(signInPathForCurrentPage());
        return;
      }
      const j = await res.json();
      if (res.ok) {
        setCount(j.helpfulCount);
        setVoted(j.voted);
      } else {
        toast(j?.error || "Failed", "error");
      }
    } catch {
      toast("Failed", "error");
    } finally {
      setLoading(false);
    }
  }

  const disabled = signedIn && !canVote;
  const titleText = !signedIn
    ? "Sign in to mark helpful"
    : !canVote
    ? "You can't vote on this review"
    : voted
    ? "Marked helpful"
    : "Mark helpful";

  return (
    <button
      type="button"
      onClick={toggle}
      disabled={disabled || loading}
      aria-pressed={voted}
      aria-busy={loading || undefined}
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
        voted
          ? "bg-[#2C1F1A] text-white hover:bg-[#3A2A24]"
          : "bg-[#EFEAE0] text-neutral-800 hover:bg-[#E3DCCB]"
      }`}
      title={titleText}
    >
      <svg
        className="h-3.5 w-3.5"
        viewBox="0 0 24 24"
        fill={voted ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth={voted ? 0 : 1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3" />
      </svg>
      <RollingNumber value={count} grouped={false} className="tabular-nums" />
      <span className="sr-only">Helpful</span>
    </button>
  );
}

export function SellerReplyForm({
  reviewId,
  canReply,
}: {
  reviewId: string;
  canReply: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [text, setText] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const { toast } = useToast();
  const replyId = React.useId();

  if (!canReply) return null;

  async function submit() {
    if (!text.trim() || loading) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/reviews/${reviewId}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const j = await res.json();
      if (!res.ok) {
        toast(j?.error || "Failed to reply", "error");
      } else {
        window.location.reload();
      }
    } catch {
      toast("Failed to reply", "error");
    } finally {
      setLoading(false);
    }
  }

  return open ? (
    <div className="mt-2 w-full space-y-2">
      <label htmlFor={replyId} className="block text-sm font-medium text-neutral-700">
        Your public reply
      </label>
      <textarea
        id={replyId}
        rows={3}
        value={text}
        maxLength={2000}
        onChange={(e) => setText(e.target.value)}
        aria-describedby={`${replyId}-count`}
        className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm"
        placeholder="Thank the buyer or answer their comment…"
      />
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={submit}
          disabled={loading || !text.trim()}
          aria-busy={loading || undefined}
          className="btn btn-primary btn-sm"
        >
          {loading ? "Posting…" : "Post reply"}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          disabled={loading}
          className="btn btn-secondary btn-sm"
        >
          Cancel
        </button>
        <span id={`${replyId}-count`} aria-live="polite" className="ml-auto text-xs text-neutral-500">
          {text.length}/2000
        </span>
      </div>
    </div>
  ) : (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className="inline-flex items-center rounded-full bg-[#EFEAE0] hover:bg-[#E3DCCB] px-3 py-1 text-xs font-medium text-neutral-800 transition-colors"
    >
      Reply as maker
    </button>
  );
}
