"use client";

import { useApproximateLocation } from "@/hooks/useApproximateLocation";
import { nearbyMapHref } from "@/lib/queryParams";

import * as React from "react";
import { useRouter } from "next/navigation";
import { MapPin } from "@/components/icons";

export default function MapNearMeButton() {
  const router = useRouter();
  const noticeId = React.useId();
  const { locating, geoError, detectLocation, resetLocation } = useApproximateLocation(({ lat, lng }) => {
    const href = nearbyMapHref(lat, lng);
    if (href) router.push(href);
  });

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <button
        type="button"
        onClick={locating ? resetLocation : detectLocation}
        aria-describedby={noticeId}
        aria-label={locating ? "Cancel location request" : "Use my location"}
        className="btn btn-secondary btn-sm inline-flex items-center gap-1.5"
      >
        <MapPin size={15} className={locating ? "motion-safe:animate-pulse" : ""} />
        {locating ? "Cancel" : "Use my location"}
      </button>
      <p id={noticeId} role="status" className="text-xs text-neutral-600">
        {locating ? "Finding your location…" : "Your approximate location appears in the map link."}
      </p>
      {geoError && <p role="alert" className="text-xs text-red-700">{geoError}</p>}
    </div>
  );
}
