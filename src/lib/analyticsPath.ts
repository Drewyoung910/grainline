// What a page view or speed measurement may tell Vercel: the path, and only the
// part of it that names a page rather than a person's order, case or
// conversation.
const PAYMENT_OR_STAFF = /^\/(?:cart|checkout|admin)(?:\/|$)/;

/** The path to report, or null when the page must not be reported at all. */
export function analyticsPath(pathname: string): string | null {
  if (!pathname.startsWith("/") || PAYMENT_OR_STAFF.test(pathname)) return null;
  const segments = pathname.split("/").filter(Boolean);
  if (segments[0] === "messages") return "/messages";
  if (segments[0] === "account" || segments[0] === "dashboard") {
    return `/${segments.slice(0, 2).join("/")}`;
  }
  return pathname;
}

// Pages that differ only by which listing, shop or post they show are counted
// together under one route; the path still says which one it was.
const ONE_OF_MANY = new Set(["listing", "seller", "blog", "commission", "tag", "makers", "browse"]);

/** The route a reported path belongs to, for example /listing/[id]. */
export function analyticsRoute(path: string): string {
  const [section, item, ...rest] = path.split("/").filter(Boolean);
  if (!section || !item || !ONE_OF_MANY.has(section)) return path;
  return `/${[section, "[id]", ...rest].join("/")}`;
}

/** A page-view URL without its query string or hash, which can carry tokens. */
export function analyticsUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    const path = analyticsPath(url.pathname);
    return path === null ? null : `${url.origin}${path}`;
  } catch {
    return null;
  }
}

/**
 * The URL to report a speed measurement under, or null to drop it. A
 * measurement also names the slow element, whose id can repeat the record id
 * in the address, so pages about one order, case or conversation aren't
 * measured at all.
 */
export function speedUrl(rawUrl: string): string | null {
  const url = analyticsUrl(rawUrl);
  return url !== null && new URL(url).pathname === new URL(rawUrl).pathname ? url : null;
}
