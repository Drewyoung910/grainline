"use client";

import * as React from "react";

/** Scrolling up less than this does not bring the header back. */
const TURN_PX = 8;
/** How far down the header has moved before Safari is told to look again. */
const RELEASE_PX = 8;
/** Room above the screen for the clock, so a returning header starts unseen. */
const CLOCK_PX = 60;
/** Cream kept above the header. Matches .phone-header-bleed in globals.css. */
const BLEED_PX = 240;

type Mode = "flow" | "track" | "released" | "held";

export type PhoneHeaderControls = {
  /** Keep the header on screen while a menu or search is open. */
  hold: (open: boolean) => void;
  /** Slide the header in without a scroll, for example after an add to cart. */
  reveal: () => void;
};

/**
 * Below lg the header scrolls off with the page and scrolls back in as soon as
 * the visitor scrolls up, from anywhere. From lg up every box here is
 * `display: contents` and the header positions itself.
 *
 * The browser does all the moving. The header has one resting place in the
 * page, `y`, and sticks to the top of the screen above it (a sticky box in a
 * track that ends at `y`). So scrolling down carries it away natively and
 * scrolling up stops it at the edge natively. Script only moves `y`: just
 * above the screen when the visitor turns upward, then along with the scroll
 * while the header is at the edge. None of those updates moves a visible
 * pixel, so a late one can't make the header jump.
 *
 * iOS Safari shows the page behind the clock, with its own soft fade, unless
 * something full width is pinned at the top edge; then it paints a solid strip.
 * It keeps that strip while the pinned element still has a box and looks again
 * only when a pinned element is added or removed (WebKit,
 * Page::updateFixedContainerEdges). Hence "released": the same place in the
 * page without any pinned box, swapped in while the header and the cream above
 * it still cover the strip. Never pin the header element or a fade up there.
 *
 * Modes are written to the DOM, not React state: re-rendering the header in
 * the middle of a scroll is what a hitch is made of.
 */
export default function PhoneHeaderFrame({ enabled, pathname, controlsRef, children }: {
  enabled: boolean;
  pathname: string;
  controlsRef: React.RefObject<PhoneHeaderControls | null>;
  children: React.ReactNode;
}) {
  const frameRef = React.useRef<HTMLDivElement>(null);
  const trackRef = React.useRef<HTMLDivElement>(null);
  const placeRef = React.useRef<HTMLDivElement>(null);
  const bleedRef = React.useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const frame = frameRef.current;
    const track = trackRef.current;
    const place = placeRef.current;
    const bleed = bleedRef.current;
    if (!enabled || !frame || !track || !place || !bleed) return;

    const desktop = window.matchMedia("(min-width: 1024px)");
    const root = document.documentElement;
    // Keep both elastic bounces from reading as a change of direction.
    const position = () =>
      Math.min(Math.max(0, window.scrollY), Math.max(0, root.scrollHeight - window.innerHeight));
    let mode: Mode = "flow";
    let y = 0;
    let holding = false;
    let last = position();
    let turnedAt = last;
    // Constant in practice, but the frame has no box from lg up.
    let height = 0;

    const setY = (next: number) => {
      y = next;
      track.style.height = `${y + height}px`;
      place.style.top = `${y}px`;
      bleed.style.top = `${y - BLEED_PX}px`;
    };
    const setMode = (next: Mode) => {
      if (next === mode) return;
      mode = next;
      if (next === "flow") y = 0;
      frame.dataset.phoneHeader = next;
      if (next !== "held") delete frame.dataset.phoneHeaderSlide;
    };
    // Bars that stick under the header follow it (globals.css).
    const follow = (now: number) =>
      root.toggleAttribute("data-phone-header-shown", mode === "held" || (mode === "track" && now <= y + height));

    const update = () => {
      const now = position();
      if (desktop.matches) {
        holding = false;
        setMode("flow");
        follow(now);
        last = turnedAt = now;
        return;
      }
      height = frame.offsetHeight;
      const down = now > last;
      // Any menu in the header, not only the ones that call hold().
      const open = holding || !!frame.querySelector('[aria-expanded="true"]');
      if (mode === "held" ? open : open && now <= y + height) {
        setMode("held");
      } else {
        if (mode === "held") {
          setY(now);
          setMode("track");
        }
        if (down) {
          if (mode === "track" && now >= y + RELEASE_PX) setMode(y === 0 ? "flow" : "released");
          // Out of sight, so its place can't stretch a page that gets shorter.
          if (mode === "released" && now > y + height + BLEED_PX) setMode("flow");
        } else if (now < last) {
          if (now > y + height + CLOCK_PX) {
            // Hidden. Wait for a real turn, then put it just out of view.
            const next = now - height - CLOCK_PX;
            if (turnedAt - now >= TURN_PX && next > 0) {
              setY(next);
              setMode("track");
            }
          } else if (mode === "released") {
            setMode("track");
          }
          if (mode === "track" && now < y) setY(now);
        }
      }
      // The lowest point reached since the visitor last scrolled down.
      turnedAt = down ? now : Math.max(turnedAt, now);
      last = now;
      follow(now);
    };

    controlsRef.current = {
      hold(open) {
        height = frame.offsetHeight;
        holding = open && !desktop.matches;
        if (holding) setMode("held");
        else if (mode === "held") {
          setY(position());
          setMode("track");
        }
        follow(position());
      },
      reveal() {
        height = frame.offsetHeight;
        if (desktop.matches || mode === "held" || position() <= y + height) return;
        frame.dataset.phoneHeaderSlide = "";
        setMode("held");
        follow(position());
      },
    };

    // Straight from the event, before the frame is drawn.
    window.addEventListener("scroll", update, { passive: true });
    desktop.addEventListener("change", update);
    return () => {
      window.removeEventListener("scroll", update);
      desktop.removeEventListener("change", update);
      controlsRef.current = null;
      // The next page starts with the header in its place at the top.
      setMode("flow");
      root.removeAttribute("data-phone-header-shown");
    };
  }, [enabled, pathname, controlsRef]);

  return (
    <div ref={frameRef} className="phone-header-frame">
      <div ref={bleedRef} aria-hidden="true" className="phone-header-bleed" />
      <div ref={trackRef} className="phone-header-track">
        <div className="phone-header-pin">
          <div ref={placeRef} className="phone-header-place">{children}</div>
        </div>
      </div>
    </div>
  );
}
