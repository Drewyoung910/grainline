"use client";

import { useCallback, useEffect, useRef, type RefObject, type TouchEvent as ReactTouchEvent } from "react";
import { isPageZoomed } from "@/lib/dialogFocus";

// Only a complete gesture from one finger can change the photo. In particular,
// the final touchend of a pinch has zero remaining touches, just like a swipe.
export function usePhotoSwipe(onHorizontalDrag: (dx: number) => void, lockSurface?: RefObject<HTMLElement | null>) {
  const start = useRef<{ id: number; x: number; y: number; horizontalLocked: boolean } | null>(null);
  // The listing surface needs a non-passive listener to claim horizontal
  // drags on phones. Vertical movement and pinch zoom stay with the browser.
  useEffect(() => {
    const node = lockSurface?.current;
    if (!node) return;
    function lock(event: TouchEvent) {
      const from = start.current;
      if (!from) return;
      const touch = event.touches[0];
      if (event.touches.length !== 1 || touch.identifier !== from.id || isPageZoomed()) {
        start.current = null;
        return;
      }
      const dx = Math.abs(touch.clientX - from.x);
      if (dx > 10 && dx > Math.abs(touch.clientY - from.y)) from.horizontalLocked = true;
      if (from.horizontalLocked && event.cancelable) event.preventDefault();
    }
    node.addEventListener("touchmove", lock, { passive: false });
    return () => node.removeEventListener("touchmove", lock);
  }, [lockSurface]);

  function cancel() {
    start.current = null;
  }
  return {
    onTouchStart(event: ReactTouchEvent) {
      const touch = event.touches[0];
      start.current = touch && event.touches.length === 1 && !isPageZoomed()
        ? { id: touch.identifier, x: touch.clientX, y: touch.clientY, horizontalLocked: false }
        : null;
    },
    onTouchMove(event: ReactTouchEvent) {
      if (event.touches.length !== 1 || isPageZoomed()) cancel();
    },
    onTouchCancel: cancel,
    onTouchEnd(event: ReactTouchEvent) {
      const from = start.current;
      cancel();
      const end = event.changedTouches[0];
      if (!from || event.touches.length || event.changedTouches.length !== 1 ||
          end.identifier !== from.id || isPageZoomed()) return;
      const dx = from.x - end.clientX;
      if (Math.abs(dx) > Math.abs(from.y - end.clientY) * 1.5) onHorizontalDrag(dx);
    },
  };
}

export function usePhotoNavigation(
  open: boolean,
  count: number,
  setIndex: (update: (index: number) => number) => void,
  lockSurface?: RefObject<HTMLElement | null>,
) {
  const move = useCallback((step: number) => {
    if (open && count > 1) setIndex(i => (i + step + count) % count);
  }, [open, count, setIndex]);

  useEffect(() => {
    if (!open || count < 2) return;
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      move(event.key === "ArrowRight" ? 1 : -1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, count, move]);

  return usePhotoSwipe(dx => {
    if (Math.abs(dx) > 50) move(dx > 0 ? 1 : -1);
  }, open && count > 1 ? lockSurface : undefined);
}
