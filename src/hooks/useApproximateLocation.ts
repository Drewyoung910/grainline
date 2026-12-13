"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Point = { lat: string; lng: string };

// The browser's timeout doesn't cover time waiting for permission. Invalidate
// the callback as well as the spinner when a visitor leaves or tries again.
export function useApproximateLocation(onPoint: (point: Point) => void, scope = "") {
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
    resetLocation();
    window.addEventListener("pagehide", resetLocation);
    return () => {
      window.removeEventListener("pagehide", resetLocation);
      invalidate();
    };
  }, [scope, invalidate, resetLocation]);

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
    const request = { timer: window.setTimeout(() => finish(timeout), 15000) };
    pending.current = request;
    try {
      if (!navigator.geolocation) {
        finish("Location is not available in this browser.");
        return;
      }
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          if (!finish()) return;
          onPoint({ lat: coords.latitude.toFixed(2), lng: coords.longitude.toFixed(2) });
        },
        (error) => finish(error.code === error.PERMISSION_DENIED
          ? "Location permission was denied."
          : error.code === error.TIMEOUT ? timeout : "Could not detect your location. Try again."),
        { enableHighAccuracy: false, timeout: 8000 },
      );
    } catch {
      finish("Location is not available in this browser.");
    }
  }

  return { locating, geoError, detectLocation, resetLocation };
}
