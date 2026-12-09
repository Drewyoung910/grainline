"use client";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import * as maplibregl from "@/lib/maplibreClient";
import MapFallback from "@/components/MapFallback";
import { maplibreSupported, watchInitialMapStyleFailure } from "@/lib/mapSupport";
import { createMapPinElement } from "@/lib/mapPinElement";
import { paintGrainlineMapColors } from "@/lib/grainlineMapStyle";

export default function MaplibreMap({
  lat,
  lng,
  zoom = 12,
  className = "h-64 w-full rounded-xl border overflow-hidden",
}: {
  lat: number;
  lng: number;
  zoom?: number;
  className?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [mapUnavailable, setMapUnavailable] = useState(false);

  useEffect(() => {
    if (!containerRef.current) return;
    setMapUnavailable(false);
    if (!maplibreSupported(maplibregl)) {
      setMapUnavailable(true);
      return;
    }

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: "https://tiles.openfreemap.org/styles/liberty",
        center: [lng, lat],
        zoom,
      });
    } catch {
      setMapUnavailable(true);
      return;
    }

    paintGrainlineMapColors(map);

    let disposed = false;
    let stopWatching = () => {};
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      stopWatching();
      map.remove();
    };
    stopWatching = watchInitialMapStyleFailure(map, () => {
      // The fallback replaces the map element without changing this effect's
      // dependencies, so dispose at the fatal transition itself.
      dispose();
      setMapUnavailable(true);
    });
    new maplibregl.Marker({ element: createMapPinElement(), anchor: "bottom" })
      .setLngLat([lng, lat])
      .addTo(map);

    map.addControl(new maplibregl.NavigationControl(), "top-right");

    return dispose;
  }, [lat, lng, zoom]);

  if (mapUnavailable) {
    return (
      <MapFallback
        className={className}
        lat={lat}
        lng={lng}
        message="Map is unavailable because WebGL is disabled or unsupported."
      />
    );
  }

  return (
    <div
      ref={containerRef}
      role="application"
      aria-label="Map showing this location"
      className={className}
    />
  );
}
