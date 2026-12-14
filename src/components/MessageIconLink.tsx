"use client";

import Link from "next/link";
import UnreadBadge from "@/components/UnreadBadge";
import IconHoverTip from "@/components/IconHoverTip";

export default function MessageIconLink({ count }: { count: number }) {
  return (
    <Link
      href="/messages"
      aria-label={count ? `Messages, ${count} unread` : "Messages"}
      className="group relative inline-flex h-10 w-10 items-center justify-center rounded-full text-current transition-[background-color,scale] duration-200 ease-out [@media(hover:hover)]:hover:bg-current/10 focus:outline-none focus-visible:bg-current/10 press"
    >
      {/* Envelope icon */}
      <svg
        className="h-[22px] w-[22px]"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="M3 7l9 6 9-6" />
      </svg>

      {/* Red unread dot */}
      <UnreadBadge count={count} />
      <IconHoverTip label="Messages" />
    </Link>
  );
}


