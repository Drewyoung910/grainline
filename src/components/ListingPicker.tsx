"use client";

import { Check } from "@/components/icons";
import MediaImage from "@/components/MediaImage";

export type PickableListing = {
  id: string;
  title: string;
  photoUrl?: string | null;
  canSelect?: boolean;
  note?: string;
  checkedNote?: string;
};

/** Choose listings by their cover photo. Each tile is a real checkbox. */
export default function ListingPicker({
  listings,
  selectedIds,
  onToggle,
  max,
  name,
  disabled = false,
  className = "",
}: {
  listings: readonly PickableListing[];
  selectedIds: readonly string[];
  onToggle: (id: string, selected: boolean) => void;
  max: number;
  /** Submits each chosen id under this name. */
  name?: string;
  disabled?: boolean;
  className?: string;
}) {
  const full = selectedIds.length >= max;
  return (
    <ul className={`grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 ${className}`}>
      {listings.map((listing) => {
        const selected = selectedIds.includes(listing.id);
        const note = selected ? listing.checkedNote ?? listing.note : listing.note;
        const blocked = disabled || (!selected && (full || listing.canSelect === false));
        return (
          <li key={listing.id}>
            <label
              className={`group relative block rounded-2xl p-1.5 transition-[background-color,box-shadow,opacity] duration-200 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[#78716c] ${
                selected ? "bg-[#EFEAE0] shadow-[inset_0_0_0_1.5px_#2C1F1A]" : "hover:bg-[#F3EEE5]"
              } ${blocked && !selected ? "cursor-not-allowed opacity-50" : "press cursor-pointer"}`}
            >
              <input
                type="checkbox"
                name={name}
                value={listing.id}
                checked={selected}
                disabled={blocked}
                onChange={(event) => onToggle(listing.id, event.target.checked)}
                className="sr-only"
              />
              <MediaImage
                src={listing.photoUrl}
                alt=""
                width={240}
                height={192}
                loading="lazy"
                className="aspect-[5/4] w-full rounded-xl bg-[#EAE4D9] object-cover"
                fallbackClassName="aspect-[5/4] w-full rounded-xl bg-[#EAE4D9]"
              />
              <span
                aria-hidden="true"
                className={`absolute right-3 top-3 flex size-6 items-center justify-center rounded-full transition-[background-color,color,box-shadow,scale] duration-200 ${
                  selected
                    ? "bg-[#2C1F1A] text-[#FBF8F3]"
                    : "bg-white/85 text-transparent shadow-[inset_0_0_0_1.5px_rgba(44,31,26,0.35)]"
                }`}
              >
                <Check size={14} />
              </span>
              <span className="block truncate px-1 pb-0.5 pt-1.5 text-[13px] font-medium text-neutral-900">{listing.title}</span>
              {note ? (
                <span className="block px-1 pb-1 text-xs text-neutral-500">{note}</span>
              ) : null}
            </label>
          </li>
        );
      })}
    </ul>
  );
}
