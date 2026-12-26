"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";

export function DeleteOwnReviewButton({ reviewId, updatedAt, listingTitle }: {
  reviewId: string;
  updatedAt: string;
  listingTitle: string;
}) {
  const [loading, setLoading] = useState(false);
  const busyRef = useRef(false);
  const confirmedRef = useRef(false);
  const [deleted, setDeleted] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const { toast } = useToast();

  async function handleDelete() {
    if (busyRef.current || confirmedRef.current) return;
    if (!confirm(`Delete your review of “${listingTitle}”? This cannot be undone.`)) return;
    busyRef.current = true;
    setError("");
    setLoading(true);
    try {
      const res = await fetch(`/api/reviews/${reviewId}`, {
        method: "DELETE",
        headers: { "X-Review-Version": updatedAt },
      });
      const rawBody: unknown = await res.json().catch(() => null);
      const body = rawBody && typeof rawBody === "object"
        ? rawBody as { ok?: unknown; error?: unknown }
        : null;
      if (res.status !== 200 || body?.ok !== true || body.error != null) {
        setError(
          res.status >= 400 && res.status < 500 && typeof body?.error === "string" && body.error.trim()
            ? body.error
            : "Could not confirm deletion. Reload to check your reviews."
        );
        return;
      }
      confirmedRef.current = true;
      setDeleted(true);
      toast("Review deleted.");
      router.refresh();
    } catch {
      setError("Could not confirm deletion. Reload to check your reviews.");
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  }

  if (deleted) {
    return <span role="status" className="text-xs text-neutral-600">Deleted</span>;
  }

  return (
    <>
      <button
        type="button"
        onClick={handleDelete}
        aria-label={`${loading ? "Deleting" : "Delete"} your review of “${listingTitle}”`}
        aria-disabled={loading}
        aria-busy={loading}
        className="text-xs font-medium text-red-600 hover:text-red-700 hover:underline aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      >
        {loading ? "Deleting…" : "Delete"}
      </button>
      {error && <span role="alert" className="basis-full text-sm text-red-800 wrap-anywhere">{error}</span>}
    </>
  );
}
