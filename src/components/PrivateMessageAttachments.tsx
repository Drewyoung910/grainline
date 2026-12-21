"use client";

import * as React from "react";
import { RENDERED_ACCOUNT_HEADER } from "@/lib/renderedAccountPrecondition";
import { uploadKeyUserSegment } from "@/lib/uploadKey";
import { privateMessageKeyMatches, PRIVATE_MESSAGE_IMAGE_TYPES, PRIVATE_MESSAGE_INPUT_MAX_BYTES, PRIVATE_MESSAGE_MAX_ATTACHMENTS,
  type PendingPrivateMessageAttachment } from "@/lib/privateMessageAttachmentInput";

export type ComposerPrivateImage = PendingPrivateMessageAttachment & { previewUrl: string };

function acceptsImage(file: File) {
  return (PRIVATE_MESSAGE_IMAGE_TYPES as readonly string[]).includes(file.type)
    && file.size > 0 && file.size <= PRIVATE_MESSAGE_INPUT_MAX_BYTES;
}

export default function PrivateMessageAttachments({ conversationId, viewerId, images, onChange, disabled, onBlocked }: {
  conversationId: string;
  viewerId: string;
  images: ComposerPrivateImage[];
  onChange: (images: ComposerPrivateImage[]) => void;
  disabled: boolean;
  onBlocked: (blocked: boolean) => void;
}) {
  const input = React.useRef<HTMLInputElement>(null);
  const [error, setError] = React.useState("");
  const [progress, setProgress] = React.useState("");
  const uploading = Boolean(progress);
  // Only unconfirmed files remain in memory. Never retry an entire batch.
  const [remaining, setRemaining] = React.useState<File[]>([]);
  const owner = React.useRef<AbortController | null>(null);
  const previews = React.useRef(new Set<string>());
  React.useEffect(() => {
    const next = new Set(images.map(image => image.previewUrl));
    for (const url of previews.current) if (!next.has(url)) URL.revokeObjectURL(url);
    previews.current = next;
  }, [images]);
  React.useEffect(() => () => {
    owner.current?.abort();
    owner.current = null;
    for (const url of previews.current) URL.revokeObjectURL(url);
  }, []);
  const dismiss = () => {
    setRemaining([]);
    setError("");
    onBlocked(false);
  };
  const attach = async (files: File[]) => {
    if (disabled || owner.current || !files.length) return;
    setError("");
    onBlocked(true);
    if (files.length + images.length > PRIVATE_MESSAGE_MAX_ATTACHMENTS) {
      setError(`You can attach up to ${PRIVATE_MESSAGE_MAX_ATTACHMENTS} images. Choose fewer files.`);
      return;
    }
    const controller = new AbortController();
    owner.current = controller;
    const next = [...images];
    let index = 0;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    controller.signal.addEventListener("abort", () => clearTimeout(deadline), { once: true });
    let failure = "Couldn’t attach this image. Check your connection and try again.";
    try {
      for (; index < files.length; index++) {
        const file = files[index];
        if (!acceptsImage(file)) {
          setRemaining(files.slice(index));
          setError("Choose JPEG, PNG or WebP images up to 4 MB each. PDFs are not supported yet.");
          return;
        }
        setProgress(`Attaching ${index + 1} of ${files.length}…`);
        const form = new FormData();
        form.set("file", file);
        // Give each image the route's 60s budget plus time for transfer.
        // Release the picker even if a stalled body never settles on abort.
        deadline = setTimeout(() => {
          if (owner.current !== controller) return;
          owner.current = null;
          controller.abort();
          setRemaining(files.slice(index));
          setProgress("");
          setError("This upload timed out. Retry or skip the remaining images.");
        }, 90_000);
        const response = await fetch(`/api/messages/${encodeURIComponent(conversationId)}/attachments`, {
          method: "POST", body: form, signal: controller.signal, redirect: "error",
          headers: { [RENDERED_ACCOUNT_HEADER]: viewerId },
        });
        if (controller.signal.aborted) return;
        const result = await response.json().catch(() => null);
        clearTimeout(deadline);
        if (controller.signal.aborted) return;
        if (response.status !== 200 || response.redirected || result?.error != null
          || typeof result?.key !== "string"
          || !privateMessageKeyMatches(result.key, uploadKeyUserSegment(viewerId), conversationId)
          || next.some(image => image.key === result.key)) {
          failure = typeof result?.error === "string" && result.error.trim()
            ? result.error : "The upload wasn’t confirmed. Try again.";
          throw new Error("Unconfirmed image");
        }
        const previewUrl = URL.createObjectURL(file);
        previews.current.add(previewUrl);
        next.push({ key: result.key, name: Array.from(file.name).slice(0, 200).join(""), previewUrl });
        onChange([...next]);
      }
      dismiss();
    } catch {
      if (owner.current !== controller) return;
      setRemaining(files.slice(index));
      setError(failure);
    } finally {
      clearTimeout(deadline);
      if (owner.current === controller) {
        owner.current = null;
        setProgress("");
      }
    }
  };
  const stop = () => {
    const controller = owner.current;
    owner.current = null;
    controller?.abort();
    setProgress("");
    dismiss();
  };
  const upload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    return attach(files);
  };
  return <div className="mb-2 min-w-0">
    {images.length > 0 && <ul className="scrollbar-hidden mb-2 flex gap-2 overflow-x-auto p-1" aria-label="Images attached to your draft">
      {images.map((image, index) => <li key={image.key} className="relative shrink-0">
        <span aria-hidden="true" className="absolute bottom-1 left-1 rounded-full bg-black/70 px-1.5 text-xs text-white">{index + 1}</span>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={image.previewUrl} alt={image.name ?? "Image to send"} className="h-16 w-16 rounded-lg object-cover" />
        <button type="button" disabled={disabled || uploading} onClick={() => onChange(images.filter(item => item.key !== image.key))}
          aria-label={`Remove image ${index + 1} ${image.name ?? ""}`} className="absolute -right-1 -top-1 flex h-8 w-8 items-center justify-center rounded-full border border-stone-200 bg-white text-neutral-700 transition-colors hover:bg-[#F3EEE5]">×</button>
      </li>)}
    </ul>}
    <input ref={input} type="file" multiple accept={PRIVATE_MESSAGE_IMAGE_TYPES.join(",")} onChange={upload}
      disabled={disabled || uploading || remaining.length > 0 || images.length >= PRIVATE_MESSAGE_MAX_ATTACHMENTS} className="sr-only" tabIndex={-1} aria-label="Choose private message images" />
    <button type="button" onClick={() => input.current?.click()} disabled={disabled || uploading || remaining.length > 0 || images.length >= PRIVATE_MESSAGE_MAX_ATTACHMENTS}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-neutral-600 transition-colors hover:bg-[#F3EEE5] hover:text-neutral-900 disabled:opacity-60 disabled:hover:bg-transparent" aria-busy={uploading}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m21 11-8.5 8.5a6 6 0 0 1-8.5-8.5L13.5 1.5a4 4 0 0 1 5.7 5.7L9.7 16.7a2 2 0 0 1-2.8-2.8L15 6" /></svg>
      {uploading ? progress : images.length ? `Attach images (${images.length}/${PRIVATE_MESSAGE_MAX_ATTACHMENTS})` : "Attach images"}
    </button>
    <span role="status" className="sr-only">{uploading ? progress : images.length ? `${images.length} attached` : ""}</span>
    {uploading && <button type="button" className="min-h-11 px-3 text-sm underline" onClick={stop}>
      Stop attaching
    </button>}
    {error && <div className="text-sm">
      <p role="alert" className="mt-1 text-red-700">{error}</p>
      {remaining.length > 0 && <p className="mt-1 break-words text-neutral-700 [overflow-wrap:anywhere]">
        {images.length} attached. Still to attach: <bdi>{remaining[0].name}</bdi>
        {remaining.length > 1 ? ` and ${remaining.length - 1} more` : ""}.
      </p>}
      <div className="flex flex-wrap gap-x-4">
        {remaining.length > 0 && acceptsImage(remaining[0]) && <button type="button" className="min-h-11 font-medium underline" onClick={() => attach(remaining)}>
          Retry remaining
        </button>}
        {remaining.length > 1 && <button type="button" className="min-h-11 underline" onClick={() => attach(remaining.slice(1))}>
          Skip this image and continue
        </button>}
        <button type="button" className="min-h-11 underline" onClick={dismiss}>
          {remaining.length ? "Skip remaining" : "Dismiss"}
        </button>
      </div>
    </div>}
  </div>;
}
