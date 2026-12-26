// src/components/AllSellersMap.tsx
"use client";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import * as maplibregl from "@/lib/maplibreClient";
import { nearestMakerPoints } from "@/lib/makerMapPoints";
import { publicSellerPath } from "@/lib/publicPaths";
import MapFallback from "@/components/MapFallback";
import { maplibreSupported, watchInitialMapStyleFailure } from "@/lib/mapSupport";
import { createMapPinElement, MAP_PIN_HEIGHT, MAP_PIN_WIDTH } from "@/lib/mapPinElement";
import MakerMapCard from "@/components/MakerMapCard";
import type { MakerMapCardCache } from "@/lib/makerMapCards";
import { formatCityState } from "@/lib/locationDisplay";
import { paintGrainlineMapColors } from "@/lib/grainlineMapStyle";

type Point = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  city: string | null;
  state: string | null;
};

type Props = {
  points: Point[];
  cardCache?: MakerMapCardCache;
  initialCenter?: { lat: number; lng: number } | null;
  initialZoom?: number;
  mobileInitialZoom?: number;
  height?: CSSProperties["height"];
  embedded?: boolean;
  /** Ids of every maker inside the current view (clustered ones included),
   * nearest the middle first. Null until the map opens, including on failure. */
  onVisiblePointsChange?: (ids: string[] | null) => void;
  /** The maker whose list card is hovered or focused; its pin stands out. */
  highlightedId?: string | null;
  /** Bump to bring every maker back into view. */
  showAllRequest?: number;
};

function boundsAround(points: Point[]) {
  const bounds = new maplibregl.LngLatBounds();
  for (const point of points) bounds.extend([point.lng, point.lat]);
  return bounds;
}

// MapLibre owns the marker's own transform (its position), so the pin drawing
// inside it is what grows.
function setPinHighlighted(marker: maplibregl.Marker, highlighted: boolean) {
  const element = marker.getElement();
  element.style.zIndex = highlighted ? "2" : "";
  const graphic = element.firstElementChild as SVGElement | null;
  if (!graphic) return;
  graphic.style.transition = "scale 160ms ease-out";
  graphic.style.transformOrigin = "50% 100%";
  graphic.style.scale = highlighted ? "1.28" : "";
}

export default function AllSellersMap({
  points,
  cardCache: sharedCards,
  initialCenter,
  initialZoom = 3,
  mobileInitialZoom,
  height = 520,
  embedded = false,
  onVisiblePointsChange,
  highlightedId = null,
  showAllRequest = 0,
}: Props) {
  const summaryId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const [mapFailure, setMapFailure] = useState<"unsupported" | "load" | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Pins drop in the first time each maker appears on screen. Marker instances
  // are retained across source and viewport updates so the drop is not cut off
  // by a resize/moveend rebuild. Pins created while the map is still off screen
  // keep their paused drop until it scrolls into view.
  const droppedPinIdsRef = useRef(new Set<string>());
  const pendingDropIdsRef = useRef(new Set<string>());

  // Pin drops wait until the map is on screen (the homepage map starts below
  // the fold); CSS keeps them paused until this attribute appears.
  useEffect(() => {
    const element = containerRef.current;
    if (!element || mapFailure) return;
    if (typeof IntersectionObserver === "undefined") {
      element.setAttribute("data-pins-visible", "");
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        element.setAttribute("data-pins-visible", "");
        for (const id of pendingDropIdsRef.current) droppedPinIdsRef.current.add(id);
        pendingDropIdsRef.current.clear();
        observer.disconnect();
      }
    }, { threshold: 0.25 });
    observer.observe(element);
    return () => observer.disconnect();
  }, [mapFailure]);
  const cardCache = useMemo<MakerMapCardCache>(() => sharedCards ?? new Map(), [sharedCards]);
  // Pin selected for the maker-card overlay (rendered OUTSIDE maplibre,
  // pinned to the map container corner, so it can never be clipped).
  const [selectedPin, setSelectedPin] = useState<{
    id: string;
    name: string;
    city: string | null;
    state: string | null;
  } | null>(null);

  // Read through a ref so a new callback never rebuilds the map.
  const visibleChangeRef = useRef(onVisiblePointsChange);
  useEffect(() => {
    visibleChangeRef.current = onVisiblePointsChange;
  });
  const mapRef = useRef<maplibregl.Map | null>(null);
  const highlightedIdRef = useRef<string | null>(highlightedId);
  const markersRef = useRef<Map<string, maplibregl.Marker> | null>(null);

  useEffect(() => {
    highlightedIdRef.current = highlightedId;
    markersRef.current?.forEach((marker, id) => setPinHighlighted(marker, id === highlightedId));
  }, [highlightedId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!showAllRequest || !map || points.length === 0) return;
    map.fitBounds(boundsAround(points), { padding: 60, maxZoom: 9 });
  }, [showAllRequest, points]);

  useEffect(() => {
    if (!containerRef.current) return;
    visibleChangeRef.current?.(null);
    setMapFailure(null);
    setSelectedPin(null);
    if (!maplibreSupported(maplibregl)) {
      setMapFailure("unsupported");
      return;
    }

    const center: [number, number] = initialCenter
      ? [initialCenter.lng, initialCenter.lat]
      : [-96, 38];
    const isNarrowViewport = window.matchMedia("(max-width: 640px)").matches;
    const resolvedInitialZoom =
      !initialCenter && isNarrowViewport && mobileInitialZoom != null
        ? mobileInitialZoom
        : initialZoom;

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: "https://tiles.openfreemap.org/styles/liberty",
        center,
        zoom: resolvedInitialZoom,
        // Drew's R19: on desktop the wheel zooms embedded maps at once, with
        // no click or Command/Ctrl first. On a touch-primary phone a
        // one-finger swipe over an embedded map keeps scrolling the page.
        // The dedicated full-page map stays immediate everywhere.
        cooperativeGestures: embedded && window.matchMedia("(pointer: coarse)").matches,
      });
    } catch {
      setMapFailure("load");
      return;
    }

    mapRef.current = map;
    paintGrainlineMapColors(map);

    map.addControl(new maplibregl.NavigationControl(), "top-right");
    // On a phone MapLibre opens the map credit as a wide pill over the
    // bottom of the map until the first drag. OSM's attribution guideline
    // lets it collapse after five seconds; the "i" button still opens it.
    let collapseCredit: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    map.once("load", () => {
      collapseCredit = setTimeout(() => {
        map.getContainer().querySelector(".maplibregl-compact-show")?.classList.remove("maplibregl-compact-show");
      }, 5000);
    });

    map.on("load", () => {
      // Open on the makers, not on two oceans and one cluster dot.
      if (!initialCenter && points.length > 0) {
        map.fitBounds(boundsAround(points), { padding: 60, maxZoom: 9, duration: 0 });
      }

      map.addSource("sellers", {
        type: "geojson",
        data: {
          type: "FeatureCollection",
          features: points.map((p) => ({
            type: "Feature" as const,
            geometry: { type: "Point" as const, coordinates: [p.lng, p.lat] },
            properties: { id: p.id, name: p.name, city: p.city, state: p.state },
          })),
        },
        cluster: true,
        clusterMaxZoom: 14,
        clusterRadius: 50,
      });

      map.addLayer({
        id: "clusters",
        type: "circle",
        source: "sellers",
        filter: ["has", "point_count"],
        paint: {
          "circle-color": "#2C1F1A",
          "circle-radius": ["step", ["get", "point_count"], 20, 10, 30, 30, 40],
          "circle-stroke-width": 2,
          "circle-stroke-color": "#F7F5F0",
        },
      });

      map.addLayer({
        id: "cluster-count",
        type: "symbol",
        source: "sellers",
        filter: ["has", "point_count"],
        // OpenFreeMap's "liberty" style only serves Noto Sans glyphs; without
        // an explicit font MapLibre requests its Open Sans default and 404s.
        layout: { "text-field": "{point_count_abbreviated}", "text-font": ["Noto Sans Regular"], "text-size": 12 },
        paint: { "text-color": "#ffffff" },
      });

      // v5 Promise API — NOT callback style
      map.on("click", "clusters", async (e) => {
        const features = map.queryRenderedFeatures(e.point, { layers: ["clusters"] });
        if (!features.length) return;
        const clusterId = features[0].properties?.cluster_id as number;
        const source = map.getSource("sellers") as maplibregl.GeoJSONSource;
        try {
          const zoom = await source.getClusterExpansionZoom(clusterId);
          if (disposed) return;
          const coords = (features[0].geometry as GeoJSON.Point).coordinates as [number, number];
          // Land just beyond the first expansion boundary. At the exact
          // boundary MapLibre can remove the cluster a frame before its leaf
          // features are queryable, leaving a temporarily empty map until the
          // visitor zooms again.
          map.once("idle", updateMarkers);
          map.easeTo({ center: coords, zoom: Math.min(zoom + 0.35, map.getMaxZoom()) });
        } catch {
          // ignore
        }
      });

      map.on("mouseenter", "clusters", () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", "clusters", () => { map.getCanvas().style.cursor = ""; });
    });

    // Clicking the map background (not a pin) dismisses the maker card.
    map.on("click", () => setSelectedPin(null));

    const markers = new Map<string, maplibregl.Marker>();
    markersRef.current = markers;

    const reportVisiblePoints = () => {
      const report = visibleChangeRef.current;
      if (!report || disposed) return;
      report(nearestMakerPoints(points, map.getCenter(), map.getBounds()).map(point => point.id));
    };
    // Resize can fire moveend even when the initial style will never load.
    // Keep the list independent of the viewport until the map is usable.
    map.on("load", () => {
      if (disposed) return;
      reportVisiblePoints();
      map.on("moveend", reportVisiblePoints);
    });

    // map.resize() can fire moveend before the load handler adds the source;
    // isSourceLoaded() on a missing source logs "There is no tile manager".
    const sellersSourceReady = () =>
      Boolean(map.getSource("sellers")) && map.isSourceLoaded("sellers");

    function updatePinTabStops() {
      if (!markers.size) return;
      // Source tiles extend beyond the map. Project the marker's wrapped
      // position and keep even partially visible bottom-anchored pins reachable.
      const { clientWidth, clientHeight } = map.getContainer();
      for (const marker of markers.values()) {
        const { x, y } = map.project(marker.getLngLat());
        const visible = clientWidth > 0 && clientHeight > 0
          && x > -MAP_PIN_WIDTH / 2 && x < clientWidth + MAP_PIN_WIDTH / 2
          && y > 0 && y < clientHeight + MAP_PIN_HEIGHT;
        const markerEl = marker.getElement();
        if (markerEl.tabIndex === (visible ? 0 : -1)) continue;
        if (visible) markerEl.setAttribute("tabindex", "0");
        else markerEl.setAttribute("tabindex", "-1");
      }
    }

    function updateMarkers() {
      if (!sellersSourceReady()) return updatePinTabStops();

      const features = map.querySourceFeatures("sellers", {
        filter: ["!", ["has", "point_count"]],
      });

      // Deduplicate by feature id since querySourceFeatures can return duplicates across tiles
      const seen = new Set<string>();
      const pinsVisible = containerRef.current?.hasAttribute("data-pins-visible") ?? false;
      let dropOrder = 0;
      for (const feature of features) {
        const id = feature.properties?.id as string;
        if (!id || seen.has(id)) continue;
        seen.add(id);

        const coords = (feature.geometry as GeoJSON.Point).coordinates as [number, number];
        const existingMarker = markers.get(id);
        if (existingMarker) {
          existingMarker.setLngLat(coords);
          continue;
        }
        const props = feature.properties as Record<string, unknown> | null;
        const nameText = typeof props?.name === "string" ? props.name : "";
        const cityText = typeof props?.city === "string" ? props.city : null;
        const stateText = typeof props?.state === "string" ? props.state : null;

        // No maplibre popup — pin click opens the MakerMapCard overlay,
        // which lives outside the map canvas and can't be clipped by it.
        const selectPin = () => setSelectedPin({ id, name: nameText, city: cityText, state: stateText });
        const pinElement = createMapPinElement();
        if (!droppedPinIdsRef.current.has(id)) {
          if (pinsVisible) droppedPinIdsRef.current.add(id);
          else pendingDropIdsRef.current.add(id);
          const pinGraphic = pinElement.firstElementChild as SVGElement | null;
          if (pinGraphic) {
            pinGraphic.classList.add("map-pin-drop");
            pinGraphic.style.animationDelay = `${Math.min(dropOrder, 12) * 70}ms`;
            dropOrder += 1;
          }
        }
        const marker = new maplibregl.Marker({ element: pinElement, anchor: "bottom" })
          .setLngLat(coords)
          .addTo(map);
        const markerEl = marker.getElement();
        markerEl.style.cursor = "pointer";
        markerEl.setAttribute("role", "button");
        markerEl.setAttribute("aria-label", `Show maker details for ${nameText || "maker"}`);
        markerEl.addEventListener("click", (ev) => {
          ev.stopPropagation();
          selectPin();
        });
        markerEl.addEventListener("keydown", (ev) => {
          if (ev.key !== "Enter" && ev.key !== " ") return;
          ev.preventDefault();
          ev.stopPropagation();
          selectPin();
        });

        markers.set(id, marker);
        if (id === highlightedIdRef.current) setPinHighlighted(marker, true);
      }

      // A pin that left the rendered source should disappear, but pins that
      // remain visible keep their DOM node, focus state, and in-flight drop.
      for (const [id, marker] of markers) {
        if (seen.has(id)) continue;
        marker.remove();
        markers.delete(id);
      }
      updatePinTabStops();
    }

    // Update markers when source data loads or viewport changes
    map.on("sourcedata", (e) => {
      if (e.sourceId === "sellers" && sellersSourceReady()) {
        updateMarkers();
      }
    });
    map.on("moveend", updateMarkers);

    // Watch the container for size changes and force the map to resize.
    // This fixes the "blank map on first paint" race where the container's
    // layout isn't fully settled when Maplibre initializes.
    const ro = new ResizeObserver(() => {
      try { map.resize(); } catch { /* map may be already removed */ }
    });
    if (containerRef.current) ro.observe(containerRef.current);

    // Also kick the map after the next frame and again after a beat, so even
    // if ResizeObserver doesn't fire (no size change), the canvas gets a
    // forced re-render after parent layout finishes.
    const raf = requestAnimationFrame(() => {
      try { map.resize(); } catch { /* ignore */ }
    });
    const settle = setTimeout(() => {
      try { map.resize(); } catch { /* ignore */ }
    }, 250);

    // Dispose at the fatal transition, not only on dependency/unmount cleanup.
    // Retain the empty container so Retry and changed points can attach a map.
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      stopWatching();
      ro.disconnect();
      cancelAnimationFrame(raf);
      clearTimeout(settle);
      clearTimeout(collapseCredit);
      markers.forEach((marker) => marker.remove());
      markers.clear();
      markersRef.current = null;
      mapRef.current = null;
      map.remove();
    };
    const stopWatching = watchInitialMapStyleFailure(map, () => {
      dispose();
      setSelectedPin(null);
      setMapFailure("load");
    });
    return dispose;
  }, [points, initialCenter, initialZoom, mobileInitialZoom, embedded, attempt]);

  return (
    <>
      <div className="relative h-full" style={{ height, width: "100%" }}>
        <div
          ref={containerRef}
          hidden={mapFailure !== null}
          role="application"
          aria-label="Map of Grainline makers"
          aria-describedby={summaryId}
          style={{ height: "100%", width: "100%" }}
        />
        {mapFailure && <MapFallback
          className="h-full w-full rounded-xl border border-neutral-200"
          message={mapFailure === "unsupported" ? "Interactive maps are not supported on this device." : "The map couldn't load right now. You can retry or visit a maker below."}
          onRetry={() => setAttempt(value => value + 1)}
          lat={initialCenter?.lat ?? points[0]?.lat}
          lng={initialCenter?.lng ?? points[0]?.lng}
          links={points.slice(0, 8).map(point => ({ href: publicSellerPath(point.id, point.name), label: point.name }))}
        />}
        {!mapFailure && selectedPin && (
          <div className="absolute inset-x-3 bottom-3 z-10 sm:inset-x-auto sm:left-3 sm:w-64">
            <MakerMapCard
              key={selectedPin.id}
              sellerId={selectedPin.id}
              fallbackName={selectedPin.name}
              fallbackCity={selectedPin.city}
              fallbackState={selectedPin.state}
              cache={cardCache}
              onClose={() => {
                // Panning can replace a marker or move it out of view while
                // the card stays open. Use the current pin or the map itself.
                const pin = markersRef.current?.get(selectedPin.id)?.getElement();
                const target = pin?.isConnected && pin.tabIndex >= 0 ? pin : mapRef.current?.getCanvas();
                target?.focus({ preventScroll: true });
                setSelectedPin(null);
              }}
            />
          </div>
        )}
      </div>
      <ul id={summaryId} className="sr-only">
        {points.slice(0, 12).map((point) => {
          const location = formatCityState(point.city, point.state);
          return (
            <li key={point.id}>
              {point.name}
              {location ? ` in ${location}` : ""}
            </li>
          );
        })}
      </ul>
    </>
  );
}
