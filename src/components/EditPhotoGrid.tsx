"use client";

import { useEffect, useLayoutEffect, useState, useRef } from "react";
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

type Photo = {
  id: string;
  url: string;
  /** Pre-crop source preserved on first re-crop (lazy backfill).
      Used by ImageRecropButton so subsequent re-crops can zoom back out
      to the full original frame instead of cropping within the
      already-cropped url. Null for very old photos with no preserved
      original — in that case ImageRecropButton falls back to `url`. */
  originalUrl: string | null;
  altText: string | null;
};

export default function EditPhotoGrid({
  photos: initialPhotos,
  maxPhotos = 10,
}: {
  photos: Photo[];
  maxPhotos?: number;
}) {
  const saving = useActionFormPending();
  // Saving can redirect away from the editor. Callbacks started before
  // submission must also respect the lock on the submitted photo order.
  const savingRef = useRef(saving);
  useLayoutEffect(() => { savingRef.current = saving; }, [saving]);
  const [photos, setPhotos] = useState(initialPhotos);
  const latestPhotos = useRef(photos);
  useEffect(() => { latestPhotos.current = photos; }, [photos]);
  // Only text the maker changed (including a deliberate blank) overrides a
  // refreshed description. Caption-only changes must not reset staged crops.
  const [altEdits, setAltEdits] = useState<Record<string, string>>({});
  const altTexts = {
    ...Object.fromEntries(initialPhotos.map((p) => [p.id, p.altText ?? ""])),
    ...altEdits,
  };
  const [altPhotoId, setAltPhotoId] = useState<string | null>(null);
  const altDialogRef = useRef<HTMLDivElement>(null);

  const altModalIdx = photos.findIndex((photo) => photo.id === altPhotoId);
  const altPhoto = saving ? undefined : photos[altModalIdx];
  const altModalOpen = !!altPhoto;

  useDialogFocus(altModalOpen, altDialogRef, () => setAltPhotoId(null));
  useBodyScrollLock(altModalOpen);
  useEffect(() => {
    if (altPhotoId !== null && !altModalOpen) setAltPhotoId(null);
  }, [altPhotoId, altModalOpen]);

  // Sync local state with the server-rendered prop when it changes
  // (e.g. Save redirects/revalidates). Compare by id+url so identical
  // re-renders don't loop. Preserve in-progress alt-text edits per existing
  // photo id.
  const photosKey = initialPhotos.map((p) => `${p.id}:${p.url}`).join("|");
  useEffect(() => {
    setPhotos(initialPhotos);
    setAltEdits((prev) => {
      const next: Record<string, string> = {};
      for (const p of initialPhotos) {
        if (Object.hasOwn(prev, p.id)) next[p.id] = prev[p.id];
      }
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photosKey]);

  // Photo changes come from buttons and drags, not form fields, so tell the
  // form a draft changed (it warns before leaving and keeps the edit if a
  // save fails).
  const rootRef = useRef<HTMLDivElement>(null);
  const editPhotos: typeof setPhotos = (update) => {
    if (savingRef.current) return;
    setPhotos(update);
    notifyFormDraftChange(rootRef.current);
  };
  const editAltTexts: typeof setAltEdits = (update) => {
    if (savingRef.current) return;
    setAltEdits(update);
    notifyFormDraftChange(rootRef.current);
  };

  const { listRef, move, announcement } = useSortableGrid((from, to) => {
    editPhotos((prev) => movedItem(prev, from, to));
  });

  function handleDelete(idx: number) {
    editPhotos((prev) => prev.filter((_, i) => i !== idx));
  }

  // The upload callback may outlive its tile or complete after a reorder.
  function handleReplace(source: Photo, url: string) {
    const matches = (p: Photo) => p.id === source.id && p.url === source.url && p.originalUrl === source.originalUrl;
    if (!latestPhotos.current.some(matches)) return;
    editPhotos((prev) => prev.map((p) => matches(p) ? { ...p, url, originalUrl: p.originalUrl ?? p.url } : p));
  }

  return (
    <div ref={rootRef} className="space-y-4">
      <input
        type="hidden"
        name="photoManifestJson"
        value={JSON.stringify(photos.map((photo, index) => ({
          id: photo.id.startsWith("new:") ? null : photo.id,
          url: photo.url,
          originalUrl: photo.originalUrl ?? photo.url,
          altText: altTexts[photo.id] ?? "",
          sortOrder: index,
        })))}
      />

      <p role="status" className={saving ? "text-sm text-neutral-600" : "sr-only"}>
        {saving && "Saving listing. Photo editing is paused."}
      </p>
      {!saving && photos.length < maxPhotos && (
        <UploadButton
          endpoint="listingImage"
          maxFiles={maxPhotos - photos.length}
          appearance={{
            container: "inline-block",
            button:
              "btn btn-sm btn-primary",
            allowedContent: "hidden",
          }}
          content={{
            button({ ready }) {
              return ready ? "Add photos" : "Connecting...";
            },
          }}
          onClientUploadComplete={(files) => {
            const urls = uploadedFileUrls(files);
            if (urls.length === 0) {
              emitToast("Upload finished, but no usable photo URLs were returned.", "error");
              return;
            }
            editPhotos((prev) => {
              const openSlots = Math.max(0, maxPhotos - prev.length);
              const nextUrls = urls.slice(0, openSlots);
              if (nextUrls.length < urls.length) {
                emitToast(`Only ${openSlots} photo${openSlots === 1 ? "" : "s"} can be added.`, "info");
              }
              return [
                ...prev,
                ...nextUrls.map((url, index) => ({
                  id: `new:${Date.now()}:${index}:${url}`,
                  url,
                  originalUrl: url,
                  altText: "",
                })),
              ];
            });
          }}
          onUploadError={(e) => emitToast(e.message, "error")}
        />
      )}

      {photos.length === 0 ? (
        <p className="text-sm text-neutral-500">No photos yet.</p>
      ) : (
        <>
          <p className="text-xs text-neutral-500">
            {photos.length > 1 && <><PhotoOrderHint />{" "}</>}
            First photo is the cover. Photo changes are staged until you press Save.
          </p>
          <ul ref={saving ? null : listRef} inert={saving} className="relative grid grid-cols-2 gap-4 inert:opacity-60 sm:grid-cols-3 md:grid-cols-4">
            {photos.map((p, idx) => (
              <li
                key={p.id}
                data-sortable-item=""
                className="rounded-xl border border-neutral-200 bg-white"
              >
                <div className="relative">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={p.url}
                    alt={altTexts[p.id] || ""}
                    className="aspect-[4/5] w-full rounded-t-[11px] bg-[#EFEAE0] object-cover"
                    draggable={false}
                  />
                  {idx === 0 && (
                    <span className="absolute left-2 top-2 rounded-full bg-[#2C1F1A]/90 px-2.5 py-0.5 text-xs font-medium text-[#FBF8F3]">
                      Cover
                    </span>
                  )}
                  <PhotoRemoveButton index={idx} onRemove={handleDelete} />
                </div>

                {/* Bottom controls */}
                <div className="flex flex-wrap items-center gap-1 p-2">
                  <PhotoMoveButtons index={idx} count={photos.length} onMove={move} />
                  {idx !== 0 && (
                    <button
                      type="button"
                      onClick={() => move(idx, 0)}
                      className={PHOTO_ACTION_CLASS}
                      aria-label={`Make photo ${idx + 1} the cover photo`}
                    >
                      Cover
                    </button>
                  )}
                  {saving ? (
                    <span className={PHOTO_ACTION_CLASS}>Re-crop</span>
                  ) : (
                    <ImageRecropButton
                      imageUrl={p.url}
                      originalImageUrl={p.originalUrl}
                      endpoint="listingImage"
                      cropAspect={4 / 5}
                      filename={`listing-photo-${idx + 1}.jpg`}
                      label="Re-crop"
                      onCropped={(url) => handleReplace(p, url)}
                      className={PHOTO_ACTION_CLASS}
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => setAltPhotoId(p.id)}
                    className={PHOTO_ACTION_CLASS}
                    title="Edit alt text"
                    aria-label={`Edit alt text for photo ${idx + 1}`}
                  >
                    {altTexts[p.id] ? "Alt \u2713" : "Alt"}
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <p role="status" className="sr-only">{announcement}</p>
        </>
      )}

      {/* Alt text modal */}
      {altPhoto && (
        <div
          className="fixed inset-0 z-[9999] flex items-start justify-center overflow-y-auto overscroll-contain bg-[#14100D]/45 modal-backdrop-in p-4"
          onClick={() => setAltPhotoId(null)}
        >
          <div
            ref={altDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-photo-alt-dialog-title"
            tabIndex={-1}
            className="modal-card modal-card-in my-auto w-full max-w-md space-y-3 rounded-2xl bg-white p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="edit-photo-alt-dialog-title" className="text-sm font-semibold text-neutral-800">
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
              value={altTexts[altPhoto.id] ?? ""}
              onChange={(e) => {
                const value = e.target.value;
                editAltTexts((prev) => ({ ...prev, [altPhoto.id]: value }));
              }}
              placeholder="Describe this image (e.g. 'Hand-carved walnut dining table with live edge')"
              maxLength={200}
              rows={3}
              className="w-full border border-neutral-200 bg-white rounded-md px-3 py-2 text-sm placeholder:text-neutral-500"
            />
            <p className="text-xs text-neutral-500">
              Improves visibility in Google Image Search. If left blank, AI will generate alt text automatically and you can see it on the edit page.
            </p>
            <button
              type="button"
              onClick={() => setAltPhotoId(null)}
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
