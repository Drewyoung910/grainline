"use client";

import * as React from "react";
import { useFormUploadBusy } from "@/hooks/useFormUploadBusy";
import ImageCropModal from "@/components/ImageCropModal";
import { useR2Upload, type UploadedFile } from "@/hooks/useR2Upload";
import { fileFromUrl } from "@/lib/imageFileFromUrl";
import { uploadedFileUrl } from "@/lib/uploadedFileUrl";
import type { UploadEndpoint } from "@/lib/uploadRules";

type Props = {
  imageUrl: string;
  /**
   * Optional pre-crop source. When provided, re-crop fetches THIS for the
   * crop modal source instead of the currently-displayed `imageUrl`, so
   * users can zoom back out to the full original frame instead of only
   * cropping within the already-cropped image. If omitted, falls back to
   * `imageUrl` (legacy behavior).
   */
  originalImageUrl?: string | null;
  endpoint: UploadEndpoint;
  cropAspect: number;
  filename: string;
  onCropped: (url: string, files: UploadedFile[]) => void;
  className?: string;
  label?: string;
  ariaLabel?: string;
};

export default function ImageRecropButton({
  imageUrl,
  originalImageUrl,
  endpoint,
  cropAspect,
  filename,
  onCropped,
  className,
  label = "Adjust crop",
  ariaLabel,
}: Props) {
  // Which image the open crop (or the load for it) belongs to. If the field
  // gets a different image meanwhile (another upload finished), that crop
  // is obsolete: it closes, and a late result never replaces the new image.
  const sourceKey = `${originalImageUrl ?? ""}\n${imageUrl}`;
  const latestSourceKeyRef = React.useRef(sourceKey);
  React.useEffect(() => {
    latestSourceKeyRef.current = sourceKey;
  }, [sourceKey]);
  const [crop, setCrop] = React.useState<{ key: string; file: File } | null>(null);
  const sourceFile = crop && crop.key === sourceKey ? crop.file : null;
  const setSourceFile = (file: File | null) => setCrop(file ? { key: sourceKey, file } : null);
  // Profile images keep no stored original. Remember the full source this
  // button loaded, keyed to the crop it produced, so adjusting the same image
  // again in this visit starts from the full frame, not the last crop.
  const rememberedSourceRef = React.useRef<{ croppedUrl: string; file: File } | null>(null);
  const [loadingKey, setLoadingKey] = React.useState<string | null>(null);
  const loading = loadingKey === sourceKey;
  const [error, setError] = React.useState<string | null>(null);
  const { startUpload, isUploading, progress } = useR2Upload({
    endpoint,
    onUploadError: (err) => setError(err.message),
  });

  async function openCrop() {
    const key = sourceKey;
    setError(null);
    setLoadingKey(key);
    try {
      // Prefer the preserved pre-crop original so the user can re-frame
      // (including zooming out) instead of only cropping within an already-
      // cropped image. Falls back to imageUrl for legacy data with no
      // originalImageUrl.
      const remembered = rememberedSourceRef.current;
      if (!originalImageUrl && remembered && remembered.croppedUrl === imageUrl) {
        setCrop({ key, file: remembered.file });
        return;
      }
      const source = originalImageUrl ?? imageUrl;
      const file = await fileFromUrl(source, filename);
      if (latestSourceKeyRef.current !== key) return;
      // Another editor (a photo's Alt text, say) opened while this loaded:
      // it owns the screen and the keyboard, so don't open over or under it.
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
        setError("Close the open editor, then choose Adjust again.");
        return;
      }
      setCrop({ key, file });
    } catch (err) {
      if (latestSourceKeyRef.current !== key) return;
      setError(err instanceof Error ? err.message : "Could not load this image for cropping.");
    } finally {
      setLoadingKey((current) => (current === key ? null : current));
    }
  }

  async function confirmCrop(blob: Blob) {
    const file = new File([blob], croppedFilename(filename), {
      type: blob.type || "image/jpeg",
      lastModified: Date.now(),
    });
    const key = sourceKey;
    const source = sourceFile;
    const files = await startUpload([file]);
    const url = uploadedFileUrl(files[0]);
    if (!url) {
      throw new Error("Upload failed. Please try again.");
    }
    if (latestSourceKeyRef.current !== key) {
      // Another image replaced this one while the crop uploaded.
      setCrop(null);
      setError("This image was replaced while you were cropping, so the crop wasn't used.");
      return;
    }
    if (source) rememberedSourceRef.current = { croppedUrl: url, file: source };
    setSourceFile(null);
    setError(null);
    onCropped(url, files);
  }

  const disabled = loading || isUploading;
  const buttonRef = useFormUploadBusy<HTMLButtonElement>(disabled || sourceFile !== null);
  const buttonLabel = loading
    ? "Loading..."
    : isUploading
      ? `Uploading ${progress > 0 ? `${progress}%` : "..."}`
      : label;
  const accessibleButtonLabel = ariaLabel && disabled
    ? `${ariaLabel}: ${buttonLabel}`
    : ariaLabel;

  return (
    <>
      <button
        type="button"
        ref={buttonRef}
        onClick={openCrop}
        disabled={disabled}
        aria-label={accessibleButtonLabel}
        className={className ?? "rounded-md border border-neutral-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"}
      >
        {buttonLabel}
      </button>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      {sourceFile && (
        <ImageCropModal
          file={sourceFile}
          aspect={cropAspect}
          onCancel={() => setSourceFile(null)}
          onConfirm={confirmCrop}
        />
      )}
    </>
  );
}

function croppedFilename(name: string) {
  const base = name.replace(/\.[^.]+$/, "") || "image";
  return `${base}-recrop.jpg`;
}
