"use client";

import * as React from "react";

/**
 * flow: in its place at the top of the page.
 * entering / pinned: fixed to the screen, with and without the slide in.
 * released: back in the page, at the spot where it was on screen, so it
 * scrolls off with the content exactly like the first time.
 */
export type PhoneHeaderState = "flow" | "entering" | "pinned" | "released";

/** Finger jitter below this does not bring the header back. */
const TURN_PX = 8;
/** Letting go is nearly immediate, so the header moves with the finger. A
 *  false start costs nothing: it is pinned again as soon as it is back. */
const RELEASE_PX = 2;
/** Cream above a released header, taller than any status bar. Matches Header. */
const BLEED_PX = 112;

const isPinned = (state: PhoneHeaderState) => state === "entering" || state === "pinned";

/**
 * Below lg the header scrolls away with the page and comes back as soon as the
 * visitor scrolls up, from anywhere.
 *
 * iOS Safari paints a solid strip behind the clock while anything full width is
 * pinned at the top edge, and shows the page there, with its own soft fade,
 * when nothing is. Two rules follow (WebKit, Page::updateFixedContainerEdges):
 * - Hidden must mean unpinned. Never pin a fade or an invisible header there.
 * - Safari keeps the last strip while the element that made it still has a
 *   box, even unpinned and off screen, and looks again only when a pinned
 *   element is added or removed. So the pinning is done by a wrapper around
 *   the header that becomes `display: contents`, which has no box, in the same
 *   update that puts the header back in the page. Strip and header then leave
 *   as one piece. Pinning the header element itself leaves the strip behind.
 */
export function usePhoneHeaderReveal(
  headerRef: React.RefObject<HTMLElement | null>,
  pathname: string,
): { state: PhoneHeaderState; releasedTop: number; pinned: boolean; reveal: () => void; pin: () => void } {
  const [view, setView] = React.useState<{ state: PhoneHeaderState; top: number }>({ state: "flow", top: 0 });
  const viewRef = React.useRef(view);

  const apply = React.useCallback((state: PhoneHeaderState, top = 0) => {
    if (state === viewRef.current.state) return;
    viewRef.current = { state, top };
    setView(viewRef.current);
    // Bars that stick under the header follow it (see --site-header-pin).
    document.documentElement.toggleAttribute("data-phone-header-shown", isPinned(state));
  }, []);

  const height = React.useCallback(() => headerRef.current?.offsetHeight ?? 0, [headerRef]);

  const show = React.useCallback((evenInPlace: boolean) => {
    const { state, top } = viewRef.current;
    if (window.matchMedia("(min-width: 1024px)").matches || isPinned(state)) return;
    if (window.scrollY > top + height()) apply("entering");
    else if (evenInPlace || state === "released") apply("pinned");
  }, [apply, height]);
  const reveal = React.useCallback(() => show(false), [show]);
  const pin = React.useCallback(() => show(true), [show]);

  React.useLayoutEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    // A released header belongs to the page it was released on.
    if (viewRef.current.state === "released") apply("pinned");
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
        const travelled = Math.abs(now - turnedAt);
        const { state, top } = viewRef.current;
        if (isPinned(state)) {
          // Never pull the header out from under an open menu or search.
          if (down && travelled >= RELEASE_PX && !headerRef.current?.querySelector('[aria-expanded="true"]')) {
            apply("released", now);
          }
        } else if (state === "released" && now <= top) {
          // Scrolled back before it was gone: it is at the edge again.
          apply("pinned");
        } else if (!down && travelled >= TURN_PX && now > top + height()) {
          apply("entering");
        } else if (state === "released" && now > top + height() + BLEED_PX) {
          // Out of sight. Its own place can't stretch a page that gets shorter.
          apply("flow");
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
  }, [apply, headerRef, height, pathname]);

  React.useEffect(() => () => {
    document.documentElement.removeAttribute("data-phone-header-shown");
  }, []);

  return { state: view.state, releasedTop: view.top, pinned: isPinned(view.state), reveal, pin };
}
