"use client";

import * as React from "react";

type Props = Omit<React.ImgHTMLAttributes<HTMLImageElement>, "src"> & {
  src?: string | null;
  fallbackSrc?: string | null;
  fallbackClassName?: string;
  fallbackContent?: React.ReactNode;
  ref?: React.Ref<HTMLImageElement | null>;
};

type MediaState = {
  sourceKey: string;
  currentSrc: string | null;
  failed: boolean;
};

function initialMediaState(sourceKey: string, src?: string | null, fallbackSrc?: string | null): MediaState {
  return {
    sourceKey,
    currentSrc: src ?? fallbackSrc ?? null,
    failed: false,
  };
}

export default function MediaImage({
  src,
  fallbackSrc,
  alt,
  className,
  fallbackClassName,
  fallbackContent,
  onError,
  ref,
  ...props
}: Props) {
  const imgRef = React.useRef<HTMLImageElement | null>(null);
  React.useImperativeHandle<HTMLImageElement | null, HTMLImageElement | null>(ref, () => imgRef.current);
  const sourceKey = JSON.stringify([src ?? null, fallbackSrc ?? null]);
  const [mediaState, setMediaState] = React.useState<MediaState>(() => initialMediaState(sourceKey, src, fallbackSrc));
  let activeState = mediaState;
  if (mediaState.sourceKey !== sourceKey) {
    activeState = initialMediaState(sourceKey, src, fallbackSrc);
    setMediaState(activeState);
  }
  const currentSrc = activeState.currentSrc;
  const failed = activeState.failed;
  const usableFallbackSrc = fallbackSrc && fallbackSrc !== src ? fallbackSrc : null;

  const handleFailedImage = React.useCallback(() => {
    if (usableFallbackSrc && currentSrc !== usableFallbackSrc) {
      setMediaState((current) => current.sourceKey === sourceKey
        ? { ...current, currentSrc: usableFallbackSrc, failed: false }
        : current);
      return;
    }
    setMediaState((current) => current.sourceKey === sourceKey
      ? { ...current, failed: true }
      : current);
  }, [currentSrc, sourceKey, usableFallbackSrc]);

  React.useEffect(() => {
    const img = imgRef.current;
    if (!img) return;
    if (img.complete && img.naturalWidth === 0) {
      handleFailedImage();
    }
  }, [currentSrc, handleFailedImage]);

  if (!currentSrc || failed) {
    return (
      <div
        aria-hidden="true"
        className={fallbackClassName ?? className}
      >
        {fallbackContent}
      </div>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      key={sourceKey}
      ref={imgRef}
      {...props}
      src={currentSrc}
      alt={alt ?? ""}
      className={className}
      onError={(event) => {
        handleFailedImage();
        onError?.(event);
      }}
    />
  );
}
