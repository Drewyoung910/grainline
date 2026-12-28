"use client";

import * as React from "react";
import { useFormStatus } from "react-dom";
import ListingPicker, { type PickableListing } from "@/components/ListingPicker";
import { notifyFormDraftChange } from "@/lib/formDraftChange";
import { SELLER_FEATURED_LISTING_LIMIT } from "@/lib/sellerProfileLimits";

/** Featured listings are a draft until the profile is saved. Remounted (by
 * key) after a save. */
export default function FeaturedListingEditor({ listings, featuredIds }: {
  listings: PickableListing[];
  featuredIds: string[];
}) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const { pending } = useFormStatus();
  const [chosen, setChosen] = React.useState(featuredIds);
  // A profile refresh can remove a listing while the saved IDs and editor key stay the same.
  const available = chosen.filter((id) => listings.some((listing) => listing.id === id));
  if (available.length !== chosen.length) setChosen(available);
  return (
    <div ref={rootRef} className="space-y-3">
      <input type="hidden" name="featuredListingIdsBefore" value={JSON.stringify(featuredIds)} />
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
      {/* Disabled checkboxes are absent from FormData. Keep their values
          in ActionForm's draft if another field changes during a save. */}
      {pending && listings.filter(({ id }) => chosen.includes(id)).map(({ id }) => (
        <input key={id} type="hidden" name="featuredListingIds" value={id} />
      ))}
    </div>
  );
}
