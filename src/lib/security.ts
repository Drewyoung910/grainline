/**
 * CSRF Audit — Public POST/PATCH/DELETE routes (no auth() call)
 *
 * A missing CORS response does not prevent a cross-origin request from causing
 * a side effect. SameSite session cookies are one browser boundary, while
 * sensitive authenticated mutations also reject explicit cross-origin browser
 * headers in their route handlers. The routes below are intentionally
 * unauthenticated and use route-specific protections:
 *
 * 1. POST /api/stripe/webhook, POST /api/stripe/webhook/connect, and
 *    POST /api/stripe/webhook/v2
 *    — Webhooks called by Stripe servers using HTTPS POST with a raw body.
 *      Protected by Stripe-Signature HMAC verification. Platform snapshot and
 *      classic Connect payout events use stripe.webhooks.constructEvent with
 *      distinct signing secrets; Connect v2 thin events use
 *      stripe.parseEventNotification with a third signing secret.
 *      No session cookie involved; CSRF not applicable.
 *
 * 2. POST /api/clerk/webhook
 *    — Webhook called by Clerk servers. Protected by svix signature verification
 *      (WebhookReceiver / Webhook.verify). No session cookie; CSRF not applicable.
 *
 * 3. POST /api/csp-report
 *    — Receives browser Content-Security-Policy violation reports. Read-only —
 *      no state mutation (only logs to Sentry). No sensitive data exposed.
 *      CSRF irrelevant for a write-only logging sink.
 *
 * 4. POST /api/newsletter and POST /api/newsletter/confirm
 *    — Signup creates an inactive NewsletterSubscriber row and sends a
 *      confirmation email. Confirmation mutates only through the random token,
 *      rejects explicit cross-origin browser headers, and is rate-limited.
 *
 * 5. POST /api/listings/[id]/view
 *    — Fire-and-forget analytics increment (viewCount). No user data accessed
 *      or modified. Deduplication via httpOnly cookie prevents double-counting.
 *      No sensitive mutation; CSRF not a concern.
 *
 * 6. POST /api/listings/[id]/click
 *    — Same as view tracking above. Analytics-only increment. No sensitive
 *      mutation; CSRF not a concern.
 *
 * 7. POST /api/email/unsubscribe
 *    — Mutates only through a signed unsubscribe token. It rate-limits by IP
 *      and signed email hash, rejects explicit cross-origin Origin/Referer
 *      headers, and still allows absent origin headers for RFC 8058
 *      List-Unsubscribe one-click providers.
 *
 * Authenticated routes still enforce account and object authority after the
 * origin check. Webhooks rely on signatures rather than browser-origin headers;
 * analytics-only counters do not mutate private account state.
 */
import * as Sentry from "@sentry/nextjs";

export type SecurityEventType =
  | "rate_limit_hit"
  | "ownership_violation"
  | "spam_attempt"
  | "invalid_input"
  | "account_state_violation"
  | "auth_challenge_failed"
  | "token_rejected"
  | "origin_rejected";

export function logSecurityEvent(
  event: SecurityEventType,
  details: {
    userId?: string;
    ip?: string;
    route: string;
    reason: string;
    [key: string]: unknown;
  }
) {
  Sentry.addBreadcrumb({
    category: "security",
    message: `Security: ${event} on ${details.route}`,
    data: details,
    level: "warning",
  });

  if (
    event === "ownership_violation" ||
    event === "spam_attempt" ||
    event === "account_state_violation" ||
    event === "auth_challenge_failed" ||
    event === "token_rejected" ||
    event === "origin_rejected"
  ) {
    Sentry.captureEvent({
      message: `Security alert: ${event}`,
      level: "warning",
      extra: details,
      tags: { security_event: event, route: details.route },
    });
  }
}
