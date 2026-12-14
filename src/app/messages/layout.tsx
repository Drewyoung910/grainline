import MessagesShell from "@/components/MessagesShell";
import { Suspense } from "react";
import MessageWorkspaceShell from "@/components/MessageWorkspaceShell";
import WorkspaceSidebar from "@/components/WorkspaceSidebar";
import WorkspaceSidebarData from "@/components/WorkspaceSidebarData";

export default function MessagesLayout({ children }: { children: React.ReactNode }) {
  return (
    // Blank on purpose: this covers the inbox, a thread and both workspace
    // frames before it's known which one is opening, so anything drawn here
    // would jump sideways when the real frame lands.
    <Suspense fallback={<div aria-busy="true" className="min-h-[calc(100dvh-var(--site-header-offset))]" />}>
      <MessageWorkspaceShell
        workshopSidebar={<Suspense fallback={<WorkspaceSidebar kind="workshop" />}><WorkspaceSidebarData kind="workshop" /></Suspense>}
        accountSidebar={<Suspense fallback={<WorkspaceSidebar kind="account" />}><WorkspaceSidebarData kind="account" /></Suspense>}
      >
        <MessagesShell>{children}</MessagesShell>
      </MessageWorkspaceShell>
    </Suspense>
  );
}
