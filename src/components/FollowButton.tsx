"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";
import RollingNumber from "@/components/RollingNumber";
import { signInPathForCurrentPage } from "@/lib/signInHere";
import { RENDERED_ACCOUNT_HEADER } from "@/lib/renderedAccountPrecondition";

type Props = {
  viewerId: string | null;
  sellerProfileId: string;
  initialFollowing: boolean;
  initialCount: number;
  size?: "sm" | "md";
  /** "default" = white bordered (legacy). "cream" = dark-cream secondary
   * matching the rest of the action-row button family. */
  variant?: "default" | "cream";
};

type FollowManagementCallback = (sellerProfileId: string, following: boolean) => void;

const FollowManagementContext = React.createContext<FollowManagementCallback | null>(null);

export function FollowManagementProvider({
  children,
  onFollowingChange,
}: {
  children: React.ReactNode;
  onFollowingChange: FollowManagementCallback;
}) {
  return (
    <FollowManagementContext.Provider value={onFollowingChange}>
      {children}
    </FollowManagementContext.Provider>
  );
}

export default function FollowButton({
  viewerId,
  sellerProfileId,
  initialFollowing,
  initialCount,
  size = "md",
  variant = "default",
}: Props) {
  const router = useRouter();
  const [following, setFollowing] = React.useState(initialFollowing);
  const [count, setCount] = React.useState(initialCount);
  const [loading, setLoading] = React.useState(false);
  const loadingRef = React.useRef(false);
  const { toast } = useToast();
  const reportManagementChange = React.useContext(FollowManagementContext);

  async function toggle(event: React.MouseEvent<HTMLButtonElement>) {
    if (loadingRef.current) return;
    if (!viewerId) {
      router.push(signInPathForCurrentPage());
      return;
    }
    const trigger = event.currentTarget;
    const page = window.location.href;
    loadingRef.current = true;
    setLoading(true);

    const previousFollowing = following;
    const previousCount = count;
    const nextFollowing = !following;
    setFollowing(nextFollowing);
    setCount(Math.max(0, count + (nextFollowing ? 1 : -1)));

    const method = previousFollowing ? "DELETE" : "POST";
    try {
      const res = await fetch(`/api/follow/${sellerProfileId}`, {
        method, redirect: "error", headers: { [RENDERED_ACCOUNT_HEADER]: viewerId },
      });
      if (res.status === 401) {
        setFollowing(previousFollowing);
        setCount(previousCount);
        if (trigger.isConnected && window.location.href === page) router.push(signInPathForCurrentPage());
        return;
      }
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (res.status !== 200 || res.redirected || data?.following !== nextFollowing ||
            !Number.isSafeInteger(data.followerCount) || data.followerCount < 0 || data.error != null) {
          setFollowing(previousFollowing);
          setCount(previousCount);
          toast("Couldn’t confirm the change. Refresh to check your follows.", "error");
          return;
        }
        setFollowing(data.following);
        setCount(data.followerCount);
        reportManagementChange?.(sellerProfileId, data.following);
        return;
      }
      let message = "Couldn’t update follow status.";
      try {
        const data = (await res.json()) as { error?: string };
        if (typeof data?.error === "string") message = data.error;
      } catch {
        // keep generic message
      }
      setFollowing(previousFollowing);
      setCount(previousCount);
      toast(message, "error");
    } catch {
      setFollowing(previousFollowing);
      setCount(previousCount);
      toast("Network error. Please try again.", "error");
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }

  // Prototype pill buttons: Follow is the primary action; once following it
  // settles into the quieter secondary pill. Both variants share the pills;
  // `variant` is kept for callers that still pass it.
  const base = size === "sm" ? "btn btn-sm" : "btn";
  const style = following ? `${base} btn-secondary` : `${base} btn-primary`;

  return (
    <button
      type="button"
      onClick={toggle}
      aria-disabled={loading || undefined}
      aria-busy={loading || undefined}
      aria-pressed={following}
      data-variant={variant}
      className={style}
    >
      {following ? <>Following <span aria-hidden="true">✓</span></> : "Follow"}
      {count > 0 && <span className="text-xs opacity-70">· <RollingNumber value={count} /></span>}
    </button>
  );
}
