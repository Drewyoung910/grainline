"use client";

import * as React from "react";

export type PhoneHeaderState = "flow" | "shown" | "leaving";

/** Must match the `header-out` animation in globals.css. */
const LEAVE_MS = 180;
/** Finger jitter below this is not a change of direction. */
const TURN_PX = 8;

/**
 * Below lg the header scrolls away with the page and comes back as soon as the
 * visitor scrolls up, from anywhere.
 *
 * "flow" leaves it unpinned at the top of the page, and that matters: Safari on
 * iOS paints a solid strip behind the clock whenever anything full width is
 * pinned at the top edge, even when it is see-through or moved off screen. With
 * nothing pinned the page shows through with Safari's own soft fade. So the
 * header is pinned only while it is meant to be seen, and no fade of ours may
 * be pinned up there either.
 */
export function usePhoneHeaderReveal(
  headerRef: React.RefObject<HTMLElement | null>,
  pathname: string,
): { state: PhoneHeaderState; reveal: () => void } {
  const [state, setState] = React.useState<PhoneHeaderState>("flow");
  const stateRef = React.useRef<PhoneHeaderState>("flow");
  const leaveTimerRef = React.useRef(0);

  const apply = React.useCallback((next: PhoneHeaderState) => {
    if (next === stateRef.current) return;
    window.clearTimeout(leaveTimerRef.current);
    stateRef.current = next;
    setState(next);
    // Bars that stick under the header follow it (see --site-header-pin).
    document.documentElement.toggleAttribute("data-phone-header-shown", next === "shown");
    if (next === "leaving") {
      leaveTimerRef.current = window.setTimeout(() => {
        stateRef.current = "flow";
        setState("flow");
      }, LEAVE_MS);
    }
  }, []);

  const offScreen = React.useCallback(
    () => window.scrollY > (headerRef.current?.offsetHeight ?? 0),
    [headerRef],
  );

  const reveal = React.useCallback(() => {
    if (!window.matchMedia("(min-width: 1024px)").matches && offScreen()) apply("shown");
  }, [apply, offScreen]);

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
      if (desktop.matches || now === 0) {
        apply("flow");
      } else if (now !== last) {
        const down = now > last;
        if (down !== goingDown) {
          goingDown = down;
          turnedAt = last;
        }
        if (Math.abs(now - turnedAt) >= TURN_PX) {
          if (!down && stateRef.current !== "shown" && offScreen()) apply("shown");
          // Never pull the header out from under an open menu or search.
          if (down && stateRef.current === "shown" && !headerRef.current?.querySelector('[aria-expanded="true"]')) {
            apply("leaving");
          }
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
      // A new page starts with the header back in its place at the top.
      apply("flow");
    };
  }, [apply, headerRef, offScreen, pathname]);

  return { state, reveal };
}
