"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type ApproximatePoint = { lat: string; lng: string };

// Browser geolocation cannot be aborted. Own each callback so a timeout,
// explicit cancel, navigation, pagehide, or unmount also retires its answer.
export function useApproximateLocation(onPoint: (point: ApproximatePoint) => void) {
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const pending = useRef<{ timer: number } | null>(null);

  const invalidate = useCallback(() => {
    if (pending.current !== null) window.clearTimeout(pending.current.timer);
    pending.current = null;
  }, []);

  const resetLocation = useCallback(() => {
    invalidate();
    setLocating(false);
    setGeoError(null);
  }, [invalidate]);

  useEffect(() => {
    // Same-document Back and Forward can return to the original URL
    // before a permission answer arrives, without a pagehide.
    const onHistory = () => {
      if (pending.current) resetLocation();
    };
    window.addEventListener("popstate", onHistory);
    window.addEventListener("pagehide", resetLocation);
    return () => {
      window.removeEventListener("popstate", onHistory);
      window.removeEventListener("pagehide", resetLocation);
      invalidate();
    };
  }, [invalidate, resetLocation]);

  function detectLocation() {
    if (pending.current !== null) return;
    const source = window.location.href;
    setGeoError(null);
    setLocating(true);

    function finish(error?: string) {
      if (pending.current !== request) return false;
      resetLocation();
      if (window.location.href !== source) return false;
      if (error) setGeoError(error);
      return true;
    }

    const timeout = "Location request timed out. Try again or browse without it.";
    const request = { timer: window.setTimeout(() => finish(timeout), 15_000) };
    pending.current = request;
    try {
      if (!navigator.geolocation) {
        finish("Location is not available in this browser.");
        return;
      }
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          if (
            !Number.isFinite(coords.latitude)
            || Math.abs(coords.latitude) > 90
            || !Number.isFinite(coords.longitude)
            || Math.abs(coords.longitude) > 180
          ) {
            finish("Could not detect your location. Try again.");
            return;
          }
          if (!finish()) return;
          onPoint({
            lat: coords.latitude.toFixed(2),
            lng: coords.longitude.toFixed(2),
          });
        },
        (error) => finish(
          error.code === error.PERMISSION_DENIED
            ? "Location permission was denied."
            : error.code === error.TIMEOUT
              ? timeout
              : "Could not detect your location. Try again.",
        ),
        { enableHighAccuracy: false, timeout: 8_000 },
      );
    } catch {
      finish("Location is not available in this browser.");
    }
  }

  return { locating, geoError, detectLocation, resetLocation };
}
