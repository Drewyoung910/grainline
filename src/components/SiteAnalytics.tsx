"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { usePathname } from "next/navigation";
import { analyticsPath, analyticsRoute, analyticsUrl, speedUrl } from "@/lib/analyticsPath";

function withoutPrivateParts(event: BeforeSendEvent): BeforeSendEvent | null {
  const url = analyticsUrl(event.url);
  return url === null ? null : { ...event, url };
}

function measuredPagesOnly<T extends { url: string }>(event: T): T | null {
  const url = speedUrl(event.url);
  return url === null ? null : { ...event, url };
}

// Vercel Web Analytics (page views) and Speed Insights (how fast pages load
// and respond). Both are cookieless and load from our own origin. Neither
// loads on payment (cart, checkout) or staff pages; see
// docs/checkout-script-inventory.md.
export default function SiteAnalytics() {
  const pathname = usePathname();
  const path = pathname ? analyticsPath(pathname) : null;
  const route = path === null ? null : analyticsRoute(path);
  // Name the page ourselves. Left to themselves the packages work out a route
  // from the address, and on pages without route params they use the query
  // string for that. Their Next types omit these props, but apply them last.
  const view = { route, path };
  // Speed Insights stays mounted: remounting it would leave its route stuck on
  // the page before the cart. With no route it doesn't load its script.
  const speed = { route };
  return (
    <>
      {path !== null && <Analytics {...view} beforeSend={withoutPrivateParts} />}
      <SpeedInsights {...speed} beforeSend={measuredPagesOnly} />
    </>
  );
}
