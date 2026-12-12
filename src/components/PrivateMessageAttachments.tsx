"use client";

import * as React from "react";
import { PRIVATE_MESSAGE_IMAGE_TYPES, PRIVATE_MESSAGE_INPUT_MAX_BYTES, PRIVATE_MESSAGE_MAX_ATTACHMENTS,
  type PendingPrivateMessageAttachment } from "@/lib/privateMessageAttachmentInput";

export type ComposerPrivateImage = PendingPrivateMessageAttachment & { previewUrl: string };

export default function PrivateMessageAttachments({ conversationId, images, onChange, disabled, onUploading }: {
  conversationId: string;
  images: ComposerPrivateImage[];
  onChange: (images: ComposerPrivateImage[]) => void;
  disabled: boolean;
  onUploading: (uploading: boolean) => void;
}) {
  const input = React.useRef<HTMLInputElement>(null);
  const [error, setError] = React.useState("");
  const [uploading, setUploading] = React.useState(false);
  const owner = React.useRef<AbortController | null>(null);
  const previews = React.useRef(new Set<string>());
  React.useEffect(() => {
    const next = new Set(images.map(image => image.previewUrl));
    for (const url of previews.current) if (!next.has(url)) URL.revokeObjectURL(url);
    previews.current = next;
  }, [images]);
  React.useEffect(() => () => {
    owner.current?.abort();
    for (const url of previews.current) URL.revokeObjectURL(url);
  }, []);
  const upload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (disabled || owner.current || files.length === 0) return;
    setError("");
    if (files.length + images.length > PRIVATE_MESSAGE_MAX_ATTACHMENTS) { setError("You can attach up to 6 images."); return; }
    if (files.some(file => !(PRIVATE_MESSAGE_IMAGE_TYPES as readonly string[]).includes(file.type)
      || file.size <= 0 || file.size > PRIVATE_MESSAGE_INPUT_MAX_BYTES)) {
      setError("Choose JPEG, PNG or WebP images under 4 MB each. PDFs are not supported yet."); return;
    }
    const controller = new AbortController();
    owner.current = controller;
    setUploading(true);
    onUploading(true);
    const next = [...images];
    try {
      for (const file of files) {
        const form = new FormData(); form.set("file", file);
        const response = await fetch(`/api/messages/${encodeURIComponent(conversationId)}/attachments`, {
          method: "POST", body: form, signal: controller.signal,
        });
        const result = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!response.ok || typeof result?.key !== "string" || !result.key.startsWith("messagePrivateImage/"))
          throw new Error(typeof result?.error === "string" ? result.error : "The image could not be attached. Try again.");
        const previewUrl = URL.createObjectURL(file);
        // Own the URL immediately, including an unmount before React commits.
        previews.current.add(previewUrl);
        next.push({ key: result.key, name: Array.from(file.name).slice(0, 200).join(""), previewUrl });
        onChange([...next]);
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Image upload failed. Please try again.");
    } finally {
      if (owner.current === controller) owner.current = null;
      if (!controller.signal.aborted) { setUploading(false); onUploading(false); }
    }
  };
  return <div className="mb-2 min-w-0">
    {images.length > 0 && <ul className="mb-2 flex flex-wrap gap-2" aria-label="Images attached to your draft">
      {images.map(image => <li key={image.key} className="relative">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={image.previewUrl} alt={image.name ?? "Image to send"} className="h-16 w-16 rounded-lg object-cover" />
        <button type="button" disabled={disabled || uploading} onClick={() => onChange(images.filter(item => item.key !== image.key))}
          aria-label={`Remove ${image.name ?? "image"}`} className="absolute -right-1 -top-1 flex h-6 w-6 items-center justify-center rounded-full border border-stone-200 bg-white text-neutral-700 transition-colors hover:bg-[#F3EEE5]">×</button>
      </li>)}
    </ul>}
    <input ref={input} type="file" multiple accept={PRIVATE_MESSAGE_IMAGE_TYPES.join(",")} onChange={upload}
      disabled={disabled || uploading || images.length >= PRIVATE_MESSAGE_MAX_ATTACHMENTS} className="sr-only" tabIndex={-1} aria-label="Choose private message images" />
    <button type="button" onClick={() => input.current?.click()} disabled={disabled || uploading || images.length >= PRIVATE_MESSAGE_MAX_ATTACHMENTS}
      className="inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-neutral-600 transition-colors hover:bg-[#F3EEE5] hover:text-neutral-900 disabled:opacity-60 disabled:hover:bg-transparent" aria-busy={uploading}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m21 11-8.5 8.5a6 6 0 0 1-8.5-8.5L13.5 1.5a4 4 0 0 1 5.7 5.7L9.7 16.7a2 2 0 0 1-2.8-2.8L15 6" /></svg>
      {uploading ? "Attaching…" : "Attach images"}
    </button>
    {error && <p role="alert" className="mt-1 text-xs text-red-700">{error}</p>}
  </div>;
}
