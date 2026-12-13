"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";
import { usePathname } from "next/navigation";
import { analyticsPath, analyticsRoute, analyticsUrl } from "@/lib/analyticsPath";

function withoutPrivateParts(event: BeforeSendEvent): BeforeSendEvent | null {
  const url = analyticsUrl(event.url);
  return url === null ? null : { ...event, url };
}

// Vercel Web Analytics: cookieless page-view counts, loaded from our own
// origin. It is not mounted on payment (cart, checkout) or staff pages; see
// docs/checkout-script-inventory.md.
export default function SiteAnalytics() {
  const pathname = usePathname();
  const path = pathname ? analyticsPath(pathname) : null;
  if (path === null) return null;
  // Name the page ourselves. Left to itself the package works out a route from
  // the address, and on pages without route params it uses the query string for
  // that. Its Next types omit these two props, but it applies them last.
  const named = { route: analyticsRoute(path), path };
  return <Analytics {...named} beforeSend={withoutPrivateParts} />;
}
