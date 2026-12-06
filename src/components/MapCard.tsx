// src/components/MapCard.tsx
"use client";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import * as maplibregl from "@/lib/maplibreClient";
import MapFallback from "@/components/MapFallback";
import { maplibreSupported, watchInitialMapStyleFailure } from "@/lib/mapSupport";
import { createMapPinElement, MAP_PIN_HEIGHT } from "@/lib/mapPinElement";
import { paintGrainlineMapColors } from "@/lib/grainlineMapStyle";
import { guardEmbeddedMapWheel } from "@/lib/mapWheelGuard";

type Props = {
  /** Coordinates already reduced to their public precision by the server. */
  displayLat: number;
  displayLng: number;
  label?: string;
  radiusMeters?: number | null;
  /** Show a pin even when a radius is present (defaults to false for privacy) */
  showPinWithRadius?: boolean;
  className?: string;
};

export default function MapCard({
  displayLat: lat,
  displayLng: lng,
  label,
  radiusMeters,
  showPinWithRadius = false,
  className,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [mapUnavailable, setMapUnavailable] = useState(false);
  const privacyRadiusMeters = typeof radiusMeters === "number" && radiusMeters > 0 ? radiusMeters : null;
  const hasPrivacyRadius = privacyRadiusMeters !== null;

  useEffect(() => {
    if (!containerRef.current) return;
    setMapUnavailable(false);

    if (!maplibreSupported(maplibregl)) {
      setMapUnavailable(true);
      return;
    }

    const displayLat = lat;
    const displayLng = lng;

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: "https://tiles.openfreemap.org/styles/liberty",
        center: [displayLng, displayLat],
        zoom: privacyRadiusMeters ? Math.max(9, 14 - Math.log2(privacyRadiusMeters / 100)) : 13,
        // Embedded cards sit inside a scrolling page: require a deliberate
        // two-finger gesture on touch, while desktop trackpads keep their
        // ordinary pan/zoom behavior without a Command-key detour.
        cooperativeGestures: window.matchMedia("(pointer: coarse)").matches,
      });
    } catch {
      setMapUnavailable(true);
      return;
    }

    paintGrainlineMapColors(map);

    watchInitialMapStyleFailure(map, () => setMapUnavailable(true));

    map.addControl(new maplibregl.NavigationControl(), "top-right");
    const releaseWheelGuard = guardEmbeddedMapWheel(map);

    // On a phone MapLibre opens the map credit as a wide pill over the
    // bottom of the map until the first drag. OSM's attribution guideline
    // lets it collapse after five seconds; the "i" button still opens it.
    let collapseCredit: ReturnType<typeof setTimeout> | undefined;
    map.once("load", () => {
      collapseCredit = setTimeout(() => {
        map.getContainer().querySelector(".maplibregl-compact-show")?.classList.remove("maplibregl-compact-show");
      }, 5000);
    });

    map.on("load", () => {
      if (hasPrivacyRadius) {
        const numPoints = 64;
        const coords: [number, number][] = [];
        for (let i = 0; i < numPoints; i++) {
          const angle = (i / numPoints) * 2 * Math.PI;
          const dx = (privacyRadiusMeters / 111320) * Math.cos(angle);
          const dy = (privacyRadiusMeters / (111320 * Math.cos((displayLat * Math.PI) / 180))) * Math.sin(angle);
          coords.push([displayLng + dy, displayLat + dx]);
        }
        coords.push(coords[0]);

        map.addSource("radius", {
          type: "geojson",
          data: {
            type: "Feature",
            geometry: { type: "Polygon", coordinates: [coords] },
            properties: {},
          },
        });

        map.addLayer({
          id: "radius-fill",
          type: "fill",
          source: "radius",
          paint: { "fill-color": "#1C1C1A", "fill-opacity": 0.08 },
        });

        map.addLayer({
          id: "radius-border",
          type: "line",
          source: "radius",
          paint: { "line-color": "#1C1C1A", "line-width": 1.5, "line-opacity": 0.4 },
        });
      }

      if (!hasPrivacyRadius || showPinWithRadius) {
        const marker = new maplibregl.Marker({ element: createMapPinElement(label || undefined), anchor: "bottom" })
          .setLngLat([displayLng, displayLat]);
        if (label) {
          // The popup makes the pin focusable, so expose it as a button.
          marker.getElement().setAttribute("role", "button");
          marker.setPopup(new maplibregl.Popup({ offset: MAP_PIN_HEIGHT }).setText(label));
        }
        marker.addTo(map);
      }
    });

    return () => {
      clearTimeout(collapseCredit);
      releaseWheelGuard();
      map.remove();
    };
  }, [lat, lng, privacyRadiusMeters, hasPrivacyRadius, showPinWithRadius, label]);

  const resolvedClassName = className ?? "h-48 w-full rounded-xl border border-neutral-200 overflow-hidden";
  if (mapUnavailable) {
    return (
      <MapFallback
        className={resolvedClassName}
        lat={hasPrivacyRadius ? null : lat}
        lng={hasPrivacyRadius ? null : lng}
        message={
          hasPrivacyRadius
            ? "Map preview is unavailable because WebGL is disabled or unsupported. Exact pickup details are private."
            : "Map preview is unavailable because WebGL is disabled or unsupported."
        }
      />
    );
  }

  return (
    <div
      ref={containerRef}
      role="application"
      aria-label={label ? `Map showing ${label}` : "Map preview"}
      className={resolvedClassName}
    />
  );
}
