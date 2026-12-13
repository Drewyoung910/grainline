"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/react";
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
  const search = useSearchParams();
  if (choice !== "on" || !path || !analyticsPath(path) || search?.size ||
      currentPage() !== ANALYTICS_ORIGIN + path) return null;

  // Explicit route disables SDK auto-tracking. Never derive route names from query keys.
  return <Analytics route={path} path={path} beforeSend={beforeSend} />;
}

export default function SiteAnalytics() {
  if (process.env.NEXT_PUBLIC_SITE_ANALYTICS_ENABLED !== "true") return null;
  return <OptionalPageViews />;
}
