"use client";

import * as React from "react";
import { useFormStatus } from "react-dom";
import ListingPicker, { type PickableListing } from "@/components/ListingPicker";
import { notifyFormDraftChange } from "@/lib/formDraftChange";
import { SELLER_FEATURED_LISTING_LIMIT } from "@/lib/sellerProfileLimits";

/** Featured listings are a draft until the profile is saved. Remounted (by
 * key) after a save. */
export default function FeaturedListingEditor({ listings, featuredIds, hiddenIds }: {
  listings: PickableListing[];
  featuredIds: string[];
  hiddenIds: string[];
}) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const { pending } = useFormStatus();
  const [chosen, setChosen] = React.useState(featuredIds);
  return (
    <div ref={rootRef} className="space-y-3">
      <input type="hidden" name="featuredListingIdsBefore" value={JSON.stringify(featuredIds)} />
      <input type="hidden" name="featuredHiddenIdsBefore" value={JSON.stringify(hiddenIds)} />
      <p aria-live="polite" className="text-sm text-neutral-600">
        {chosen.length} of {SELLER_FEATURED_LISTING_LIMIT} chosen
      </p>
      <ListingPicker
        listings={listings}
        selectedIds={chosen}
        max={SELLER_FEATURED_LISTING_LIMIT}
        name="featuredListingIds"
        disabled={pending}
        onToggle={(id, selected) => {
          setChosen((current) => selected
            ? current.includes(id) || current.length >= SELLER_FEATURED_LISTING_LIMIT ? current : [...current, id]
            : current.filter((other) => other !== id));
          notifyFormDraftChange(rootRef.current);
        }}
      />
    </div>
  );
}
