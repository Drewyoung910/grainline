"use client";

import * as React from "react";
import PhoneHeaderBar from "@/components/PhoneHeaderBar";
import ScrollFadeRow from "@/components/ScrollFadeRow";
import { phoneHeader } from "@/lib/phoneHeader";

export type SectionTab = { id: string; label: string };

// In-page section bar (Etsy-style shop navigation): every section stays on one
// page, the bar sits under the header, its underline slides to the section
// being read, and tapping a tab glides to that section.
export default function SectionTabs({
  sections,
  label,
}: {
  sections: SectionTab[];
  label: string;
}) {
  const sectionKey = sections.map((section) => section.id).join("|");
  const [activeId, setActiveId] = React.useState(sections[0]?.id ?? "");
  const navRef = React.useRef<HTMLElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const tabRefs = React.useRef(new Map<string, HTMLAnchorElement>());
  const [indicator, setIndicator] = React.useState<{ left: number; width: number } | null>(null);
  // From lg up, pin the bar only once it has reached the upper half of the
  // screen (below lg it travels with the header instead, PhoneHeaderBar). A
  // sticky bar counts as pinned even while it is still scrolling in from below,
  // and iOS Safari remembers the last pinned bar it saw at the bottom edge and
  // paints a solid strip behind its toolbar from then on.
  const [pinned, setPinned] = React.useState(false);
  React.useEffect(() => {
    const nav = navRef.current;
    if (!nav || typeof IntersectionObserver === "undefined") {
      setPinned(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        const line = entry.rootBounds?.bottom ?? window.innerHeight / 2;
        setPinned(entry.isIntersecting || entry.boundingClientRect.top < line);
      },
      { rootMargin: "0px 0px -50% 0px" },
    );
    observer.observe(nav);
    return () => observer.disconnect();
  }, [sectionKey]);
  // While a tab click is gliding the page, the scroll spy would flicker the
  // underline across every section it passes; hold it until the glide ends.
  const spyPausedUntilRef = React.useRef(0);

  React.useEffect(() => {
    const ids = sectionKey ? sectionKey.split("|") : [];
    const elements = ids
      .map((id) => document.getElementById(id))
      .filter((element): element is HTMLElement => element !== null);
    if (elements.length === 0) return;

    let frame = 0;
    let settleTimer = 0;
    const update = () => {
      frame = 0;
      if (Date.now() < spyPausedUntilRef.current) {
        // A long glide outlasts the initial pause, so hold until scrolling stops.
        spyPausedUntilRef.current = Math.max(spyPausedUntilRef.current, Date.now() + 150);
        // If the glide is interrupted no more scroll events come, so check
        // once more after the pause instead of leaving the wrong tab lit.
        window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(update, spyPausedUntilRef.current - Date.now() + 20);
        return;
      }
      // Only a page that actually scrolled to its end lights the last tab;
      // a page too short to scroll keeps the first.
      const atBottom =
        window.scrollY > 0 &&
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      if (atBottom) {
        setActiveId(ids[ids.length - 1]);
        return;
      }
      // The section whose top has passed a reading line just under the
      // pinned header and this bar.
      const barBottom = navRef.current?.getBoundingClientRect().bottom ?? 0;
      const readingLine = Math.max(barBottom + 24, window.innerHeight * 0.25);
      let current = ids[0];
      for (const element of elements) {
        if (element.getBoundingClientRect().top <= readingLine) current = element.id;
      }
      setActiveId(current);
    };
    const onScroll = () => {
      if (frame === 0) frame = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame !== 0) window.cancelAnimationFrame(frame);
      window.clearTimeout(settleTimer);
    };
  }, [sectionKey]);

  // Move the underline to the active tab and keep that tab in view when the
  // bar scrolls sideways on phones.
  React.useEffect(() => {
    const measure = () => {
      const tab = tabRefs.current.get(activeId);
      const list = listRef.current;
      if (!tab || !list) return;
      setIndicator({ left: tab.offsetLeft, width: tab.offsetWidth });
      const tabStart = tab.offsetLeft;
      const tabEnd = tabStart + tab.offsetWidth;
      if (tabStart < list.scrollLeft || tabEnd > list.scrollLeft + list.clientWidth) {
        const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        list.scrollTo({ left: Math.max(0, tabStart - 16), behavior: reduceMotion ? "auto" : "smooth" });
      }
    };
    measure();
    // Re-measure once the web font has loaded and changed the tab widths.
    let cancelled = false;
    void document.fonts?.ready.then(() => {
      if (!cancelled) measure();
    });
    window.addEventListener("resize", measure);
    return () => {
      cancelled = true;
      window.removeEventListener("resize", measure);
    };
  }, [activeId, sectionKey]);

  const goTo = (event: React.MouseEvent<HTMLAnchorElement>, id: string) => {
    // Preserve native anchor behavior for new-tab/window gestures. Only the
    // ordinary primary click becomes an in-page smooth scroll.
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) return;
    const target = document.getElementById(id);
    if (!target) return;
    event.preventDefault();
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    spyPausedUntilRef.current = Date.now() + (reduceMotion ? 0 : 900);
    setActiveId(id);
    const hash = `#${encodeURIComponent(id)}`;
    if (window.location.hash !== hash) window.history.pushState(null, "", hash);
    // On phones the header and these tabs stay in view until the page stops.
    phoneHeader.glide();
    target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    // Move keyboard and screen-reader position into the section too. Native
    // history records the fragment without a second navigation/scroll.
    target.focus({ preventScroll: true });
  };

  if (sections.length < 2) return null;

  return (
    <PhoneHeaderBar className="relative z-30">
    <nav
      ref={navRef}
      aria-label={label}
      className={`relative z-30 ${pinned ? "lg:sticky lg:top-[var(--site-header-offset)]" : ""}`}
    >
      <div className="w-full border-b border-stone-200/70 bg-[#F7F5F0]/90 backdrop-blur-xl">
      <ScrollFadeRow
        scrollRef={listRef}
        directChildren
        className="relative mx-auto flex max-w-[1600px] gap-1 overflow-x-auto px-4 sm:gap-2 sm:px-6 lg:px-8"
      >
        {sections.map((section) => (
          <a
            key={section.id}
            ref={(element) => {
              if (element) tabRefs.current.set(section.id, element);
              else tabRefs.current.delete(section.id);
            }}
            href={`#${section.id}`}
            aria-current={activeId === section.id ? "location" : undefined}
            onClick={(event) => goTo(event, section.id)}
            className={`shrink-0 whitespace-nowrap px-3 py-3 text-[15px] font-medium transition-colors duration-200 focus-visible:outline-offset-[-3px] ${
              activeId === section.id ? "text-neutral-900" : "text-neutral-600 hover:text-neutral-900"
            }`}
          >
            {section.label}
          </a>
        ))}
        {indicator && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 left-0 h-[2px] rounded-full bg-[#2C1F1A] transition-[translate,width] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
            style={{ width: indicator.width, translate: `${indicator.left}px 0` }}
          />
        )}
      </ScrollFadeRow>
      </div>
    </nav>
    </PhoneHeaderBar>
  );
}
