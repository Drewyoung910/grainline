"use client";
// The card that explains a shop badge. Guild and Founding Maker badges share
// it so they read as one family. Rendered on <body> so no card or scroll row
// can clip it, in page coordinates so it moves with the page.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { ChevronRight } from "@/components/icons";

const WIDTH = 280;
const EDGE = 8;

export default function BadgePopover({
  id,
  anchorRef,
  icon,
  title,
  children,
  learnMore,
  onClose,
}: {
  id?: string;
  anchorRef: RefObject<HTMLElement | null>;
  icon: ReactNode;
  title: string;
  children: ReactNode;
  learnMore?: { href: string; label: string };
  onClose: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);

  const measure = useCallback(() => {
    const rect = anchorRef.current?.getBoundingClientRect();
    if (!rect) return;
    // clientWidth (not innerWidth) leaves out the scrollbar, so a card near
    // the right edge can't create a sideways scroll.
    const viewport = document.documentElement.clientWidth;
    const left = Math.max(EDGE, Math.min(rect.left + rect.width / 2 - WIDTH / 2, viewport - WIDTH - EDGE));
    setPlace({ top: rect.bottom + window.scrollY + 8, left: left + window.scrollX });
  }, [anchorRef]);

  useLayoutEffect(measure, [measure]);

  useEffect(() => {
    // A resize, or scrolling a row the badge sits in, moves the badge without
    // moving the page, so measure again then.
    const onNestedScroll = (event: Event) => {
      if (event.target !== document) measure();
    };
    const onPress = (event: MouseEvent) => {
      const target = event.target as Node;
      if (cardRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      onClose();
    };
    // Escape closes only this popover: it runs first (capture) and marks the
    // key handled, so a card or dialog underneath stays open.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("resize", measure);
    document.addEventListener("scroll", onNestedScroll, true);
    document.addEventListener("mousedown", onPress);
    document.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("resize", measure);
      document.removeEventListener("scroll", onNestedScroll, true);
      document.removeEventListener("mousedown", onPress);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [anchorRef, measure, onClose]);

  if (!place) return null;

  return createPortal(
    <div
      ref={cardRef}
      id={id}
      role="dialog"
      aria-label={title}
      className="popover-spring-in absolute z-[9999] rounded-2xl bg-white p-3.5 text-left popover-shadow"
      style={{ top: place.top, left: place.left, width: WIDTH }}
    >
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="flex-none">{icon}</span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-neutral-900">{title}</p>
          <p className="mt-1 text-xs leading-relaxed text-neutral-600">{children}</p>
          {learnMore && (
            <Link
              href={learnMore.href}
              onClick={onClose}
              className="group mt-2 inline-flex items-center gap-1 text-xs font-medium text-neutral-800 underline underline-offset-4 hover:text-neutral-950"
            >
              {learnMore.label}
              <ChevronRight size={12} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
