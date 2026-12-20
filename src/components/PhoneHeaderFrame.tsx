"use client";

import * as React from "react";

/** Scrolling up less than this does not bring the header back. */
const TURN_PX = 8;
/** Room above the screen for the clock, so a returning header starts unseen. */
const CLOCK_PX = 60;
/** Cream kept above the header. Matches .phone-header-bleed in globals.css. */
const BLEED_PX = 240;
/** A change is drawn a little after the scroll it answers: about one more step
 *  of the current speed, plus what it gains while speeding up. The header itself
 *  hides the first 40px of that, so ordinary scrolling needs no lead. Too much
 *  is worse than too little: it shows the page behind the clock. */
const leadFor = (step: number, previousStep: number) =>
  Math.max(0, 1.3 * step + Math.max(0, step - previousStep) - 40);
/** No scroll event for this long means the page has come to rest. */
const REST_MS = 80;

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
 * At the top of the page the header is plain page content with nothing pinned
 * anywhere, which is the only arrangement that also looks right there in iOS
 * Safari. The rest applies once it has come back further down (`data-track`).
 *
 * The browser does all the moving. The header has one resting place in the
 * page, `y`, and sticks to the top of the screen above it (a sticky box in a
 * track that ends at `y`). So scrolling down carries it away natively and
 * scrolling up stops it at the edge natively. Script only moves `y`: just
 * above the screen when the visitor turns upward, along with the scroll while
 * the header is at the edge, and back to the top once it is out of sight. None
 * of those updates moves a visible pixel, so a late one can't make it jump.
 *
 * iOS Safari must never notice that something is pinned. It looks at one line,
 * 4px below the top of the screen (WebKit, LocalFrameView::fixedContainerEdges
 * and PageColorSampler::fixedContainerSampleRectMargin). Anything full width
 * that is pinned there gets a solid strip painted behind the clock, which
 * stays put while the header scrolls away under it. So the pinned box starts
 * 10px down (--phone-header-gap), and the cream in that gap and behind the
 * clock is ordinary page content that travels with it. The header still crosses
 * that line on its way out, so the pinned box is also half as wide as the
 * header it carries: Safari skips pinned boxes well short of full width.
 *
 * That cream can't be pinned, so on a fast scroll up it is drawn where the
 * screen was a moment ago, which would show it below the header. It is placed
 * ahead by the distance the page is about to cover (`lead`), and put exactly in
 * line again at rest. The header also carries a little cream of its own, so no
 * gap can open next to it whatever the timing.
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
  const bleedRef = React.useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const frame = frameRef.current;
    const track = trackRef.current;
    const bleed = bleedRef.current;
    if (!enabled || !frame || !track || !bleed) return;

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
    let step = 0;
    let stepAt = 0;
    // Constant in practice, but the frame has no box from lg up.
    let height = 0;

    let restTimer = 0;

    const setLead = (lead: number) => {
      window.clearTimeout(restTimer);
      bleed.style.top = `${y - BLEED_PX - Math.round(lead)}px`;
      if (lead > 0) restTimer = window.setTimeout(() => setLead(0), REST_MS);
    };
    const setY = (next: number, lead = 0) => {
      if (next !== y) {
        y = next;
        track.style.height = `${y + height}px`;
        frame.toggleAttribute("data-track", y > 0);
      }
      setLead(lead);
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
      // A new gesture speeds up from nothing, not from the last one's speed.
      const time = performance.now();
      const previousStep = time - stepAt > REST_MS ? 0 : step;
      step = Math.max(0, last - now);
      stepAt = time;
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
          if (now > y + height + BLEED_PX) setY(0);
        } else if (now < last) {
          if (now < y) {
            // Never past the top of the page, where the scroll stops dead.
            setY(now, Math.min(now, leadFor(step, previousStep)));
          } else if (now > y + height + CLOCK_PX && turnedAt - now >= TURN_PX) {
            // Hidden: put it just out of view, so it scrolls in from here.
            setY(Math.max(0, now - height - CLOCK_PX));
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
      window.clearTimeout(restTimer);
      // The next page starts with the header in its place at the top.
      setHeld(false);
      setY(0);
      root.removeAttribute("data-phone-header-shown");
    };
  }, [enabled, pathname, controlsRef]);

  return (
    <div ref={frameRef} className="phone-header-frame">
      <div ref={bleedRef} aria-hidden="true" className="phone-header-bleed" />
      <div ref={trackRef} className="phone-header-track">
        <div className="phone-header-pin">{children}</div>
      </div>
    </div>
  );
}
