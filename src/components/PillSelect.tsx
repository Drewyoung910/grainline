"use client";

import * as React from "react";
import Link from "next/link";
import { Check, ChevronDown } from "@/components/icons";

export type PillSelectOption = { value: string; label: string };

type Props = {
  /** Accessible name for the menu, e.g. "Sort listings". */
  label: string;
  /** Short muted prefix shown inside the pill, e.g. "Sort:". */
  prefix?: string;
  value: string;
  options: readonly PillSelectOption[];
  /** Choosing an option calls this (button mode)... */
  onChange?: (value: string) => void;
  /** ...or navigates to this URL (link mode). */
  hrefFor?: (value: string) => string;
  align?: "left" | "right";
  className?: string;
};

// A compact pill that opens a small card of choices with the chosen one
// ticked. Same look as the browse Sort menu, for any short list of options.
export default function PillSelect({
  label,
  prefix,
  value,
  options,
  onChange,
  hrefFor,
  align = "right",
  className = "",
}: Props) {
  const [open, setOpen] = React.useState(false);
  const [closing, setClosing] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const closeTimerRef = React.useRef<number | null>(null);
  const menuId = React.useId();
  const current = options.find((option) => option.value === value) ?? options[0];

  const close = React.useCallback((returnFocus = false) => {
    if (closeTimerRef.current !== null) return;
    // Hand off before the exit timer; later Tab/click focus belongs to the user.
    if (returnFocus) buttonRef.current?.focus({ preventScroll: true });
    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setClosing(false);
      setOpen(false);
    }, 160);
  }, []);

  React.useEffect(() => () => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
  }, []);

  React.useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close(true);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  const itemClass = (selected: boolean) =>
    `flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left text-[14.5px] hover:bg-[#F7F5F0] ${
      selected ? "font-medium text-neutral-900" : "text-neutral-700"
    }`;
  const tick = (selected: boolean) => (
    <Check
      size={16}
      className={`shrink-0 text-[#2C1F1A] transition-[opacity,scale] duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] ${
        selected ? "scale-100 opacity-100" : "scale-50 opacity-0"
      }`}
    />
  );

  return (
    <div
      ref={containerRef}
      className={`relative ${className}`}
      onBlur={(event) => {
        if (open && !event.currentTarget.contains(event.relatedTarget as Node | null)) close();
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${label}: ${current?.label ?? ""}`}
        onPointerUp={(event) => event.currentTarget.blur()}
        onClick={() => (open ? close() : setOpen(true))}
        className="btn btn-sm btn-secondary gap-1.5 whitespace-nowrap"
      >
        {prefix ? <span className="text-neutral-500">{prefix}</span> : null}
        {current?.label}
        <ChevronDown size={16} className={`-mr-0.5 transition-transform duration-300 ${open && !closing ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div
          id={menuId}
          role="dialog"
          inert={closing}
          aria-label={label}
          className={`absolute ${align === "right" ? "right-0 origin-top-right" : "left-0 origin-top-left"} top-[calc(100%+8px)] z-30 w-56 rounded-2xl bg-white p-1.5 popover-shadow motion-reduce:animate-none ${
            closing ? "animate-menu-out pointer-events-none" : "animate-menu-in"
          }`}
        >
          {options.map((option) => {
            const selected = option.value === current?.value;
            if (hrefFor) {
              return (
                <Link
                  key={option.value}
                  href={hrefFor(option.value)}
                  scroll={false}
                  aria-current={selected ? "true" : undefined}
                  onPointerUp={(event) => event.currentTarget.blur()}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                    close();
                  }}
                  className={itemClass(selected)}
                >
                  {option.label}
                  {tick(selected)}
                </Link>
              );
            }
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={selected}
                onPointerUp={(event) => event.currentTarget.blur()}
                onClick={(event) => {
                  close(event.detail === 0);
                  if (!selected) onChange?.(option.value);
                }}
                className={itemClass(selected)}
              >
                {option.label}
                {tick(selected)}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
