"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { workspaceKindForPath, type WorkspaceKind } from "@/lib/workspaceNav";

// The two-column frame around Workshop and My account pages. Those pages keep
// their own <main>; the frame supplies the side gutters, so it lines each page
// up with the column instead of centering it inside.
export default function WorkspaceShell({
  workshopSidebar,
  accountSidebar,
  children,
  kindOverride,
  fitViewport = false,
}: {
  workshopSidebar?: React.ReactNode;
  accountSidebar: React.ReactNode;
  children: React.ReactNode;
  kindOverride?: WorkspaceKind | null;
  /** Messages shares the remaining phone height with the workspace nav. */
  fitViewport?: boolean;
}) {
  const pathname = usePathname();
  const kind = kindOverride ?? workspaceKindForPath(pathname);
  if (!kind) return <>{children}</>;
  return (
    <div className={`mx-auto w-full max-w-[1600px] px-4 sm:px-6 lg:grid lg:grid-cols-[230px_minmax(0,1fr)] lg:gap-10 lg:px-8 ${fitViewport ? "grid h-[calc(100dvh-var(--site-header-offset))] min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]" : ""}`}>
      {/* `contents` lets the mobile sticky nav use this full workspace frame as
          its containing block. Restore the grid item wrapper on desktop. */}
      <div className="contents lg:block lg:min-w-0">
        {kind === "workshop" ? workshopSidebar : accountSidebar}
      </div>
      <div className={`min-w-0 [&>main]:mx-0 [&>main]:w-full [&>main]:max-w-[1080px]! [&>main]:px-0 [&>main]:pb-12 [&>main]:pt-6 lg:[&>main]:pt-8 lg:[&>[data-messages-app]]:px-0 ${fitViewport ? "min-h-0 [&>[data-messages-app]]:h-full [&>[data-messages-app]>div]:h-full [&>[data-messages-app]>div]:min-h-0 [&_main[data-messages-app]]:h-full" : ""}`}>
        {children}
      </div>
    </div>
  );
}
