// The face of a page that went wrong: a board whose knots make eyes and whose
// grain turns down into a frown. `split` adds a crack, for the error page.
export default function SadPlank({ split = false, className = "" }: { split?: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 160 104" className={`h-auto w-36 ${className}`} fill="none" aria-hidden="true">
      <rect x="4" y="6" width="152" height="92" rx="14" fill="#E2C79C" stroke="#2C1F1A" strokeWidth="3" />
      {/* Grain, bending around the two knots */}
      <g stroke="#A9814C" strokeWidth="2" strokeLinecap="round">
        <path d="M18 22c20 3 34-4 56-1s46 5 68-1" />
        <path d="M14 42c12 0 20-9 36-9s18 8 30 8 15-8 30-8 22 9 36 9" />
        <path d="M14 54c12 1 20 9 36 9s18-6 30-6 15 6 30 6 22-8 36-9" opacity="0.55" />
        <path d="M18 86c14-3 26 2 38 0M106 87c12 1 24-4 36-1" />
      </g>
      {/* Knots for eyes */}
      <g stroke="#2C1F1A" strokeWidth="2.5">
        <circle cx="50" cy="48" r="9" fill="#C99A5B" />
        <circle cx="110" cy="48" r="9" fill="#C99A5B" />
      </g>
      <circle cx="50" cy="49.5" r="3.5" fill="#2C1F1A" />
      <circle cx="110" cy="49.5" r="3.5" fill="#2C1F1A" />
      <path d="M62 83c9-11 27-11 36 0" stroke="#2C1F1A" strokeWidth="3.5" strokeLinecap="round" />
      {split && (
        <path d="M80 6l-7 13 11 9-8 14" stroke="#2C1F1A" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}
