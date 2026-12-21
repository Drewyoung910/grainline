"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";

export function DeleteOwnReviewButton({ reviewId, updatedAt }: { reviewId: string; updatedAt: string }) {
  const [loading, setLoading] = useState(false);
  const busyRef = useRef(false);
  const router = useRouter();
  const { toast } = useToast();

  async function handleDelete() {
    if (busyRef.current) return;
    if (!confirm("Delete this review? This cannot be undone.")) return;
    busyRef.current = true;
    setLoading(true);
    try {
      const res = await fetch(`/api/reviews/${reviewId}`, {
        method: "DELETE",
        headers: { "X-Review-Version": updatedAt },
      });
      if (!res.ok) {
        let message = "Failed to delete review.";
        try {
          const body = await res.json();
          if (typeof body?.error === "string") message = body.error;
        } catch {
          // Keep the generic message for non-JSON failures.
        }
        toast(message, "error");
        return;
      }
      toast("Review deleted.");
      router.refresh();
    } catch {
      toast("Network error. Please try again.", "error");
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleDelete}
      disabled={loading}
      className="text-xs font-medium text-red-600 hover:text-red-700 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
    >
      {loading ? "Deleting..." : "Delete"}
    </button>
  );
}
