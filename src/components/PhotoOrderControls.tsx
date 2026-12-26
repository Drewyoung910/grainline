import { ChevronLeft, ChevronRight } from "@/components/icons";

/** The small controls under a photo: Re-crop, Alt, Cover. */
export const PHOTO_ACTION_CLASS =
  "inline-flex min-h-9 items-center justify-center rounded-full border border-[#78716c]/35 bg-white px-2.5 text-xs font-medium text-neutral-800 transition-[background-color,border-color,scale] hover:bg-[#F3EEE5] disabled:cursor-not-allowed disabled:opacity-40 [@media(pointer:coarse)]:min-h-11";

const STEP_CLASS =
  "inline-flex size-9 items-center justify-center rounded-full text-neutral-700 transition-[background-color,scale] hover:bg-[#EFEAE0] disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent [@media(pointer:coarse)]:size-11";

/** Earlier and later, for anyone not dragging. */
export function PhotoMoveButtons({ index, count, onMove }: {
  index: number;
  count: number;
  onMove: (from: number, to: number) => void;
}) {
  return (
    <div className="inline-flex items-center rounded-full border border-[#78716c]/35 bg-white">
      <button
        type="button"
        data-sortable-move=""
        onClick={() => onMove(index, index - 1)}
        disabled={index === 0}
        className={STEP_CLASS}
        title="Move earlier"
        aria-label={`Move photo ${index + 1} earlier in order`}
      >
        <ChevronLeft size={16} />
      </button>
      <button
        type="button"
        data-sortable-move=""
        onClick={() => onMove(index, index + 1)}
        disabled={index === count - 1}
        className={STEP_CLASS}
        title="Move later"
        aria-label={`Move photo ${index + 1} later in order`}
      >
        <ChevronRight size={16} />
      </button>
    </div>
  );
}

export function PhotoRemoveButton({ index, onRemove }: { index: number; onRemove: (index: number) => void }) {
  return (
    <button
      type="button"
      onClick={() => onRemove(index)}
      className="absolute right-2 top-2 flex size-9 items-center justify-center rounded-full bg-white/90 text-[#2C1F1A] shadow-[0_2px_8px_-2px_rgba(44,31,26,0.4)] transition-[background-color,scale] after:absolute after:-inset-1 hover:bg-white"
      title="Remove photo"
      aria-label={`Remove photo ${index + 1}`}
    >
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <line x1="18" y1="6" x2="6" y2="18" />
        <line x1="6" y1="6" x2="18" y2="18" />
      </svg>
    </button>
  );
}

export function PhotoOrderHint() {
  return (
    <>
      <span className="pointer-coarse:hidden">Drag photos to reorder.</span>
      <span className="hidden pointer-coarse:inline">Hold a photo, then drag it to reorder.</span>
    </>
  );
}
