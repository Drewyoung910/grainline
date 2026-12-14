"use client";

import { useEffect } from "react";

// How far a control shrinks when pressed, in pixels, whatever its width. At
// 40px (the header icons) this is a scale of 0.92.
const PRESS_DEPTH_PX = 3.2;
const SMALLEST_SCALE = 0.9;

/**
 * One press for every control. A fixed percentage moves a wide button several
 * times further than the small one beside it, which is obvious when a round
 * "···" sits next to "Follow". CSS cannot divide by its own width, so measure
 * the control as it is pressed and hand the scale to the shared `press` rules
 * in globals.css. Without this they fall back to one flat percentage.
 */
export default function PressDepth() {
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      const control = event.target.closest<HTMLElement>("button, a[href], summary, [role='button'], label.press");
      // Clerk draws and animates its own buttons.
      if (!control || /(?:^|\s)cl-/.test(control.className?.toString() ?? "")) return;
      // offsetWidth ignores the scale of a press still in progress.
      const size = Math.max(control.offsetWidth, control.offsetHeight);
      if (!size) return;
      control.style.setProperty("--press", Math.max(SMALLEST_SCALE, 1 - PRESS_DEPTH_PX / size).toFixed(4));
    };
    document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
    return () => document.removeEventListener("pointerdown", onPointerDown, { capture: true });
  }, []);
  return null;
}
