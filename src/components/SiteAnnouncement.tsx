"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { X } from "@/components/icons";
import type { SiteNotice } from "@/lib/siteAnnouncement";

export default function SiteAnnouncement({ notice }: { notice: SiteNotice }) {
  const pathname = usePathname();
  const { mode, id, message, start, end } = notice;
  const key = `grainline:announcement:${mode}:${id}`;
  const [dismissed, setDismissed] = useState<string | null>(null);

  // Layouts can survive navigation and a sleeping tab can miss a deadline.
  const subscribe = useCallback((refresh: () => void) => {
    let timer: number | undefined;
    function update() {
      window.clearTimeout(timer);
      const now = Date.now();
      const next = now < start ? start : end;
      if (now < next) timer = window.setTimeout(update, Math.min(next - now, 2_147_483_647));
      refresh();
    }
    update();
    window.addEventListener("pageshow", update);
    window.addEventListener("storage", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pageshow", update);
      window.removeEventListener("storage", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [start, end]);

  const visible = useSyncExternalStore(subscribe, () => {
    const now = Date.now();
    if (now >= end || (mode !== "preview" && now < start)) return false;
    try {
      return localStorage.getItem(key) !== "1";
    } catch {
      return true;
    }
  }, () => false);

  // Messages sizes its own scrolling pane and composer to the viewport.
  if (!visible || dismissed === key || pathname === "/messages" || pathname.startsWith("/messages/")) return null;

  return (
    <aside
      aria-label="Site announcement"
      className={`bg-[#2C1F1A] text-[#F5EFE6] ${pathname === "/" ? "lg:pt-[var(--site-header-offset)]" : ""}`}
    >
      <div className="mx-auto flex max-w-5xl items-center justify-center gap-3 py-1 pl-4 pr-2 sm:px-6">
        <p role="status" className="min-w-0 py-2 text-sm leading-5 [overflow-wrap:anywhere]">
          {mode === "preview" && <strong>Preview · </strong>}{message}
        </p>
        <button
          type="button"
          aria-label="Dismiss announcement"
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          onClick={(event) => {
            if (document.activeElement === event.currentTarget) {
              document.getElementById("main-content")?.focus({ preventScroll: true });
            }
            setDismissed(key);
            try {
              localStorage.setItem(key, "1");
            } catch { /* Retain dismissal in this layout when storage is unavailable. */ }
          }}
        >
          <X size={18} />
        </button>
      </div>
    </aside>
  );
}
