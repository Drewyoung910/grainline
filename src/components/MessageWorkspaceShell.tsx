"use client";

import { usePathname, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import WorkspaceShell from "@/components/WorkspaceShell";
import { messageWorkspaceForPath } from "@/lib/messageInboxNavigation";

export default function MessageWorkspaceShell({ children, workshopSidebar, accountSidebar }: {
  children: ReactNode;
  workshopSidebar: ReactNode;
  accountSidebar: ReactNode;
}) {
  const workspace = messageWorkspaceForPath(usePathname(), useSearchParams());
  if (!workspace) return <>{children}</>;
  return <WorkspaceShell kindOverride={workspace} fitViewport workshopSidebar={workshopSidebar} accountSidebar={accountSidebar}>{children}</WorkspaceShell>;
}
