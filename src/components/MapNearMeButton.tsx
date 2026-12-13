"use client";
import { useApproximateLocation } from "@/hooks/useApproximateLocation";

import * as React from "react";
import { useRouter } from "next/navigation";
import { MapPin } from "@/components/icons";

export default function MapNearMeButton() {
  const router = useRouter();
  const noticeId = React.useId();
  const { locating, geoError, detectLocation } = useApproximateLocation(({ lat, lng }) => {
    router.push(`/map?${new URLSearchParams({ near: `${lat},${lng}`, zoom: "10" })}`);
  });

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <button type="button" onClick={detectLocation} aria-describedby={noticeId} aria-busy={locating || undefined} className="btn btn-secondary btn-sm inline-flex items-center gap-1.5">
        <MapPin size={15} className={locating ? "motion-safe:animate-pulse" : ""} />
        {locating ? "Finding you…" : "Use my location"}
      </button>
      <p id={noticeId} className="text-xs text-neutral-600">Your approximate location appears in the map link.</p>
      {geoError && <p role="alert" className="text-xs text-red-700">{geoError}</p>}
    </div>
  );
}
