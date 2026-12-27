"use client";

import { createContext, useCallback, useContext, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { messageInboxActionPath, threadInboxPath } from "@/lib/messageInboxNavigation";
import { Archive } from "@/components/icons";
import { useToast } from "@/components/Toast";

export type ConversationArchiveResult = { ok: boolean; error?: string; href?: string };
type ArchiveAction = (previous: unknown, data: FormData) => Promise<ConversationArchiveResult>;

// A confirmed insert clears both archive flags. Hide the sending viewer's
// captured archive without refreshing away older pages of this conversation.
const Reopen = createContext<(() => void) | undefined>(undefined);

export function ThreadArchiveProvider({ archivedAt, children }: {
  archivedAt: string | null;
  children: ReactNode;
}) {
  const [reopenedThrough, setReopenedThrough] = useState(0);
  const version = archivedAt ? Date.parse(archivedAt) : 0;
  const reopen = useCallback(() => {
    // A delayed confirmation must not undo a newer archive.
    setReopenedThrough(previous => Math.max(previous, version));
  }, [version]);
  return <Reopen.Provider value={version > reopenedThrough ? reopen : undefined}>{children}</Reopen.Provider>;
}

export function useReopenThread() {
  return useContext(Reopen);
}

export function ThreadArchiveBadge() {
  return useReopenThread() ? (
    <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
      <span className="rounded-full bg-[#EFEAE0] px-2 py-[2px] text-[11px] text-neutral-700">
        Archived
      </span>
    </div>
  ) : null;
}

// Both operations remain authenticated, rate-limited Server Actions. Feedback
// follows the confirmed write; navigating to the inbox does not discard Undo.
export default function ConversationArchiveButton({ composerFormId, archiveAction, unarchiveAction, compact = false }: {
  composerFormId: string;
  archiveAction: ArchiveAction;
  unarchiveAction: ArchiveAction;
  compact?: boolean;
}) {
  const archived = Boolean(useReopenThread());
  const router = useRouter();
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);

  function hasDraft() {
    return Boolean(globalThis.document?.getElementById?.(composerFormId)?.querySelector("[data-unsent-reply]"));
  }

  function change(nextArchived: boolean, undo = false) {
    if (busy.current) return;
    const thread = typeof window === "undefined" ? null : window.location.pathname;
    const startedWithDraft = hasDraft();
    busy.current = true;
    startTransition(async () => {
      try {
        const result = await (nextArchived ? archiveAction : unarchiveAction)(null, new FormData());
        if (!result.ok) {
          toast(result.error || "Couldn't change this conversation. Try again.", "error");
          return;
        }
        const sameThread = thread && window.location.pathname === thread;
        const keepDraft = sameThread && (startedWithDraft || hasDraft());
        if (sameThread && (keepDraft || undo)) {
          document.dispatchEvent(new Event("grainline:archive-changed"));
        }
        if (undo) {
          toast(nextArchived ? "Conversation archived again" : "Conversation moved back to inbox", "success");
          router.refresh();
        } else {
          let used = false;
          toast(nextArchived ? "Conversation archived" : "Conversation moved to inbox", "success", {
            action: {
              label: "Undo",
              onClick: () => {
                if (used) return;
                used = true;
                change(!nextArchived, true);
              },
            },
          });
          // The inbox rail can update the filters without remounting this action.
          // Revalidation updates the header. Keep this thread mounted for a reply
          // that was already in progress or started while the action was pending.
          if ((thread && !sameThread) || keepDraft) return;
          if (result.href) {
            const href = thread
              ? messageInboxActionPath(threadInboxPath(new URLSearchParams(window.location.search)), nextArchived)
              : result.href;
            router.push(href);
          } else router.refresh();
        }
      } catch {
        // A lost response does not prove the change failed. Never silently
        // retry it or offer an inverse operation without a success response.
        toast("Couldn't confirm the conversation change. Refresh to check its status.", "error");
      } finally {
        busy.current = false;
      }
    });
  }

  const label = archived ? "Unarchive" : "Archive";
  return (
    <button
      type="button"
      disabled={pending}
      aria-busy={pending || undefined}
      aria-label={`${label} conversation`}
      onClick={() => change(!archived)}
      className={compact
        ? "inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-neutral-700 transition-colors hover:bg-[#F3EFE7] disabled:opacity-50"
        : "btn btn-sm btn-secondary"}
    >
      {compact ? <Archive size={19} /> : pending ? (archived ? "Unarchiving…" : "Archiving…") : label}
    </button>
  );
}
