// New routes, dynamic names and the listing page (Buy Now) are excluded by default.
const PUBLIC_PAGES = new Set([
  "/", "/browse", "/blog", "/about", "/why-grainline", "/why-sell-on-grainline",
  "/seller-handbook", "/become-a-maker",
]);

export const ANALYTICS_ORIGIN = "https://thegrainline.com";

export function analyticsPath(pathname: string): string | null {
  return PUBLIC_PAGES.has(pathname) ? pathname : null;
}

// Exact match also rejects credentials, previews, URL normalization, and empty ? or #.
export function analyticsUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== "string" || !rawUrl.startsWith(ANALYTICS_ORIGIN)) return null;
  return analyticsPath(rawUrl.slice(ANALYTICS_ORIGIN.length)) ? rawUrl : null;
}
