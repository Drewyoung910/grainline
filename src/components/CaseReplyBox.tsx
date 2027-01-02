// src/components/CaseReplyBox.tsx
"use client";
import { readApiErrorMessage } from "@/lib/apiError";
import { useCaseThread } from "@/components/CaseThreadActivity";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { CASE_MESSAGE_BODY_MAX_CODE_POINTS } from "@/lib/caseMessageBody";
import { shrinkLargeImageForRouteUpload } from "@/hooks/useR2Upload";
import {
  UPLOAD_MAX_COUNTS,
  validateUploadFile,
  validateUploadSelection,
} from "@/lib/uploadRules";

const MAX_CASE_MESSAGE_ATTACHMENTS =
  UPLOAD_MAX_COUNTS.caseEvidenceImage;

type PendingEvidence = {
  id: string;
  name: string;
  key: string | null;
  uploading: boolean;
  error: string | null;
};

export default function CaseReplyBox({
  caseId,
  threadHref,
  attachmentsEnabled,
}: {
  caseId: string;
  threadHref: string;
  attachmentsEnabled: boolean;
}) {
  const router = useRouter();
  const { activity, change } = useCaseThread();
  const submitting = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [body, setBody] = useState("");
  const replyId = useId();
  const replyLength = Array.from(body).length;
  const replyTooLong = replyLength > CASE_MESSAGE_BODY_MAX_CODE_POINTS;
  const [evidence, setEvidence] = useState<PendingEvidence[]>([]);
  const [loading, setLoading] = useState(false);
  const [checkThread, setCheckThread] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blocked = activity === "decision" || checkThread || loading;
  const isUploading = evidence.some((item) => item.uploading);
  const hasUploadError = evidence.some((item) => item.error);
  const imagesUnavailable = !attachmentsEnabled && evidence.length > 0;

  async function uploadEvidence(files: File[]) {
    const remaining = MAX_CASE_MESSAGE_ATTACHMENTS - evidence.length;
    if (files.length > remaining) {
      setError(`Choose up to ${remaining} more ${remaining === 1 ? "image" : "images"}. No new images were added.`);
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }
    if (!files.length) return;

    const pending = files.map((file) => ({
      id: crypto.randomUUID(),
      name: file.name,
      key: null,
      uploading: true,
      error: null,
    }));
    setEvidence((current) => [...current, ...pending]);
    setError(null);

    await Promise.all(
      files.map(async (file, index) => {
        const pendingItem = pending[index];
        try {
          validateUploadSelection(
            "caseEvidenceImage",
            file,
            evidence.length + index,
          );
          const upload = await shrinkLargeImageForRouteUpload(file);
          validateUploadFile(
            "caseEvidenceImage",
            upload,
            evidence.length + index,
          );
          const form = new FormData();
          form.set("file", upload);
          form.set("fileIndex", String(evidence.length + index));
          const response = await fetch(`/api/cases/${caseId}/attachments`, {
            method: "POST",
            redirect: "manual",
            signal: AbortSignal.timeout?.(90_000),
            body: form,
          });
          const data = (await response.json().catch(() => null)) as
            | { key?: string; error?: string }
            | null;
          if (!response.ok || typeof data?.key !== "string" || !data.key.trim()) {
            throw new Error(data?.error ?? "Evidence image upload failed.");
          }
          setEvidence((current) =>
            current.map((item) =>
              item.id === pendingItem.id
                ? { ...item, key: data.key!, uploading: false }
                : item,
            ),
          );
        } catch (uploadError) {
          const message =
            uploadError instanceof Error
              ? uploadError.message
              : "Evidence image upload failed.";
          setEvidence((current) =>
            current.map((item) =>
              item.id === pendingItem.id
                ? { ...item, uploading: false, error: message }
                : item,
            ),
          );
        }
      }),
    );
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting.current || checkThread || !body.trim() || replyTooLong || isUploading || hasUploadError || imagesUnavailable) return;
    if (!change(["draft"], "sending")) return;
    submitting.current = true;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/cases/${caseId}/messages`, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout?.(60_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          body,
          attachmentKeys: evidence
            .map((item) => item.key)
            .filter((key): key is string => Boolean(key)),
        }),
      });
      if (res.status >= 400 && res.status < 500 && res.status !== 408) {
        setError(await readApiErrorMessage(res, "Couldn’t send this reply."));
        submitting.current = false;
        change(["sending"], "draft");
        return;
      }
      // The endpoint returns 200 for a replay and 201 for a new message.
      const message = res.status === 200 || res.status === 201 ? await res.json() : null;
      if (message?.caseId !== caseId || typeof message.id !== "string" || !message.id.trim()
        || !Array.isArray(message.attachments) || message.attachments.length !== evidence.length
        || !message.attachments.every((item: { id?: unknown } | null) => typeof item?.id === "string" && item.id.trim())
        || new Set(message.attachments.map((item: { id: string }) => item.id)).size !== evidence.length) {
        throw new Error("Unconfirmed case reply");
      }
      setBody("");
      setEvidence([]);
      change(["sending"], "idle");
      submitting.current = false;
    } catch {
      // Keep the synchronous guard until the sender explicitly returns to the draft.
      change(["sending"], "checking");
      setCheckThread(true);
      return;
    } finally {
      setLoading(false);
    }
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <label htmlFor={replyId} className="block text-sm font-medium text-neutral-700">
        Reply
      </label>
      <textarea
        id={replyId}
        value={body}
        onChange={(e) => {
          const value = e.target.value;
          if (change(["idle", "draft"], value.trim() || evidence.length ? "draft" : "idle")) setBody(value);
        }}
        rows={3}
        placeholder="Write a reply…"
        aria-describedby={`${replyId}-count`}
        aria-invalid={replyTooLong || undefined}
        className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm"
        disabled={blocked || isUploading}
      />
      <p
        id={`${replyId}-count`}
        aria-live="polite"
        className={`text-right text-xs ${replyTooLong ? "text-red-600" : "text-neutral-500"}`}
      >
        {replyLength.toLocaleString()}/{CASE_MESSAGE_BODY_MAX_CODE_POINTS.toLocaleString()}
      </p>
      {attachmentsEnabled && (
        <div className="space-y-2">
          <label className="block text-xs font-medium text-neutral-700">
            Evidence images
            <span className="ml-1 font-normal text-neutral-500">
              (optional, up to {MAX_CASE_MESSAGE_ATTACHMENTS}; JPEG, PNG, or WebP)
            </span>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              disabled={
                blocked
                || isUploading
                || evidence.length >= MAX_CASE_MESSAGE_ATTACHMENTS
              }
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                if (!files.length || !change(["idle", "draft"], "upload")) return;
                const accepted = files.length <= MAX_CASE_MESSAGE_ATTACHMENTS - evidence.length;
                void uploadEvidence(files).finally(() => {
                  change(["upload"], accepted || body.trim() || evidence.length ? "draft" : "idle");
                });
              }}
              className="mt-1 block w-full text-xs text-neutral-600 file:mr-3 file:cursor-pointer file:rounded-full file:border-0 file:bg-[#EFEAE0] file:px-3.5 file:py-1.5 file:text-xs file:font-medium file:text-neutral-800 hover:file:bg-[#E3DCCB] disabled:file:cursor-not-allowed disabled:file:opacity-50"
            />
          </label>
          {evidence.length > 0 && (
            <ul className="space-y-1">
              {evidence.map((item) => (
                <li
                  key={item.id}
                  className="flex items-start justify-between gap-3 rounded-md border border-neutral-200 bg-white px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate text-neutral-700">{item.name}</p>
                    <p
                      className={
                        item.error ? "text-red-600" : "text-neutral-500"
                      }
                    >
                      {item.uploading
                        ? "Uploading securely…"
                        : item.error ?? "Ready to send"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (!change(["draft"], body.trim() || evidence.length > 1 ? "draft" : "idle")) return;
                      setEvidence((current) => current.filter(candidate => candidate.id !== item.id));
                    }}
                    disabled={blocked || isUploading}
                    className="shrink-0 border border-neutral-200 bg-white px-2 py-1 text-neutral-600 disabled:opacity-50"
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {imagesUnavailable && (
        <div className="text-sm text-neutral-700">
          Images are no longer available for this reply.{" "}
          <button type="button" className="underline" disabled={blocked || isUploading}
            onClick={() => {
              if (change(["draft"], body.trim() ? "draft" : "idle")) setEvidence([]);
            }}>Remove images from draft</button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {checkThread ? (
        <div role="status" className="space-y-2 text-sm">
          <p>We couldn’t confirm your reply. Check the thread before sending again. Your draft stays in this tab.</p>
          <div className="flex flex-wrap gap-2">
            <a href={threadHref} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm">
              Check thread<span className="sr-only"> (opens in a new tab)</span>
            </a>
            <button type="button" className="underline" onClick={() => {
              if (!change(["checking"], "draft")) return;
              submitting.current = false;
              setCheckThread(false);
            }}>Return to draft</button>
          </div>
        </div>
      ) : (
        <button
          type="submit"
          disabled={blocked || isUploading || hasUploadError || imagesUnavailable || !body.trim() || replyTooLong}
          className="btn btn-primary btn-sm"
        >
          {loading ? "Sending…" : isUploading ? "Uploading…" : "Send reply"}
        </button>
      )}
    </form>
  );
}
