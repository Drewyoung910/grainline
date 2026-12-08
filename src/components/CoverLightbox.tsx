// src/components/CoverLightbox.tsx
"use client";

import { useEffect, useRef, useState } from "react";
import { useBodyScrollLock, useDialogFocus } from "@/lib/dialogFocus";
import { usePhotoViewerMotion } from "@/lib/usePhotoViewerMotion";
import { useToast } from "@/components/Toast";

type Props = {
  src: string;
  alt: string;
  className?: string;
};

// A replacement photo starts a fresh viewer instead of inheriting the old
// URL's failure/open state and in-flight image callbacks.
export default function CoverLightbox(props: Props) {
  return <CoverLightboxView key={props.src} {...props} />;
}

function CoverLightboxView({ src, alt, className }: Props) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const { toast } = useToast();

  const photoRef = useRef<HTMLImageElement>(null);
  const coverImageRef = useRef<HTMLImageElement>(null);
  const coverRef = useRef<HTMLButtonElement>(null);
  // A server-rendered image can fail before React attaches onError.
  useEffect(() => {
    const image = coverImageRef.current;
    if (image?.complete && image.naturalWidth === 0) {
      setFailed(true);
      setOpen(false);
    }
  }, []);
  const { closeViewer } = usePhotoViewerMotion({
    open,
    photoRef,
    dialogRef,
    getSource: () => coverRef.current,
    onClosed: () => setOpen(false),
  });
  useDialogFocus(open, dialogRef, closeViewer);
  useBodyScrollLock(open);

  // Only the inline image owns the page-cover fallback.
  const handleFailed = () => {
    setFailed(true);
    setOpen(false);
  };
  const handleExpandedFailed = () => {
    setOpen(false);
    toast("Couldn’t open this image. Please try again.", "error");
  };

  if (failed) {
    return (
      <div
        aria-hidden="true"
        className={`${className ?? "w-full h-64"} bg-gradient-to-br from-amber-50 to-stone-100`}
      />
    );
  }

  return (
    <>
      <button
        ref={coverRef}
        onClick={() => setOpen(true)}
        className="block w-full cursor-zoom-in"
        aria-label="Expand image"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={coverImageRef} src={src} alt={alt} className={className} onError={handleFailed} />
      </button>

      {open && (
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label="Image lightbox"
          tabIndex={-1}
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/90"
          onClick={closeViewer}
        >
          <button
            onClick={closeViewer}
            className="absolute right-[calc(1rem+env(safe-area-inset-right))] top-[calc(1rem+env(safe-area-inset-top))] z-10 inline-flex min-h-11 min-w-11 items-center justify-center border-0 bg-transparent text-2xl font-light text-white shadow-none outline-none ring-0 hover:text-neutral-300 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            aria-label="Close"
          >
            ✕
          </button>
          <div onClick={(e) => e.stopPropagation()} className="max-w-5xl max-h-[90dvh] mx-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img ref={photoRef} src={src} alt={alt} className="max-w-full max-h-[90dvh] object-contain" onError={handleExpandedFailed} />
          </div>
        </div>
      )}
    </>
  );
}
