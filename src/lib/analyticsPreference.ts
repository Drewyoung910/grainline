"use client";

import { useSyncExternalStore } from "react";
import { ANALYTICS_ORIGIN } from "@/lib/analyticsPath";

// A new purpose or provider needs its own choice. Absence of this key means off.
const KEY = "grainline:vercel-pageviews:v1";
const CHANGE = "grainline:pageview-choice";
let failedWithdrawal = false;

type Choice = "on" | "off" | "gpc" | "unavailable" | "disabled" | "loading";

export function analyticsChoice(): Choice {
  if (typeof window === "undefined") return "loading";
  if (process.env.NEXT_PUBLIC_SITE_ANALYTICS_ENABLED !== "true" ||
      window.location.origin !== ANALYTICS_ORIGIN) return "disabled";
  try {
    const browser = window.navigator as Navigator & { globalPrivacyControl?: boolean };
    if (browser.globalPrivacyControl === true) return "gpc";
    if (failedWithdrawal) return "unavailable";
    return window.localStorage.getItem(KEY) === "allow" ? "on" : "off";
  } catch {
    return "unavailable";
  }
}

function clearPermission() {
  // Keep counting paused in this tab until removal is confirmed.
  failedWithdrawal = true;
  try {
    window.localStorage.removeItem(KEY);
    failedWithdrawal = window.localStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
  return !failedWithdrawal;
}

export function setAnalyticsChoice(allow: boolean): boolean {
  if (allow && analyticsChoice() !== "off") return false;
  try {
    if (!allow) return clearPermission();
    window.localStorage.setItem(KEY, "allow");
    return window.localStorage.getItem(KEY) === "allow";
  } catch {
    // The grant might have been stored before the verification read failed.
    clearPermission();
    return false;
  } finally {
    window.dispatchEvent(new Event(CHANGE));
  }
}

function subscribe(update: () => void) {
  const events = ["storage", "pageshow", CHANGE];
  for (const event of events) window.addEventListener(event, update);
  return () => {
    for (const event of events) window.removeEventListener(event, update);
  };
}

// Only the Privacy page needs to check for a past choice while counting is off.
function hasSavedPermission() {
  try {
    return window.localStorage.getItem(KEY) === "allow";
  } catch {
    return false;
  }
}

export function useSavedAnalyticsPermission() {
  return useSyncExternalStore(subscribe, hasSavedPermission, () => false);
}

export function useAnalyticsChoice() {
  return useSyncExternalStore(subscribe, analyticsChoice, () => "loading" as const);
}
