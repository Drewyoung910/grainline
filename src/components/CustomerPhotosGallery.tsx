"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { isPageZoomed, useBodyScrollLock, useDialogFocus } from "@/lib/dialogFocus";
import { publicListingPath } from "@/lib/publicPaths";
import { ChevronRight } from "@/components/icons";

export type CustomerPhoto = {
  id: string;
  url: string;
  altText: string | null;
  listingId: string;
  listingTitle: string | null;
};

type Props = {
  photos: CustomerPhoto[];
};

export default function CustomerPhotosGallery({ photos }: Props) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  // Refreshed review results can reorder or remove the photo being viewed.
  const photoIds = photos.map((photo) => photo.id);
  const photosKey = JSON.stringify(photoIds);
  const [seenPhotos, setSeenPhotos] = useState(() => ({ key: photosKey, ids: photoIds }));
  if (seenPhotos.key !== photosKey) {
    const found = photoIds.indexOf(openIndex === null ? "" : (seenPhotos.ids[openIndex] ?? ""));
    setSeenPhotos({ key: photosKey, ids: photoIds });
    setOpenIndex(openIndex === null || photoIds.length === 0
      ? null
      : found >= 0 ? found : Math.min(openIndex, photoIds.length - 1));
  }
  const dialogRef = useRef<HTMLDivElement>(null);
  const touchStartX = useRef<number>(0);
  const touchStartY = useRef<number>(0);

  const activePhoto = openIndex !== null ? photos[openIndex] : null;
  const open = !!activePhoto;

  useDialogFocus(open, dialogRef, () => setOpenIndex(null));
  useBodyScrollLock(open);

  useEffect(() => {
    if (!open) return;
    function handleKey(e: KeyboardEvent) {
      if (e.key === "ArrowRight") setOpenIndex((i) => (i === null ? 0 : (i + 1) % photos.length));
      if (e.key === "ArrowLeft") setOpenIndex((i) => (i === null ? 0 : (i - 1 + photos.length) % photos.length));
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, photos.length]);

  if (photos.length === 0) return null;

  function handleTouchStart(e: React.TouchEvent) {
    touchStartX.current = e.targetTouches[0].clientX;
    touchStartY.current = e.targetTouches[0].clientY;
  }
  function handleTouchEnd(e: React.TouchEvent) {
    if (e.touches.length > 0 || isPageZoomed()) return;
    const diff = touchStartX.current - e.changedTouches[0].clientX;
    const verticalDiff = touchStartY.current - e.changedTouches[0].clientY;
    if (Math.abs(diff) <= 50 || Math.abs(diff) <= Math.abs(verticalDiff) * 1.5) return;
    if (diff > 0) setOpenIndex((i) => (i === null ? 0 : (i + 1) % photos.length));
    else setOpenIndex((i) => (i === null ? 0 : (i - 1 + photos.length) % photos.length));
  }

  return (
    <>
      {/* Masonry grid */}
      <div className="columns-2 sm:columns-3 lg:columns-4 gap-3 [&>*]:mb-3 [&>*]:break-inside-avoid">
        {photos.map((p, i) => (
          <button
            key={p.id}
            type="button"
            onClick={() => setOpenIndex(i)}
            className="block w-full overflow-hidden rounded-lg bg-stone-100 cursor-zoom-in"
            aria-label={`Open photo${p.listingTitle ? ` of ${p.listingTitle}` : ""}`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={p.url}
              alt={p.altText ?? `Customer photo${p.listingTitle ? ` of ${p.listingTitle}` : ""}`}
              loading="lazy"
              className="block w-full h-auto object-cover"
            />
          </button>
        ))}
      </div>

      {/* Lightbox */}
      {open && activePhoto && (
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label="Customer photo"
          tabIndex={-1}
          className="fixed inset-0 z-[9999] bg-black/90 flex items-center justify-center"
          onClick={() => setOpenIndex(null)}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpenIndex(null);
            }}
            className="absolute right-4 top-4 z-10 inline-flex min-h-11 min-w-11 items-center justify-center border-0 bg-transparent text-2xl font-light text-white shadow-none outline-none ring-0 hover:text-neutral-300 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            aria-label="Close"
          >
            ✕
          </button>

          {photos.length > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenIndex((i) => (i === null ? 0 : (i - 1 + photos.length) % photos.length));
                }}
                className="absolute left-4 top-1/2 -translate-y-1/2 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60"
                aria-label="Previous photo"
              >
                ‹
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenIndex((i) => (i === null ? 0 : (i + 1) % photos.length));
                }}
                className="absolute right-4 top-1/2 -translate-y-1/2 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60"
                aria-label="Next photo"
              >
                ›
              </button>
            </>
          )}

          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-5xl max-h-[85dvh] mx-4 flex flex-col items-center gap-3"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={activePhoto.url}
              alt={activePhoto.altText ?? `Customer photo${activePhoto.listingTitle ? ` of ${activePhoto.listingTitle}` : ""}`}
              className="max-w-full max-h-[75dvh] object-contain rounded-md"
            />
            <div className="flex items-center gap-4 text-sm text-white/90">
              <Link
                href={`${publicListingPath(activePhoto.listingId, activePhoto.listingTitle ?? "")}#reviews`}
                className="group inline-flex items-center gap-1 hover:text-white hover:underline"
                onClick={() => setOpenIndex(null)}
              >
                View review
                <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
              </Link>
              {photos.length > 1 && (
                <span className="text-xs text-white/60">
                  {openIndex! + 1} / {photos.length}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
