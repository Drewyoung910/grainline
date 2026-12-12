"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";
import { usePathname } from "next/navigation";
import { analyticsPath, analyticsUrl } from "@/lib/analyticsPath";

function withoutPrivateParts(event: BeforeSendEvent): BeforeSendEvent | null {
  const url = analyticsUrl(event.url);
  return url === null ? null : { ...event, url };
}

// Vercel Web Analytics: cookieless page-view counts, loaded from our own
// origin. It is not mounted on payment (cart, checkout) or staff pages; see
// docs/checkout-script-inventory.md.
export default function SiteAnalytics() {
  const pathname = usePathname();
  if (!pathname || analyticsPath(pathname) === null) return null;
  return <Analytics beforeSend={withoutPrivateParts} />;
}
