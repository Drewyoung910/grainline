"use client";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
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
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const formId = useId();
  const toEmailId = `${formId}-to-email`;
  const subjectId = `${formId}-subject`;
  const bodyId = `${formId}-body`;
  const statusId = `${formId}-status`;

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  function clearFeedback() {
    if (status !== "sending") setStatus("idle");
    setErrorMessage("");
  }

  async function handleSend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!allowServerSend) return;
    if (!subject.trim() || !body.trim()) return;
    if (!userId && !toEmail.trim()) return;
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
      if (!res.ok) {
        setErrorMessage(await readApiErrorMessage(res, "This email could not be sent."));
        setStatus("error");
        return;
      }
      setStatus("sent");
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      closeTimerRef.current = setTimeout(() => {
        setOpen(false);
        setSubject(defaultSubject);
        setBody(defaultBody);
        setStatus("idle");
        closeTimerRef.current = null;
      }, 1500);
    } catch {
      setErrorMessage("Network error. Try again or use your email app.");
      setStatus("error");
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
        type="button"
        onClick={() => setOpen(true)}
        className={triggerClassName}
      >
        {resolvedTriggerLabel}
      </button>
    );
  }

  return (
    <form onSubmit={handleSend} className="mt-2 space-y-3 rounded-xl border border-neutral-200 bg-[#FAF8F4] p-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-sm font-semibold text-neutral-900">{label}</div>
          {contextLabel && <div className="mt-0.5 text-xs text-neutral-500">{contextLabel}</div>}
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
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
              value={toEmail}
              className="w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-700 outline-none"
            />
          ) : (
            <input
              id={toEmailId}
              type="email"
              autoComplete="email"
              maxLength={254}
              placeholder="Email address"
              value={toEmail}
              onChange={(event) => {
                setToEmail(event.target.value);
                clearFeedback();
              }}
              className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none transition focus:border-neutral-500 focus:ring-2 focus:ring-neutral-200"
            />
          )}
        </div>
      )}
      <div className="space-y-1">
        <label htmlFor={subjectId} className="block text-xs font-medium text-neutral-700">Subject</label>
        <input
          id={subjectId}
          type="text"
          maxLength={200}
          placeholder="Subject"
          value={subject}
          onChange={(event) => {
            setSubject(event.target.value);
            clearFeedback();
          }}
          className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none transition focus:border-neutral-500 focus:ring-2 focus:ring-neutral-200"
        />
      </div>
      <div className="space-y-1">
        <label htmlFor={bodyId} className="block text-xs font-medium text-neutral-700">Message</label>
        <textarea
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
          className="w-full resize-y rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm leading-6 outline-none transition focus:border-neutral-500 focus:ring-2 focus:ring-neutral-200"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {allowServerSend && (
          <button
            type="submit"
            disabled={status === "sending" || !subject.trim() || !body.trim() || (!userId && !toEmail.trim())}
            className="btn btn-primary btn-sm"
          >
            {status === "sending" ? "Sending…" : "Send through Grainline"}
          </button>
        )}
        {mailtoHref && (
          <a href={mailtoHref} className="btn btn-secondary btn-sm">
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
        {status === "sent" && <span className="font-medium text-green-700">Sent through Grainline.</span>}
        {status === "error" && <span className="text-red-700">{errorMessage}</span>}
      </div>
    </form>
  );
}
