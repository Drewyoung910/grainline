"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import ConversationRail from "@/components/ConversationRail";

function isThreadPath(pathname: string): boolean {
  return /^\/messages\/(?!new(\/|$))[^/]+/.test(pathname);
}

// A thread sits beside the conversation list on desktop. On phones, opening a
// conversation from the inbox slides the thread over it. Only that one step
// animates: a reload or coming back to a thread appears at once.
export default function MessagesShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isThread = isThreadPath(pathname);
  const previousPathRef = React.useRef(pathname);
  const threadRef = React.useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const cameFromInbox = previousPathRef.current === "/messages" && isThread;
    previousPathRef.current = pathname;
    const element = threadRef.current;
    if (
      !cameFromInbox
      || !element?.animate
      || window.matchMedia("(prefers-reduced-motion: reduce)").matches
      || window.matchMedia("(min-width: 1024px)").matches
    ) {
      return;
    }
    element.animate(
      [{ transform: "translateX(28px)", opacity: 0.4 }, { transform: "none", opacity: 1 }],
      { duration: 280, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" },
    );
  }, [isThread, pathname]);

  // New-conversation routes keep their own page. Everything else (the inbox
  // and every thread) sits in one framed messenger: the conversation list on
  // the left stays mounted while threads change on the right.
  if (pathname.startsWith("/messages/new")) return <>{children}</>;
  return (
    <div data-messages-app className="mx-auto w-full max-w-[1600px] overflow-x-clip lg:px-6 lg:py-5">
      <div className="lg:grid lg:h-[calc(100dvh-var(--site-header-offset)-2.5rem)] lg:min-h-[360px] lg:grid-cols-[minmax(260px,320px)_minmax(0,1fr)] lg:overflow-hidden">
        <ConversationRail />
        <div ref={threadRef} className="h-full min-h-0 min-w-0">{children}</div>
      </div>
    </div>
  );
}
