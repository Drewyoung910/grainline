// src/components/MakersMapSection.tsx
"use client";

import { useApproximateLocation } from "@/hooks/useApproximateLocation";
import { nearbyMapHref } from "@/lib/queryParams";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { Navigation } from "@/components/icons";

// Lazy-load the map component — maplibre-gl is ~1MB JS. Rendering it only
// when this below-the-fold section approaches the viewport keeps that bundle
// from competing with the homepage hero and header during first paint.
const AllSellersMap = dynamic(() => import("./AllSellersMap"), {
  ssr: false,
  loading: () => (
    <div className="h-full w-full rounded-lg bg-[#EFEAE0] animate-pulse" />
  ),
});

type Point = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  city: string | null;
  state: string | null;
};

export default function MakersMapSection({
  points,
  heading,
  subheading,
  headingClassName,
  compact = false,
}: {
  points: Point[];
  heading?: string;
  subheading?: string;
  headingClassName?: string;
  compact?: boolean;
}) {
  const noticeId = useId();
  const [mapReady, setMapReady] = useState(false);
  const sectionRef = useRef<HTMLElement | null>(null);
  const router = useRouter();

  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    if (!("IntersectionObserver" in window)) {
      setMapReady(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        setMapReady(true);
      },
      { rootMargin: "240px 0px" },
    );
    observer.observe(section);
    return () => observer.disconnect();
  }, []);

  const { locating, geoError, detectLocation, resetLocation } = useApproximateLocation(({ lat, lng }) => {
    const href = nearbyMapHref(lat, lng, 12);
    if (href) router.push(href);
  });

  return (
    <section ref={sectionRef} className="min-w-0">
      <div className={`flex min-w-0 flex-col lg:flex-row lg:items-center ${compact ? "gap-5 lg:gap-8" : "gap-6 lg:gap-10"}`}>
        <div className="min-w-0 lg:w-[34%] lg:pb-8">
          <h2 className={`text-2xl font-semibold ${headingClassName ?? ""}`}>{heading ?? "Find local artisans near you"}</h2>
          <p className="mt-2 text-neutral-600">
            {subheading ?? "Explore makers in your area. Share your location to see who’s nearby, or browse the full map."}
          </p>
          <div className="mt-4 grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap sm:gap-3">
            <button
              type="button"
              onClick={locating ? resetLocation : detectLocation}
              aria-describedby={noticeId}
              aria-label={locating ? "Cancel location request" : "Use my location"}
              className="btn btn-primary min-w-0 px-3 text-sm sm:px-4"
            >
              <Navigation size={15} className={`shrink-0${locating ? " motion-safe:animate-spin" : ""}`} />
              <span className="truncate">
                {locating ? "Cancel" : <><span className="sm:hidden">Use location</span><span className="hidden sm:inline">Use my location</span></>}
              </span>
            </button>
            <a
              href="/map"
              className="btn btn-secondary min-w-0 px-3 text-sm sm:px-4"
            >
              <span className="sm:hidden">Full map</span><span className="hidden sm:inline">Explore the full map</span>
            </a>
          </div>
          <p id={noticeId} role="status" className="mt-2 text-xs text-neutral-600">
            {locating ? "Finding your location…" : "Your approximate location appears in the map link."}
          </p>
          {geoError && <div role="alert" className="mt-2 text-xs text-red-600">{geoError}</div>}
        </div>

        <div className={`${compact ? "h-[300px] sm:h-[320px] lg:h-[340px]" : "h-[420px]"} w-full min-w-0 lg:flex-1 overflow-hidden rounded-lg shadow-sm ring-1 ring-stone-200/70`}>
          {mapReady ? (
            <AllSellersMap embedded points={points} initialZoom={3} mobileInitialZoom={2.05} height="100%" />
          ) : (
            <div className="h-full w-full rounded-lg bg-[#EFEAE0] animate-pulse motion-reduce:animate-none" aria-hidden="true" />
          )}
        </div>
      </div>
    </section>
  );
}
