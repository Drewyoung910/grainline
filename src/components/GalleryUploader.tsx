// src/components/GalleryUploader.tsx
"use client";

import * as React from "react";
import { notifyFormDraftChange } from "@/lib/formDraftChange";
import ImageRecropButton from "@/components/ImageRecropButton";
import UploadButton from "@/components/R2UploadButton";
import { emitToast } from "@/components/Toast";
import { useBodyScrollLock, useDialogFocus } from "@/lib/dialogFocus";
import { uploadedFileUrls } from "@/lib/uploadedFileUrl";
import { ChevronLeft, ChevronRight } from "@/components/icons";
import { PhotoOrderHint } from "@/components/PhotoOrderControls";
import { useSortableGrid } from "@/hooks/useSortableGrid";
import { movedItem } from "@/lib/sortableGrid";

export default function GalleryUploader({
  initialUrls = [],
  initialAltTexts = [],
  maxImages = 8,
}: {
  initialUrls?: string[];
  initialAltTexts?: string[];
  maxImages?: number;
}) {
  const [urls, setUrls] = React.useState<string[]>(initialUrls);
  const [altTexts, setAltTexts] = React.useState<string[]>(() =>
    initialUrls.map((_, index) => initialAltTexts[index] ?? ""),
  );
  const [altEditingIndex, setAltEditingIndex] = React.useState<number | null>(null);
  const [altDraft, setAltDraft] = React.useState("");
  const altDialogRef = React.useRef<HTMLDivElement>(null);
  const altDialogTitleId = React.useId();
  const altTextareaId = React.useId();
  const altEditorOpen = altEditingIndex !== null;

  const closeAltEditor = React.useCallback(() => {
    setAltEditingIndex(null);
    setAltDraft("");
  }, []);

  useDialogFocus(altEditorOpen, altDialogRef, closeAltEditor);
  useBodyScrollLock(altEditorOpen);

  // Gallery changes come from buttons and drags, not form fields, so tell
  // the form a draft changed (it warns before leaving and keeps the edit if
  // a save fails).
  const rootRef = React.useRef<HTMLDivElement>(null);
  const editUrls: typeof setUrls = (update) => {
    setUrls(update);
    notifyFormDraftChange(rootRef.current);
  };
  const editAltTexts: typeof setAltTexts = (update) => {
    setAltTexts(update);
    notifyFormDraftChange(rootRef.current);
  };

  function updateUrlsAndAlts(nextUrls: string[], nextAlts: string[]) {
    editUrls(nextUrls);
    editAltTexts(nextUrls.map((_, index) => nextAlts[index] ?? ""));
  }

  function removePhoto(index: number) {
    updateUrlsAndAlts(
      urls.filter((_, i) => i !== index),
      altTexts.filter((_, i) => i !== index),
    );
  }

  const { listRef, move: movePhoto, announcement } = useSortableGrid((from, to) => {
    updateUrlsAndAlts(movedItem(urls, from, to), movedItem(altTexts, from, to));
  }, "Gallery image");

  function openAltEditor(index: number) {
    setAltEditingIndex(index);
    setAltDraft(altTexts[index] ?? "");
  }

  function saveAltText() {
    if (altEditingIndex == null) return;
    editAltTexts((prev) => prev.map((value, index) => (index === altEditingIndex ? altDraft.slice(0, 240) : value)));
    closeAltEditor();
  }

  return (
    <div ref={rootRef} className="space-y-3">
      {/* Hidden inputs for form submission */}
      <input type="hidden" name="galleryImageUrlsTouched" value="1" />
      {urls.map((url, i) => (
        <React.Fragment key={`${url}:${i}`}>
          <input type="hidden" name="galleryImageUrls" value={url} />
          <input type="hidden" name="galleryAltTexts" value={altTexts[i] ?? ""} />
        </React.Fragment>
      ))}

      {/* Existing images grid */}
      {urls.length > 0 && (
        <div ref={listRef} className="relative grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {urls.map((url, i) => (
            <div
              // Follows the photo, not its place, so sorting never rebuilds it.
              key={urls.indexOf(url) === i ? url : `${url}:${i}`}
              data-sortable-item=""
              className="group relative rounded-xl"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={url}
                alt={`Gallery ${i + 1}`}
                className="aspect-[3/2] w-full rounded-xl border border-neutral-200 bg-[#EFEAE0] object-cover"
                draggable={false}
              />
              <div className="absolute bottom-1.5 left-1.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                <div className="flex flex-wrap gap-1">
                  <ImageRecropButton
                    imageUrl={url}
                    endpoint="galleryImage"
                    cropAspect={3 / 2}
                    filename={`gallery-${i + 1}.jpg`}
                    label="Adjust"
                    ariaLabel={`Adjust gallery image ${i + 1}`}
                    onCropped={(newUrl) => editUrls((prev) => prev.map((value, index) => index === i ? newUrl : value))}
                    className="rounded-full bg-white/95 px-2.5 py-1 text-[11px] font-medium text-neutral-900 shadow-sm ring-1 ring-neutral-200 hover:bg-white disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={() => openAltEditor(i)}
                    aria-label={`Edit alt text for gallery image ${i + 1}`}
                    className="rounded-full bg-white/95 px-2.5 py-1 text-[11px] font-medium text-neutral-900 shadow-sm ring-1 ring-neutral-200 hover:bg-white"
                  >
                    Alt
                  </button>
                </div>
              </div>
              <div className="absolute bottom-1.5 right-1.5 flex gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                <button
                  type="button"
                  data-sortable-move=""
                  onClick={() => movePhoto(i, i - 1)}
                  disabled={i === 0}
                  className="flex h-7 w-7 items-center justify-center rounded-full border border-neutral-200 bg-white text-xs shadow-sm hover:bg-neutral-50 disabled:opacity-40"
                  aria-label={`Move gallery image ${i + 1} left`}
                >
                  <ChevronLeft size={16} />
                </button>
                <button
                  type="button"
                  data-sortable-move=""
                  onClick={() => movePhoto(i, i + 1)}
                  disabled={i === urls.length - 1}
                  className="flex h-7 w-7 items-center justify-center rounded-full border border-neutral-200 bg-white text-xs shadow-sm hover:bg-neutral-50 disabled:opacity-40"
                  aria-label={`Move gallery image ${i + 1} right`}
                >
                  <ChevronRight size={16} />
                </button>
              </div>
              <button
                type="button"
                onClick={() => removePhoto(i)}
                className="absolute right-1.5 top-1.5 bg-white border border-neutral-200 rounded-full h-7 w-7 text-sm flex items-center justify-center opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition-opacity hover:bg-red-50 hover:text-red-600 after:absolute after:-inset-2"
                aria-label={`Remove gallery image ${i + 1}`}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <p role="status" className="sr-only">{announcement}</p>

      {urls.length < maxImages && (
        <UploadButton
          endpoint="galleryImage"
          maxFiles={maxImages - urls.length}
          cropAspect={3 / 2}
          appearance={{
            button: "btn btn-sm btn-primary",
            container: "inline-block",
            allowedContent: "hidden",
          }}
          content={{ button: ({ ready }) => (ready ? "Upload photos" : "Preparing…") }}
          onClientUploadComplete={(files) => {
            const newUrls = uploadedFileUrls(files);
            editUrls((prev) => [...prev, ...newUrls].slice(0, maxImages));
            editAltTexts((prev) => [...prev, ...newUrls.map(() => "")].slice(0, maxImages));
          }}
          onUploadError={(e) => emitToast(e.message, "error")}
        />
      )}

      <p className="text-xs text-neutral-500">
        {urls.length}/{maxImages} photos uploaded.{urls.length > 1 && <>{" "}<PhotoOrderHint /></>}
      </p>

      {altEditingIndex != null && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain bg-[#14100D]/45 modal-backdrop-in p-4"
          onClick={closeAltEditor}
        >
          <div
            ref={altDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={altDialogTitleId}
            tabIndex={-1}
            className="modal-card modal-card-in my-auto w-full max-w-md rounded-2xl bg-white p-5"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 id={altDialogTitleId} className="font-display text-lg font-semibold text-neutral-900">
              Image {altEditingIndex + 1} alt text
            </h3>
            <p className="mt-1 text-sm text-neutral-600">
              Shortly describe the image for screen readers and image search.
            </p>
            <label htmlFor={altTextareaId} className="mt-4 block text-sm font-medium text-neutral-800">
              Alt text for gallery image {altEditingIndex + 1}
            </label>
            <textarea
              id={altTextareaId}
              value={altDraft}
              onChange={(event) => setAltDraft(event.target.value)}
              rows={3}
              maxLength={240}
              className="mt-1 w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
              placeholder="A maker sanding a walnut side table in the workshop"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeAltEditor}
                className="rounded-md border border-neutral-200 px-3 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={saveAltText}
                className="rounded-md bg-[#2C1F1A] px-3 py-2 text-sm font-medium text-white hover:bg-[#3A2A24]"
              >
                Save alt text
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
