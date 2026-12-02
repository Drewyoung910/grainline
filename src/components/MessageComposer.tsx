"use client";

import * as React from "react";
import Link from "next/link";
import { SubmitButton } from "@/components/ActionForm";

export default function MessageComposer({
  placeholder = "Write a message…",
  successEventFormId,
  contextListing,
  clearContextHref,
}: {
  placeholder?: string;
  successEventFormId?: string;
  contextListing?: { id: string; title: string } | null;
  clearContextHref?: string;
}) {
  const [value, setValue] = React.useState("");
  const taRef = React.useRef<HTMLTextAreaElement | null>(null);
  const canSend = value.trim().length > 0;

  // Clear after successful submit (make sure ActionForm dispatches `actionform:ok`)
  React.useEffect(() => {
    const onOk = (event: Event) => {
      if (successEventFormId) {
        const formId = event instanceof CustomEvent ? event.detail?.formId : null;
        if (formId !== successEventFormId) return;
      }
      setValue("");
      if (taRef.current) {
        taRef.current.value = "";
        taRef.current.style.height = "auto";
      }
    };
    document.addEventListener("actionform:ok", onOk);
    return () => document.removeEventListener("actionform:ok", onOk);
  }, [successEventFormId]);

  return (
    <div className="sticky bottom-0 w-full min-w-0 max-w-full overflow-x-clip border-t border-neutral-200 bg-[#EFEAE0] px-3 pt-3 [padding-bottom:calc(0.75rem+env(safe-area-inset-bottom))] shadow-[0_-2px_8px_-4px_rgba(0,0,0,0.05)] sm:bottom-6 sm:mt-3 sm:rounded-2xl sm:border sm:border-stone-200/70 sm:px-4 sm:shadow-md">
      {contextListing ? (
        <div className="mb-2 flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span className="min-w-0 flex-1 truncate">
            Regarding <span className="font-medium">{contextListing.title}</span>
          </span>
          {clearContextHref ? (
            <Link href={clearContextHref} className="shrink-0 font-medium underline">
              Remove
            </Link>
          ) : null}
        </div>
      ) : null}
      <div className="flex w-full min-w-0 items-end gap-2">
        <textarea
          ref={taRef}
          name="body"
          aria-label="Message"
          rows={1}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            e.target.style.height = "auto";
            e.target.style.height = Math.min(e.target.scrollHeight, 160) + "px";
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (canSend) e.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder={placeholder}
          className="min-w-0 flex-1 resize-none rounded-2xl border-2 border-stone-300 bg-[#F7F5F0] px-4 py-2.5 text-sm max-h-40 overflow-y-auto transition-colors"
        />

        {canSend ? (
          <SubmitButton
            pendingLabel="Sending…"
            className="rounded-full bg-[#2C1F1A] hover:bg-[#3A2A24] px-4 sm:px-5 py-2 text-white text-sm font-medium disabled:opacity-50 min-h-[40px] min-w-[40px] flex items-center justify-center transition-colors"
          >
            <span className="hidden sm:inline">Send</span>
            <svg className="sm:hidden h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" />
            </svg>
          </SubmitButton>
        ) : (
          <button
            type="button"
            disabled
            className="cursor-not-allowed rounded-full bg-[#2C1F1A]/40 px-4 sm:px-5 py-2 text-white text-sm font-medium min-h-[40px] min-w-[40px] flex items-center justify-center"
          >
            <span className="hidden sm:inline">Send</span>
            <svg className="sm:hidden h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" />
            </svg>
          </button>
        )}
      </div>

      <input
        type="hidden"
        name="contextListingId"
        value={contextListing?.id ?? ""}
      />
    </div>
  );
}
