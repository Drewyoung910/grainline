import MessagesShell from "@/components/MessagesShell";
import { Suspense } from "react";
import MessageWorkspaceShell from "@/components/MessageWorkspaceShell";
import WorkspaceSidebar from "@/components/WorkspaceSidebar";
import WorkspaceSidebarData from "@/components/WorkspaceSidebarData";

export default function MessagesLayout({ children }: { children: React.ReactNode }) {
  return (
    // Keep loading feedback independent of the inbox or conversation layout.
    <Suspense fallback={<div role="status" className="grid min-h-[calc(100dvh-var(--site-header-offset))] place-items-center text-sm text-neutral-600">
      Loading messages…
    </div>}>
      <MessageWorkspaceShell
        workshopSidebar={<Suspense fallback={<WorkspaceSidebar kind="workshop" />}><WorkspaceSidebarData kind="workshop" /></Suspense>}
        accountSidebar={<Suspense fallback={<WorkspaceSidebar kind="account" />}><WorkspaceSidebarData kind="account" /></Suspense>}
      >
        <MessagesShell>{children}</MessagesShell>
      </MessageWorkspaceShell>
    </Suspense>
  );
}
