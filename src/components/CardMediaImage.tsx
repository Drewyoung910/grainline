"use client";

import Image from "next/image";
import { useMemo, useState, type ReactNode } from "react";

type Props = {
  src?: string | null;
  fallbackSrc?: string | null;
  alt: string;
  sizes: string;
  className: string;
  fallbackClassName: string;
  fallbackContent?: ReactNode;
  loading?: "eager" | "lazy";
  ariaHidden?: boolean;
  dataCardPhoto?: boolean;
  dataPhotoState?: string;
  dataReady?: boolean;
  onLoad?: () => void;
  onError?: () => void;
};

type CardMediaState = {
  sourceKey: string;
  currentSrc: string | null;
  failed: boolean;
  bypassOptimizer: boolean;
};

function initialCardMediaState(
  sourceKey: string,
  src?: string | null,
  fallbackSrc?: string | null,
): CardMediaState {
  return {
    sourceKey,
    currentSrc: src ?? fallbackSrc ?? null,
    failed: false,
    bypassOptimizer: false,
  };
}

const publicR2Origin = (() => {
  const value = process.env.NEXT_PUBLIC_R2_PUBLIC_URL
    ?? process.env.NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL;
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
})();

function canUseImageOptimizer(src: string) {
  if (src.startsWith("/")) return true;
  try {
    const url = new URL(src);
    return url.hostname === "cdn.thegrainline.com" || url.origin === publicR2Origin;
  } catch {
    return false;
  }
}

/**
 * Responsive media for dense catalogue rows. First-party images use Next's
 * width-aware optimizer; legacy UploadThing images remain available through
 * the raw-image path rather than breaking on an unsupported remote host.
 */
export default function CardMediaImage({
  src,
  fallbackSrc,
  alt,
  sizes,
  className,
  fallbackClassName,
  fallbackContent,
  loading = "lazy",
  ariaHidden = false,
  dataCardPhoto = false,
  dataPhotoState,
  dataReady,
  onLoad,
  onError,
}: Props) {
  const usableFallback = fallbackSrc && fallbackSrc !== src ? fallbackSrc : null;
  const sourceKey = JSON.stringify([src ?? null, fallbackSrc ?? null]);
  const [mediaState, setMediaState] = useState<CardMediaState>(
    () => initialCardMediaState(sourceKey, src, fallbackSrc),
  );
  let activeState = mediaState;
  if (mediaState.sourceKey !== sourceKey) {
    activeState = initialCardMediaState(sourceKey, src, fallbackSrc);
    setMediaState(activeState);
  }
  const { currentSrc, failed, bypassOptimizer } = activeState;

  const optimized = useMemo(
    () => (!bypassOptimizer && currentSrc ? canUseImageOptimizer(currentSrc) : false),
    [bypassOptimizer, currentSrc],
  );

  const handleRawImageError = () => {
    if (usableFallback && currentSrc !== usableFallback) {
      setMediaState((current) => current.sourceKey === sourceKey
        ? {
            ...current,
            currentSrc: usableFallback,
            failed: false,
            bypassOptimizer: false,
          }
        : current);
      return;
    }
    setMediaState((current) => current.sourceKey === sourceKey
      ? { ...current, failed: true }
      : current);
    onError?.();
  };

  const handleOptimizerError = () => {
    setMediaState((current) => current.sourceKey === sourceKey
      ? { ...current, bypassOptimizer: true }
      : current);
  };

  if (!currentSrc || failed) {
    return <div aria-hidden="true" className={fallbackClassName}>{fallbackContent}</div>;
  }

  const dataProps = {
    ...(dataCardPhoto ? { "data-card-photo": "" } : {}),
    ...(dataPhotoState ? { "data-photo-state": dataPhotoState } : {}),
    ...(dataReady !== undefined ? { "data-ready": dataReady ? "true" : "false" } : {}),
  };

  if (optimized) {
    return (
      <Image
        key={sourceKey}
        src={currentSrc}
        alt={alt}
        fill
        sizes={sizes}
        loading={loading}
        aria-hidden={ariaHidden || undefined}
        className={className}
        onLoad={onLoad}
        onError={handleOptimizerError}
        {...dataProps}
      />
    );
  }

  return (
    // Legacy media is outside the current optimizer allowlist.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      key={sourceKey}
      ref={(image) => {
        // An image that failed before hydration will not emit another error.
        if (image?.complete && image.naturalWidth === 0) handleRawImageError();
      }}
      src={currentSrc}
      alt={alt}
      loading={loading}
      aria-hidden={ariaHidden || undefined}
      className={className}
      onLoad={onLoad}
      onError={handleRawImageError}
      {...dataProps}
    />
  );
}
