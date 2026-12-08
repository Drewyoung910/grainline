import MessagesShell from "@/components/MessagesShell";
import { Suspense } from "react";
import MessageWorkspaceShell from "@/components/MessageWorkspaceShell";
import WorkspaceSidebar from "@/components/WorkspaceSidebar";
import WorkspaceSidebarData from "@/components/WorkspaceSidebarData";
import InboxLoading from "./loading";

export default function MessagesLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<InboxLoading />}>
      <MessageWorkspaceShell
        workshopSidebar={<Suspense fallback={<WorkspaceSidebar kind="workshop" />}><WorkspaceSidebarData kind="workshop" /></Suspense>}
        accountSidebar={<Suspense fallback={<WorkspaceSidebar kind="account" />}><WorkspaceSidebarData kind="account" /></Suspense>}
      >
        <MessagesShell>{children}</MessagesShell>
      </MessageWorkspaceShell>
    </Suspense>
  );
}
