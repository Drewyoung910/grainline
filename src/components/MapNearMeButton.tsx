"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { MapPin } from "@/components/icons";

// Centres the makers map on the visitor. The position stays in the browser
// and the URL, rounded to about 100 m; nothing is stored.
export default function MapNearMeButton() {
  const router = useRouter();
  const [locating, setLocating] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const busyRef = React.useRef(false);

  const locate = () => {
    if (busyRef.current) return;
    setError(null);
    if (!navigator.geolocation) {
      setError("Location isn't available in this browser.");
      return;
    }
    busyRef.current = true;
    setLocating(true);
    // A dismissed permission prompt never calls back; don't spin forever.
    const giveUp = window.setTimeout(() => {
      busyRef.current = false;
      setLocating(false);
    }, 15000);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        window.clearTimeout(giveUp);
        const url = new URL("/map", window.location.origin);
        url.searchParams.set("near", `${coords.latitude.toFixed(2)},${coords.longitude.toFixed(2)}`);
        url.searchParams.set("zoom", "10");
        router.push(`${url.pathname}${url.search}`);
        busyRef.current = false;
        setLocating(false);
      },
      (err) => {
        window.clearTimeout(giveUp);
        busyRef.current = false;
        setLocating(false);
        setError(err.code === err.PERMISSION_DENIED ? "Location permission was declined." : "Couldn't find your location.");
      },
      { enableHighAccuracy: false, timeout: 8000 },
    );
  };

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <button type="button" onClick={locate} aria-busy={locating || undefined} className="btn btn-secondary btn-sm inline-flex items-center gap-1.5">
        <MapPin size={15} className={locating ? "motion-safe:animate-pulse" : ""} />
        {locating ? "Finding you…" : "Use my location"}
      </button>
      <p className="text-xs text-neutral-600">Using your location adds an approximate point to the map link.</p>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </div>
  );
}
