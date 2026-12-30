// src/components/PhotoManager.tsx
"use client";

import { useState, useCallback, useLayoutEffect, useRef } from "react";
import { useActionFormPending } from "@/components/ActionForm";
import { notifyFormDraftChange } from "@/lib/formDraftChange";
import ImageRecropButton from "@/components/ImageRecropButton";
import UploadButton from "@/components/R2UploadButton";
import { emitToast } from "@/components/Toast";
import { useBodyScrollLock, useDialogFocus } from "@/lib/dialogFocus";
import { uploadedFileUrls } from "@/lib/uploadedFileUrl";
import { PHOTO_ACTION_CLASS, PhotoMoveButtons, PhotoOrderHint, PhotoRemoveButton } from "@/components/PhotoOrderControls";
import { useSortableGrid } from "@/hooks/useSortableGrid";
import { movedItem } from "@/lib/sortableGrid";

type ManagedPhoto = {
  // Stays the same when the photo moves or is re-cropped.
  key: number;
  url: string;
  // Pre-crop source preserved so re-crop can zoom back out to the full
  // original frame instead of treating the currently-displayed (possibly
  // already-cropped) `url` as the source. Set to the upload URL when a
  // new photo is added; only `url` changes during re-crop.
  originalUrl: string;
  altText: string;
};

export default function PhotoManager({ max = 8 }: { max?: number }) {
  const saving = useActionFormPending();
  // Saving can redirect away from the editor. Callbacks started before
  // submission must also respect the lock on the submitted photo order.
  const savingRef = useRef(saving);
  useLayoutEffect(() => { savingRef.current = saving; }, [saving]);
  const [photos, setPhotos] = useState<ManagedPhoto[]>([]);
  // The same URL can be added again after removal. A delayed crop still
  // belongs to the original tile, even when its position has changed.
  const nextPhotoKey = useRef(0);
  const latestPhotos = useRef(photos);
  useLayoutEffect(() => { latestPhotos.current = photos; }, [photos]);
  const [altPhotoKey, setAltPhotoKey] = useState<number | null>(null);
  const altDialogRef = useRef<HTMLDivElement>(null);

  const altModalIdx = photos.findIndex(photo => photo.key === altPhotoKey);
  const altPhoto = saving ? undefined : photos[altModalIdx];
  const altModalOpen = !!altPhoto;

  useDialogFocus(altModalOpen, altDialogRef, () => setAltPhotoKey(null));
  useBodyScrollLock(altModalOpen);

  // Photo changes come from buttons and drags, not form fields, so tell the
  // form a draft changed (it warns before leaving and keeps the edit if a
  // save fails).
  const rootRef = useRef<HTMLDivElement>(null);
  const editPhotos: typeof setPhotos = (update) => {
    if (savingRef.current) return;
    setPhotos(update);
    notifyFormDraftChange(rootRef.current);
  };

  const { listRef, move, announcement } = useSortableGrid((from, to) => {
    editPhotos((prev) => movedItem(prev, from, to));
  });

  const remove = useCallback((index: number) => {
    editPhotos((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const updateAltText = useCallback((key: number, text: string) => {
    if (!latestPhotos.current.some(photo => photo.key === key)) return;
    editPhotos((prev) =>
      prev.map(p => p.key === key ? { ...p, altText: text } : p)
    );
  }, []);

  const replacePhoto = useCallback((source: ManagedPhoto, url: string) => {
    const matches = (photo: ManagedPhoto) => photo.key === source.key && photo.url === source.url;
    if (!latestPhotos.current.some(matches)) return;
    editPhotos(prev => prev.map(photo => matches(photo) ? { ...photo, url } : photo));
  }, []);

  return (
    <div ref={rootRef} className="space-y-3">
      <p role="status" className={saving ? "text-sm text-neutral-600" : "sr-only"}>
        {saving && "Saving listing. Photo editing is paused."}
      </p>
      {!saving && photos.length < max && (
        <UploadButton
          endpoint="listingImage"
          appearance={{
            button: "btn btn-sm btn-primary",
            container: "inline-block",
            allowedContent: "hidden",
          }}
          maxFiles={max - photos.length}
          content={{
            button: ({ ready }) => (ready ? "Add photos" : "Preparing\u2026"),
          }}
          onClientUploadComplete={(files) => {
            const newPhotos: ManagedPhoto[] = uploadedFileUrls(files).map((url) => ({
              key: nextPhotoKey.current++,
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
        Upload up to {max} photos (12MB each). First photo is the cover.{photos.length > 1 && <>{" "}<PhotoOrderHint /></>}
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
        <ul ref={saving ? null : listRef} inert={saving} className="relative grid grid-cols-2 gap-4 inert:opacity-60 sm:grid-cols-3 md:grid-cols-4">
          {photos.map((photo, i) => (
            <li
              key={photo.key}
              data-sortable-item=""
              className="rounded-xl border border-neutral-200 bg-white"
            >
              <div className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={photo.url}
                  alt={photo.altText || `Photo ${i + 1}`}
                  className="aspect-[4/5] w-full rounded-t-[11px] bg-[#EFEAE0] object-cover"
                  draggable={false}
                />
                {i === 0 && (
                  <span className="absolute left-2 top-2 rounded-full bg-[#2C1F1A]/90 px-2.5 py-0.5 text-xs font-medium text-[#FBF8F3]">
                    Cover
                  </span>
                )}
                <PhotoRemoveButton index={i} onRemove={remove} />
              </div>

              {/* Bottom controls */}
              <div className="flex flex-wrap items-center gap-1 p-2">
                <PhotoMoveButtons index={i} count={photos.length} onMove={move} />
                {i !== 0 && (
                  <button
                    type="button"
                    onClick={() => move(i, 0)}
                    className={PHOTO_ACTION_CLASS}
                    aria-label={`Make photo ${i + 1} the cover photo`}
                  >
                    Cover
                  </button>
                )}
                {saving ? (
                  <span className={PHOTO_ACTION_CLASS}>Re-crop</span>
                ) : (
                  <ImageRecropButton
                    imageUrl={photo.url}
                    originalImageUrl={photo.originalUrl}
                    endpoint="listingImage"
                    cropAspect={4 / 5}
                    filename={`listing-photo-${i + 1}.jpg`}
                    label="Re-crop"
                    onCropped={(url) => replacePhoto(photo, url)}
                    className={PHOTO_ACTION_CLASS}
                  />
                )}
                <button
                  type="button"
                  onClick={() => setAltPhotoKey(photo.key)}
                  className={PHOTO_ACTION_CLASS}
                  title="Edit alt text"
                  aria-label={`Edit alt text for photo ${i + 1}`}
                >
                  {photo.altText ? "Alt ✓" : "Alt"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className="sr-only">{announcement}</p>

      {/* Alt text modal */}
      {altModalOpen && (
        <div
          className="fixed inset-0 z-[9999] flex items-start justify-center overflow-y-auto overscroll-contain bg-[#14100D]/45 modal-backdrop-in p-4"
          onClick={() => setAltPhotoKey(null)}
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
              src={altPhoto.url}
              alt=""
              className="w-full aspect-[4/5] object-cover rounded-md"
            />
            <textarea
              aria-label={`Alt text for photo ${altModalIdx + 1}`}
              value={altPhoto.altText}
              onChange={(e) => updateAltText(altPhoto.key, e.target.value)}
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
              onClick={() => setAltPhotoKey(null)}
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
