"use client";

import * as React from "react";
import { messageRouteId } from "@/lib/messageInputState";
import { useRouter } from "next/navigation";

type Props = {
  requestId: string;
  initialInterested: boolean;
};

export default function CommissionInterestButton({ requestId, initialInterested }: Props) {
  const router = useRouter();
  const [thread, setThread] = React.useState<string | null>(null);
  const submitting = React.useRef(false);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function handleClick(event: React.MouseEvent<HTMLButtonElement>) {
    if (initialInterested || thread || submitting.current) return;
    // A maker may have left the board or changed filters while the POST was
    // in flight. Keep a confirmed thread available without taking them away.
    const trigger = event.currentTarget;
    const page = window.location.href;
    const stillHere = () => trigger.isConnected && window.location.href === page;
    submitting.current = true;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/commission/${requestId}/interest`, { method: "POST" });
      if (res.status === 401) {
        if (stillHere()) router.push(`/sign-in?redirect_url=/commission/${requestId}`);
        return;
      }
      const data = await res.json().catch(() => null) as {
        conversationId?: unknown;
        alreadyInterested?: unknown;
        error?: unknown;
      } | null;
      if (!res.ok) {
        setError(
          typeof data?.error === "string" && data.error
            ? data.error
            : "Could not express interest.",
        );
        return;
      }
      const conversationId = messageRouteId(data?.conversationId);
      if (
        res.redirected
        || !conversationId
        || typeof data?.alreadyInterested !== "boolean"
      ) {
        setError("We couldn’t confirm your interest. Check Messages or try again.");
        return;
      }
      const href = `/messages/${encodeURIComponent(conversationId)}`;
      const openThread = stillHere();
      setThread(href);
      if (openThread) router.push(href);
    } catch {
      setError("We couldn’t confirm your interest. Check Messages or try again.");
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  }

  if (thread) {
    return <a className="btn btn-secondary btn-sm" href={thread}>View conversation</a>;
  }

  if (initialInterested) {
    return (
      <span className="shrink-0 rounded-full border border-green-200 bg-green-50 px-4 py-2 text-sm font-medium text-green-700">
        Interest recorded
      </span>
    );
  }

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <button
        type="button"
        onClick={handleClick}
        disabled={loading}
        className="btn btn-primary"
      >
        {loading ? "Sending…" : "Express Interest"}
      </button>
      {error && (
        <p role="alert" className="max-w-48 text-right text-xs text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}
