import { NextRequest, NextResponse } from "next/server";
import {
  StaleUnsubscribeTokenError,
  unsubscribeEmail,
  unsubscribeTokenSuperseded,
  verifyUnsubscribeToken,
} from "@/lib/unsubscribe";
import {
  getIP,
  rateLimitResponse,
  safeRateLimit,
  unsubscribeEmailRatelimit,
  unsubscribeRatelimit,
} from "@/lib/ratelimit";
import { logSecurityEvent } from "@/lib/security";
import { hashEmailForTelemetry } from "@/lib/privacyTelemetry";
import { isRequestBodyTooLargeError, readBoundedText, readOptionalBoundedJson } from "@/lib/requestBody";
import { logServerError } from "@/lib/serverErrorLogger";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { HTTP_STATUS } from "@/lib/httpStatus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const UNSUBSCRIBE_JSON_BODY_MAX_BYTES = 8 * 1024;
const UNSUBSCRIBE_FORM_BODY_MAX_BYTES = 8 * 1024;

type UnsubscribeParams = { email: string | null; token: string | null; issuedAt: string | null };
type CrossOriginRejection = { header: "origin" | "referer"; value: string; expectedOrigin: string };

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function htmlDocument(title: string, bodyHtml: string, status: number = HTTP_STATUS.OK) {
  return privateResponse(new NextResponse(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head><body style="margin:0;background:#fafaf8;color:#1c1c1a;font-family:system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;"><main style="max-width:520px;margin:12vh auto;padding:0 24px;"><h1 style="font-size:24px;line-height:1.2;margin:0 0 12px;">${escapeHtml(title)}</h1>${bodyHtml}<p style="margin:24px 0 0;"><a href="/" style="color:#1c1c1a;">Return to Grainline</a></p></main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } }
  ));
}

function htmlResponse(title: string, message: string, status: number = HTTP_STATUS.OK) {
  return htmlDocument(
    title,
    `<p style="font-size:15px;line-height:1.6;color:#55514a;margin:0;">${escapeHtml(message)}</p>`,
    status,
  );
}

function confirmationResponse(email: string, token: string, issuedAt: string) {
  const action = `/api/email/unsubscribe?email=${encodeURIComponent(email)}&token=${encodeURIComponent(token)}&issuedAt=${encodeURIComponent(issuedAt)}&response=html`;
  return htmlDocument(
    "Confirm unsubscribe",
    `<p style="font-size:15px;line-height:1.6;color:#55514a;margin:0;">Confirm that you want to turn off optional Grainline emails for ${escapeHtml(email)}. Order, case, and refund notices will still be sent.</p><form method="post" action="${action}" style="margin:24px 0 0;"><button type="submit" style="appearance:none;border:0;background:#1c1c1a;color:#ffffff;padding:12px 18px;border-radius:6px;font-size:14px;font-weight:700;cursor:pointer;">Unsubscribe</button></form>`,
  );
}

function wantsHtmlResponse(req: NextRequest): boolean {
  const url = new URL(req.url);
  return url.searchParams.get("response") === "html";
}

function requestOrigin(req: NextRequest): string {
  return new URL(req.url).origin;
}

function headerOrigin(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function getExplicitCrossOriginPostRejection(req: NextRequest): CrossOriginRejection | null {
  const expectedOrigin = requestOrigin(req);
  const originHeader = req.headers.get("origin");
  const refererHeader = req.headers.get("referer");

  // RFC 8058 one-click unsubscribe providers often POST server-to-server with
  // no browser Origin/Referer. Absence is allowed; explicit cross-origin
  // browser headers are rejected.
  if (!originHeader && !refererHeader) return null;

  if (originHeader && originHeader !== expectedOrigin) {
    return { header: "origin", value: originHeader, expectedOrigin };
  }

  if (refererHeader) {
    const refererOrigin = headerOrigin(refererHeader);
    if (refererOrigin !== expectedOrigin) {
      return { header: "referer", value: refererHeader, expectedOrigin };
    }
  }

  return null;
}

async function readUnsubscribeParams(req: NextRequest): Promise<UnsubscribeParams> {
  const url = new URL(req.url);
  let email = url.searchParams.get("email");
  let token = url.searchParams.get("token");
  let issuedAt = url.searchParams.get("issuedAt");

  if ((!email || !token || !issuedAt) && req.method === "POST") {
    const contentType = req.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const body = (await readOptionalBoundedJson(req, UNSUBSCRIBE_JSON_BODY_MAX_BYTES, null)) as {
        email?: unknown;
        token?: unknown;
        issuedAt?: unknown;
      } | null;
      email = email ?? (typeof body?.email === "string" ? body.email : null);
      token = token ?? (typeof body?.token === "string" ? body.token : null);
      issuedAt =
        issuedAt ??
        (typeof body?.issuedAt === "string" || typeof body?.issuedAt === "number" ? String(body.issuedAt) : null);
    } else {
      const formData = new URLSearchParams(await readBoundedText(req, UNSUBSCRIBE_FORM_BODY_MAX_BYTES));
      email = email ?? formData.get("email");
      token = token ?? formData.get("token");
      issuedAt = issuedAt ?? formData.get("issuedAt");
    }
  }

  return { email, token, issuedAt };
}

async function validateUnsubscribeRequest(req: NextRequest, mode: "json" | "html") {
  const { email, token, issuedAt } = await readUnsubscribeParams(req);
  const tokenValid = !!email && !!token && !!issuedAt && verifyUnsubscribeToken(email, token, issuedAt);

  // Gmail and Yahoo send one-click POSTs from shared IPs. A correctly signed POST
  // is limited per address in handlePost, so it must not spend the IP budget.
  if (!tokenValid || req.method !== "POST") {
    const rate = await safeRateLimit(unsubscribeRatelimit, getIP(req));
    if (!rate.success) {
      if (mode === "html") {
        return { response: htmlResponse("Too many requests", "Please wait a few minutes before trying this unsubscribe link again.", HTTP_STATUS.TOO_MANY_REQUESTS) };
      }
      return { response: privateResponse(rateLimitResponse(rate.reset, "Too many unsubscribe attempts.")) };
    }
  }

  if (!tokenValid) {
    logSecurityEvent("token_rejected", {
      ip: getIP(req),
      route: "/api/email/unsubscribe",
      reason: "invalid unsubscribe token",
      method: req.method,
      hasEmail: !!email,
      hasToken: !!token,
      hasIssuedAt: !!issuedAt,
      tokenLength: token?.length ?? 0,
    });
    if (mode === "html") {
      return { response: unavailableLinkPage("invalid") };
    }
    return { response: privateJson({ ok: false, error: "Invalid unsubscribe link" }, { status: HTTP_STATUS.BAD_REQUEST }) };
  }

  if (await unsubscribeTokenSuperseded(email, issuedAt)) {
    logSecurityEvent("token_rejected", {
      ip: getIP(req),
      route: "/api/email/unsubscribe",
      reason: "superseded unsubscribe token",
      method: req.method,
      hasEmail: true,
      hasToken: true,
      hasIssuedAt: true,
      tokenLength: token.length,
    });
    return { response: supersededLinkResponse(mode) };
  }

  return { email, token, issuedAt };
}

function unavailableLinkPage(reason: "invalid" | "superseded") {
  const outdated = reason === "superseded";
  const message = outdated
    ? 'Newer email preferences were saved, so this link no longer applies. If you have an account, you can manage notifications in <a href="/account/settings">your settings</a>.'
    : "This unsubscribe link is invalid or has expired.";
  return htmlDocument(
    outdated ? "This link is out of date" : "Invalid unsubscribe link",
    `<p style="font-size:15px;line-height:1.6;color:#55514a;margin:0;">${message}</p>
     <p>To stop the newsletter or other optional emails, contact <a href="mailto:privacy@thegrainline.com">privacy@thegrainline.com</a>. No sign-in is required.</p>`,
    HTTP_STATUS.BAD_REQUEST,
  );
}

function supersededLinkResponse(mode: "html" | "json") {
  if (mode === "html") return unavailableLinkPage("superseded");
  return privateJson({ ok: false, error: "Invalid unsubscribe link" }, { status: HTTP_STATUS.BAD_REQUEST });
}

async function handlePost(req: NextRequest) {
  const mode = wantsHtmlResponse(req) ? "html" : "json";
  const crossOriginRejection = getExplicitCrossOriginPostRejection(req);
  if (crossOriginRejection) {
    logSecurityEvent("origin_rejected", {
      ip: getIP(req),
      route: "/api/email/unsubscribe",
      reason: "explicit cross-origin unsubscribe POST rejected",
      method: req.method,
      header: crossOriginRejection.header,
      headerOrigin: headerOrigin(crossOriginRejection.value),
      expectedOrigin: crossOriginRejection.expectedOrigin,
    });
    if (mode === "html") {
      return htmlResponse("Invalid unsubscribe request", "This unsubscribe request could not be verified.", HTTP_STATUS.FORBIDDEN);
    }
    return privateJson({ ok: false, error: "Invalid unsubscribe request" }, { status: HTTP_STATUS.FORBIDDEN });
  }

  let validated: Awaited<ReturnType<typeof validateUnsubscribeRequest>>;
  try {
    validated = await validateUnsubscribeRequest(req, mode);
  } catch (error) {
    if (isRequestBodyTooLargeError(error)) {
      if (mode === "html") {
        return htmlResponse("Request too large", "This unsubscribe request is too large.", HTTP_STATUS.PAYLOAD_TOO_LARGE);
      }
      return privateJson({ ok: false, error: "Request body too large" }, { status: HTTP_STATUS.PAYLOAD_TOO_LARGE });
    }
    throw error;
  }
  if ("response" in validated) return validated.response;

  const { email, issuedAt } = validated;
  const emailRateKey = hashEmailForTelemetry(email) ?? email;
  const emailRate = await safeRateLimit(unsubscribeEmailRatelimit, emailRateKey);
  if (!emailRate.success) {
    if (mode === "html") {
      return htmlResponse(
        "Too many requests",
        "Please wait a moment before trying this unsubscribe link again.",
        HTTP_STATUS.TOO_MANY_REQUESTS,
      );
    }
    return privateResponse(rateLimitResponse(emailRate.reset, "Too many unsubscribe attempts for this email."));
  }

  try {
    const result = await unsubscribeEmail(email, { issuedAt });
    if (!result.ok) {
      if (mode === "html") return htmlResponse("Invalid email address", "We could not process that email address.", HTTP_STATUS.BAD_REQUEST);
      return privateJson({ ok: false, error: "Invalid email address" }, { status: HTTP_STATUS.BAD_REQUEST });
    }
  } catch (error) {
    // A newer opt-in committed while this request waited: nothing changed.
    if (error instanceof StaleUnsubscribeTokenError) return supersededLinkResponse(mode);
    logServerError(error, {
      source: "unsubscribe_email",
      level: "warning",
      extra: { emailHash: hashEmailForTelemetry(email) },
    });
    if (mode === "html") return htmlResponse("Unsubscribe failed", "We could not process this request. Please try again later.", HTTP_STATUS.INTERNAL_SERVER_ERROR);
    return privateJson({ ok: false, error: "Unsubscribe failed" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
  }

  if (mode === "html") {
    return htmlResponse(
      "You're unsubscribed",
      "We have turned off optional Grainline emails and removed this email from newsletter sends. Order, case, and refund notices will still be sent.",
    );
  }
  return privateJson({ ok: true });
}

export async function POST(req: NextRequest) {
  return handlePost(req);
}

export async function GET(req: NextRequest) {
  const validated = await validateUnsubscribeRequest(req, "html");
  if ("response" in validated) return validated.response;
  return confirmationResponse(validated.email, validated.token, validated.issuedAt);
}
