"use client";

import * as React from "react";

/** Scrolling up less than this does not bring the header back. */
const TURN_PX = 8;
/** The clock's height and a little more: further up than this, nothing of the
 *  header can be seen. */
const CLOCK_PX = 70;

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
 * above the screen when the visitor turns upward, along with the scroll while
 * the header is at the edge, and back to the top once it is out of sight. None
 * of those updates moves a visible pixel, so a late one can't make it jump. At
 * the top of the page the header is plain page content.
 *
 * In iOS Safari the page also shows behind the clock, and the header has to be
 * one piece with that area at any speed. Three things in globals.css make it
 * so. They follow WebKit's source and were filmed in Safari 26.5 and 27.2:
 *
 * - The header carries its own cream for the area behind the clock. Anything
 *   placed there separately is drawn a frame or two late on a fast scroll,
 *   which opens a gap above the header or shows cream below it.
 * - The track is a layer of its own (`will-change: opacity`). Safari cuts
 *   pinned boxes off under the clock, but only those whose nearest layer is the
 *   page itself (RenderLayerCompositor::viewportConstrainedSublayers).
 * - The pinned box is half as wide as the header it carries. Safari paints a
 *   solid strip behind the clock for a pinned bar that spans the screen, and
 *   the strip stays there after the bar has scrolled away
 *   (LocalFrameView::fixedContainerEdges). It skips narrower boxes.
 *
 * Positions are written to the DOM, not React state: re-rendering the header
 * in the middle of a scroll is what a hitch is made of.
 */
export default function PhoneHeaderFrame({ enabled, pathname, controlsRef, children }: {
  enabled: boolean;
  pathname: string;
  controlsRef: React.RefObject<PhoneHeaderControls | null>;
  children: React.ReactNode;
}) {
  const frameRef = React.useRef<HTMLDivElement>(null);
  const trackRef = React.useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const frame = frameRef.current;
    const track = trackRef.current;
    if (!enabled || !frame || !track) return;

    const desktop = window.matchMedia("(min-width: 1024px)");
    const root = document.documentElement;
    // Keep both elastic bounces from reading as a change of direction.
    const position = () =>
      Math.min(Math.max(0, window.scrollY), Math.max(0, root.scrollHeight - window.innerHeight));

    let y = 0;
    let held = false;
    let holding = false;
    let last = position();
    let turnedAt = last;
    // Constant in practice, but the frame has no box from lg up.
    let height = 0;

    const setY = (next: number) => {
      if (next === y) return;
      y = next;
      track.style.height = `${y + height}px`;
      frame.toggleAttribute("data-track", y > 0);
    };
    const setHeld = (next: boolean) => {
      held = next;
      frame.toggleAttribute("data-held", next);
      if (!next) frame.removeAttribute("data-slide");
    };
    // Bars that stick under the header follow it (globals.css).
    const follow = (now: number) => root.toggleAttribute("data-phone-header-shown", held || now <= y + height);

    const update = () => {
      const now = position();
      if (desktop.matches) {
        holding = false;
        setHeld(false);
        setY(0);
        last = turnedAt = now;
        return;
      }
      height = frame.offsetHeight;
      // Any menu in the header, not only the ones that call hold().
      const open = holding || !!frame.querySelector('[aria-expanded="true"]');
      if (open && (held || now <= y + height)) {
        setHeld(true);
        setY(now);
      } else {
        if (held) {
          setY(now);
          setHeld(false);
        }
        if (now > last) {
          // Out of sight, so its place can't stretch a page that gets shorter.
          if (now > y + height + CLOCK_PX) setY(0);
        } else if (now < last) {
          if (now < y) {
            setY(now);
          } else if (turnedAt - now >= TURN_PX) {
            // Hidden: put it just out of view, so it scrolls in from there. The
            // screen has already moved on by the time this is drawn, so leave
            // more room the faster the page is moving.
            const spot = now - height - CLOCK_PX - Math.min(200, 2 * (last - now));
            if (spot > y) setY(spot);
          }
        }
      }
      // The lowest point reached since the visitor last scrolled down.
      turnedAt = now > last ? now : Math.max(turnedAt, now);
      last = now;
      follow(now);
    };

    const place = (next: boolean) => {
      height = frame.offsetHeight;
      const now = position();
      setY(now);
      setHeld(next);
      follow(now);
    };
    controlsRef.current = {
      hold(open) {
        holding = open && !desktop.matches;
        if (holding !== held && !desktop.matches) place(holding);
      },
      reveal() {
        height = frame.offsetHeight;
        if (desktop.matches || held || position() <= y + height) return;
        frame.setAttribute("data-slide", "");
        place(true);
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
      setHeld(false);
      setY(0);
      root.removeAttribute("data-phone-header-shown");
    };
  }, [enabled, pathname, controlsRef]);

  return (
    <div ref={frameRef} className="phone-header-frame">
      <div ref={trackRef} className="phone-header-track">
        <div className="phone-header-pin">{children}</div>
      </div>
    </div>
  );
}
