"use client";

import { useBrowsePendingQuery } from "@/components/BrowsePendingQuery";
import { editBrowseQuery } from "@/lib/browsePendingQuery";
import { formatCityState } from "@/lib/locationDisplay";
import { browseAreaChanges, type Area } from "@/lib/searchAreas";

export default function BrowseAreaPicker({ areas }: { areas: readonly Area[] }) {
  const { pendingParamsRef, navigateQuery } = useBrowsePendingQuery();
  if (areas.length === 0) return null;
  return (
    <label className="flex flex-wrap items-center gap-2 text-sm text-neutral-700">
      Shops within 50 mi of
      <select
        className="min-h-11 max-w-full rounded-lg border border-stone-300 bg-white px-3 text-base"
        value=""
        onChange={event => {
          const city = areas.find(area => area.slug === event.currentTarget.value);
          if (city) {
            const pending = pendingParamsRef.current;
            const changes = browseAreaChanges(pending, city);
            navigateQuery(editBrowseQuery(pending, { changes }), { scroll: false });
          }
        }}
      >
        <option disabled value="">Choose a city</option>
        {areas.map(area => (
          <option key={area.slug} value={area.slug}>{formatCityState(area.name, area.state)}</option>
        ))}
      </select>
    </label>
  );
}
