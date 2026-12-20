"use client";

import * as React from "react";
import { phoneHeader } from "@/lib/phoneHeader";

/**
 * A bar that belongs under the header: Browse's filters, a shop's tabs, the
 * workspace and admin links. One per page.
 *
 * Below lg it scrolls off with the page and comes back attached to the header,
 * so the two arrive and leave as one piece. It is plain page content until the
 * header rests further down than the bar's own place. PhoneHeaderFrame then
 * turns on `data-track`, and the bar sticks under the header inside a track
 * that ends where the header's does, so the browser moves both together.
 *
 * Never pin a bar at the top of the screen on its own: iOS Safari paints a
 * solid strip behind the clock for it. From lg up every box here is
 * `display: contents` and the bar positions itself.
 */
export default function PhoneHeaderBar({ className, children }: {
  className: string;
  /** One element. */
  children: React.ReactNode;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const bar = ref.current;
    phoneHeader.bar = bar;
    phoneHeader.update();
    return () => {
      if (phoneHeader.bar === bar) phoneHeader.bar = null;
    };
  }, []);

  return (
    <div ref={ref} className={`phone-bar ${className}`}>
      <div className="phone-bar-track">
        <div className="phone-bar-pin">{children}</div>
      </div>
    </div>
  );
}
