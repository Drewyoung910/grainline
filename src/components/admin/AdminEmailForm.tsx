"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { X } from "@/components/icons";
import { readApiErrorMessage } from "@/lib/apiError";

export function AdminEmailForm({
  userId,
  userName,
  defaultTo,
  defaultSubject = "",
  defaultBody = "",
  defaultOpen = false,
  lockRecipient = false,
  triggerLabel,
  contextLabel,
  formTitle,
  triggerClassName = "btn btn-secondary btn-sm",
  allowServerSend = true,
  note,
}: {
  userId?: string;
  userName?: string;
  defaultTo?: string;
  defaultSubject?: string;
  defaultBody?: string;
  defaultOpen?: boolean;
  lockRecipient?: boolean;
  triggerLabel?: string;
  contextLabel?: string;
  formTitle?: string;
  triggerClassName?: string;
  allowServerSend?: boolean;
  /** Replaces the default hint under the send buttons. */
  note?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [toEmail, setToEmail] = useState(defaultTo ?? "");
  const [subject, setSubject] = useState(defaultSubject);
  const [body, setBody] = useState(defaultBody);
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState("");
  // Editing or closing the form cannot settle an earlier send.
  const [unconfirmed, setUnconfirmed] = useState(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const recipientRef = useRef<HTMLInputElement>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const focusEditorRef = useRef(false);
  const restoreTriggerRef = useRef(false);
  const sendStateRef = useRef<"idle" | "sending" | "sent">("idle");
  const mountedRef = useRef(true);
  const formId = useId();
  const toEmailId = `${formId}-to-email`;
  const subjectId = `${formId}-subject`;
  const bodyId = `${formId}-body`;
  const statusId = `${formId}-status`;

  useLayoutEffect(() => {
    if (open && focusEditorRef.current) {
      focusEditorRef.current = false;
      (recipientRef.current ?? subjectRef.current)?.focus({ preventScroll: true });
    } else if (!open && restoreTriggerRef.current) {
      restoreTriggerRef.current = false;
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, [open]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  function closeEditor() {
    if (sendStateRef.current === "sending") return;
    restoreTriggerRef.current = formRef.current?.contains(document.activeElement) ?? false;
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
    if (sendStateRef.current === "sent") {
      setSubject(defaultSubject);
      setBody(defaultBody);
    }
    sendStateRef.current = "idle";
    setStatus("idle");
    setErrorMessage("");
    setOpen(false);
  }

  function clearFeedback() {
    if (sendStateRef.current !== "idle") return;
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
    if (status !== "sending") setStatus("idle");
    setErrorMessage("");
  }

  async function handleSend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!allowServerSend) return;
    if (sendStateRef.current !== "idle") return;
    if (!subject.trim() || !body.trim()) return;
    if (!userId && !toEmail.trim()) return;
    sendStateRef.current = "sending";
    setStatus("sending");
    setErrorMessage("");
    const payload: Record<string, string> = { subject, body };
    if (userId) {
      payload.userId = userId;
    } else {
      payload.email = toEmail.trim();
    }
    try {
      const res = await fetch("/api/admin/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!mountedRef.current) return;
      if (!res.redirected && res.status >= 400 && res.status < 500 && res.status !== 408) {
        const message = await readApiErrorMessage(res, "This email could not be sent.");
        if (!mountedRef.current) return;
        setErrorMessage(message);
        setStatus("error");
        return;
      }
      const accepted = !res.redirected && res.status === 200 && (await res.json())?.ok === true;
      if (!mountedRef.current) return;
      if (!accepted) {
        setUnconfirmed(true);
        setStatus("error");
        return;
      }
      setUnconfirmed(false);
      sendStateRef.current = "sent";
      setStatus("sent");
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      closeTimerRef.current = setTimeout(() => {
        closeEditor();
      }, 1500);
    } catch {
      if (!mountedRef.current) return;
      setUnconfirmed(true);
      setStatus("error");
    } finally {
      if (sendStateRef.current === "sending") sendStateRef.current = "idle";
    }
  }

  const label = formTitle ?? (userName ? `Email ${userName}` : "Send email");
  const resolvedTriggerLabel = triggerLabel ?? (userId ? "Send email" : label);
  const recipient = userId ? "" : toEmail.trim();
  const mailtoHref = recipient
    ? `mailto:${encodeURIComponent(recipient)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
    : null;

  if (!open) {
    return (
      <button
        ref={triggerRef}
        type="button"
        onClick={() => { focusEditorRef.current = true; setOpen(true); }}
        className={triggerClassName}
      >
        {resolvedTriggerLabel}
      </button>
    );
  }

  return (
    <form ref={formRef} onSubmit={handleSend} className="mt-2 space-y-3 rounded-xl border border-neutral-200 bg-[#FAF8F4] p-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-sm font-semibold text-neutral-900">{label}</div>
          {contextLabel && <div className="mt-0.5 text-xs text-neutral-500">{contextLabel}</div>}
        </div>
        <button
          type="button"
          onClick={closeEditor}
          disabled={status === "sending"}
          aria-label="Close email form"
          className="-mr-1 -mt-1 rounded-full p-1.5 text-neutral-500 transition-colors hover:bg-white hover:text-neutral-900"
        >
          <X size={16} />
        </button>
      </div>
      {!userId && (
        <div className="space-y-1">
          <label htmlFor={toEmailId} className="block text-xs font-medium text-neutral-700">To</label>
          {lockRecipient ? (
            <input
              id={toEmailId}
              type="email"
              readOnly
              disabled={status === "sending" || status === "sent"}
              value={toEmail}
              className="w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-700 outline-none"
            />
          ) : (
            <input
              ref={recipientRef}
              id={toEmailId}
              type="email"
              autoComplete="email"
              disabled={status === "sending" || status === "sent"}
              maxLength={254}
              placeholder="Email address"
              value={toEmail}
              onChange={(event) => {
                setToEmail(event.target.value);
                clearFeedback();
              }}
              className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none transition-colors"
            />
          )}
        </div>
      )}
      <div className="space-y-1">
        <label htmlFor={subjectId} className="block text-xs font-medium text-neutral-700">Subject</label>
        <input
          ref={subjectRef}
          id={subjectId}
          type="text"
          disabled={status === "sending" || status === "sent"}
          maxLength={200}
          placeholder="Subject"
          value={subject}
          onChange={(event) => {
            setSubject(event.target.value);
            clearFeedback();
          }}
          className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none transition-colors"
        />
      </div>
      <div className="space-y-1">
        <label htmlFor={bodyId} className="block text-xs font-medium text-neutral-700">Message</label>
        <textarea
          disabled={status === "sending" || status === "sent"}
          id={bodyId}
          rows={5}
          maxLength={5000}
          placeholder="Write your reply…"
          value={body}
          onChange={(event) => {
            setBody(event.target.value);
            clearFeedback();
          }}
          aria-describedby={statusId}
          className="w-full resize-y rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm leading-6 outline-none transition-colors"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {allowServerSend && (
          <button
            type="submit"
            aria-describedby={unconfirmed ? statusId : undefined}
            disabled={status === "sending" || status === "sent" || !subject.trim() || !body.trim() || (!userId && !toEmail.trim())}
            className="btn btn-primary btn-sm"
          >
            {status === "sending" ? "Sending…" : unconfirmed ? "Send again through Grainline" : "Send through Grainline"}
          </button>
        )}
        {mailtoHref && status !== "sending" && status !== "sent" && (
          <a href={mailtoHref} aria-describedby={unconfirmed ? statusId : undefined} className="btn btn-secondary btn-sm">
            Open email app
          </a>
        )}
      </div>
      {note ? (
        <p className="text-xs leading-5 text-neutral-500">{note}</p>
      ) : !allowServerSend && mailtoHref ? (
        <p className="text-xs leading-5 text-neutral-500">
          Open your email app to reply. Sending through Grainline is available to administrators.
        </p>
      ) : !userId && mailtoHref ? (
        <p className="text-xs leading-5 text-neutral-500">
          Send through Grainline for a registered user, or use your email app for an external requester.
        </p>
      ) : null}
      <div id={statusId} role="status" aria-live="polite" className="min-h-4 text-xs">
        {status === "sent" && <span className="font-medium text-green-700">Accepted for sending.</span>}
        {unconfirmed && (
          <p className="text-amber-900">
            We couldn’t confirm an earlier send. The email may already be on its way.
            Check before sending another copy.
          </p>
        )}
        {status === "error" && errorMessage && <span className="text-red-700">{errorMessage}</span>}
      </div>
    </form>
  );
}
