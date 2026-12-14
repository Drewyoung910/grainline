"use client";

import { useEffect } from "react";
import { inject, pageview, type BeforeSendEvent } from "@vercel/analytics";
import { usePathname, useSearchParams } from "next/navigation";
import { analyticsPath, analyticsUrl, ANALYTICS_ORIGIN } from "@/lib/analyticsPath";
import { analyticsChoice, useAnalyticsChoice } from "@/lib/analyticsPreference";

function currentPage() {
  if (analyticsChoice() !== "on") return null;
  // The provider can collect the document referrer independently of the event URL.
  if (document.referrer && document.referrer !== ANALYTICS_ORIGIN + "/") return null;
  return analyticsUrl(window.location.href);
}

// The injected script can survive a client navigation. Check again when it sends,
// including after a withdrawal in another tab. Do not forward custom event fields.
function beforeSend(event: BeforeSendEvent): BeforeSendEvent | null {
  if (event.type !== "pageview") return null;
  const url = currentPage();
  return url && url === event.url ? { type: "pageview", url } : null;
}

function OptionalPageViews() {
  const choice = useAnalyticsChoice();
  const path = usePathname();
  const filtered = Boolean(useSearchParams()?.size);
  useEffect(() => {
    // The browser can move or permission can change between render and the
    // SDK effects. Check both right before loading anything or queuing a view.
    if (choice !== "on" || !path || filtered || !analyticsPath(path)
      || currentPage() !== ANALYTICS_ORIGIN + path) return;
    inject({ disableAutoTrack: true, beforeSend, scriptSrc: "/_vercel/insights/script.js" });
    pageview({ route: path, path });
  }, [choice, path, filtered]);
  return null;
}

export default function SiteAnalytics() {
  if (process.env.NEXT_PUBLIC_SITE_ANALYTICS_ENABLED !== "true") return null;
  return <OptionalPageViews />;
}
