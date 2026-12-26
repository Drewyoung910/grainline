"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";
import { signInPathForCurrentPage } from "@/lib/signInHere";

type Props = {
  slug: string;
  initialSaved: boolean;
};

type BlogSaveManagementCallback = (slug: string, saved: boolean) => void;

const BlogSaveManagementContext = React.createContext<BlogSaveManagementCallback | null>(null);

export function BlogSaveManagementProvider({
  children,
  onSavedChange,
}: {
  children: React.ReactNode;
  onSavedChange: BlogSaveManagementCallback;
}) {
  return (
    <BlogSaveManagementContext.Provider value={onSavedChange}>
      {children}
    </BlogSaveManagementContext.Provider>
  );
}

export default function SaveBlogButton({ slug, initialSaved }: Props) {
  const router = useRouter();
  const [saved, setSaved] = React.useState(initialSaved);
  const [loading, setLoading] = React.useState(false);
  const { toast } = useToast();
  const reportManagementChange = React.useContext(BlogSaveManagementContext);
  const pending = React.useRef(false);

  async function toggle(event: React.MouseEvent<HTMLButtonElement>) {
    if (pending.current) return;
    const trigger = event.currentTarget;
    const page = window.location.href;
    pending.current = true;
    const next = !saved;
    setSaved(next);
    setLoading(true);
    const method = next ? "POST" : "DELETE";
    try {
      const res = await fetch(`/api/blog/${encodeURIComponent(slug)}/save`, { method, redirect: "error" });
      if (res.status === 401) {
        setSaved(!next);
        if (trigger.isConnected && window.location.href === page) router.push(signInPathForCurrentPage());
        return;
      }
      const data = await res.json().catch(() => null) as {
        saved?: unknown;
        error?: unknown;
      } | null;
      if (res.ok) {
        if (res.status !== 200 || res.redirected || data?.saved !== next || data.error != null) {
          setSaved(!next);
          toast("Couldn’t confirm the change. Refresh to check your saved posts.", "error");
          return;
        }
        setSaved(data.saved);
        toast(data.saved ? "Post saved." : "Removed from saved posts.", "success");
        reportManagementChange?.(slug, data.saved);
        return;
      }
      setSaved(!next);
      let message = "Couldn’t update saved post.";
      if (typeof data?.error === "string" && data.error) message = data.error;
      toast(message, "error");
    } catch {
      setSaved(!next);
      toast("Network error. Please try again.", "error");
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-busy={loading || undefined}
      aria-pressed={saved}
      title={saved ? "Remove from saved" : "Save post"}
      aria-label={saved ? "Remove from saved" : "Save post"}
      data-saved={saved ? "true" : "false"}
      onPointerUp={(event) => event.currentTarget.blur()}
      className="listing-save-control group/blog-save relative inline-flex h-11 w-11 transform-gpu items-center justify-center rounded-full transition-[opacity,translate,scale] duration-200 ease-out focus-visible:outline-none"
    >
      <span
        aria-hidden="true"
        className="absolute h-8 w-8 rounded-full bg-[#F7F5F0]/62 shadow-[0_5px_16px_-6px_rgba(44,31,26,0.62),0_0_0_1px_rgba(255,255,255,0.55)] backdrop-blur-xl transition-[background-color,backdrop-filter,scale,box-shadow] duration-180 ease-out motion-safe:group-hover/blog-save:scale-[1.06] group-hover/blog-save:bg-[#F7F5F0]/90 group-hover/blog-save:backdrop-blur-sm group-hover/blog-save:shadow-[0_7px_20px_-7px_rgba(44,31,26,0.7),0_0_0_1px_rgba(44,31,26,0.2)] motion-safe:group-active/blog-save:scale-[0.92] group-focus-visible/blog-save:ring-2 group-focus-visible/blog-save:ring-neutral-900 group-focus-visible/blog-save:ring-offset-2 group-focus-visible/blog-save:ring-offset-white"
      />
      {/* Match FavoriteButton geometry so the two card actions stay visually
          stable and share the same hover/focus reveal treatment. */}
      {saved ? (
        // Filled bookmark remains visible even when the card is not hovered.
        <svg
          width={18}
          height={18}
          viewBox="0 0 24 24"
          fill="#F59E0B"
          stroke="#D97706"
          strokeWidth={1}
          className="relative block transform-gpu"
        >
          <path d="M5 3a2 2 0 0 0-2 2v16l9-4 9 4V5a2 2 0 0 0-2-2H5z" />
        </svg>
      ) : (
        // Unsaved bookmark sits on the same frosted surface as listing hearts.
        <svg
          width={18}
          height={18}
          viewBox="0 0 24 24"
          fill="none"
          stroke="#171717"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="relative block transform-gpu"
        >
          <path d="M5 3a2 2 0 0 0-2 2v16l9-4 9 4V5a2 2 0 0 0-2-2H5z" />
        </svg>
      )}
    </button>
  );
}
