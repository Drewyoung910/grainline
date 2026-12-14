"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export type SegmentOption = {
  value: string;
  label: React.ReactNode;
  // Link mode: the option navigates (a URL-backed filter or view). Without
  // it the option is a radio button that calls onChange.
  href?: string;
  ariaLabel?: string;
};

// The motion study's sliding toggle: a cream track with a white thumb that
// glides to the chosen option. No bounce: it carried the thumb past the last
// option and into the gap that frames it. Radio mode is a keyboard radiogroup (arrow
// keys, Home, End); link mode moves the thumb as soon as an option is clicked,
// before the next page arrives.
export default function SegmentedControl({
  options,
  value,
  onChange,
  label,
  labelledBy,
  name,
  size = "md",
  fullWidth = false,
  dense = false,
  linkScroll,
  onLinkClick,
  navigateHref,
  resetKey,
  className = "",
}: {
  options: SegmentOption[];
  value: string;
  onChange?: (value: string) => void;
  label: string;
  // Id of a visible label (such as a fieldset legend). When set, the group is
  // named by it instead of `label`, so it is not announced twice.
  labelledBy?: string;
  // Form use: submit the chosen value under this name.
  name?: string;
  size?: "sm" | "md";
  fullWidth?: boolean;
  /** Less space is guaranteed around each label, for tracks that carry counts
   * in a narrow column. Spare width is still shared out between them. */
  dense?: boolean;
  linkScroll?: boolean;
  onLinkClick?: () => void;
  // A URL-backed owner can combine this choice with other pending controls.
  // The ordinary href remains available for native modified/new-tab clicks.
  navigateHref?: (href: string, options: { scroll?: boolean }) => void;
  // URL-backed controls clear an optimistic thumb when any navigation settles,
  // including one where another fast click won and this value never changed.
  resetKey?: string;
  className?: string;
}) {
  const router = useRouter();
  const [pendingValue, setPendingValue] = React.useState<string | null>(null);
  const [settledValue, setSettledValue] = React.useState(value);
  if (settledValue !== value) {
    setSettledValue(value);
    setPendingValue(null);
  }
  const activeValue = pendingValue ?? value;
  React.useEffect(() => {
    setPendingValue(null);
  }, [resetKey]);
  const optionKey = options.map((option) => option.value).join("|");

  const trackRef = React.useRef<HTMLDivElement>(null);
  const optionRefs = React.useRef(new Map<string, HTMLElement>());
  const dragRef = React.useRef<{
    id: number; x: number; y: number; dragging: boolean; value: string;
    startValue: string; sourceValue: string; sourceResetKey?: string;
  } | null>(null);
  const suppressClickRef = React.useRef(false);
  const [thumb, setThumb] = React.useState<{ left: number; width: number; animate: boolean } | null>(null);
  // Wider than the row that holds it (Listings on a phone): a swipe scrolls
  // the row, and only a mouse can still pull the thumb.
  const [scrollViewportWidth, setScrollViewportWidth] = React.useState(0);
  const overflows = scrollViewportWidth > 0;

  React.useLayoutEffect(() => {
    const measure = () => {
      const element = optionRefs.current.get(activeValue);
      if (!element) return;
      setThumb((previous) => ({
        // Layout offsets, not getBoundingClientRect: the option is usually
        // still springing back from its own press when this runs.
        left: element.offsetLeft,
        width: element.offsetWidth,
        animate: previous !== null,
      }));
      const row = trackRef.current?.parentElement;
      setScrollViewportWidth(row && row.scrollWidth > row.clientWidth + 1
        && ["auto", "scroll"].includes(getComputedStyle(row).overflowX) ? row.clientWidth : 0);
    };
    measure();
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === "undefined") return;
    // The options too: a late font or a changed count resizes them without
    // resizing a full-width track.
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    if (track.parentElement) observer.observe(track.parentElement);
    for (const element of optionRefs.current.values()) observer.observe(element);
    return () => observer.disconnect();
  }, [activeValue, optionKey]);

  // Keep the chosen option on screen when the row scrolls, without moving the page.
  React.useEffect(() => {
    const row = trackRef.current?.parentElement;
    const element = optionRefs.current.get(activeValue);
    if (!scrollViewportWidth || !row || !element) return;
    // The row and track may have different offset parents. Measure both
    // against the viewport without including the pressed option's scale.
    const track = trackRef.current;
    if (!track) return;
    const left = row.scrollLeft + track.getBoundingClientRect().left - row.getBoundingClientRect().left
      - row.clientLeft + element.offsetLeft - (row.clientWidth - element.offsetWidth) / 2;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollTo({ left: Math.max(0, left), behavior: reduce ? "auto" : "smooth" });
  }, [activeValue, scrollViewportWidth, optionKey]);

  const choose = (next: string) => {
    // A second fast click on the still-current URL value must cancel a pending
    // first choice instead of being ignored.
    if (next === activeValue) return;
    setPendingValue(next);
    onChange?.(next);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const keys = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const index = Math.max(0, options.findIndex((option) => option.value === activeValue));
    const last = options.length - 1;
    const nextIndex =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? last
          : event.key === "ArrowRight" || event.key === "ArrowDown"
            ? (index === last ? 0 : index + 1)
            : (index === 0 ? last : index - 1);
    const next = options[nextIndex];
    choose(next.value);
    optionRefs.current.get(next.value)?.focus();
  };

  const cancelDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.id) return;
    dragRef.current = null;
    // A preview does not cancel an earlier requested choice. If that request
    // settled during the gesture, the new props own the restored selection.
    const previous = value === drag.sourceValue && resetKey === drag.sourceResetKey ? drag.startValue : value;
    setPendingValue(previous === value ? null : previous);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const linkMode = options.some((option) => option.href);
  // When the value matches no option, the first option takes the Tab stop so
  // the group can still be reached.
  const hasSelection = options.some((option) => option.value === activeValue);
  // Full-width tracks size each option to its label and share out the rest,
  // and a label too long for a narrow column wraps instead of spilling out.
  const height = fullWidth
    ? size === "sm" ? "min-h-8 py-1" : "min-h-[34px] py-1"
    : size === "sm" ? "h-8" : "h-[34px]";
  const text = size === "sm" ? "text-[13px]" : "text-[13.5px]";

  return (
    <div
      ref={trackRef}
      role={linkMode ? "group" : "radiogroup"}
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      onKeyDown={linkMode ? undefined : onKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (overflows && event.pointerType !== "mouse") return;
        dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false,
          value: activeValue, startValue: activeValue, sourceValue: value, sourceResetKey: resetKey };
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag || event.pointerId !== drag.id) return;
        const dx = Math.abs(event.clientX - drag.x);
        const dy = Math.abs(event.clientY - drag.y);
        if (!drag.dragging) {
          if (dy > 6 && dy > dx) { dragRef.current = null; return; }
          if (dx < 6 || dx <= dy) return;
          drag.dragging = true;
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        let nearest: { value: string; distance: number } | null = null;
        for (const option of options) {
          const element = optionRefs.current.get(option.value);
          if (!element) continue;
          const rect = element.getBoundingClientRect();
          const distance = Math.abs(event.clientX - (rect.left + rect.width / 2));
          if (!nearest || distance < nearest.distance) nearest = { value: option.value, distance };
        }
        if (nearest) {
          drag.value = nearest.value;
          setPendingValue(nearest.value);
        }
      }}
      onPointerUp={(event) => {
        const drag = dragRef.current;
        if (!drag || event.pointerId !== drag.id) return;
        dragRef.current = null;
        if (!drag.dragging) return;
        suppressClickRef.current = true;
        window.setTimeout(() => { suppressClickRef.current = false; }, 0);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        const option = options.find((item) => item.value === drag.value);
        if (!option) { setPendingValue(null); return; }
        // Capture retargets pointerup away from the pressed option. Keep the
        // next Tab after the released choice, without a pointer focus halo.
        const releasedOption = optionRefs.current.get(option.value);
        releasedOption?.focus({ preventScroll: true });
        releasedOption?.blur();
        const previous = value === drag.sourceValue && resetKey === drag.sourceResetKey ? drag.startValue : value;
        setPendingValue(option.value === value ? null : option.value);
        // Returning to the current URL must supersede a different pending
        // navigation; returning to the already-requested choice is a no-op.
        if (option.value === previous) return;
        onChange?.(option.value);
        if (option.href) {
          onLinkClick?.();
          if (navigateHref) navigateHref(option.href, { scroll: linkScroll });
          else router.push(option.href, { scroll: linkScroll });
        }
      }}
      onPointerCancel={cancelDrag}
      onLostPointerCapture={(event) => {
        // Ignore a child's implicit capture being transferred to this track.
        if (event.target === event.currentTarget) cancelDrag(event);
      }}
      onClickCapture={(event) => {
        if (!suppressClickRef.current) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      // A link is draggable by default, and the browser's own drag cancels the
      // slide, so every URL-backed slider stood still when it was pulled.
      onDragStart={(event) => event.preventDefault()}
      className={`relative ${overflows ? "touch-auto" : "touch-pan-y"} ${fullWidth ? "grid w-full grid-flow-col auto-cols-auto" : "inline-grid w-max justify-self-start grid-flow-col auto-cols-auto"} rounded-full bg-[#EAE4D9] p-1 ring-1 ring-inset ring-[#2C1F1A]/[0.07] ${className}`}
    >
      {thumb && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute bottom-1 left-0 top-1 rounded-full bg-white shadow-[0_1px_2px_rgba(44,31,26,0.12),0_0_0_0.5px_rgba(44,31,26,0.06)] ${
            thumb.animate
              ? "transition-[translate,width] duration-[360ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
              : ""
          }`}
          style={{ width: thumb.width, translate: `${thumb.left}px 0` }}
        />
      )}
      {options.map((option) => {
        const selected = option.value === activeValue;
        // Before the thumb is measured (first paint), the chosen option
        // carries the white fill itself so nothing flashes.
        const fallbackFill = selected && !thumb ? " bg-white shadow-[0_1px_2px_rgba(44,31,26,0.12),0_0_0_0.5px_rgba(44,31,26,0.06)]" : "";
        const optionClass = `relative z-[1] inline-flex ${height} items-center justify-center ${
          fullWidth ? `rounded-full ${dense ? "px-1.5" : "px-2.5"} text-center leading-[1.15]` : "whitespace-nowrap rounded-full px-3"
        } ${text} font-medium transition-colors duration-300 focus-visible:outline-offset-[-2px] ${
          selected ? "text-[#2C1F1A]" : "text-neutral-600 hover:text-neutral-900"
        }${fallbackFill}`;
        const setRef = (element: HTMLElement | null) => {
          if (element) optionRefs.current.set(option.value, element);
          else optionRefs.current.delete(option.value);
        };
        if (option.href) {
          return (
            <Link
              key={option.value}
              ref={setRef}
              href={option.href}
              scroll={linkScroll}
              draggable={false}
              aria-label={option.ariaLabel}
              aria-current={selected ? "page" : undefined}
              onPointerUp={(event) => event.currentTarget.blur()}
              onClick={(event) => {
                if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                if (!selected) setPendingValue(option.value);
                onLinkClick?.();
                if (navigateHref) {
                  event.preventDefault();
                  navigateHref(option.href!, { scroll: linkScroll });
                }
              }}
              className={optionClass}
            >
              {option.label}
            </Link>
          );
        }
        return (
          <button
            key={option.value}
            ref={setRef}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={option.ariaLabel}
            tabIndex={selected || (!hasSelection && option === options[0]) ? 0 : -1}
            onPointerUp={(event) => event.currentTarget.blur()}
            onClick={() => choose(option.value)}
            className={optionClass}
          >
            {option.label}
          </button>
        );
      })}
      {name && <input type="hidden" name={name} value={activeValue} />}
    </div>
  );
}
