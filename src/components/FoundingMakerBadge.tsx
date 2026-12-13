"use client";

import { useCallback, useId, useRef, useState } from "react";
import BadgePopover from "@/components/BadgePopover";

type Props = {
  /** When > 0, shown as "#N" alongside the badge. Null/0 hides the number. */
  number?: number | null;
  showLabel?: boolean;
  size?: number;
};

// Compact wax-seal style badge — amber gradient ring with a star center.
// Sized to match the GuildBadge so it can sit next to it without visual clash.
export default function FoundingMakerBadge({ number, showLabel = false, size = 22 }: Props) {
  const gradId = useId();
  const popoverId = useId();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);

  return (
    <span className="relative inline-flex items-center gap-1.5">
      <button
        ref={triggerRef}
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((current) => !current);
        }}
        className="inline-flex origin-center transform-gpu items-center gap-1 rounded-full transition-transform duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 motion-safe:active:scale-[0.97]"
        aria-label={number ? `Founding Maker #${number}` : "Founding Maker"}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? popoverId : undefined}
      >
        <svg
          width={size}
          height={size}
          viewBox="0 0 100 100"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
          className="drop-shadow-sm"
        >
          <defs>
            <radialGradient id={`fm-grad-${gradId}`} cx="50%" cy="35%" r="65%">
              <stop offset="0%" stopColor="#FFE9A8" />
              <stop offset="55%" stopColor="#D29A3A" />
              <stop offset="100%" stopColor="#8B5E1F" />
            </radialGradient>
          </defs>
          {/* Outer wax-seal disc */}
          <circle cx="50" cy="50" r="46" fill={`url(#fm-grad-${gradId})`} stroke="#6B4514" strokeWidth="2" />
          {/* Inner ring */}
          <circle cx="50" cy="50" r="36" fill="none" stroke="#6B4514" strokeWidth="1.5" opacity="0.7" />
          {/* Star center */}
          <polygon
            points="50,22 58,42 80,42 62,55 69,76 50,63 31,76 38,55 20,42 42,42"
            fill="#FFF6DC"
            stroke="#6B4514"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
        </svg>
        {showLabel && (
          <span className="text-xs font-semibold tracking-wide" style={{ color: "#8B5E1F" }}>
            Founding Maker{number ? ` · #${number}` : ""}
          </span>
        )}
      </button>

      {open && (
        <BadgePopover
          id={popoverId}
          anchorRef={triggerRef}
          icon={
          <svg width={40} height={40} viewBox="0 0 100 100" aria-hidden="true">
            <defs>
              <radialGradient id={`fm-pop-${gradId}`} cx="50%" cy="35%" r="65%">
                <stop offset="0%" stopColor="#FFE9A8" />
                <stop offset="55%" stopColor="#D29A3A" />
                <stop offset="100%" stopColor="#8B5E1F" />
              </radialGradient>
            </defs>
            <circle cx="50" cy="50" r="46" fill={`url(#fm-pop-${gradId})`} stroke="#6B4514" strokeWidth="2" />
            <circle cx="50" cy="50" r="36" fill="none" stroke="#6B4514" strokeWidth="1.5" opacity="0.7" />
            <polygon
              points="50,22 58,42 80,42 62,55 69,76 50,63 31,76 38,55 20,42 42,42"
              fill="#FFF6DC"
              stroke="#6B4514"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
          </svg>
          }
          title={`Founding Maker${number ? ` · #${number}` : ""}`}
          onClose={close}
        >
          One of the first 250 makers on Grainline. This badge is permanent and was awarded in recognition of
          early support for the platform.
        </BadgePopover>
      )}
    </span>
  );
}
