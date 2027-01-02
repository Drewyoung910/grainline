"use client";
import * as React from "react";

export default function BlogCommentForm({
  slug,
  parentId,
  onCancel,
  placeholder,
}: {
  slug: string;
  parentId?: string;
  onCancel?: () => void;
  placeholder?: string;
}) {
  const [body, setBody] = React.useState("");
  const [status, setStatus] = React.useState<"idle" | "loading" | "success" | "error">("idle");
  const [errorMessage, setErrorMessage] = React.useState("Something went wrong. Please try again.");
  const generatedId = React.useId();
  const bodyId = parentId ? generatedId : "leave-comment";
  const errorId = `${bodyId}-error`;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!body.trim() || status === "loading") return;
    // Keep keyboard focus in this form when the submit button disables. Do
    // this now, never on completion when someone may be editing another reply.
    const field = e.currentTarget.querySelector("textarea");
    if (field && e.currentTarget.contains(field.ownerDocument.activeElement)) field.focus({ preventScroll: true });
    setStatus("loading");
    setErrorMessage("Something went wrong. Please try again.");
    try {
      const res = await fetch(`/api/blog/${slug}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: body.trim(), ...(parentId ? { parentId } : {}) }),
      });
      if (res.status === 401) {
        throw new Error("Your text is still here. Copy it before you sign in again.");
      }
      if (!res.ok) {
        const data = await res.json().catch(() => null) as { error?: string } | null;
        throw new Error(data?.error || "Something went wrong. Please try again.");
      }
      setStatus("success");
      setBody("");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Something went wrong. Please try again.");
      setStatus("error");
    }
  }

  const confirmation = parentId
    ? "Thanks. Your reply will appear if a moderator approves it."
    : "Thanks. Your comment will appear if a moderator approves it.";

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <label htmlFor={bodyId} className="sr-only">
        {parentId ? "Reply" : "Comment"}
      </label>
      <textarea
        id={bodyId}
        data-scroll-anchor={parentId ? undefined : true}
        value={body}
        onChange={(e) => {
          setBody(e.target.value);
          if (status === "success") setStatus("idle");
        }}
        required
        rows={3}
        maxLength={2000}
        placeholder={placeholder ?? "Share your thoughts…"}
        aria-invalid={status === "error"}
        aria-describedby={status === "error" ? errorId : undefined}
        // Locked while posting, so the posted text is the text that's cleared.
        readOnly={status === "loading"}
        className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm resize-none read-only:opacity-70"
      />
      <p role="status" className="text-sm text-green-800 empty:m-0">
        {status === "loading" ? "Posting…" : status === "success" ? confirmation : null}
      </p>
      {status === "error" && (
        <p id={errorId} role="alert" className="text-sm text-red-600">{errorMessage}</p>
      )}
      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={status === "loading" || !body.trim()}
          className="inline-flex items-center rounded-md bg-[#2C1F1A] px-4 py-2 text-sm font-semibold text-white hover:bg-[#3A2A24] disabled:opacity-50 transition-colors"
        >
          {status === "loading" ? "Posting…" : parentId ? "Post reply" : "Post comment"}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={status === "loading"}
            className="rounded-md border border-neutral-200 px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
          >
            {status === "success" ? "Close" : "Cancel"}
          </button>
        )}
      </div>
    </form>
  );
}
