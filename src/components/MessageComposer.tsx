"use client";

import { useSearchParams } from "next/navigation";
import { threadInboxPath } from "@/lib/messageInboxNavigation";
import * as React from "react";
import Link from "next/link";
import { SubmitButton, useActionFormPending } from "@/components/ActionForm";
import { useReopenThread } from "@/components/ConversationArchiveButton";
import PrivateMessageAttachments, { type ComposerPrivateImage } from "@/components/PrivateMessageAttachments";
import { codePointLength } from "@/lib/textLength";

// Matches the server action's message length limit.
const MESSAGE_MAX_LENGTH = 2000;

export default function MessageComposer({
  placeholder = "Write a message…",
  successEventFormId,
  contextListing,
  conversationId,
  viewerId,
  attachmentsEnabled = false,
}: {
  placeholder?: string;
  successEventFormId?: string;
  contextListing?: { id: string; title: string } | null;
  conversationId?: string;
  viewerId: string;
  attachmentsEnabled?: boolean;
}) {
  const [value, setValue] = React.useState("");
  const [images, setImages] = React.useState<ComposerPrivateImage[]>([]);
  const [attachmentsBlocked, setAttachmentsBlocked] = React.useState(false);
  const blockedRef = React.useRef(false);
  const onAttachmentBlock = (blocked: boolean) => {
    blockedRef.current = blocked;
    setAttachmentsBlocked(blocked);
  };
  const taRef = React.useRef<HTMLTextAreaElement | null>(null);
  // The text that was actually sent. After a successful send only that text is
  // cleared, so anything typed while it was sending stays in the box.
  const reopen = useReopenThread();
  const submittedRef = React.useRef<{ text: string; replaced: boolean; reopen?: () => void } | null>(null);
  const pending = useActionFormPending();
  const valueLength = codePointLength(value);
  const overLimit = valueLength - MESSAGE_MAX_LENGTH;
  const canSend = (value.trim().length > 0 || images.length > 0) && valueLength <= MESSAGE_MAX_LENGTH && !(attachmentsEnabled && attachmentsBlocked);
  const hasDraft = value.length > 0 || images.length > 0 || attachmentsBlocked || pending;
  const nearLimit = valueLength > MESSAGE_MAX_LENGTH - 200;

  React.useEffect(() => {
    const field = taRef.current;
    const form = field?.form;
    if (!field || !form) return;
    const onSubmit = (event: SubmitEvent) => {
      // Also cover implicit submits before React has painted the disabled button.
      if (attachmentsEnabled && blockedRef.current) {
        event.preventDefault();
        return;
      }
      submittedRef.current = { text: field.value, replaced: false, reopen };
    };
    // A single paste can replace the submitted text with a new draft that
    // starts the same way. Check the caret before the edit, but count only
    // completed edits. Even identical replacements may skip React's onChange.
    let editingPrefix: typeof submittedRef.current = null;
    const beforeInput = () => {
      const sent = submittedRef.current;
      editingPrefix = sent && field.selectionStart < sent.text.length ? sent : null;
    };
    const onInput = () => {
      if (editingPrefix) editingPrefix.replaced = true;
      editingPrefix = null;
    };
    form.addEventListener("submit", onSubmit);
    field.addEventListener("beforeinput", beforeInput);
    field.addEventListener("input", onInput);
    return () => {
      form.removeEventListener("submit", onSubmit);
      field.removeEventListener("beforeinput", beforeInput);
      field.removeEventListener("input", onInput);
    };
  }, [attachmentsEnabled, reopen]);

  // Keep fast sends quiet. A pending reply is not proof of delivery.
  const [sendingFor, setSendingFor] = React.useState<"moment" | "while" | null>(null);
  React.useEffect(() => {
    if (!pending) {
      setSendingFor(null);
      return;
    }
    const soon = window.setTimeout(() => setSendingFor("moment"), 600);
    const later = window.setTimeout(() => setSendingFor("while"), 8000);
    return () => {
      window.clearTimeout(soon);
      window.clearTimeout(later);
    };
  }, [pending]);

  // Grow with the text up to 160px. Measured after every value change,
  // including the ones a send makes, and whenever the field's width changes
  // (rotation, a resized pane), since the same text then wraps differently.
  const fitHeight = React.useCallback(() => {
    const field = taRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = Math.min(field.scrollHeight, 160) + "px";
  }, []);
  React.useLayoutEffect(fitHeight, [value, fitHeight]);
  React.useEffect(() => {
    const field = taRef.current;
    if (!field || typeof ResizeObserver === "undefined") return;
    let width = field.clientWidth;
    const observer = new ResizeObserver(() => {
      if (field.clientWidth === width) return;
      width = field.clientWidth;
      fitHeight();
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [fitHeight]);

  // Clear after successful submit (make sure ActionForm dispatches `actionform:ok`)
  React.useEffect(() => {
    const onOk = (event: Event) => {
      if (successEventFormId) {
        const formId = event instanceof CustomEvent ? event.detail?.formId : null;
        if (formId !== successEventFormId) return;
      }
      const sent = submittedRef.current;
      if (sent === null) return;
      submittedRef.current = null;
      sent.reopen?.();
      setImages([]);
      // Only strip an uninterrupted submitted prefix. A replacement draft
      // may start with the same word or even repeat the exact original text.
      if (!sent.replaced && sent.text) {
        setValue(current => current.startsWith(sent.text) ? current.slice(sent.text.length) : current);
      }
    };
    document.addEventListener("actionform:ok", onOk);
    return () => document.removeEventListener("actionform:ok", onOk);
  }, [successEventFormId]);

  // One pinned bar at the foot of the thread: a soft rounded field with the
  // send button inside it. The thread pane above owns all scrolling.
  const sendIcon = (
    <svg className="h-[18px] w-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 19V5M6 11l6-6 6 6" />
    </svg>
  );
  return (
    <div data-unsent-reply={hasDraft || undefined} className="w-full min-w-0 max-w-full shrink-0 overflow-x-clip border-t border-dashed border-stone-200/70 bg-[#F7F5F0] px-3 pt-3 [padding-bottom:calc(0.75rem+env(safe-area-inset-bottom))] sm:px-5 lg:pb-4">
      {attachmentsEnabled && conversationId && <PrivateMessageAttachments conversationId={conversationId}
        viewerId={viewerId} images={images} onChange={setImages} disabled={pending} onBlocked={onAttachmentBlock} />}
      <input type="hidden" name="attachments" value={JSON.stringify(images.map(({ key, name }) => ({ key, name })))} />
      {contextListing ? (
        <div className="mb-2 flex items-center gap-2 rounded-xl bg-[#F7F5F0] px-3 py-2 text-xs text-neutral-700 ring-1 ring-stone-200/70">
          <span className="min-w-0 flex-1 truncate">
            About <span className="font-medium text-neutral-900">{contextListing.title}</span>
          </span>
          {conversationId && <RemoveListingLink conversationId={conversationId} />}
        </div>
      ) : null}
      <div className="flex w-full min-w-0 items-end gap-2 rounded-[1.4rem] border border-[#2C1F1A]/16 bg-white py-1.5 pl-4 pr-1.5 shadow-[0_4px_14px_-12px_rgba(44,31,26,0.75)] field-shell">
        <textarea
          ref={taRef}
          name="body"
          aria-label="Message"
          aria-describedby={nearLimit ? "message-length" : undefined}
          rows={1}
          value={value}
          onChange={(e) => {
            const draft = e.target.value;
            const sent = submittedRef.current;
            if (sent && !draft.startsWith(sent.text)) sent.replaced = true;
            setValue(draft);
          }}
          onKeyDown={(e) => {
            // Safari can report composition with keyCode 229 after
            // isComposing has already changed. Neither event is a send.
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (e.repeat) return;
              if (canSend && !pending) e.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder={placeholder}
          className="message-composer-field max-h-40 min-w-0 flex-1 resize-none self-center overflow-y-auto border-0 bg-transparent py-1.5 text-base leading-6 lg:text-[15px] focus-visible:shadow-none focus-visible:outline-none"
        />

        {canSend ? (
          <SubmitButton
            pendingLabel={<span className="opacity-60">{sendIcon}</span>}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#2C1F1A] text-[#FBF8F3] transition-[background-color,scale] hover:bg-[#3A2A24] disabled:opacity-60 press"
            aria-label="Send message"
          >
            {sendIcon}
          </SubmitButton>
        ) : (
          <button
            type="button"
            disabled
            aria-label="Send message"
            className="flex h-11 w-11 shrink-0 cursor-not-allowed items-center justify-center rounded-full bg-[#2C1F1A]/25 text-white"
          >
            {sendIcon}
          </button>
        )}
      </div>

      <p role="status" className={pending && sendingFor ? "mt-1.5 px-2 text-xs text-neutral-600" : "sr-only"}>
        {pending && sendingFor === "while" ? "Still sending. Keep this page open." : pending && sendingFor ? "Sending…" : ""}
      </p>
      {nearLimit ? (
        <p id="message-length" aria-live="polite" className="mt-1.5 px-2 text-right text-xs tabular-nums text-neutral-500">
          {overLimit > 0
            ? `Remove ${overLimit.toLocaleString("en-US")} more character${overLimit === 1 ? "" : "s"} to send.`
            : `${valueLength.toLocaleString("en-US")} / ${MESSAGE_MAX_LENGTH.toLocaleString("en-US")}`}
        </p>
      ) : null}
      <input
        type="hidden"
        name="contextListingId"
        value={contextListing?.id ?? ""}
      />
    </div>
  );
}

// The rail changes filters without rerendering the server page. Use the
// same live, validated return path as Back when dropping the listing.
function RemoveListingLink({ conversationId }: { conversationId: string }) {
  const inbox = threadInboxPath(useSearchParams());
  const thread = `/messages/${conversationId}`;
  const href = inbox === "/messages" ? thread : `${thread}?${new URLSearchParams({ returnTo: inbox })}`;
  return (
    <Link href={href} prefetch={false} className="shrink-0 font-medium text-neutral-700 underline-offset-4 hover:text-neutral-950 hover:underline">
      Remove
    </Link>
  );
}
