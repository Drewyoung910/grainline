// src/components/SellerGallery.tsx
"use client";

import { useState, useEffect, useRef } from "react";
import { isPageZoomed, useBodyScrollLock, useDialogFocus } from "@/lib/dialogFocus";
import { usePhotoViewerMotion } from "@/lib/usePhotoViewerMotion";
import MediaImage from "@/components/MediaImage";

export default function SellerGallery({
  workshopImageUrl,
  images = [],
  imageAltTexts = [],
}: {
  workshopImageUrl?: string | null;
  images?: string[];
  imageAltTexts?: string[];
}) {
  const allImages = [
    ...(workshopImageUrl ? [{ url: workshopImageUrl, alt: "Workshop photo" }] : []),
    ...images.map((url, index) => ({
      url,
      alt: imageAltTexts[index] || `Workshop gallery image ${index + 1}`,
    })),
  ].filter((image) => image.url);

  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);
  // Keep the viewed URL when refreshed profile data reorders the gallery.
  const imageUrls = allImages.map((image) => image.url);
  const imagesKey = JSON.stringify(imageUrls);
  const [seenImages, setSeenImages] = useState(() => ({ key: imagesKey, urls: imageUrls }));
  if (seenImages.key !== imagesKey) {
    const found = imageUrls.indexOf(seenImages.urls[lightboxIndex] ?? "");
    setSeenImages({ key: imagesKey, urls: imageUrls });
    setLightboxIndex(found >= 0 ? found : Math.max(0, Math.min(lightboxIndex, imageUrls.length - 1)));
    if (imageUrls.length === 0) setLightboxOpen(false);
  }
  const dialogRef = useRef<HTMLDivElement>(null);
  const touchStartX = useRef<number>(0);
  const touchStartY = useRef<number>(0);

  const photoRef = useRef<HTMLImageElement>(null);
  const thumbnailsRef = useRef(new Map<number, HTMLElement>());
  const { closeViewer } = usePhotoViewerMotion({
    open: lightboxOpen,
    photoRef,
    dialogRef,
    getSource: () => thumbnailsRef.current.get(lightboxIndex) ?? null,
    onClosed: () => setLightboxOpen(false),
  });
  useDialogFocus(lightboxOpen, dialogRef, closeViewer);
  useBodyScrollLock(lightboxOpen);

  useEffect(() => {
    if (!lightboxOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "ArrowRight") setLightboxIndex((i) => (i + 1) % allImages.length);
      if (e.key === "ArrowLeft") setLightboxIndex((i) => (i - 1 + allImages.length) % allImages.length);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxOpen, allImages.length]);

  if (allImages.length === 0) return null;

  function handleTouchStart(e: React.TouchEvent) {
    touchStartX.current = e.targetTouches[0].clientX;
    touchStartY.current = e.targetTouches[0].clientY;
  }
  function handleTouchEnd(e: React.TouchEvent) {
    if (e.touches.length > 0 || isPageZoomed()) return;
    const diff = touchStartX.current - e.changedTouches[0].clientX;
    const verticalDiff = touchStartY.current - e.changedTouches[0].clientY;
    if (Math.abs(diff) > 50 && Math.abs(diff) > Math.abs(verticalDiff) * 1.5) {
      if (diff > 0) setLightboxIndex((i) => (i + 1) % allImages.length);
      else setLightboxIndex((i) => (i - 1 + allImages.length) % allImages.length);
    }
  }

  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
        {allImages.map((url, i) => (
          <button
            key={`${url.url}:${i}`}
            ref={(element) => {
              if (element) thumbnailsRef.current.set(i, element);
              else thumbnailsRef.current.delete(i);
            }}
            onClick={() => { setLightboxIndex(i); setLightboxOpen(true); }}
            className="group relative aspect-[3/2] w-full overflow-hidden rounded-md border border-neutral-200 bg-white transition-colors hover:border-neutral-400"
            aria-label={`View gallery image ${i + 1}`}
          >
            <MediaImage
              src={url.url}
              alt={url.alt || `Gallery image ${i + 1}`}
              className="h-full w-full object-cover"
              fallbackClassName="h-full w-full bg-gradient-to-br from-amber-50 to-stone-100"
            />
            <div className="absolute inset-0 bg-black opacity-0 group-hover:opacity-10 transition-opacity pointer-events-none" />
          </button>
        ))}
      </div>

      {lightboxOpen && (
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label="Image lightbox"
          tabIndex={-1}
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/90"
          onClick={closeViewer}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          <button
            onClick={closeViewer}
            className="absolute right-[calc(1rem+env(safe-area-inset-right))] top-[calc(1rem+env(safe-area-inset-top))] z-10 inline-flex min-h-11 min-w-11 items-center justify-center border-0 bg-transparent text-2xl font-light text-white shadow-none outline-none ring-0 hover:text-neutral-300 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            aria-label="Close"
          >
            ✕
          </button>
          {allImages.length > 1 && (
            <>
              <button
                onClick={(e) => { e.stopPropagation(); setLightboxIndex((i) => (i - 1 + allImages.length) % allImages.length); }}
                className="absolute left-[calc(1rem+env(safe-area-inset-left))] z-10 inline-flex min-h-11 min-w-11 items-center justify-center text-3xl text-white hover:text-neutral-300"
                aria-label="Previous"
              >‹</button>
              <button
                onClick={(e) => { e.stopPropagation(); setLightboxIndex((i) => (i + 1) % allImages.length); }}
                className="absolute right-[calc(1rem+env(safe-area-inset-right))] z-10 inline-flex min-h-11 min-w-11 items-center justify-center text-3xl text-white hover:text-neutral-300"
                aria-label="Next"
              >›</button>
            </>
          )}
          <div onClick={(e) => e.stopPropagation()} className="max-w-4xl max-h-[85dvh] mx-4">
            <MediaImage
              ref={photoRef}
              src={allImages[lightboxIndex]?.url ?? ""}
              alt={allImages[lightboxIndex]?.alt || `Gallery image ${lightboxIndex + 1}`}
              className="max-w-full max-h-[85dvh] object-contain"
              fallbackClassName="h-[60dvh] w-[80vw] max-w-full bg-neutral-800"
            />
            {allImages.length > 1 && (
              <p className="text-center text-white text-sm mt-2 opacity-60">
                {lightboxIndex + 1} / {allImages.length}
              </p>
            )}
          </div>
        </div>
      )}
    </>
  );
}
