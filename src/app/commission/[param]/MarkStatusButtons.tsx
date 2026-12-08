"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";

export default function MarkStatusButtons({ requestId }: { requestId: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [loading, setLoading] = React.useState<string | null>(null);

  const CONFIRM: Record<string, string> = {
    FULFILLED: "Mark this request fulfilled? It closes for good, and interested makers are told it was fulfilled. This can't be undone.",
    CLOSED: "Close this request? Makers can no longer respond, and anyone who expressed interest is told it closed. This can't be undone.",
  };

  async function updateStatus(status: string) {
    if (loading) return;
    // Both are final and notify makers, so make an accidental tap harmless.
    if (!window.confirm(CONFIRM[status] ?? "Update this request?")) return;
    setLoading(status);
    try {
      const res = await fetch(`/api/commission/${requestId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const data = await res.json().catch(() => null) as { error?: string } | null;
      if (!res.ok) {
        toast(data?.error ?? "Could not update commission request.", "error");
        return;
      }
      toast(status === "FULFILLED" ? "Request marked fulfilled." : "Request closed.", "success");
      router.refresh();
    } catch {
      toast("Network error. Please try again.", "error");
    } finally {
      setLoading(null);
    }
  }

  return (
    <>
      <button
        onClick={() => updateStatus("FULFILLED")}
        disabled={!!loading}
        className="btn btn-success btn-sm"
      >
        {loading === "FULFILLED" ? "Updating…" : "Mark as Fulfilled"}
      </button>
      <button
        onClick={() => updateStatus("CLOSED")}
        disabled={!!loading}
        className="btn btn-secondary btn-sm"
      >
        {loading === "CLOSED" ? "Updating…" : "Close Request"}
      </button>
    </>
  );
}
