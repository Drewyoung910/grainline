"use client";

import * as React from "react";
import { phoneHeader } from "@/lib/phoneHeader";

/** Scrolling up less than this does not bring the header back. */
const TURN_PX = 8;
/** The clock's height and a little more: further up than this, nothing of the
 *  header can be seen. */
const CLOCK_PX = 70;
/** A page that has not moved for this long is at rest. */
const REST_MS = 180;
/** A page gliding by itself can stall for longer than that on a busy phone, and
 *  letting go of the header halfway would leave it behind. Waiting costs
 *  nothing: a touch ends the glide at once. */
const GLIDE_REST_MS = 700;
/** The bar sits this far up under the header, so no line can open between them. */
const TUCK_PX = 1;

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
 * A page can have one bar that belongs under the header (PhoneHeaderBar). It
 * travels with the header by the same means: a track that ends directly below
 * the header's resting place, or at the bar's own place if that is further down.
 *
 * In iOS Safari the page also shows behind the clock, and the header has to be
 * one piece with that area at any speed. Three things in globals.css make it
 * so. They follow WebKit's source and were filmed in Safari 26.5 and 27.2:
 *
 * - The header carries its own cream for the area behind the clock. Anything
 *   placed there separately is drawn a frame or two late on a fast scroll,
 *   which opens a gap above the header or shows cream below it.
 * - The track is a layer of its own (`will-change: opacity`). Safari cuts
 *   `fixed` boxes off under the clock, and sticky ones whose nearest layer is
 *   the page itself (RenderLayerCompositor::viewportConstrainedSublayers).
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
  const openedRef = React.useRef(false);

  React.useLayoutEffect(() => {
    const frame = frameRef.current;
    const track = trackRef.current;
    if (!enabled || !frame || !track) return;

    const desktop = window.matchMedia("(min-width: 1024px)");
    const root = document.documentElement;
    // Keep both elastic bounces from reading as a change of direction.
    const position = () =>
      Math.min(Math.max(0, window.scrollY), Math.max(0, root.scrollHeight - window.innerHeight));

    let last = position();
    // A page opened from a link keeps the scroll position when the top of the
    // last one was still in view, so keep the header in view with it.
    let y = openedRef.current && last <= frame.offsetHeight ? last : 0;
    openedRef.current = true;
    let held = false;
    let holding = false;
    let gliding = false;
    let turnedAt = last;
    let restTimer = 0;
    // Constant in practice, but the frame has no box from lg up.
    let height = 0;
    let bar: { slot: HTMLElement; track: HTMLElement; top: number; height: number } | null = null;

    const measure = () => {
      height = frame.offsetHeight;
      const slot = phoneHeader.bar;
      const slotTrack = slot?.firstElementChild as HTMLElement | null | undefined;
      // No height where the page hides it: Browse has a sidebar from md up.
      const barHeight = slotTrack?.firstElementChild?.firstElementChild?.getBoundingClientRect().height ?? 0;
      bar = slot && slotTrack && barHeight > 0
        ? { slot, track: slotTrack, top: slot.getBoundingClientRect().top + window.scrollY, height: barHeight }
        : null;
    };
    const lay = (now: number) => {
      // A held header stays in view whichever way the page moves, so its track
      // runs to the end of the page, less a pixel so it can't extend it. Never
      // `position: fixed` instead: Safari cuts that off under the clock.
      const end = held ? root.scrollHeight - 1 : y + height;
      const tracking = held || y > 0;
      frame.toggleAttribute("data-track", tracking);
      track.style.height = tracking ? `${end}px` : "";
      if (!held) frame.removeAttribute("data-slide");
      if (bar) {
        // Directly under the header, unless the bar's own place is further down.
        const under = held ? end - bar.height : end - TUCK_PX;
        const attached = under > bar.top;
        bar.slot.toggleAttribute("data-track", attached);
        bar.slot.style.height = attached ? `${bar.height}px` : "";
        bar.track.style.height = attached ? `${under - bar.top + bar.height}px` : "";
      }
      // For .under-site-header (globals.css).
      root.toggleAttribute("data-phone-header-shown", held || now <= y + height);
    };

    const update = () => {
      const now = position();
      if (desktop.matches) {
        // Only a window that was narrower has anything to put back.
        holding = gliding = held = false;
        y = 0;
        last = turnedAt = now;
        if (frame.hasAttribute("data-track")) lay(now);
        root.removeAttribute("data-phone-header-shown");
        return;
      }
      measure();
      // Any menu in the header, not only the ones that call hold().
      const open = holding || gliding || !!frame.querySelector('[aria-expanded="true"]');
      if (open && (held || now <= y + height)) {
        held = true;
        y = now;
      } else {
        if (held) {
          held = false;
          y = now;
        }
        if (now > last) {
          // Out of sight, so its place can't stretch a page that gets shorter.
          const under = y + height;
          const bottom = bar && under > bar.top ? under + bar.height : under;
          if (now > bottom + CLOCK_PX) y = 0;
        } else if (now < y) {
          y = now;
        } else if (turnedAt - now >= TURN_PX) {
          // Hidden: put it just out of view, so it scrolls in from there. The
          // screen has already moved on by the time this is drawn, so leave
          // more room the faster the page is moving, and take it back at rest.
          const edge = now - CLOCK_PX - Math.min(200, 2 * (last - now));
          // The bar comes along once its own place is out of view too. Until
          // then it stays there and the header stops above it.
          const spot = bar && bar.top + bar.height <= edge
            ? edge - bar.height - height
            : Math.min(edge, bar ? bar.top : edge) - height;
          y = Math.max(y, spot);
        }
      }
      lay(now);
      // The lowest point reached since the visitor last scrolled down.
      turnedAt = now > last ? now : Math.max(turnedAt, now);
      last = now;
    };

    const place = (next: boolean) => {
      measure();
      y = position();
      held = next;
      lay(y);
    };
    const awaitRest = () => {
      window.clearTimeout(restTimer);
      restTimer = window.setTimeout(() => {
        gliding = false;
        update();
      }, gliding ? GLIDE_REST_MS : REST_MS);
    };
    // Straight from the event, before the frame is drawn.
    const onScroll = () => {
      update();
      if (!desktop.matches) awaitRest();
    };
    phoneHeader.update = update;
    phoneHeader.glide = () => {
      if (desktop.matches) return;
      height = frame.offsetHeight;
      if (!held && position() > y + height) frame.setAttribute("data-slide", "");
      gliding = true;
      place(true);
      awaitRest();
    };
    // The visitor takes over: from here on it is an ordinary scroll.
    const takeOver = () => { gliding = false; };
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

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("touchstart", takeOver, { passive: true });
    window.addEventListener("wheel", takeOver, { passive: true });
    desktop.addEventListener("change", update);
    if (y > 0) update();
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("touchstart", takeOver);
      window.removeEventListener("wheel", takeOver);
      desktop.removeEventListener("change", update);
      window.clearTimeout(restTimer);
      controlsRef.current = null;
      phoneHeader.update = phoneHeader.glide = () => {};
      // The next page starts with the header in its place at the top.
      held = false;
      y = 0;
      lay(0);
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
