"use client";

import { usePathname, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import WorkspaceShell from "@/components/WorkspaceShell";
import { threadInboxPath } from "@/lib/messageInboxNavigation";

export default function MessageWorkspaceShell({ children, workshopSidebar, accountSidebar }: {
  children: ReactNode;
  workshopSidebar: ReactNode;
  accountSidebar: ReactNode;
}) {
  const params = useSearchParams();
  const workspace = usePathname() === "/messages"
    ? params.get("workspace")
    : new URL(threadInboxPath(params), "https://grainline.invalid").searchParams.get("workspace");
  if (workspace !== "account" && workspace !== "workshop") return <>{children}</>;
  return <WorkspaceShell kindOverride={workspace} fitViewport workshopSidebar={workshopSidebar} accountSidebar={accountSidebar}>{children}</WorkspaceShell>;
}
