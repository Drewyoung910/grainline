// src/components/FavoriteButton.tsx
"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useTransition,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import { RENDERED_ACCOUNT_HEADER } from "@/lib/renderedAccountPrecondition";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";
import { favoriteErrorMessage } from "@/lib/favoriteFeedback";
import { acceptTermsPathForRedirect, signInPathForRedirect } from "@/lib/internalReturnUrl";

// Burst dot end positions (px from the heart's center), one ring of eight.
const HEART_BURST_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [0, -23], [16, -16], [23, 0], [16, 16], [0, 23], [-16, 16], [-23, 0], [-16, -16],
];

type FavoriteManagementCallback = (listingId: string, saved: boolean) => void;

const FavoriteManagementContext = createContext<FavoriteManagementCallback | null>(null);

export function FavoriteManagementProvider({
  children,
  onSavedChange,
}: {
  children: ReactNode;
  onSavedChange: FavoriteManagementCallback;
}) {
  return (
    <FavoriteManagementContext.Provider value={onSavedChange}>
      {children}
    </FavoriteManagementContext.Provider>
  );
}

const FAVORITE_CHANGED_EVENT = "grainline:favorite-changed";

export default function FavoriteButton({
  listingId,
  initialSaved,
  viewerId,
  size = 20,
}: {
  listingId: string;
  initialSaved: boolean;
  viewerId?: string;
  size?: number;
}) {
  const [saved, setSaved] = useState(initialSaved);
  const [isPending, startTransition] = useTransition();
  const pendingRef = useRef(false);
  // A failed optimistic request must not undo another heart's confirmed result.
  const confirmedSaved = useRef(initialSaved);
  // Increments each time the visitor saves, restarting the pop and burst.
  const [popCount, setPopCount] = useState(0);
  const { toast } = useToast();
  const router = useRouter();
  const reportManagementChange = useContext(FavoriteManagementContext);

  // Every heart for the same piece on the page agrees: a confirmed save or
  // removal is broadcast, and other copies (Recently viewed, similar items,
  // the gallery) follow it.
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<{ listingId: string; saved: boolean }>).detail;
      if (detail?.listingId === listingId) {
        confirmedSaved.current = detail.saved;
        setSaved(detail.saved);
      }
    };
    window.addEventListener(FAVORITE_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(FAVORITE_CHANGED_EVENT, onChange);
  }, [listingId]);

  const toggle = (event: MouseEvent<HTMLButtonElement>) => {
    if (isPending || pendingRef.current) return;
    const trigger = event.currentTarget;
    const page = new URL(window.location.href);
    const returnPath = page.pathname + page.search + page.hash;
    const stillHere = () => trigger.isConnected && window.location.href === page.href;
    pendingRef.current = true;

    const headers: Record<string, string> = viewerId ? { [RENDERED_ACCOUNT_HEADER]: viewerId } : {};
    const next = !saved;
    setSaved(next); // optimistic
    if (next) setPopCount((count) => count + 1);

    startTransition(async () => {
      try {
        const res = next
          ? await fetch("/api/favorites", {
              method: "POST",
              redirect: "error",
              headers: { ...headers, "Content-Type": "application/json" },
              body: JSON.stringify({ listingId }),
            })
          : await fetch(`/api/favorites/${listingId}`, { method: "DELETE", redirect: "error", headers });

        if (res.status === 401) {
          setSaved(confirmedSaved.current);
          if (stillHere()) router.push(signInPathForRedirect(returnPath));
          return;
        }

        if (res.status === 409 && viewerId) {
          setSaved(confirmedSaved.current);
          if (stillHere()) toast("Your account changed. Reload your saved pieces.", "error");
          return;
        }

        if (!res.ok) {
          // revert on error
          setSaved(confirmedSaved.current);
          const data = await res.json().catch(() => null) as { error?: string; code?: string } | null;
          console.error("Favorite failed:", data?.error ?? res.statusText);
          if (data?.code === "TERMS_NOT_ACCEPTED") {
            if (stillHere()) router.push(acceptTermsPathForRedirect(returnPath));
            return;
          }
          toast(favoriteErrorMessage(res.status, data?.code), "error");
          return;
        }

        const receipt = await res.json().catch(() => null);
        if (res.status !== 200 || res.redirected || receipt?.ok !== true || receipt.error != null) {
          setSaved(confirmedSaved.current);
          toast("Couldn’t confirm the change. Refresh to check your saved items.", "error");
          return;
        }
        // A refreshed Saved page can have the same listing for another buyer.
        if (viewerId && !trigger.isConnected) return;
        confirmedSaved.current = next;
        toast(next ? "Saved to favorites." : "Removed from favorites.", "success");
        reportManagementChange?.(listingId, next);
        window.dispatchEvent(new CustomEvent(FAVORITE_CHANGED_EVENT, { detail: { listingId, saved: next } }));
      } catch (err) {
        setSaved(confirmedSaved.current);
        console.error(err);
        toast("Network error. Please try again.", "error");
      } finally {
        pendingRef.current = false;
      }
    });
  };

  const heartPath =
    "M12 20.6l-1.2-1.09C6.1 15.27 3 12.47 3 9.05 3 6.24 5.2 4.05 7.99 4.05c1.58 0 3.1.74 4.01 1.9.91-1.16 2.43-1.9 4.01-1.9C18.8 4.05 21 6.24 21 9.05c0 3.42-3.1 6.22-7.8 10.46L12 20.6z";

  return (
    <button
      type="button"
      aria-pressed={saved}
      aria-busy={isPending || undefined}
      aria-label={saved ? "Remove from favorites" : "Save to favorites"}
      title={saved ? "Saved" : "Save"}
      onClick={toggle}
      data-saved={saved ? "true" : "false"}
      className="listing-save-control group/fav absolute right-0 top-0 z-10 inline-flex h-11 w-11 transform-gpu items-center justify-center rounded-full transition-[opacity,translate,scale] duration-200 ease-out focus-visible:outline-none"
      style={{ lineHeight: 0 }}
    >
      {/* The 44px button remains the tap target while the smaller pale frosted
          surface keeps the heart legible without covering too much of the
          photo. The surface grows gently on hover; its center never moves. */}
      <span
        aria-hidden="true"
        className="favorite-glass absolute h-8 w-8 rounded-full bg-white/70 backdrop-blur-lg shadow-sm transition-[background-color,backdrop-filter,scale,box-shadow] duration-200 ease-out motion-safe:group-hover/fav:scale-[1.08] motion-safe:group-active/fav:scale-[0.92] group-focus-visible/fav:ring-2 group-focus-visible/fav:ring-neutral-900 group-focus-visible/fav:ring-offset-2 group-focus-visible/fav:ring-offset-white"
      />
      {popCount > 0 && (
        <span key={`burst-${popCount}`} aria-hidden="true" className="pointer-events-none absolute inset-0">
          {HEART_BURST_OFFSETS.map(([x, y]) => (
            <span
              key={`${x},${y}`}
              className="heart-burst-dot"
              style={{ "--burst-x": `${x}px`, "--burst-y": `${y}px` } as CSSProperties}
            />
          ))}
        </span>
      )}
      <span aria-hidden="true" className="relative">
        <svg
          key={`heart-${popCount}`}
          width={size - 2}
          height={size - 2}
          viewBox="0 0 24 24"
          className={`block transform-gpu overflow-visible${popCount > 0 ? " heart-pop" : ""}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d={heartPath}
            strokeWidth={1.8}
            strokeLinejoin="round"
            className={`transition-[fill,stroke] duration-200 ${
              saved ? "fill-red-500 stroke-red-500" : "fill-transparent stroke-neutral-900"
            }`}
          />
        </svg>
      </span>
    </button>
  );
}
