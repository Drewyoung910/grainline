// src/components/ReviewItemClient.tsx
"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { codePointLength } from "@/lib/textLength";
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
  const busyRef = React.useRef(false);
  const [count, setCount] = React.useState(initialCount);
  const [voted, setVoted] = React.useState(initiallyVoted);
  const [loading, setLoading] = React.useState(false);
  const [uncertain, setUncertain] = React.useState(false);
  const { toast } = useToast();
  const router = useRouter();

  async function toggle() {
    if (busyRef.current || loading || uncertain) return;
    if (!signedIn) {
      router.push(signInPathForCurrentPage());
      return;
    }
    if (!canVote) return;
    busyRef.current = true;
    setLoading(true);
    try {
      const res = await fetch(`/api/reviews/${reviewId}/vote`, { method: "POST" });
      if (res.status === 401) {
        // Signed out since the page loaded.
        router.push(signInPathForCurrentPage());
        return;
      }
      const j = await res.json().catch(() => null);
      if (res.status === 200 && j?.ok === true && j.error == null
          && typeof j.voted === "boolean" && Number.isSafeInteger(j.helpfulCount)
          && j.helpfulCount >= (j.voted ? 1 : 0)) {
        setCount(j.helpfulCount);
        setVoted(j.voted);
      } else if (res.status >= 400 && res.status < 500 && typeof j?.error === "string" && j.error.trim()) {
        toast(j.error, "error");
      } else {
        setUncertain(true);
        toast("Couldn’t confirm your vote. Refresh before voting again.", "error");
      }
    } catch {
      setUncertain(true);
      toast("Couldn’t confirm your vote. Refresh before voting again.", "error");
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  }

  const disabled = signedIn && (!canVote || uncertain);
  const titleText = uncertain
    ? "Refresh to check your vote"
    : !signedIn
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
  const [uncertain, setUncertain] = React.useState(false);
  const [posted, setPosted] = React.useState(false);
  const [error, setError] = React.useState("");
  const busyRef = React.useRef(false);
  const router = useRouter();
  const replyId = React.useId();
  const field = React.useRef<HTMLTextAreaElement>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const focusOnToggle = React.useRef(false);

  function showReply(next: boolean) {
    if (loading || busyRef.current) return;
    focusOnToggle.current = true;
    setOpen(next);
  }

  React.useEffect(() => {
    if (focusOnToggle.current) {
      focusOnToggle.current = false;
      (open ? field.current : trigger.current)?.focus();
    } else if (open && error && !loading && document.activeElement === document.body) {
      // Disabling Post can drop focus. Leave another field's focus alone.
      field.current?.focus();
    }
  }, [open, loading, error]);

  if (!canReply) return null;
  if (posted) return <p role="status" className="text-sm text-neutral-700">Reply posted.</p>;

  const replyLength = codePointLength(text);
  const replyTooLong = replyLength > 2000;

  async function submit() {
    if (!text.trim() || loading || busyRef.current || uncertain || replyTooLong) return;
    busyRef.current = true;
    setError("");
    setLoading(true);
    try {
      const res = await fetch(`/api/reviews/${reviewId}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const j = await res.json().catch(() => null);
      if (res.status === 200 && j?.ok === true && j.error == null) {
        setPosted(true);
        router.refresh();
      } else if (res.status >= 400 && res.status < 500 && res.status !== 409
          && typeof j?.error === "string" && j.error.trim()) {
        setError(j.error);
      } else {
        setUncertain(true);
        setError("Couldn’t confirm your reply. Check the review before posting again.");
      }
    } catch {
      setUncertain(true);
      setError("Couldn’t confirm your reply. Check the review before posting again.");
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  }

  return open ? (
    <div
      className="mt-2 w-full space-y-2"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (loading || busyRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        showReply(false);
      }}
    >
      <label htmlFor={replyId} className="block text-sm font-medium text-neutral-700">
        Your public reply
      </label>
      <textarea
        id={replyId}
        ref={field}
        rows={3}
        disabled={loading}
        readOnly={uncertain}
        value={text}
        aria-invalid={replyTooLong || undefined}
        onChange={(e) => setText(e.target.value)}
        aria-describedby={`${replyId}-rules ${replyId}-count${error ? ` ${replyId}-error` : ""}`}
        className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-base sm:text-sm"
        placeholder="Thank the buyer or answer their comment…"
      />
      <p id={`${replyId}-rules`} className="text-xs text-neutral-600">
        You can post one public reply. You can’t edit it afterward, and the buyer can no longer edit their review.
      </p>
      {error && <p id={`${replyId}-error`} role="alert" className="text-sm text-red-800 wrap-anywhere">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={submit}
          disabled={loading || uncertain || !text.trim() || replyTooLong}
          aria-busy={loading || undefined}
          className="btn btn-primary btn-sm"
        >
          {loading ? "Posting…" : "Post reply"}
        </button>
        <button
          type="button"
          onClick={() => showReply(false)}
          disabled={loading}
          className="btn btn-secondary btn-sm"
        >
          Close
        </button>
        <span id={`${replyId}-count`} aria-live="polite" className="ml-auto text-xs text-neutral-500">
          {replyLength.toLocaleString("en-US")} / 2,000
          {replyTooLong && " · Shorten your reply before posting."}
        </span>
      </div>
    </div>
  ) : (
    <button
      type="button"
      ref={trigger}
      onClick={() => showReply(true)}
      className="inline-flex items-center rounded-full bg-[#EFEAE0] hover:bg-[#E3DCCB] px-3 py-1 text-xs font-medium text-neutral-800 transition-colors"
    >
      {uncertain ? "View unconfirmed reply" : text.trim() ? "Continue reply" : "Reply as maker"}
    </button>
  );
}
