"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";
import { publicListingPath } from "@/lib/publicPaths";
import { stockNotificationSubscribedFromResponse } from "@/lib/stockNotificationState";
import { RENDERED_ACCOUNT_HEADER } from "@/lib/renderedAccountPrecondition";

export default function NotifyMeButton({
  listingId,
  listingTitle,
  initialSubscribed,
  viewerId,
}: {
  listingId: string;
  listingTitle: string;
  initialSubscribed: boolean;
  viewerId: string | null;
}) {
  const [subscribed, setSubscribed] = useState(initialSubscribed);
  const [loading, setLoading] = useState(false);
  const requestPendingRef = useRef(false);
  const { toast } = useToast();
  const router = useRouter();

  async function toggle() {
    if (requestPendingRef.current) return;
    if (loading) return;
    if (!viewerId) {
      router.push(`/sign-in?redirect_url=${encodeURIComponent(publicListingPath(listingId, listingTitle))}`);
      return;
    }
    requestPendingRef.current = true;
    setLoading(true);
    try {
      const method = subscribed ? "DELETE" : "POST";
      const res = await fetch(`/api/listings/${listingId}/notify`, {
        method,
        headers: { [RENDERED_ACCOUNT_HEADER]: viewerId },
      });
      if (res.status === 401) {
        // Signed out since the page loaded: sign in and come back here.
        router.push(`/sign-in?redirect_url=${encodeURIComponent(publicListingPath(listingId, listingTitle))}`);
        return;
      }
      if (res.ok) {
        const data = await res.json().catch(() => null);
        const nextSubscribed = stockNotificationSubscribedFromResponse(data);
        if (nextSubscribed === null) {
          toast("Couldn’t confirm your stock alert. Refresh to check its status.", "error");
          return;
        }
        setSubscribed(nextSubscribed);
        toast(nextSubscribed ? "We’ll notify you when this is back in stock." : "Stock alert removed.", "success");
        return;
      }
      let message = "Couldn’t update stock alert.";
      try {
        const data = (await res.json()) as { error?: string };
        if (data.error) message = data.error;
      } catch {
        // keep generic message
      }
      toast(message, "error");
    } catch {
      toast("Network error. Please try again.", "error");
    } finally {
      requestPendingRef.current = false;
      setLoading(false);
    }
  }

  if (subscribed) {
    return (
      <div className="flex items-center gap-3">
        <span className="text-sm text-neutral-600">
          You&apos;ll be notified when this is back in stock
        </span>
        <button
          type="button"
          onClick={toggle}
          aria-busy={loading || undefined}
          className="text-xs text-neutral-500 underline hover:text-neutral-600"
        >
          Unsubscribe
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-busy={loading || undefined}
      className="btn btn-secondary"
    >
      Notify me when back in stock
    </button>
  );
}
