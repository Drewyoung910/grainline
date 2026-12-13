"use client";
import type { SVGProps } from "react";

type IconProps = { className?: string; size?: number };

function icon(children: React.ReactNode, extra?: SVGProps<SVGSVGElement>) {
  return function Icon({ className, size = 20 }: IconProps) {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        width={size}
        height={size}
        className={className}
        aria-hidden
        {...extra}
      >
        {children}
      </svg>
    );
  };
}

// ── Shopping / Commerce ───────────────────────────────────────────────────────

export const ShoppingBag = icon(<>
  <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
  <line x1="3" y1="6" x2="21" y2="6" />
  <path d="M16 10a4 4 0 0 1-8 0" />
</>);

export const Tag = icon(<>
  <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
  <line x1="7" y1="7" x2="7.01" y2="7" />
</>);

export const Gift = icon(<>
  <polyline points="20 12 20 22 4 22 4 12" />
  <rect x="2" y="7" width="20" height="5" />
  <line x1="12" y1="22" x2="12" y2="7" />
  <path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z" />
  <path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z" />
</>);

// ── Heart / Favorites ─────────────────────────────────────────────────────────

export const Heart = icon(<>
  <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
</>);

// ── Messaging ─────────────────────────────────────────────────────────────────

export const MessageCircle = icon(<>
  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
</>);

// ── Notifications ─────────────────────────────────────────────────────────────

export const Bell = icon(<>
  <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
  <path d="M13.73 21a2 2 0 0 1-3.46 0" />
</>);

// ── Status icons ──────────────────────────────────────────────────────────────

export const CheckCircle = icon(<>
  <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
  <polyline points="22 4 12 14.01 9 11.01" />
</>);

export const XCircle = icon(<>
  <circle cx="12" cy="12" r="10" />
  <line x1="15" y1="9" x2="9" y2="15" />
  <line x1="9" y1="9" x2="15" y2="15" />
</>);

export const Check = icon(<>
  <polyline points="20 6 9 17 4 12" />
</>);

export const X = icon(<>
  <line x1="18" y1="6" x2="6" y2="18" />
  <line x1="6" y1="6" x2="18" y2="18" />
</>);

export const AlertTriangle = icon(<>
  <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
  <line x1="12" y1="9" x2="12" y2="13" />
  <line x1="12" y1="17" x2="12.01" y2="17" />
</>);

export const Info = icon(<>
  <circle cx="12" cy="12" r="10" />
  <line x1="12" y1="8" x2="12" y2="12" />
  <line x1="12" y1="16" x2="12.01" y2="16" />
</>);

export const MousePointer = icon(<>
  <path d="M3 3l7.5 17 2.4-7.1L20 10.5 3 3z" />
  <path d="M13 13l5 5" />
</>);

// ── Shipping / Fulfillment ────────────────────────────────────────────────────

export const Package = icon(<>
  <line x1="16.5" y1="9.4" x2="7.5" y2="4.21" />
  <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
  <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
  <line x1="12" y1="22.08" x2="12" y2="12" />
</>);

export const Truck = icon(<>
  <rect x="1" y="3" width="15" height="13" />
  <polygon points="16 8 20 8 23 11 23 16 16 16 16 8" />
  <circle cx="5.5" cy="18.5" r="2.5" />
  <circle cx="18.5" cy="18.5" r="2.5" />
</>);

// ── Review / Rating ───────────────────────────────────────────────────────────

export const Star = icon(<>
  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
</>);

// ── Settings / Config ─────────────────────────────────────────────────────────

export const Settings = icon(<>
  <circle cx="12" cy="12" r="3" />
  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
</>);

// ── User / Profile ────────────────────────────────────────────────────────────

export const User = icon(<>
  <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
  <circle cx="12" cy="7" r="4" />
</>);

export const Store = icon(<>
  <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  <polyline points="9 22 9 12 15 12 15 22" />
</>);

// ── Craft / Tools ─────────────────────────────────────────────────────────────

export const Wrench = icon(<>
  <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
</>);

export const Hammer = icon(<>
  <path d="M15 12l-8.5 8.5a2.12 2.12 0 0 1-3-3L12 9" />
  <path d="M17.64 15L22 10.64" />
  <path d="M20.91 11.7l-1.25-1.25c-.6-.6-.93-1.4-.93-2.25v-.86L16.01 4.6a5.56 5.56 0 0 0-3.94-1.64H9l.92.82A6.18 6.18 0 0 1 12 8.4v1.56l2 2h2.47a2.26 2.26 0 0 1 1.44.51l1 .85" />
</>);

// Custom work: a carpenter's square with a drafting pencil (a custom order
// asked of one shop). The Commission Room has its own icon; see Commission.
export const CustomWork = icon(<>
  <path d="M4 4h3.25v12.75H20V20H4z" />
  <path d="M5.6 8.5h1.65M5.6 12.5h1.65M11 18.4v-1.65M15 18.4v-1.65" />
  <path d="M17.6 4.15a1.6 1.6 0 0 1 2.25 2.25l-7.1 7.1-3 .75.75-3z" />
</>);

export const Archive = icon(<>
  <rect x="3" y="4" width="18" height="4.5" rx="1.25" />
  <path d="M5 8.5V18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5" />
  <path d="M10 12.5h4" />
</>);

export const BookOpen = icon(<>
  <path d="M12 7c-1.6-1.4-3.9-2-7-2H3.5v12.5H5c3.1 0 5.4.6 7 2 1.6-1.4 3.9-2 7-2h1.5V5H19c-3.1 0-5.4.6-7 2z" />
  <path d="M12 7v12.5" />
</>);

export const Leaf = icon(<>
  <path d="M17 8C8 10 5.9 16.17 3.82 22" />
  <path d="M21 5c-4 0-8 2-9 4s2 4 2 4a9.83 9.83 0 0 0 2.05-.59c2.88-1.17 5.05-3.25 5.95-5.41C22 6 22 5 21 5z" />
</>);

// ── Analytics ─────────────────────────────────────────────────────────────────

export const BarChart = icon(<>
  <line x1="18" y1="20" x2="18" y2="10" />
  <line x1="12" y1="20" x2="12" y2="4" />
  <line x1="6" y1="20" x2="6" y2="14" />
</>);

// ── Globe / Web ───────────────────────────────────────────────────────────────

export const Globe = icon(<>
  <circle cx="12" cy="12" r="10" />
  <line x1="2" y1="12" x2="22" y2="12" />
  <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
</>);

// ── Social brand icons (simplified outline) ───────────────────────────────────

export const Instagram = icon(<>
  <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
  <circle cx="12" cy="12" r="4" />
  <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
</>);

export const Facebook = icon(<>
  <path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z" />
</>);

export const Pinterest = icon(<>
  <circle cx="12" cy="12" r="10" />
  <path d="M9.5 9.5c0-1.38 1.12-2.5 2.5-2.5 2.21 0 4 1.79 4 4 0 2.76-2.24 5-5 5-1.1 0-2.12-.36-2.94-.96" />
  <line x1="12" y1="14" x2="10.5" y2="20" />
</>);

export const TikTok = icon(<>
  <path d="M9 12a4 4 0 1 0 4 4V4a5 5 0 0 0 5 5" />
</>);

// ── Navigation ────────────────────────────────────────────────────────────────

export const ArrowLeft = icon(<>
  <line x1="19" y1="12" x2="5" y2="12" />
  <polyline points="12 19 5 12 12 5" />
</>);

export const ArrowRight = icon(<>
  <line x1="5" y1="12" x2="19" y2="12" />
  <polyline points="12 5 19 12 12 19" />
</>);

export const ChevronDown = icon(<>
  <polyline points="6 9 12 15 18 9" />
</>);

export const ChevronUp = icon(<>
  <polyline points="18 15 12 9 6 15" />
</>);

export const ChevronLeft = icon(<>
  <polyline points="15 18 9 12 15 6" />
</>);

export const ChevronRight = icon(<>
  <polyline points="9 18 15 12 9 6" />
</>);

export const Menu = icon(<>
  <line x1="3" y1="12" x2="21" y2="12" />
  <line x1="3" y1="6" x2="21" y2="6" />
  <line x1="3" y1="18" x2="21" y2="18" />
</>);

// ── Actions ───────────────────────────────────────────────────────────────────

export const Plus = icon(<>
  <line x1="12" y1="5" x2="12" y2="19" />
  <line x1="5" y1="12" x2="19" y2="12" />
</>);

export const MoreHorizontal = icon(<>
  <circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
  <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
  <circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
</>);

export const Trash = icon(<>
  <polyline points="3 6 5 6 21 6" />
  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
</>);

export const Edit = icon(<>
  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
</>);

// The Commission Room, everywhere it appears: write down what you want made.
// Same drawing as Edit, named so the two can part ways later. The blog uses
// BookOpen, so a pencil never means two places.
export const Commission = Edit;

export const Share = icon(<>
  <circle cx="18" cy="5" r="3" />
  <circle cx="6" cy="12" r="3" />
  <circle cx="18" cy="19" r="3" />
  <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
  <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
</>);

export const Copy = icon(<>
  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
</>);

export const Download = icon(<>
  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
  <polyline points="7 10 12 15 17 10" />
  <line x1="12" y1="15" x2="12" y2="3" />
</>);

export const Upload = icon(<>
  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
  <polyline points="17 8 12 3 7 8" />
  <line x1="12" y1="3" x2="12" y2="15" />
</>);

// ── Visibility ────────────────────────────────────────────────────────────────

export const Eye = icon(<>
  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
  <circle cx="12" cy="12" r="3" />
</>);

export const EyeOff = icon(<>
  <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
  <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
  <line x1="1" y1="1" x2="23" y2="23" />
</>);

// ── Time / Location ───────────────────────────────────────────────────────────

export const Clock = icon(<>
  <circle cx="12" cy="12" r="10" />
  <polyline points="12 6 12 12 16 14" />
</>);

export const MapPin = icon(<>
  <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
  <circle cx="12" cy="10" r="3" />
</>);

export const Navigation = icon(<>
  <polygon points="3 11 22 2 13 21 11 13 3 11" />
</>);

// ── Trust / Security ──────────────────────────────────────────────────────────

export const Shield = icon(<>
  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
</>);

// ── Search / Filter / View ────────────────────────────────────────────────────

export const Search = icon(<>
  <circle cx="11" cy="11" r="8" />
  <line x1="21" y1="21" x2="16.65" y2="16.65" />
</>);

export const Filter = icon(<>
  <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
</>);

export const Grid = icon(<>
  <rect x="3" y="3" width="7" height="7" />
  <rect x="14" y="3" width="7" height="7" />
  <rect x="14" y="14" width="7" height="7" />
  <rect x="3" y="14" width="7" height="7" />
</>);

export const List = icon(<>
  <line x1="8" y1="6" x2="21" y2="6" />
  <line x1="8" y1="12" x2="21" y2="12" />
  <line x1="8" y1="18" x2="21" y2="18" />
  <line x1="3" y1="6" x2="3.01" y2="6" />
  <line x1="3" y1="12" x2="3.01" y2="12" />
  <line x1="3" y1="18" x2="3.01" y2="18" />
</>);

// ── Media / Files ─────────────────────────────────────────────────────────────

export const Camera = icon(<>
  <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
  <circle cx="12" cy="13" r="4" />
</>);

export const Image = icon(<>
  <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
  <circle cx="8.5" cy="8.5" r="1.5" />
  <polyline points="21 15 16 10 5 21" />
</>);

export const Video = icon(<>
  <polygon points="23 7 16 12 23 17 23 7" />
  <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
</>);

export const File = icon(<>
  <path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
  <polyline points="13 2 13 9 20 9" />
</>);

// ── Special / Featured ────────────────────────────────────────────────────────

export const Sparkles = icon(<>
  <path d="M12 3l1.09 3.26L16.5 7.5l-3.41 1.24L12 12l-1.09-3.26L7.5 7.5l3.41-1.24L12 3z" />
  <path d="M5 17l.55 1.66L7.5 19.5l-1.95.84L5 22l-.55-1.66L2.5 19.5l1.95-.84L5 17z" />
  <path d="M19 3l.55 1.66 1.95.84-1.95.84L19 8l-.55-1.66L16.5 5.5l1.95-.84L19 3z" />
</>);

export const Repeat = icon(<>
  <polyline points="17 1 21 5 17 9" />
  <path d="M3 11V9a4 4 0 0 1 4-4h14" />
  <polyline points="7 23 3 19 7 15" />
  <path d="M21 13v2a4 4 0 0 1-4 4H3" />
</>);

export const Rss = icon(<>
  <path d="M4 11a9 9 0 0 1 9 9" />
  <path d="M4 4a16 16 0 0 1 16 16" />
  <circle cx="5" cy="19" r="1" fill="currentColor" />
</>);

// ── Category icons ────────────────────────────────────────────────────────────

// Furniture — armchair outline
export const Armchair = icon(<>
  <path d="M5 10V7a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v3" />
  <path d="M3 14a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3H3v-3z" />
  <path d="M5 17v2m14-2v2" />
  <path d="M5 12v-2" />
  <path d="M19 12v-2" />
</>);

// Kitchen — crossed fork & knife
export const Utensils = icon(<>
  <path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2" />
  <path d="M7 2v20" />
  <path d="M21 15V2a5 5 0 0 0-5 5v6c0 .6.4 1 1 1h3" />
  <path d="M21 22v-7" />
</>);

// Decor — candle flame
export const Candle = icon(<>
  <path d="M12 2c0 0-2 2-2 5s2 4 2 4 2-1 2-4-2-5-2-5z" />
  <rect x="9" y="11" width="6" height="11" rx="1" />
  <path d="M9 22h6" />
</>);

// Toys — star / playful shape (simple 5-point star, unfilled)
export const Toy = icon(<>
  <polygon points="12 3 14.5 9 21 9.5 16 14 17.5 21 12 17.5 6.5 21 8 14 3 9.5 9.5 9 12 3" />
</>);

// Outdoor — tree
export const TreePine = icon(<>
  <path d="M12 3L4 18h16L12 3z" />
  <path d="M12 18v3" />
  <path d="M6 12h12" style={{ opacity: 0.4 }} />
</>);

// Art — palette
export const Palette = icon(<>
  <path d="M12 2C6.48 2 2 6.48 2 12c0 5.52 4.48 10 10 10 1.85 0 2-1.28 2-2 0-.53-.03-1.04-.03-1.55 0-.83.67-1.5 1.5-1.5H17c2.76 0 5-2.24 5-5 0-5.52-4.48-9-10-9z" />
  <circle cx="6.5" cy="11.5" r="1.25" fill="currentColor" stroke="none" />
  <circle cx="9.5" cy="7.5" r="1.25" fill="currentColor" stroke="none" />
  <circle cx="14.5" cy="7.5" r="1.25" fill="currentColor" stroke="none" />
  <circle cx="17.5" cy="11.5" r="1.25" fill="currentColor" stroke="none" />
</>);

// Jewelry — gem / diamond
export const Gem = icon(<>
  <polygon points="12 2 22 9 18 22 6 22 2 9 12 2" />
  <line x1="2" y1="9" x2="22" y2="9" />
  <line x1="12" y1="2" x2="6" y2="22" />
  <line x1="12" y1="2" x2="18" y2="22" />
</>);

// Storage — box / open container
export const Box = icon(<>
  <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
  <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
  <line x1="12" y1="22.08" x2="12" y2="12" />
</>);

// Wood / Workshop — log / grain lines
export const Logs = icon(<>
  <ellipse cx="12" cy="12" rx="10" ry="6" />
  <path d="M12 6v12" />
  <path d="M7 7.5c1.5 1.5 1.5 5.5 0 7" />
  <path d="M17 7.5c-1.5 1.5-1.5 5.5 0 7" />
</>);
