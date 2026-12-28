"use client";
import { useEffect, useId, useState } from "react";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { truncateText } from "@/lib/sanitize";

export default function GiftNoteSection({
  offersGiftWrapping,
  giftWrappingPriceCents,
  giftNote,
  giftWrapping,
  currency = DEFAULT_CURRENCY,
  disabled = false,
  onChange,
}: {
  offersGiftWrapping: boolean;
  giftWrappingPriceCents: number | null;
  giftNote: string;
  giftWrapping: boolean;
  currency?: string | null;
  disabled?: boolean;
  onChange: (note: string, wrapping: boolean) => void;
}) {
  const giftNoteId = useId();
  const giftNoteCounterId = `${giftNoteId}-counter`;
  const [isGift, setIsGift] = useState(giftNote !== "" || giftWrapping);

  // Cart drafts are restored from session storage after the first render. Do
  // not keep a restored note hidden while it is still part of checkout state.
  useEffect(() => {
    if (giftNote !== "" || giftWrapping) setIsGift(true);
  }, [giftNote, giftWrapping]);

  function handleGiftToggle(checked: boolean) {
    setIsGift(checked);
    if (!checked) onChange("", false);
  }

  return (
    <div className={`space-y-3 ${disabled ? "opacity-60" : ""}`} aria-disabled={disabled || undefined}>
      <label className="flex items-center gap-2 text-sm cursor-pointer">
        <input
          type="checkbox"
          checked={isGift}
          disabled={disabled}
          onChange={(e) => handleGiftToggle(e.target.checked)}
          className="h-4 w-4 accent-[#2C1F1A]"
        />
        <span>{offersGiftWrapping ? "Add a gift note or choose wrapping" : "Add a gift note"}</span>
      </label>

      {isGift && (
        <div className="gift-reveal-in space-y-3 pl-6">
          <div>
            <label htmlFor={giftNoteId} className="block text-sm font-medium text-neutral-700 mb-1">
              Gift note <span className="font-normal text-neutral-500">(optional)</span>
            </label>
            <textarea
              id={giftNoteId}
              value={giftNote}
              disabled={disabled}
              onChange={(e) => onChange(truncateText(e.target.value, 200), giftWrapping)}
              placeholder="Add a personal message..."
              rows={3}
              maxLength={200}
              aria-describedby={giftNoteCounterId}
              className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
            />
            <p id={giftNoteCounterId} aria-live="polite" className="text-xs text-neutral-500 text-right">
              {giftNote.length}/200
            </p>
          </div>

          {offersGiftWrapping && (
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={giftWrapping}
                disabled={disabled}
                onChange={(e) => onChange(giftNote, e.target.checked)}
                className="h-4 w-4 accent-[#2C1F1A]"
              />
              <span>
                Add gift wrapping
                {giftWrappingPriceCents != null && giftWrappingPriceCents > 0
                  ? ` (+${formatCurrencyCents(giftWrappingPriceCents, currency)})`
                  : " (free)"}
              </span>
            </label>
          )}
        </div>
      )}
    </div>
  );
}
