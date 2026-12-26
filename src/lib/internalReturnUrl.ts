import { resolveCheckoutReceipt } from "./checkoutSuccessState.ts";
import { APP_BASE_URL } from "./appBaseUrl.ts";

const DEFAULT_APP_URL = APP_BASE_URL;

function firstQueryValue(value: string | string[] | null | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

function unsafeInternalPathPrefix(value: string) {
  if (CONTROL_CHAR_PATTERN.test(value)) return true;

  // Decode the complete pathname. A fixed cut can split a percent-encoded
  // character in a valid public tag and send the shopper back to home.
  let pathPrefix = value.split(/[?#]/, 1)[0] ?? "";
  for (let pass = 0; pass < 3; pass += 1) {
    if (pathPrefix.startsWith("//") || pathPrefix.startsWith("/\\")) return true;
    if (CONTROL_CHAR_PATTERN.test(pathPrefix)) return true;

    let decoded;
    try {
      decoded = decodeURIComponent(pathPrefix);
    } catch {
      return true;
    }
    if (decoded === pathPrefix) return false;
    pathPrefix = decoded;
  }

  return pathPrefix.startsWith("//") || pathPrefix.startsWith("/\\") || CONTROL_CHAR_PATTERN.test(pathPrefix);
}

export function safeInternalPath(
  returnUrl: string | string[] | null | undefined,
  fallback = "/",
): string {
  const value = firstQueryValue(returnUrl);
  if (
    !value ||
    !value.startsWith("/") ||
    unsafeInternalPathPrefix(value)
  ) {
    return fallback;
  }

  try {
    const parsed = new URL(value, "https://thegrainline.com");
    if (
      parsed.origin !== "https://thegrainline.com" ||
      unsafeInternalPathPrefix(parsed.pathname)
    ) {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

// Apply only at the authentication boundary. In-app map and listing links
// still need the distance filter. Sign-up can nest a terms redirect.
export function authReturnPath(
  value: string | string[] | null | undefined,
  fallback: string,
  depth = 0,
): string {
  const path = safeInternalPath(value, fallback);
  const parsed = new URL(path, "https://thegrainline.com");
  if (parsed.pathname === "/checkout/success" || parsed.pathname === "/checkout/success/") {
    const receipt = resolveCheckoutReceipt({
      session_id: parsed.searchParams.getAll("session_id"),
      session_ids: parsed.searchParams.getAll("session_ids"),
      partial: parsed.searchParams.getAll("partial"),
    });
    return receipt?.path ?? "/account/orders";
  }
  for (const field of [
    "lat", "lng", "radius", "near",
    "session_id", "session_ids", "client_secret", "payment_intent_client_secret", "setup_intent_client_secret",
  ]) {
    if (parsed.searchParams.has(field)) parsed.searchParams.delete(field);
  }
  const nested = parsed.searchParams.get("redirect_url");
  if (nested !== null) {
    if (depth >= 2) parsed.searchParams.delete("redirect_url");
    else parsed.searchParams.set("redirect_url", authReturnPath(nested, "/", depth + 1));
  }
  return parsed.pathname + parsed.search + parsed.hash;
}

export function signInPathForRedirect(returnUrl: string | string[] | null | undefined, fallback = "/") {
  const safePath = authReturnPath(returnUrl, fallback);
  return `/sign-in?redirect_url=${encodeURIComponent(safePath)}`;
}

export function signUpPathForRedirect(returnUrl: string | string[] | null | undefined, fallback = "/") {
  const safePath = authReturnPath(returnUrl, fallback);
  return `/sign-up?redirect_url=${encodeURIComponent(safePath)}`;
}

export function acceptTermsPathForRedirect(returnUrl: string | string[] | null | undefined, fallback = "/") {
  const safePath = authReturnPath(returnUrl, fallback);
  if (safePath === "/accept-terms" || safePath.startsWith("/accept-terms?")) {
    return safePath;
  }
  return `/accept-terms?redirect_url=${encodeURIComponent(safePath)}`;
}

export function safeInternalReturnUrl(
  returnUrl: string | null | undefined,
  appUrl = DEFAULT_APP_URL,
): string | null {
  if (
    !returnUrl ||
    !returnUrl.startsWith("/") ||
    unsafeInternalPathPrefix(returnUrl)
  ) {
    return null;
  }

  try {
    const appOrigin = new URL(appUrl).origin;
    const parsed = new URL(returnUrl, appOrigin);
    if (parsed.origin !== appOrigin || unsafeInternalPathPrefix(parsed.pathname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}
