"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";
import { ChevronRight, CheckCircle } from "@/components/icons";
import { seedSupportReference } from "@/lib/supportReference";
import CopyReference from "@/components/CopyReference";
import { readApiErrorMessage } from "@/lib/apiError";

type TopicOption = {
  value: string;
  label: string;
};

type Receipt = {
  requestId: string;
  slaDueAt: string;
};

type Props = {
  endpoint: string;
  topics: TopicOption[];
  submitLabel: string;
  successTitle: string;
  successMessage: string;
  includeOrderField?: boolean;
  showDeadline?: boolean;
};

function fieldClass() {
  return "w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900";
}

function formatDate(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("en-US", {
    month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
    timeZone: "UTC", timeZoneName: "short",
  });
}

const subscribe = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

const DEFINITE_REJECTION_STATUSES = new Set([400, 401, 403, 413, 429]);
const REQUEST_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,190}$/i;

async function confirmedReceipt(response: Response): Promise<Receipt | null> {
  if (response.status !== 202 || response.redirected) return null;

  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (
    !body
    || body.ok !== true
    || body.error != null
    || typeof body.requestId !== "string"
    || !REQUEST_ID_PATTERN.test(body.requestId)
    || typeof body.slaDueAt !== "string"
  ) {
    return null;
  }

  const dueAt = new Date(body.slaDueAt);
  if (Number.isNaN(dueAt.getTime()) || dueAt.toISOString() !== body.slaDueAt) return null;
  return { requestId: body.requestId, slaDueAt: body.slaDueAt };
}

export default function SupportRequestForm({
  endpoint,
  topics,
  submitLabel,
  successTitle,
  successMessage,
  includeOrderField = true,
  showDeadline = false,
}: Props) {
  const [status, setStatus] = useState<"idle" | "loading" | "success" | "error" | "uncertain">("idle");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const ready = useSyncExternalStore(subscribe, clientReady, serverReady);
  const contactEmail = endpoint === "/api/legal/data-request" ? "legal@thegrainline.com" : "support@thegrainline.com";
  const mounted = useRef(false);
  const busy = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const commissionLine = useRef("");
  const errorRef = useRef<HTMLParagraphElement>(null);
  const receiptHeadingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    mounted.current = true;
    if (endpoint === "/api/support" && includeOrderField && formRef.current && !commissionLine.current) {
      commissionLine.current = seedSupportReference(formRef.current, window.location.hash);
    }
    return () => {
      mounted.current = false;
    };
  }, [endpoint, includeOrderField]);

  useEffect(() => {
    if (status === "success") receiptHeadingRef.current?.focus();
    if (status === "error" || status === "uncertain") errorRef.current?.focus();
  }, [status]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy.current) return;

    const form = event.currentTarget;
    const formData = new FormData(form);
    if (commissionLine.current) {
      const details = String(formData.get("message") ?? "").replace(commissionLine.current, "").trim();
      if (Array.from(details).length < 10) {
        setError("Add at least 10 characters describing your concern.");
        setStatus("error");
        return;
      }
    }
    busy.current = true;
    setError("");
    setStatus("loading");

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formData.get("name"),
          email: formData.get("email"),
          topic: formData.get("topic"),
          orderId: formData.get("orderId"),
          listingId: formData.get("listingId"),
          message: formData.get("message"),
        }),
      });

      if (DEFINITE_REJECTION_STATUSES.has(response.status)) {
        const message = await readApiErrorMessage(response, "Could not submit your request.");
        if (!mounted.current) return;
        busy.current = false;
        setError(message);
        setStatus("error");
        return;
      }

      const nextReceipt = await confirmedReceipt(response);
      if (!nextReceipt) throw new Error("Unconfirmed support request intake");
      if (!mounted.current) return;

      setReceipt(nextReceipt);
      form.reset();
      setStatus("success");
    } catch {
      if (!mounted.current) return;
      setStatus("uncertain");
    }
  }

  const dueDate = showDeadline ? formatDate(receipt?.slaDueAt ?? null) : null;

  if (status === "success" && receipt) {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="rounded-lg border border-green-200 bg-green-50 px-5 py-5 text-green-900"
      >
        <div className="flex items-start gap-3">
          <CheckCircle size={20} className="mt-0.5 shrink-0" />
          <div className="space-y-2">
            <h2 ref={receiptHeadingRef} tabIndex={-1} className="text-base font-semibold">
              {successTitle}
            </h2>
            <p className="text-sm leading-6">{successMessage}</p>
            {(receipt.requestId || dueDate) && (
              <dl className="grid gap-1 text-sm">
                {receipt.requestId && (
                  <div>
                    <dt className="inline font-medium">Request ID: </dt>
                    <dd className="inline font-mono text-xs">{receipt.requestId}</dd>
                  </div>
                )}
                {dueDate && (
                  <div>
                    <dt className="inline font-medium">Response deadline: </dt>
                    <dd className="inline">{dueDate}</dd>
                  </div>
                )}
              </dl>
            )}
            {receipt.requestId && (
              <CopyReference value={receipt.requestId} label="request ID" />
            )}
          </div>
        </div>
      </div>
    );
  }

  // Only the hydrated JSON handler can send. Outside a dialog, method="dialog"
  // prevents native navigation and keeps contact details out of the URL.
  return (
    <form ref={formRef} method="dialog" onSubmit={handleSubmit} className="rounded-lg border border-neutral-200 bg-white p-5 shadow-sm">
      <noscript>Sending this form requires JavaScript.</noscript>
      {/* Fields lock while the request sends, so a late answer can't clear
          corrections typed in the meantime. */}
      <fieldset disabled={status === "loading"} className="m-0 min-w-0 border-0 p-0">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="space-y-1.5 text-sm font-medium text-neutral-800">
          Name
          <input name="name" type="text" autoComplete="name" maxLength={100} className={fieldClass()} />
        </label>

        <label className="space-y-1.5 text-sm font-medium text-neutral-800">
          Email
          <input name="email" type="email" autoComplete="email" required maxLength={254} className={fieldClass()} />
        </label>

        <label className="space-y-1.5 text-sm font-medium text-neutral-800">
          Topic
          <select name="topic" required className={fieldClass()} defaultValue={topics[0]?.value ?? "other"}>
            {topics.map((topic) => (
              <option key={topic.value} value={topic.value}>
                {topic.label}
              </option>
            ))}
          </select>
        </label>

        {includeOrderField && (
          <div className="space-y-1.5">
            <label htmlFor="support-order-id" className="block text-sm font-medium text-neutral-800">Order ID</label>
            <input id="support-order-id" name="orderId" type="text" maxLength={80} className={fieldClass()} aria-describedby="support-order-id-hint" />
            <p id="support-order-id-hint" className="text-xs text-neutral-600">
              On the order page, choose “Copy full order ID” and paste it here.
            </p>
          </div>
        )}

        {includeOrderField && (
          <label className="space-y-1.5 text-sm font-medium text-neutral-800">
            Listing ID
            <input name="listingId" type="text" maxLength={80} className={fieldClass()} />
          </label>
        )}
      </div>

      <label className="mt-4 block space-y-1.5 text-sm font-medium text-neutral-800">
        Message
        <textarea
          name="message"
          rows={7}
          required
          minLength={10}
          maxLength={4000}
          className={fieldClass()}
        />
      </label>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        {status === "uncertain" ? (
          <>
            <p ref={errorRef} tabIndex={-1} role="alert" className="text-sm text-amber-900">
              We couldn’t confirm your request. It may already be recorded. Before sending it again,
              check with {contactEmail}.
            </p>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                busy.current = false;
                setStatus("idle");
              }}
            >
              Return to draft
            </button>
          </>
        ) : (
          <button
            type="submit"
            disabled={!ready || status === "loading"}
            className="group btn btn-primary inline-flex items-center gap-1"
          >
            {status === "loading" ? "Submitting..." : submitLabel}
            <ChevronRight size={16} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </button>
        )}
        {!ready && (
          <p className="text-sm text-neutral-700">
            If the button stays disabled, email <span className="break-all">{contactEmail}</span>.
          </p>
        )}
        {status === "error" && error && (
          <p ref={errorRef} tabIndex={-1} role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
      </div>
      </fieldset>
    </form>
  );
}
