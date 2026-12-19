"use client";

import * as React from "react";

/**
 * flow: unpinned, in its place at the top of the page.
 * entering / pinned: fixed to the screen, with and without the slide in.
 * leaving: sliding away. gone: briefly not rendered at all (see below).
 */
export type PhoneHeaderState = "flow" | "entering" | "pinned" | "leaving" | "gone";

/** Must match the `header-out` animation in globals.css. */
const LEAVE_MS = 180;
/** Long enough for Safari to draw a frame without the header. */
const GONE_MS = 150;
/** Finger jitter below this is not a change of direction. */
const TURN_PX = 8;

const isPinned = (state: PhoneHeaderState) => state === "entering" || state === "pinned";

/**
 * Below lg the header scrolls away with the page and comes back as soon as the
 * visitor scrolls up, from anywhere.
 *
 * iOS Safari paints a solid strip behind the clock while anything full width is
 * pinned at the top edge, and shows the page there, with its own soft fade,
 * when nothing is. Two rules follow (WebKit, Page::updateFixedContainerEdges):
 * - Hidden must mean unpinned. Never pin a fade or an invisible header there.
 * - Safari keeps the last strip for as long as the element that made it is
 *   still rendered, even unpinned and off screen. It looks again only when a
 *   pinned element is added or removed, so the header has to go from pinned
 *   straight to not rendered ("gone") before it returns to the page. That is
 *   why a pinned header stays pinned at the top instead of quietly becoming
 *   part of the page there: the strip could never be cleared afterwards.
 */
export function usePhoneHeaderReveal(
  headerRef: React.RefObject<HTMLElement | null>,
  pathname: string,
): { state: PhoneHeaderState; reveal: () => void; pin: () => void } {
  const [state, setState] = React.useState<PhoneHeaderState>("flow");
  const stateRef = React.useRef<PhoneHeaderState>("flow");
  const timerRef = React.useRef(0);

  const apply = React.useCallback((next: PhoneHeaderState) => {
    if (next === stateRef.current) return;
    window.clearTimeout(timerRef.current);
    stateRef.current = next;
    setState(next);
    // Bars that stick under the header follow it (see --site-header-pin).
    document.documentElement.toggleAttribute("data-phone-header-shown", isPinned(next));
    if (next === "leaving") timerRef.current = window.setTimeout(() => apply("gone"), LEAVE_MS);
    if (next === "gone") timerRef.current = window.setTimeout(() => apply("flow"), GONE_MS);
  }, []);

  // The wrapper keeps the header's height while it is pinned or gone.
  const offScreen = React.useCallback(
    () => window.scrollY > (headerRef.current?.parentElement?.offsetHeight ?? 0),
    [headerRef],
  );

  const show = React.useCallback((evenInPlace: boolean) => {
    if (window.matchMedia("(min-width: 1024px)").matches || isPinned(stateRef.current)) return;
    if (offScreen()) apply("entering");
    else if (evenInPlace) apply("pinned");
  }, [apply, offScreen]);
  const reveal = React.useCallback(() => show(false), [show]);
  const pin = React.useCallback(() => show(true), [show]);

  React.useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    // Keep both elastic bounces from reading as a change of direction.
    const position = () =>
      Math.min(
        Math.max(0, window.scrollY),
        Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
      );
    let frame = 0;
    let last = position();
    let turnedAt = last;
    let goingDown = true;
    const update = () => {
      frame = 0;
      const now = position();
      if (desktop.matches) {
        apply("flow");
      } else if (now !== last) {
        const down = now > last;
        if (down !== goingDown) {
          goingDown = down;
          turnedAt = last;
        }
        const turned = Math.abs(now - turnedAt) >= TURN_PX;
        if (!isPinned(stateRef.current)) {
          if (turned && !down && offScreen()) apply("entering");
          // A jump back to the top: the header's own place is in view again.
          else if (stateRef.current !== "flow" && !offScreen()) apply("pinned");
        } else if (
          turned && down && offScreen()
          // Never pull the header out from under an open menu or search.
          && !headerRef.current?.querySelector('[aria-expanded="true"]')
        ) {
          apply("leaving");
        }
      }
      last = now;
    };
    const onScroll = () => {
      if (frame === 0) frame = window.requestAnimationFrame(update);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    desktop.addEventListener("change", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      desktop.removeEventListener("change", onScroll);
      if (frame !== 0) window.cancelAnimationFrame(frame);
    };
    // A new page starts a new direction; a pinned header stays pinned.
  }, [apply, headerRef, offScreen, pathname]);

  React.useEffect(() => () => {
    window.clearTimeout(timerRef.current);
    document.documentElement.removeAttribute("data-phone-header-shown");
  }, []);

  return { state, reveal, pin };
}
