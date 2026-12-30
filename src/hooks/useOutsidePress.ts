"use client";

import { useEffect, useRef, type RefObject } from "react";

const TAP_SLOP_PX = 10;
const LATE_CLICK_MS = 400;
// Capture dismissing clicks on window before document-level link guards.
// Closing a menu over a link should never ask to discard a draft.
const CAPTURE = { capture: true };

type Options = {
  active: boolean;
  /** Elements whose presses belong to the popover (its card and its trigger). */
  inside: ReadonlyArray<RefObject<HTMLElement | null>>;
  onOutsidePress: () => void;
  /** Return false to leave this press alone (for example at desktop widths). */
  when?: () => boolean;
};

// The click that follows a dismissing tap must not also open whatever was
// underneath. One click at most, and only for a moment: the next press or the
// timer disarms it, so it can never eat a later, unrelated click.
function swallowClickOfThisTap() {
  const onClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    disarm();
  };
  const disarm = () => {
    window.clearTimeout(timer);
    window.removeEventListener("click", onClick, CAPTURE);
    document.removeEventListener("pointerdown", disarm, CAPTURE);
  };
  const timer = window.setTimeout(disarm, LATE_CLICK_MS);
  window.addEventListener("click", onClick, CAPTURE);
  document.addEventListener("pointerdown", disarm, CAPTURE);
}

/**
 * Close a popover on a press outside it, without a covering layer.
 *
 * Never bring back a `fixed inset-0` click-catcher for this. iOS Safari looks
 * for a pinned element at the bottom edge of the screen, skips an invisible
 * one, and settles on its nearest pinned ancestor. For a layer inside the site
 * header that is the header, which Safari then treats as a bottom bar and
 * paints solid behind its toolbar until the header leaves the page.
 *
 * It closes on pointerup rather than click because iOS sends no click at all
 * for a tap on plain text or empty space.
 */
export function useOutsidePress({ active, inside, onOutsidePress, when }: Options) {
  const latest = useRef({ inside, onOutsidePress, when });
  useEffect(() => {
    latest.current = { inside, onOutsidePress, when };
  });

  useEffect(() => {
    if (!active) return;
    let press: { id: number; x: number; y: number } | null = null;

    const isOutside = (event: Event) => {
      if (latest.current.when && !latest.current.when()) return false;
      const target = event.target;
      if (!(target instanceof Node)) return false;
      return !latest.current.inside.some((ref) => ref.current?.contains(target));
    };
    const onPointerDown = (event: PointerEvent) => {
      press = null;
      if (!isOutside(event)) return;
      event.preventDefault();
      event.stopPropagation();
      press = { id: event.pointerId, x: event.clientX, y: event.clientY };
    };
    const onPointerUp = (event: PointerEvent) => {
      if (!press || press.id !== event.pointerId) return;
      const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y);
      press = null;
      if (moved > TAP_SLOP_PX) return;
      swallowClickOfThisTap();
      latest.current.onOutsidePress();
    };
    const onPointerCancel = () => {
      press = null;
    };
    // Screen readers and scripts can click with no pointer events before it.
    const onClick = (event: MouseEvent) => {
      if (!isOutside(event)) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.onOutsidePress();
    };

    document.addEventListener("pointerdown", onPointerDown, CAPTURE);
    document.addEventListener("pointerup", onPointerUp, CAPTURE);
    document.addEventListener("pointercancel", onPointerCancel, CAPTURE);
    window.addEventListener("click", onClick, CAPTURE);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, CAPTURE);
      document.removeEventListener("pointerup", onPointerUp, CAPTURE);
      document.removeEventListener("pointercancel", onPointerCancel, CAPTURE);
      window.removeEventListener("click", onClick, CAPTURE);
    };
  }, [active]);
}
