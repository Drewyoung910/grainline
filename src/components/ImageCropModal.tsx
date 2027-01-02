"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useBodyScrollLock, useDialogFocus } from "@/lib/dialogFocus";

type Props = {
  file: File;
  aspect?: number;
  onCancel: () => void;
  onConfirm: (blob: Blob) => void | Promise<void>;
};

const MAX_OUTPUT_LONG_EDGE = 2400;

export default function ImageCropModal({ file, aspect = 1, onCancel, onConfirm }: Props) {
  const titleId = React.useId();
  const [imageUrl, setImageUrl] = React.useState("");
  const [naturalSize, setNaturalSize] = React.useState({ width: 0, height: 0 });
  const [zoom, setZoom] = React.useState(1);
  const [offset, setOffset] = React.useState({ x: 0, y: 0 });
  const [dragStart, setDragStart] = React.useState<{ pointerId: number; x: number; y: number; ox: number; oy: number } | null>(null);
  const [processing, setProcessing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [mounted, setMounted] = React.useState(false);
  const dialogRef = React.useRef<HTMLDivElement>(null);
  const frameRef = React.useRef<HTMLDivElement>(null);
  const imgRef = React.useRef<HTMLImageElement>(null);
  const displayScale = getDisplayScale(frameRef.current, naturalSize, zoom);
  // Cancel is disabled while the crop uploads, and Escape must not get around it:
  // the upload would finish and apply a crop the person thought they cancelled.
  useDialogFocus(mounted, dialogRef, () => {
    if (!processing) onCancel();
  });
  useBodyScrollLock(mounted);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  // When the window is resized or the phone rotates, the frame changes size.
  // Re-render so the preview uses the new scale, and scale the drag offset
  // with it, so the saved crop is the one on screen.
  const [, setFrameWidth] = React.useState(0);
  React.useEffect(() => {
    const frame = frameRef.current;
    if (!frame || typeof ResizeObserver === "undefined") return;
    let lastWidth = frame.offsetWidth;
    setFrameWidth(lastWidth);
    const observer = new ResizeObserver(() => {
      const width = frame.offsetWidth;
      if (width <= 0 || Math.abs(width - lastWidth) < 0.5) return;
      const ratio = width / lastWidth;
      lastWidth = width;
      setOffset((current) => ({ x: current.x * ratio, y: current.y * ratio }));
      setFrameWidth(width);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [mounted]);

  React.useEffect(() => {
    const url = URL.createObjectURL(file);
    setNaturalSize({ width: 0, height: 0 });
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    setDragStart(null);
    setProcessing(false);
    setError(null);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    // The crop is already drawn once "Use this crop" is pressed; moving it
    // after that would change the preview but not the uploaded photo.
    if (processing) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragStart({ pointerId: event.pointerId, x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y });
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!dragStart || dragStart.pointerId !== event.pointerId) return;
    setOffset(clampOffset({
      x: dragStart.ox + event.clientX - dragStart.x,
      y: dragStart.oy + event.clientY - dragStart.y,
    }));
  }

  function handlePointerUp(event: React.PointerEvent<HTMLDivElement>) {
    if (dragStart?.pointerId === event.pointerId) setDragStart(null);
  }

  function clampOffset(nextOffset: { x: number; y: number }, zoomValue = zoom) {
    const frame = frameRef.current;
    if (!frame || naturalSize.width <= 0 || naturalSize.height <= 0) return nextOffset;
    const frameSize = { width: frame.offsetWidth, height: frame.offsetHeight };
    const scale = getDisplayScale(frame, naturalSize, zoomValue);
    const scaledWidth = naturalSize.width * scale;
    const scaledHeight = naturalSize.height * scale;
    const maxX = Math.max(0, (scaledWidth - frameSize.width) / 2);
    const maxY = Math.max(0, (scaledHeight - frameSize.height) / 2);
    return {
      x: clamp(nextOffset.x, -maxX, maxX),
      y: clamp(nextOffset.y, -maxY, maxY),
    };
  }

  function handleZoomChange(value: number) {
    setZoom(value);
    setOffset((current) => clampOffset(current, value));
  }

  async function confirmCrop() {
    const frame = frameRef.current;
    const img = imgRef.current;
    if (!frame || !img || naturalSize.width <= 0 || naturalSize.height <= 0) return;
    setProcessing(true);
    setError(null);
    try {
      const frameWidth = frame.offsetWidth;
      const frameHeight = frame.offsetHeight;
      const coverScale = Math.max(frameWidth / naturalSize.width, frameHeight / naturalSize.height);
      const displayScale = coverScale * zoom;
      const sourceWidth = frameWidth / displayScale;
      const sourceHeight = frameHeight / displayScale;
      const sourceCenterX = naturalSize.width / 2 - offset.x / displayScale;
      const sourceCenterY = naturalSize.height / 2 - offset.y / displayScale;
      const sx = clamp(sourceCenterX - sourceWidth / 2, 0, Math.max(0, naturalSize.width - sourceWidth));
      const sy = clamp(sourceCenterY - sourceHeight / 2, 0, Math.max(0, naturalSize.height - sourceHeight));
      const outputScale = Math.min(1, MAX_OUTPUT_LONG_EDGE / Math.max(sourceWidth, sourceHeight));
      const outputWidth = Math.max(1, Math.round(sourceWidth * outputScale));
      const outputHeight = Math.max(1, Math.round(sourceHeight * outputScale));
      const canvas = document.createElement("canvas");
      canvas.width = outputWidth;
      canvas.height = outputHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Could not prepare image crop.");
      // High-quality canvas resampling must be set BEFORE drawImage so the
      // downscale uses the better filter. Output JPEG at 95% quality so
      // crops (especially banners) don't lose detail vs the original upload.
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      // JPEG has no transparency, so clear pixels would save as black.
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, outputWidth, outputHeight);
      ctx.drawImage(img, sx, sy, sourceWidth, sourceHeight, 0, 0, outputWidth, outputHeight);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.95));
      if (!blob) throw new Error("Could not prepare image crop.");
      await onConfirm(blob);
      setProcessing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not prepare image crop.");
      setProcessing(false);
    }
  }

  // Render through a portal at document.body so any drag/pointer interaction
  // inside the modal (zoom slider, image pan) does not bubble into draggable
  // ancestors (e.g. the <li draggable> photo card in PhotoManager / EditPhotoGrid).
  if (!mounted) return null;

  const modal = (
    <div className="fixed inset-0 z-[300] flex items-start justify-center overflow-y-auto overscroll-contain bg-[#14100D]/55 modal-backdrop-in px-4 py-6">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="modal-card modal-card-in my-auto w-full max-w-2xl rounded-2xl bg-[#F7F5F0] p-4 sm:p-5"
      >
        <div className="mb-4">
          <h2 id={titleId} className="font-display text-xl font-semibold text-neutral-900">Adjust image</h2>
          <p className="mt-1 text-sm text-neutral-600">Drag to position. Zoom to choose the visible crop.</p>
        </div>

        <div
          ref={frameRef}
          className="relative mx-auto max-w-xl touch-none overflow-hidden rounded-lg border border-neutral-200 bg-neutral-950"
          style={{
            aspectRatio: aspect,
            maxHeight: "60dvh",
            width: `min(100%, ${aspect * 60}dvh)`,
          }}
          // Arrow keys move the crop, so it can be framed without dragging.
          tabIndex={0}
          role="group"
          aria-label="Crop area. Use the arrow keys to move the photo."
          onKeyDown={(event) => {
            if (processing) return;
            const step = event.shiftKey ? 40 : 10;
            const moves: Record<string, [number, number]> = {
              ArrowLeft: [step, 0],
              ArrowRight: [-step, 0],
              ArrowUp: [0, step],
              ArrowDown: [0, -step],
            };
            const move = moves[event.key];
            if (!move) return;
            event.preventDefault();
            setOffset((current) => clampOffset({ x: current.x + move[0], y: current.y + move[1] }));
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        >
          {imageUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              ref={imgRef}
              src={imageUrl}
              alt=""
              draggable={false}
              onLoad={(event) => {
                setNaturalSize({
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight,
                });
              }}
              className="pointer-events-none absolute left-1/2 top-1/2 max-w-none select-none bg-white"
              style={{
                width: naturalSize.width,
                height: naturalSize.height,
                transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px)) scale(${displayScale})`,
                transformOrigin: "center",
              }}
            />
          )}
        </div>

        <label className="mt-4 block text-sm font-medium text-neutral-700" htmlFor="image-crop-zoom">
          Zoom
        </label>
        <input
          id="image-crop-zoom"
          type="range"
          min="1"
          max="3"
          step="0.05"
          value={zoom}
          onChange={(event) => handleZoomChange(Number(event.target.value))}
          disabled={processing}
          className="mt-2 w-full accent-[#2C1F1A] disabled:opacity-50"
        />

        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={processing}
            className="rounded-md border border-neutral-200 px-4 py-2 text-sm text-neutral-700 hover:bg-white disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={confirmCrop}
            disabled={processing || naturalSize.width <= 0}
            className="rounded-md bg-[#2C1F1A] px-4 py-2 text-sm text-white hover:bg-[#3A2A24] disabled:opacity-50"
          >
            {processing ? "Preparing..." : "Use this crop"}
          </button>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function getDisplayScale(
  frame: HTMLDivElement | null,
  naturalSize: { width: number; height: number },
  zoom: number,
) {
  if (!frame || naturalSize.width <= 0 || naturalSize.height <= 0) return 1;
  // The dialog grows as it opens. offsetWidth ignores that, so the photo fills
  // the finished frame instead of leaving dark strips beside it.
  const coverScale = Math.max(
    frame.offsetWidth / Math.max(1, naturalSize.width),
    frame.offsetHeight / Math.max(1, naturalSize.height),
  );
  return Math.max(coverScale, 0.01) * zoom;
}
