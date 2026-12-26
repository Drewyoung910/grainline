// src/components/ListingGallery.tsx
"use client";

import { useState, useEffect, useLayoutEffect, useRef, type CSSProperties, type MutableRefObject, type ReactNode, type RefObject } from "react";
import Image from "next/image";
import ScrollFadeRow from "@/components/ScrollFadeRow";
import ListingPhotoPlaceholder from "@/components/ListingPhotoPlaceholder";
import { createPortal } from "react-dom";
import { isPageZoomed, useBodyScrollLock, useDialogFocus } from "@/lib/dialogFocus";
import { ChevronLeft, ChevronRight } from "@/components/icons";
import { isFirstPartyMediaUrl } from "@/lib/urlValidation";
import { LISTING_GALLERY_FRAME_HEIGHT, LISTING_PHOTO_TARGET_ATTRIBUTE } from "@/lib/photoMotion";
import { usePhotoViewerMotion } from "@/lib/usePhotoViewerMotion";

type Photo = { id: string; url: string; altText?: string | null };

function revealThumbnail(list: HTMLDivElement, next: HTMLButtonElement) {
  const nextEnd = next.offsetLeft + next.offsetWidth;
  if (next.offsetLeft < list.scrollLeft || nextEnd > list.scrollLeft + list.clientWidth) {
    list.scrollTo({
      left: Math.max(0, next.offsetLeft - 8),
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }
}

export default function ListingGallery({
  photos,
  title,
  saveControl,
}: {
  photos: readonly Photo[];
  title: string;
  saveControl?: ReactNode;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);
  // Fresh props can remove or reorder photos while this gallery stays mounted
  // (the maker edits the listing). Keep the selected photo if it's still
  // there, otherwise fall back to a valid one, so the frame never goes blank.
  const photosKey = photos.map((photo) => photo.url).join("\n");
  const [seenPhotos, setSeenPhotos] = useState<{ key: string; urls: readonly string[] }>(() => ({
    key: photosKey,
    urls: photos.map((photo) => photo.url),
  }));
  if (seenPhotos.key !== photosKey) {
    const urls = photos.map((photo) => photo.url);
    const follow = (index: number) => {
      const found = urls.indexOf(seenPhotos.urls[index] ?? "");
      return found >= 0 ? found : Math.max(0, Math.min(index, urls.length - 1));
    };
    setSeenPhotos({ key: photosKey, urls });
    setActiveIndex(follow(activeIndex));
    setLightboxIndex(follow(lightboxIndex));
    if (urls.length === 0) setLightboxOpen(false);
  }
  // Show the already-decoded page image while the full lightbox source loads.
  // Its aspect ratio reserves the final geometry so the image never jumps.
  const [lightboxPreview, setLightboxPreview] = useState<{ url: string; src: string; ratio: number } | null>(null);
  const [optimizerFailures, setOptimizerFailures] = useState<ReadonlySet<string>>(() => new Set());
  // Width over height of the decoded image. Desktop centers an exact-ratio
  // photo box inside the bounded gallery frame instead of a cream letterbox.
  const [photoRatios, setPhotoRatios] = useState<Readonly<Record<string, number>>>({});
  // Photos rendered as stacked layers. The first, its neighbours and every
  // photo the visitor has opened stay mounted, so switching never reloads.
  const [mountedIndexes, setMountedIndexes] = useState<ReadonlySet<number>>(
    () => new Set(neighbourIndexes(0, photos.length)),
  );
  const dialogRef = useRef<HTMLDivElement>(null);
  const mainPhotoRef = useRef<HTMLDivElement>(null);
  const photoSurfaceRef = useRef<HTMLDivElement>(null);
  const thumbnailListRef = useRef<HTMLDivElement>(null);
  const thumbnailRefs = useRef(new Map<number, HTMLButtonElement>());
  const [thumbnailIndicator, setThumbnailIndicator] = useState<{ left: number; width: number } | null>(null);
  // Lightbox swipe
  const touchStartX = useRef<number>(0);
  const touchStartY = useRef<number>(0);
  const touchEndX = useRef<number>(0);
  const lightboxHorizontalLocked = useRef(false);
  // Main photo swipe
  const mainTouchStartX = useRef<number>(0);
  const mainTouchStartY = useRef<number>(0);
  const mainSwiped = useRef(false);
  const mainHorizontalLocked = useRef(false);

  const lightboxPhotoRef = useRef<HTMLImageElement>(null);
  const { closeViewer } = usePhotoViewerMotion({
    open: lightboxOpen,
    photoRef: lightboxPhotoRef,
    dialogRef,
    getSource: () => photoSurfaceRef.current,
    onClosed: () => {
      // The page keeps the photo the visitor stopped on.
      setActiveIndex(lightboxIndex);
      setLightboxOpen(false);
    },
  });
  useDialogFocus(lightboxOpen, dialogRef, closeViewer);
  useBodyScrollLock(lightboxOpen);

  useEffect(() => {
    if (!lightboxPreview) return;
    let cancelled = false;
    const original = new window.Image();
    original.src = lightboxPreview.url;
    original.decode().then(() => {
      if (!cancelled) setLightboxPreview(null);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [lightboxPreview]);

  useEffect(() => {
    if (!lightboxOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "ArrowRight") setLightboxIndex((i) => (i + 1) % photos.length);
      if (e.key === "ArrowLeft") setLightboxIndex((i) => (i - 1 + photos.length) % photos.length);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxOpen, photos.length]);

  useEffect(() => {
    if (lightboxOpen || photos.length < 2) return;
    const onArrow = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"], [role="radio"], [role="slider"], [role="combobox"], [role="dialog"]')) return;
      // Other widgets retain their own keyboard controls.
      if (target instanceof Element && target.closest('button, a, [tabindex]') && !mainPhotoRef.current?.contains(target) && !thumbnailListRef.current?.contains(target)) return;
      event.preventDefault();
      setActiveIndex((index) => (index + (event.key === "ArrowRight" ? 1 : -1) + photos.length) % photos.length);
    };
    window.addEventListener("keydown", onArrow);
    return () => window.removeEventListener("keydown", onArrow);
  }, [lightboxOpen, photos.length]);

  // The selected thumbnail outline glides to the next photo rather than
  // disappearing from one button and popping onto another.
  useLayoutEffect(() => {
    const list = thumbnailListRef.current;
    const selected = thumbnailRefs.current.get(activeIndex);
    if (!list || !selected) return;

    const measure = () => {
      const next = thumbnailRefs.current.get(activeIndex);
      if (!next) return;
      setThumbnailIndicator({ left: next.offsetLeft, width: next.offsetWidth });
      revealThumbnail(list, next);
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeIndex, photos.length]);

  // Keep the shown photo and its neighbours mounted on the page.
  const shownIndex = lightboxOpen ? lightboxIndex : activeIndex;
  useEffect(() => {
    setMountedIndexes((current) => {
      const wanted = neighbourIndexes(shownIndex, photos.length);
      if (wanted.every((i) => current.has(i))) return current;
      return new Set([...current, ...wanted]);
    });
  }, [shownIndex, photos.length]);

  // Warm the full-size neighbours so lightbox arrows show the next photo at once.
  useEffect(() => {
    if (!lightboxOpen || typeof window === "undefined") return;
    for (const i of neighbourIndexes(lightboxIndex, photos.length)) {
      const url = photos[i]?.url;
      if (!url) continue;
      const warm = new window.Image();
      warm.decoding = "async";
      warm.src = url;
    }
  }, [lightboxOpen, lightboxIndex, photos]);

  useEffect(() => {
    if (photos.length <= 1) return;
    const cleanup = attachHorizontalTouchLock(
      mainPhotoRef,
      mainTouchStartX,
      mainTouchStartY,
      mainHorizontalLocked,
    );
    return cleanup;
  }, [photos.length]);

  useEffect(() => {
    if (!lightboxOpen || photos.length <= 1) return;
    const cleanup = attachHorizontalTouchLock(
      dialogRef,
      touchStartX,
      touchStartY,
      lightboxHorizontalLocked,
    );
    return cleanup;
  }, [lightboxOpen, photos.length]);

  if (photos.length === 0) {
    return (
      <div className={`relative ${LISTING_GALLERY_FRAME_HEIGHT} w-full overflow-hidden rounded-xl bg-[#EFEAE0]`}>
        <ListingPhotoPlaceholder className="h-full w-full" />
        {saveControl}
      </div>
    );
  }

  // Behind the viewer the page follows along, so the photo it shrinks back into
  // has already loaded instead of swapping in afterwards.
  const mainIndex = lightboxOpen ? lightboxIndex : activeIndex;
  const activeRatio = photoRatios[photos[mainIndex]?.id ?? ""] ?? null;
  const showPreview = lightboxPreview !== null && lightboxPreview.url === photos[lightboxIndex]?.url;

  function openLightbox(i: number) {
    const shown = photoSurfaceRef.current?.querySelector<HTMLImageElement>('img[data-active-photo="true"]');
    setLightboxPreview(
      shown?.complete && shown.naturalWidth > 0
        ? { url: photos[i].url, src: shown.currentSrc, ratio: shown.naturalWidth / shown.naturalHeight }
        : null,
    );
    setLightboxIndex(i);
    setLightboxOpen(true);
  }

  function showPhoto(i: number) {
    if (i === activeIndex) return;
    setActiveIndex(i);
  }

  function showPreviousPhoto() {
    setActiveIndex((i) => (i - 1 + photos.length) % photos.length);
  }

  function showNextPhoto() {
    setActiveIndex((i) => (i + 1) % photos.length);
  }

  function showPreviousLightboxPhoto() {
    setLightboxIndex((i) => (i - 1 + photos.length) % photos.length);
  }

  function showNextLightboxPhoto() {
    setLightboxIndex((i) => (i + 1) % photos.length);
  }

  // Lightbox swipe handlers
  function handleTouchStart(e: React.TouchEvent) {
    touchStartX.current = e.targetTouches[0].clientX;
    touchStartY.current = e.targetTouches[0].clientY;
    lightboxHorizontalLocked.current = false;
  }
  function handleTouchEnd(e: React.TouchEvent) {
    lightboxHorizontalLocked.current = false;
    if (e.touches.length > 0 || isPageZoomed()) return;
    touchEndX.current = e.changedTouches[0].clientX;
    const diff = touchStartX.current - touchEndX.current;
    const verticalDiff = touchStartY.current - e.changedTouches[0].clientY;
    // A mostly vertical drag is a scroll, not a swipe to the next photo.
    if (Math.abs(diff) > 50 && Math.abs(diff) > Math.abs(verticalDiff) * 1.5) {
      if (diff > 0) showNextLightboxPhoto();
      else showPreviousLightboxPhoto();
    }
  }

  // Main photo swipe handlers — swipe changes index; tap (< 10px) opens lightbox
  function handleMainTouchStart(e: React.TouchEvent) {
    mainTouchStartX.current = e.targetTouches[0].clientX;
    mainTouchStartY.current = e.targetTouches[0].clientY;
    mainSwiped.current = false;
    mainHorizontalLocked.current = false;
  }
  function handleMainTouchEnd(e: React.TouchEvent) {
    mainHorizontalLocked.current = false;
    if (e.touches.length > 0 || isPageZoomed()) return;
    const diff = mainTouchStartX.current - e.changedTouches[0].clientX;
    const verticalDiff = mainTouchStartY.current - e.changedTouches[0].clientY;
    // A mostly vertical drag is the page scrolling, not a swipe.
    if (Math.abs(diff) >= 50 && Math.abs(diff) > Math.abs(verticalDiff) * 1.5) {
      mainSwiped.current = true;
      if (diff > 0) showNextPhoto();
      else showPreviousPhoto();
    }
  }

  return (
    <>
      {/* Main photo */}
      <div
        ref={mainPhotoRef}
        {...{ [LISTING_PHOTO_TARGET_ATTRIBUTE]: "" }}
        role="button"
        tabIndex={0}
        aria-label={`Open ${title} photo gallery`}
        // The ring is for Tab focus. After a click, pressing an arrow key makes
        // browsers treat the focus as keyboard focus and drew a grey frame
        // around the photo; data-pointer-focus suppresses that.
        className={`group/gallery relative isolate block ${LISTING_GALLERY_FRAME_HEIGHT} w-full touch-pan-y touch-pinch-zoom rounded-xl select-none bg-[#EFEAE0] cursor-zoom-in outline-none [-webkit-tap-highlight-color:transparent] focus-visible:shadow-[inset_0_0_0_2px_rgba(44,31,26,0.25)] data-[pointer-focus]:focus-visible:shadow-none lg:flex lg:items-center lg:justify-center lg:bg-transparent lg:[container-type:size]`}
        onPointerDown={(event) => event.currentTarget.setAttribute("data-pointer-focus", "")}
        onBlur={(event) => event.currentTarget.removeAttribute("data-pointer-focus")}
        onTouchStart={handleMainTouchStart}
        onTouchEnd={handleMainTouchEnd}
        onClick={() => {
          if (mainSwiped.current) { mainSwiped.current = false; return; }
          openLightbox(activeIndex);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openLightbox(activeIndex);
          }
        }}
      >
        <div
          ref={photoSurfaceRef}
          className={`relative h-full w-full overflow-hidden rounded-xl${activeRatio ? " lg:h-auto lg:w-[min(100cqw,var(--photo-width))] lg:[aspect-ratio:var(--photo-ratio)]" : ""}`}
          style={activeRatio ? ({
            "--photo-ratio": activeRatio,
            "--photo-width": `${activeRatio * 100}cqh`,
          } as CSSProperties) : undefined}
        >
          {photos.map((photo, i) => {
            if (!mountedIndexes.has(i) && i !== mainIndex) return null;
            const isActive = i === mainIndex;
            const unoptimized = !isFirstPartyMediaUrl(photo.url) || optimizerFailures.has(photo.url);
            return (
              <Image
                key={photo.id}
                src={photo.url}
                alt={isActive ? photo.altText ?? title : ""}
                aria-hidden={isActive ? undefined : true}
                unoptimized={unoptimized}
                fill
                sizes="(max-width: 1023px) 100vw, 50vw"
                preload={i === 0}
                loading={i === 0 ? undefined : "eager"}
                draggable={false}
                data-active-photo={isActive ? "true" : "false"}
                data-fly-to-cart-source={isActive ? "" : undefined}
                className={`h-full w-full object-cover lg:object-contain ${isActive ? "opacity-100" : "opacity-0"}`}
                onLoad={(e) => {
                  const { naturalWidth, naturalHeight } = e.currentTarget;
                  if (naturalWidth > 0 && naturalHeight > 0) {
                    const ratio = naturalWidth / naturalHeight;
                    setPhotoRatios((current) => (current[photo.id] === ratio ? current : { ...current, [photo.id]: ratio }));
                  }
                }}
                onError={() => {
                  if (unoptimized) return;
                  setOptimizerFailures((current) => new Set(current).add(photo.url));
                }}
              />
            );
          })}

          {/* Keep every overlay attached to the visible photo, not the wider
              desktop gallery frame. */}
          <div className={`transition-opacity duration-150${activeRatio ? "" : " lg:opacity-0"}`}>
            <div
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
            >
              {saveControl}
            </div>
            {photos.length > 1 && (
              <div className="pointer-events-none absolute bottom-3 right-3 rounded-full bg-black/60 px-2 py-1 text-xs text-white">
                {activeIndex + 1} / {photos.length}
              </div>
            )}
            {/* Expand and favorite share matching 44px corner cells. */}
            <div
              className="pointer-events-none absolute left-0 top-0 inline-flex h-11 w-11 items-center justify-center"
              aria-hidden="true"
            >
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white shadow-sm backdrop-blur-sm">
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
                </svg>
              </span>
            </div>
          </div>
        </div>
        {photos.length > 1 && (
          <>
            <button
              type="button"
              aria-label="Previous photo"
              onClick={(event) => {
                event.stopPropagation();
                showPreviousPhoto();
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  event.stopPropagation();
                  showPreviousPhoto();
                }
              }}
              className="absolute left-3 top-1/2 z-10 hidden min-h-11 min-w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-neutral-900 opacity-0 shadow-[0_8px_24px_-12px_rgba(0,0,0,0.55)] transition-[opacity,background-color,scale] duration-300 ease-[cubic-bezier(0.2,0.7,0.2,1)] hover:bg-white focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900 lg:inline-flex lg:group-hover/gallery:opacity-100"
              style={{ borderRadius: "9999px" }}
            >
              <ChevronLeft size={24} />
            </button>
            <button
              type="button"
              aria-label="Next photo"
              onClick={(event) => {
                event.stopPropagation();
                showNextPhoto();
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  event.stopPropagation();
                  showNextPhoto();
                }
              }}
              className="absolute right-3 top-1/2 z-10 hidden min-h-11 min-w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-neutral-900 opacity-0 shadow-[0_8px_24px_-12px_rgba(0,0,0,0.55)] transition-[opacity,background-color,scale] duration-300 ease-[cubic-bezier(0.2,0.7,0.2,1)] hover:bg-white focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900 lg:inline-flex lg:group-hover/gallery:opacity-100"
              style={{ borderRadius: "9999px" }}
            >
              <ChevronRight size={24} />
            </button>
          </>
        )}
      </div>

      {/* Thumbnails */}
      {photos.length > 1 && (
        <ScrollFadeRow scrollRef={thumbnailListRef as MutableRefObject<HTMLDivElement | null>} directChildren className="relative mt-2 flex gap-2 overflow-x-auto pb-1 lg:justify-center-safe">
          {thumbnailIndicator && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-0 top-0 z-10 h-16 rounded-md border-2 border-neutral-900 transition-[translate,width] duration-[360ms] ease-[cubic-bezier(0.34,1.56,0.64,1)] motion-reduce:transition-none"
              style={{ width: thumbnailIndicator.width, translate: `${thumbnailIndicator.left}px 0` }}
            />
          )}
          {photos.map((p, i) => (
            <button
              key={p.id}
              ref={(element) => {
                if (element) thumbnailRefs.current.set(i, element);
                else thumbnailRefs.current.delete(i);
              }}
              onClick={() => showPhoto(i)}
              onKeyDown={(event) => {
                if (lightboxOpen || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                const index = (i + (event.key === "ArrowRight" ? 1 : -1) + photos.length) % photos.length;
                showPhoto(index);
                const button = thumbnailRefs.current.get(index);
                button?.focus({ preventScroll: true });
                if (index === activeIndex && button && thumbnailListRef.current) {
                  revealThumbnail(thumbnailListRef.current, button);
                }
              }}
              aria-current={i === activeIndex ? "true" : undefined}
              className={`relative h-16 w-16 shrink-0 overflow-hidden rounded-md border transition-colors ${
                i === activeIndex && !thumbnailIndicator
                  ? "border-neutral-900"
                  : "border-neutral-200 hover:border-neutral-400"
              }`}
              aria-label={`View photo ${i + 1}`}
            >
              <Image
                src={p.url}
                alt={p.altText ?? `${title}, photo ${i + 1}`}
                unoptimized={!isFirstPartyMediaUrl(p.url) || optimizerFailures.has(p.url)}
                fill
                sizes="64px"
                className="object-cover"
                onError={() => {
                  if (!isFirstPartyMediaUrl(p.url) || optimizerFailures.has(p.url)) return;
                  setOptimizerFailures((current) => new Set(current).add(p.url));
                }}
              />
            </button>
          ))}
        </ScrollFadeRow>
      )}

      {/* Lightbox. On body, so the sticky gallery column cannot trap it
          under the site header. */}
      {lightboxOpen && createPortal(
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label="Image lightbox"
          tabIndex={-1}
          className="lightbox-backdrop-in fixed inset-0 z-[9999] flex touch-manipulation items-center justify-center bg-black/90"
          onClick={closeViewer}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          <button
            onClick={closeViewer}
            className="absolute right-[calc(1rem+env(safe-area-inset-right))] top-[calc(1rem+env(safe-area-inset-top))] z-10 inline-flex min-h-11 min-w-11 items-center justify-center border-0 bg-transparent text-2xl font-light text-white shadow-none outline-none ring-0 hover:text-neutral-300 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            aria-label="Close"
          >
            <span aria-hidden="true">✕</span>
          </button>

          {photos.length > 1 && (
            <>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  showPreviousLightboxPhoto();
                }}
                className="absolute left-[calc(1rem+env(safe-area-inset-left))] z-10 inline-flex min-h-11 min-w-11 items-center justify-center text-white hover:text-neutral-300"
                aria-label="Previous image"
              >
                <ChevronLeft size={28} />
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  showNextLightboxPhoto();
                }}
                className="absolute right-[calc(1rem+env(safe-area-inset-right))] z-10 inline-flex min-h-11 min-w-11 items-center justify-center text-white hover:text-neutral-300"
                aria-label="Next image"
              >
                <ChevronRight size={28} />
              </button>
            </>
          )}

          <div onClick={(e) => e.stopPropagation()} className="lightbox-photo-in max-w-4xl max-h-[85dvh] mx-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={lightboxPhotoRef}
              src={showPreview ? lightboxPreview.src : photos[lightboxIndex]?.url}
              alt={photos[lightboxIndex]?.altText ?? `${title}, photo ${lightboxIndex + 1}`}
              className="max-w-full max-h-[85dvh] object-contain"
              style={showPreview
                ? { width: `min(56rem, 100vw - 2rem, 85dvh * ${lightboxPreview.ratio})`, aspectRatio: lightboxPreview.ratio }
                : undefined}
            />
            {photos.length > 1 && (
              <p className="text-center text-white text-sm mt-2 opacity-60">
                {lightboxIndex + 1} / {photos.length}
              </p>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

// The shown photo plus the one either side of it.
function neighbourIndexes(index: number, count: number): number[] {
  if (count <= 0) return [];
  return [...new Set([index, (index + 1) % count, (index - 1 + count) % count])];
}

function attachHorizontalTouchLock(
  nodeRef: RefObject<HTMLElement | null>,
  startXRef: MutableRefObject<number>,
  startYRef: MutableRefObject<number>,
  horizontalLockedRef: MutableRefObject<boolean>,
) {
  const node = nodeRef.current;
  if (!node) return undefined;

  function handleTouchMove(event: TouchEvent) {
    const touch = event.touches[0];
    if (!touch || event.touches.length > 1 || isPageZoomed()) return;

    if (horizontalLockedRef.current) {
      if (event.cancelable) event.preventDefault();
      return;
    }

    const dx = Math.abs(touch.clientX - startXRef.current);
    const dy = Math.abs(touch.clientY - startYRef.current);
    if (dx > 10 && dx > dy) {
      horizontalLockedRef.current = true;
      if (event.cancelable) event.preventDefault();
    }
  }

  node.addEventListener("touchmove", handleTouchMove, { passive: false });
  return () => node.removeEventListener("touchmove", handleTouchMove);
}
