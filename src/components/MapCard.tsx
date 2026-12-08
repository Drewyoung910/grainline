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

// A map that failed shows its fallback in place of the map element. New
// coordinates or an explicit Retry start a fresh card (key), with an
// attached element instead of staying on the fallback.
export default function MapCard(props: Props) {
  const [attempt, setAttempt] = useState(0);
  const key = [props.displayLat, props.displayLng, props.radiusMeters ?? "", props.showPinWithRadius ? 1 : 0, props.label ?? ""].join("|");
  return <MapCardView key={`${key}|${attempt}`} {...props} onRetry={() => setAttempt(value => value + 1)} />;
}

function MapCardView({
  displayLat: lat,
  displayLng: lng,
  label,
  radiusMeters,
  showPinWithRadius = false,
  className,
  onRetry,
}: Props & { onRetry: () => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [mapFailure, setMapFailure] = useState<"unsupported" | "load" | null>(null);
  const privacyRadiusMeters = typeof radiusMeters === "number" && radiusMeters > 0 ? radiusMeters : null;
  const hasPrivacyRadius = privacyRadiusMeters !== null;

  useEffect(() => {
    if (!containerRef.current) return;
    setMapFailure(null);

    if (!maplibreSupported(maplibregl)) {
      setMapFailure("unsupported");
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
      setMapFailure("load");
      return;
    }

    paintGrainlineMapColors(map);

    map.addControl(new maplibregl.NavigationControl(), "top-right");
    const releaseWheelGuard = guardEmbeddedMapWheel(map);
    let collapseCredit: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      stopWatching();
      clearTimeout(collapseCredit);
      releaseWheelGuard();
      map.remove();
    };

    // The style couldn't load: release the map now (its element is about to
    // be replaced by the fallback, so the effect's cleanup won't run).
    const stopWatching = watchInitialMapStyleFailure(map, () => {
      dispose();
      setMapFailure("load");
    });

    // On a phone MapLibre opens the map credit as a wide pill over the
    // bottom of the map until the first drag. OSM's attribution guideline
    // lets it collapse after five seconds; the "i" button still opens it.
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

    return dispose;
  }, [lat, lng, privacyRadiusMeters, hasPrivacyRadius, showPinWithRadius, label]);

  const resolvedClassName = className ?? "h-48 w-full rounded-xl border border-neutral-200 overflow-hidden";
  if (mapFailure) {
    return (
      <MapFallback
        className={resolvedClassName}
        lat={hasPrivacyRadius ? null : lat}
        lng={hasPrivacyRadius ? null : lng}
        onRetry={onRetry}
        message={`${mapFailure === "unsupported" ? "Interactive maps are not supported on this device." : "The map couldn't load right now. You can try again."}${hasPrivacyRadius ? " Exact pickup details are private." : ""}`}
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
