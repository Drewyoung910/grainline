"use client";

import { useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { messageInboxActionPath, threadInboxPath } from "@/lib/messageInboxNavigation";
import { Archive } from "@/components/icons";
import { useToast } from "@/components/Toast";

export type ConversationArchiveResult = { ok: boolean; error?: string; href?: string };
type ArchiveAction = (previous: unknown, data: FormData) => Promise<ConversationArchiveResult>;

// Both operations remain authenticated, rate-limited Server Actions. Feedback
// follows the confirmed write; navigating to the inbox does not discard Undo.
export default function ConversationArchiveButton({ archived, archiveAction, unarchiveAction, compact = false }: {
  archived: boolean;
  archiveAction: ArchiveAction;
  unarchiveAction: ArchiveAction;
  compact?: boolean;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);

  function change(nextArchived: boolean, undo = false) {
    if (busy.current) return;
    const thread = typeof window === "undefined" ? null : window.location.pathname;
    busy.current = true;
    startTransition(async () => {
      try {
        const result = await (nextArchived ? archiveAction : unarchiveAction)(null, new FormData());
        if (!result.ok) {
          toast(result.error || "Couldn't change this conversation. Try again.", "error");
          return;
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
          if (thread && window.location.pathname !== thread) return;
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
