// src/middleware.ts
import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import * as Sentry from "@sentry/nextjs";
import { NextResponse } from "next/server";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { ADMIN_PIN_COOKIE_NAME, verifyAdminPinCookieValue } from "@/lib/adminPin";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import { verifyCronRequest } from "@/lib/cronAuth";
import { signInPathForRedirect } from "@/lib/internalReturnUrl";
import { normalizeRequestId, requestHeadersWithRequestId, REQUEST_ID_HEADER } from "@/lib/requestId";
import { shouldRequireTermsAcceptance } from "@/lib/termsAcceptance";
import { getCachedAccountStateForMiddleware } from "@/lib/accountStateCache";
import { privateResponse } from "@/lib/privateResponse";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { searchParamsContainNullByte } from "@/lib/searchQueryState";

const isPublic = createRouteMatcher([
  "/",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/browse(.*)",
  "/tag(.*)",             // listing tag landing pages — public SEO/discovery
  "/listing(.*)",
  "/seller/map",          // legacy singular map route — redirects to /map
  "/seller/((?!payouts|map)[^/]+)",          // public seller profiles
  "/seller/((?!payouts|map)[^/]+)/shop(.*)", // public seller shops
  "/seller/((?!payouts|map)[^/]+)/customer-photos(.*)", // public customer photos pages
  "/sellers(.*)",         // sellers directory
  "/makers(.*)",          // city-level makers pages — public
  "/blog(.*)",            // blog — public viewing; writing/commenting handled in API routes
  "/map(.*)",             // all-sellers map — public
  "/terms",               // Terms of Service — public legal page
  "/privacy",             // Privacy Policy — public legal page
  "/legal/data-request",   // Privacy/account data request — public legal page
  "/not-available",       // geo-block landing page — no auth needed
  "/monitoring",          // Sentry client-event tunnel — no Clerk session
  "/about",               // About page — public
  "/support",             // Support request form — no auth needed
  "/security",            // Security disclosure policy — no auth needed
  "/.well-known/security.txt", // Security disclosure metadata — no auth needed
  "/become-a-maker",      // public entry that redirects signed-in makers to dashboard and signed-out users to sign-up
  "/seller-handbook",     // public seller handbook — SEO/recruitment content
  "/help(.*)",            // public buyer-facing help pages
  "/why-grainline",       // public buyer recruitment landing
  "/why-sell-on-grainline", // public seller recruitment landing
  "/cart(.*)",            // anonymous cart page; server cart APIs still enforce auth/account state
  "/accept-terms(.*)",    // full-page terms gate; page redirects signed-out users to sign-in
  "/unsubscribe",         // Email unsubscribe landing — CAN-SPAM compliance
  "/accessibility",       // Accessibility statement — ADA compliance
  "/opengraph-image(.*)", // generated root social preview image — public crawler asset
  "/account/deleted",     // terminal account deletion page after Clerk sign-out
  "/api/clerk/webhook",    // Clerk webhook — called by Clerk servers, no Clerk session
  "/api/stripe/webhook",   // Stripe webhook — called by Stripe servers, no Clerk session
  "/api/stripe/webhook/connect", // Stripe classic Connect webhook — distinct signing secret
  "/api/stripe/webhook/v2", // Stripe Connect v2 thin webhook — separate destination/signing secret
  "/api/resend/webhook",   // Resend webhook — called by Resend servers, no Clerk session
  "/api/email/unsubscribe", // One-click email unsubscribe — called by mail providers, no Clerk session
  "/api/me",
  "/api/reviews(.*)",     // GET/PATCH/POST/DELETE reviews (public read)
  "/api/blog(.*)",        // blog API — public GET; POST auth handled in route
  "/api/search(.*)",      // search suggestions + popular tags — public
  "/api/address/autocomplete", // address lookup proxy — public, IP-rate-limited in route
  "/api/cart",              // cart count — auth handled in route (returns 401)
  "/api/notifications",     // notification count — auth handled in route (returns 401)
  "/api/follow(.*)",      // GET follow status — auth optional; POST/DELETE handled in route
  "/commission",          // Commission Room board — public
  "/commission/((?!new)[^/]+)", // Commission request detail — public (excludes /new)
  "/api/csp-report",           // CSP violation reports — no auth needed
  "/api/newsletter(.*)",       // newsletter signup/confirmation — no auth needed
  "/api/support",              // support request form — no auth needed
  "/api/legal/data-request",   // data/privacy request form — no auth needed
  "/api/listings/([^/]+)/view",   // listing view tracking — fire-and-forget analytics
  "/api/listings/([^/]+)/click",  // listing click tracking — fire-and-forget analytics
  "/api/seller/([^/]+)/view",     // seller profile view tracking — fire-and-forget analytics
  "/api/seller/([^/]+)/map-card", // public map marker card — bounded authority + IP rate limit in route
  "/api/listings/([^/]+)/similar",       // similar listings — public
  "/api/listings/recently-viewed",    // recently viewed — public (IDs passed as query param)
  "/api/cases/([^/]+)/escalate",       // case escalation — route verifies session or CRON_SECRET
  "/api/health",                      // health check — public (UptimeRobot monitoring)
  "/api/cron(.*)",                    // Vercel Cron jobs — no Clerk session; auth via CRON_SECRET bearer token
]);

const isAdminPage = createRouteMatcher(["/admin(.*)"]);
const isAdminApi = createRouteMatcher(["/api/admin(.*)"]);
const isAdminPinVerification = createRouteMatcher(["/api/admin/verify-pin"]);
const isTermsAcceptanceAllowed = createRouteMatcher([
  "/accept-terms(.*)",
  "/account/deleted",
  "/api/account/accept-terms",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/sign-out(.*)",
  "/terms",
  "/privacy",
  "/legal/data-request",
  "/accessibility",
  "/unsubscribe",
  "/support",
  "/security",
  "/.well-known/security.txt",
  "/not-available",
  "/monitoring",
  "/banned",
  "/api/clerk/webhook",
  "/api/stripe/webhook",
  "/api/stripe/webhook/connect",
  "/api/stripe/webhook/v2",
  "/api/resend/webhook",
  "/api/email/unsubscribe",
  "/api/support",
  "/api/legal/data-request",
  "/api/csp-report",
  "/api/newsletter(.*)",
  "/api/health",
  "/api/cron(.*)",
]);
const isSuspendedAccountAllowed = createRouteMatcher([
  "/banned",
  "/account/deleted",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/terms",
  "/privacy",
  "/legal/data-request",
  "/accessibility",
  "/unsubscribe",
  "/support",
  "/security",
  "/.well-known/security.txt",
  "/not-available",
  "/monitoring",
  "/api/clerk/webhook",
  "/api/stripe/webhook",
  "/api/stripe/webhook/connect",
  "/api/stripe/webhook/v2",
  "/api/resend/webhook",
  "/api/email/unsubscribe",
  "/api/support",
  "/api/legal/data-request",
  "/api/newsletter(.*)",
  "/api/health",
  "/api/cron(.*)",
]);

function withRequestId<T extends NextResponse>(response: T, requestId: string): T {
  response.headers.set(REQUEST_ID_HEADER, requestId);
  return response;
}

function privateApiJson(body: Record<string, unknown>, init: ResponseInit, requestId: string) {
  return withRequestId(privateResponse(NextResponse.json(body, init)), requestId);
}

function forbiddenFor(req: Request, requestId: string) {
  const url = new URL(req.url);
  if (url.pathname.startsWith("/api/")) {
    return privateApiJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN }, requestId);
  }
  return withRequestId(NextResponse.redirect(new URL("/", req.url)), requestId);
}

function signInRequiredFor(req: Request, requestId: string) {
  const url = new URL(req.url);
  if (url.pathname.startsWith("/api/")) {
    return privateApiJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED }, requestId);
  }

  return withRequestId(
    NextResponse.redirect(new URL(signInPathForRedirect(`${url.pathname}${url.search}`), req.url)),
    requestId,
  );
}

function termsRequiredFor(req: Request, requestId: string) {
  const url = new URL(req.url);
  if (url.pathname.startsWith("/api/")) {
    return privateApiJson(
      {
        error: "You must accept Grainline's Terms of Service and confirm your age before continuing.",
        code: "TERMS_NOT_ACCEPTED",
      },
      { status: HTTP_STATUS.PRECONDITION_REQUIRED },
      requestId,
    );
  }

  const acceptUrl = new URL("/accept-terms", req.url);
  acceptUrl.searchParams.set("redirect_url", `${url.pathname}${url.search}`);
  return withRequestId(NextResponse.redirect(acceptUrl), requestId);
}

function isGeoAllowedApiPath(pathname: string): boolean {
  return (
    pathname === "/api/health" ||
    pathname === "/api/health/deep" ||
    pathname === "/api/csp-report" ||
    pathname.startsWith("/api/cron/") ||
    pathname === "/api/clerk/webhook" ||
    pathname === "/api/stripe/webhook" ||
    pathname === "/api/stripe/webhook/connect" ||
    pathname === "/api/stripe/webhook/v2" ||
    pathname === "/api/resend/webhook" ||
    pathname === "/api/email/unsubscribe" ||
    pathname === "/api/support" ||
    pathname === "/api/legal/data-request" ||
    /^\/api\/cases\/[^/]+\/escalate$/.test(pathname)
  );
}

function isGeoAllowedPagePath(pathname: string): boolean {
  return (
    pathname === "/support" ||
    pathname === "/security" ||
    pathname === "/.well-known/security.txt" ||
    pathname === "/legal/data-request" ||
    pathname === "/privacy" ||
    pathname === "/terms" ||
    pathname === "/accessibility"
  );
}

function isCronPath(pathname: string): boolean {
  return pathname === "/api/cron" || pathname.startsWith("/api/cron/");
}

export default clerkMiddleware(async (auth, req) => {
  const requestId = normalizeRequestId(req.headers.get(REQUEST_ID_HEADER));
  const requestHeaders = requestHeadersWithRequestId(req.headers, requestId);
  Sentry.setTag("requestId", requestId);

  if (searchParamsContainNullByte(req.nextUrl.searchParams)) {
    if (req.nextUrl.pathname.startsWith("/api/")) {
      return privateApiJson(
        { error: "Invalid query parameters" },
        { status: HTTP_STATUS.BAD_REQUEST },
        requestId,
      );
    }
    return withRequestId(
      privateResponse(new NextResponse("Bad Request", { status: HTTP_STATUS.BAD_REQUEST })),
      requestId,
    );
  }

  // Geo-blocking — US only. Next 16 no longer exposes request.geo, so use
  // Vercel's country header when present. This header is only trusted behind
  // Vercel's managed ingress; non-Vercel deployments need their own trusted geo source.
  const country = req.headers.get("x-vercel-ip-country") || undefined;
  if (country && country !== "US") {
    const pathname = req.nextUrl.pathname;
    // Allow not-available page, static assets, and API routes needed for the page
    const isAllowed =
      pathname.startsWith("/not-available") ||
      pathname.startsWith("/monitoring") ||
      isGeoAllowedPagePath(pathname) ||
      isGeoAllowedApiPath(pathname) ||
      pathname.startsWith("/_next") ||
      pathname.startsWith("/favicon") ||
      pathname.startsWith("/logo") ||
      pathname.startsWith("/icon") ||
      pathname.startsWith("/manifest") ||
      pathname.startsWith("/robots") ||
      pathname.startsWith("/sitemap");
    if (!isAllowed) {
      return withRequestId(NextResponse.redirect(new URL("/not-available", req.url)), requestId);
    }
  }

  if (isCronPath(req.nextUrl.pathname) && !verifyCronRequest(req)) {
    return privateApiJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED }, requestId);
  }

  const { userId, sessionId } = await auth();
  Sentry.setUser(userId ? { id: userId } : null);

  // Enforce authentication on all non-public routes with app-owned responses.
  // Clerk's default protection can rewrite signed-out page requests to 404;
  // keep launch UX explicit and preserve API JSON semantics.
  if (!userId && !isPublic(req)) {
    return signInRequiredFor(req, requestId);
  }

  let account: {
    banned: boolean;
    deletedAt: Date | null;
    termsAcceptedAt: Date | null;
    termsVersion: string | null;
    ageAttestedAt: Date | null;
  } | null = null;

  if (userId && (!isSuspendedAccountAllowed(req) || !isTermsAcceptanceAllowed(req))) {
    account = await getCachedAccountStateForMiddleware(
      userId,
      () => userClerkGate(prisma, userId),
    );
  }

  if (userId && !isSuspendedAccountAllowed(req)) {
    if (account?.banned || account?.deletedAt) {
      if (req.nextUrl.pathname.startsWith("/api/")) {
        return privateApiJson(
          {
            error: account.deletedAt
              ? "This account has been deleted. Contact support@thegrainline.com"
              : "Your account has been suspended. Contact support@thegrainline.com",
            code: account.deletedAt ? "ACCOUNT_DELETED" : "ACCOUNT_SUSPENDED",
          },
          { status: HTTP_STATUS.FORBIDDEN },
          requestId,
        );
      }
      return withRequestId(NextResponse.redirect(new URL("/banned", req.url)), requestId);
    }
  }

  if (userId && !isTermsAcceptanceAllowed(req) && shouldRequireTermsAcceptance(account)) {
    return termsRequiredFor(req, requestId);
  }

  // Enforce EMPLOYEE or ADMIN role for admin pages and APIs.
  if (isAdminPage(req) || isAdminApi(req)) {
    if (!userId) {
      return forbiddenFor(req, requestId);
    }
    let user;
    try {
      user = await ensureUserByClerkId(userId);
    } catch {
      return forbiddenFor(req, requestId);
    }
    if (user.role !== "EMPLOYEE" && user.role !== "ADMIN") {
      return forbiddenFor(req, requestId);
    }

    // Admin pages withhold server-rendered data in their layout until this
    // cookie is valid. Admin APIs and server-action POSTs must enforce it
    // in middleware too because server actions post back to page paths.
    const isAdminServerActionPost =
      isAdminPage(req) && req.method !== "GET" && req.method !== "HEAD";
    if ((isAdminApi(req) && !isAdminPinVerification(req)) || isAdminServerActionPost) {
      const pinVerified = await verifyAdminPinCookieValue(
        req.cookies.get(ADMIN_PIN_COOKIE_NAME)?.value,
        userId,
        sessionId,
      );
      if (!pinVerified) {
        return privateApiJson({ error: "Admin PIN required" }, { status: HTTP_STATUS.FORBIDDEN }, requestId);
      }
    }
  }

  return withRequestId(NextResponse.next({ request: { headers: requestHeaders } }), requestId);
});

export const runtime = "nodejs";

export const config = {
  matcher: ["/((?!_next|.*\\..*).*)", "/", "/(api|trpc)(.*)"],
};
