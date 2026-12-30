import type { LinkProps } from "next/link";

export const REPLY_EXIT_MESSAGE =
  "Leave this conversation? You could lose your draft. If you pressed Send, check the conversation before trying again.";

// Check only the open conversation, at the moment a same-tab navigation starts.
// Inbox filtering and opening another tab leave this composer mounted.
export function guardReplyNavigation(composerFormId: string | null): LinkProps["onNavigate"] {
  if (!composerFormId) return undefined;
  return (event) => {
    const form = document.getElementById(composerFormId);
    if (form?.querySelector("[data-unsent-reply]") && !window.confirm(REPLY_EXIT_MESSAGE)) event.preventDefault();
  };
}
