// src/components/PhotoManager.tsx
"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { notifyFormDraftChange } from "@/lib/formDraftChange";
import ImageRecropButton from "@/components/ImageRecropButton";
import UploadButton from "@/components/R2UploadButton";
import { emitToast } from "@/components/Toast";
import { useBodyScrollLock, useDialogFocus } from "@/lib/dialogFocus";
import { uploadedFileUrls } from "@/lib/uploadedFileUrl";
import { ChevronRight } from "@/components/icons";

type ManagedPhoto = {
  url: string;
  // Pre-crop source preserved so re-crop can zoom back out to the full
  // original frame instead of treating the currently-displayed (possibly
  // already-cropped) `url` as the source. Set to the upload URL when a
  // new photo is added; only `url` changes during re-crop.
  originalUrl: string;
  altText: string;
};

export default function PhotoManager({ max = 8 }: { max?: number }) {
  const [photos, setPhotos] = useState<ManagedPhoto[]>([]);
  const [altModalIdx, setAltModalIdx] = useState<number | null>(null);
  const [dragEnabled, setDragEnabled] = useState(false);
  const altDialogRef = useRef<HTMLDivElement>(null);

  // Drag state
  const dragItem = useRef<number | null>(null);
  const dragOverItem = useRef<number | null>(null);
  const altModalOpen = altModalIdx !== null && !!photos[altModalIdx];

  useDialogFocus(altModalOpen, altDialogRef, () => setAltModalIdx(null));
  useBodyScrollLock(altModalOpen);

  useEffect(() => {
    const coarsePointer = window.matchMedia?.("(pointer: coarse)")?.matches ?? false;
    setDragEnabled(!coarsePointer && "ondragstart" in document);
  }, []);

  // Photo changes come from buttons and drags, not form fields, so tell the
  // form a draft changed (it warns before leaving and keeps the edit if a
  // save fails).
  const rootRef = useRef<HTMLDivElement>(null);
  const editPhotos: typeof setPhotos = (update) => {
    setPhotos(update);
    notifyFormDraftChange(rootRef.current);
  };

  function handleDragStart(e: React.DragEvent, idx: number) {
    dragItem.current = idx;
    e.dataTransfer.effectAllowed = "move";
    const img = e.currentTarget.querySelector("img");
    if (img) e.dataTransfer.setDragImage(img, 50, 50);
  }

  function handleDragOver(e: React.DragEvent, idx: number) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    dragOverItem.current = idx;
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    const from = dragItem.current;
    const to = dragOverItem.current;
    dragItem.current = null;
    dragOverItem.current = null;
    if (from === null || to === null || from === to) return;

    editPhotos((prev) => {
      const next = [...prev];
      const [dragged] = next.splice(from, 1);
      next.splice(to, 0, dragged);
      return next;
    });
  }

  const moveUp = useCallback((index: number) => {
    if (index <= 0) return;
    editPhotos((prev) => {
      const next = [...prev];
      [next[index - 1], next[index]] = [next[index], next[index - 1]];
      return next;
    });
  }, []);

  const moveDown = useCallback((index: number) => {
    editPhotos((prev) => {
      if (index >= prev.length - 1) return prev;
      const next = [...prev];
      [next[index], next[index + 1]] = [next[index + 1], next[index]];
      return next;
    });
  }, []);

  const remove = useCallback((index: number) => {
    editPhotos((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const updateAltText = useCallback((index: number, text: string) => {
    editPhotos((prev) =>
      prev.map((p, i) => (i === index ? { ...p, altText: text } : p))
    );
  }, []);

  const makeCover = useCallback((index: number) => {
    if (index <= 0) return;
    editPhotos((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.unshift(moved);
      return next;
    });
  }, []);

  const replacePhoto = useCallback((index: number, url: string) => {
    editPhotos((prev) => prev.map((photo, i) => i === index ? { ...photo, url } : photo));
  }, []);

  return (
    <div ref={rootRef} className="space-y-3">
      {photos.length < max && (
        <UploadButton
          endpoint="listingImage"
          appearance={{
            button:
              "rounded-md bg-[#2C1F1A] px-3 py-2 text-white hover:bg-[#3A2A24]",
            container: "inline-block",
            allowedContent: "hidden",
          }}
          maxFiles={max - photos.length}
          content={{
            button: ({ ready }) => (ready ? "Add photos" : "Preparing\u2026"),
          }}
          onClientUploadComplete={(files) => {
            const newPhotos: ManagedPhoto[] = uploadedFileUrls(files).map((url) => ({
              url,
              originalUrl: url, // upload IS the original (no crop applied yet)
              altText: "",
            }));
            editPhotos((prev) =>
              [...prev, ...newPhotos].slice(0, max)
            );
          }}
          onUploadError={(e) => emitToast(e.message, "error")}
        />
      )}

      <p className="text-xs text-neutral-500">
        Upload up to {max} photos (12MB each). First photo is the cover.
        Cards crop to a 4:5 portrait, so center your subject. Use Re-crop later if you want to control the framing.
      </p>

      {/* Hidden inputs for form submission */}
      <input
        type="hidden"
        name="imageUrlsJson"
        value={JSON.stringify(photos.map((p) => p.url))}
      />
      <input
        type="hidden"
        name="imageOriginalUrlsJson"
        value={JSON.stringify(photos.map((p) => p.originalUrl))}
      />
      <input
        type="hidden"
        name="imageAltTextsJson"
        value={JSON.stringify(photos.map((p) => p.altText))}
      />

      {photos.length > 0 && (
        <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
          {photos.map((photo, i) => (
            <li
              key={`${photo.url}-${i}`}
              draggable={dragEnabled}
              onDragStart={dragEnabled ? (e) => handleDragStart(e, i) : undefined}
              onDragOver={dragEnabled ? (e) => handleDragOver(e, i) : undefined}
              onDrop={dragEnabled ? (e) => handleDrop(e) : undefined}
              onDragEnd={dragEnabled ? () => {
                dragItem.current = null;
                dragOverItem.current = null;
              } : undefined}
              className={`rounded-lg border border-neutral-200 overflow-hidden bg-white select-none ${
                dragEnabled ? "cursor-grab active:cursor-grabbing" : ""
              }`}
            >
              <div className="relative" draggable={false}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={photo.url}
                  alt={photo.altText || `Photo ${i + 1}`}
                  className="aspect-[4/5] w-full object-cover"
                  draggable={false}
                />
                {i === 0 && (
                  <span className="absolute left-2 top-2 rounded bg-black/80 px-2 py-0.5 text-xs text-white">
                    Cover
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => remove(i)}
                  className="absolute right-2 top-2 flex min-h-11 min-w-11 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black/85 transition-colors"
                  title="Remove photo"
                  aria-label={`Remove photo ${i + 1}`}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>

              {/* Bottom controls */}
              <div className="p-2 flex flex-wrap items-center gap-2 text-xs" draggable={false}>
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => moveUp(i)}
                    disabled={i === 0}
                    className="min-h-11 min-w-11 rounded border border-neutral-200 px-2 hover:bg-neutral-50 disabled:opacity-30 disabled:cursor-not-allowed"
                    title="Move earlier"
                    aria-label={`Move photo ${i + 1} earlier in order`}
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    onClick={() => moveDown(i)}
                    disabled={i === photos.length - 1}
                    className="min-h-11 min-w-11 rounded border border-neutral-200 px-2 hover:bg-neutral-50 disabled:opacity-30 disabled:cursor-not-allowed"
                    title="Move later"
                    aria-label={`Move photo ${i + 1} later in order`}
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
                <div className="flex items-center gap-1">
                  <ImageRecropButton
                    imageUrl={photo.url}
                    originalImageUrl={photo.originalUrl}
                    endpoint="listingImage"
                    cropAspect={4 / 5}
                    filename={`listing-photo-${i + 1}.jpg`}
                    label="Re-crop"
                    onCropped={(url) => replacePhoto(i, url)}
                    className="min-h-11 rounded border border-neutral-200 px-3 hover:bg-neutral-50 disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={() => setAltModalIdx(i)}
                    className="min-h-11 rounded border border-neutral-200 px-3 hover:bg-neutral-50"
                    title="Edit alt text"
                    aria-label={`Edit alt text for photo ${i + 1}`}
                  >
                    {photo.altText ? "Alt ✓" : "Alt"}
                  </button>
                  {i !== 0 && (
                    <button
                      type="button"
                      onClick={() => makeCover(i)}
                      className="min-h-11 rounded border border-neutral-200 px-3 hover:bg-neutral-50"
                      aria-label={`Make photo ${i + 1} the cover photo`}
                    >
                      Cover
                    </button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* Alt text modal */}
      {altModalIdx !== null && photos[altModalIdx] && (
        <div
          className="fixed inset-0 z-[9999] flex items-start justify-center overflow-y-auto overscroll-contain bg-[#14100D]/45 modal-backdrop-in p-4"
          onClick={() => setAltModalIdx(null)}
        >
          <div
            ref={altDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="photo-alt-dialog-title"
            tabIndex={-1}
            className="modal-card modal-card-in my-auto w-full max-w-md space-y-3 rounded-2xl bg-white p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="photo-alt-dialog-title" className="text-sm font-semibold text-neutral-800">
              Alt text for photo {altModalIdx + 1}
            </h3>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={photos[altModalIdx].url}
              alt=""
              className="w-full aspect-[4/5] object-cover rounded-md"
            />
            <textarea
              aria-label={`Alt text for photo ${altModalIdx + 1}`}
              value={photos[altModalIdx].altText}
              onChange={(e) => updateAltText(altModalIdx, e.target.value)}
              placeholder="Describe this image (e.g. 'Hand-carved walnut dining table with live edge')"
              maxLength={200}
              rows={3}
              className="w-full border border-neutral-200 bg-white rounded-md px-3 py-2 text-sm placeholder:text-neutral-500"
            />
            <p className="text-xs text-neutral-500">
              Improves visibility in Google Image Search. If left blank, AI will generate alt text automatically.
            </p>
            <button
              type="button"
              onClick={() => setAltModalIdx(null)}
              className="w-full rounded-md bg-[#2C1F1A] text-white py-2 text-sm hover:bg-[#3A2A24]"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
