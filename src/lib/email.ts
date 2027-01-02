// src/lib/email.ts
import { orderNumber } from "@/lib/orderNumber";
import { Resend } from "resend";
import * as Sentry from "@sentry/nextjs";
import { isFirstPartyMediaUrl } from "@/lib/urlValidation";
import { prisma } from "@/lib/db";
import { buildUnsubscribeUrl } from "@/lib/unsubscribe";
import { isEmailDeliverySuppressed, normalizeEmailAddress } from "@/lib/emailSuppression";
import { publicListingPath, publicSellerPath } from "@/lib/publicPaths";
import { normalizeUserText, truncateTextWithEllipsis } from "@/lib/sanitize";
import { htmlToText } from "@/lib/emailText";
import { caseResolutionCopy } from "@/lib/caseResolutionCopy";
import { sendEmailProviderRequestWithRetry } from "@/lib/emailRetry";
import { sanitizeEmailOutboxError } from "@/lib/emailOutboxSanitize";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { orderTotalCents } from "@/lib/orderTotals";
import { hashEmailForTelemetry } from "@/lib/privacyTelemetry";
import { requiredProductionEnv } from "@/lib/env";
import { EMAIL_APP_URL } from "@/lib/emailBaseUrl";
import { userEmailAccountStateByEmail } from "@/lib/userEmailDeliveryAccess";
import {
  isOptionalEmailPreferenceKey,
} from "@/lib/emailPreferencePolicy";
import type { EmailNotificationPreferenceKey } from "@/lib/notificationPreferenceKeys";
import { deliveryEstimatePassed } from "@/lib/deliveryEstimate";

const EMAIL_FROM = requiredProductionEnv("EMAIL_FROM");
const HAS_RESEND = !!process.env.RESEND_API_KEY && !!EMAIL_FROM;
const resend = HAS_RESEND ? new Resend(process.env.RESEND_API_KEY) : null;
const APP_URL = EMAIL_APP_URL;
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || "support@thegrainline.com";
const EMAIL_REPLY_TO = normalizeEmailAddress(process.env.EMAIL_REPLY_TO || SUPPORT_EMAIL) ?? SUPPORT_EMAIL;
export const UNSUBSCRIBE_HREF_PLACEHOLDER = "https://grainline.invalid/unsubscribe-placeholder-75f8c4d9";
const EMAIL_PREFERENCE_LINK_TEXT_PLACEHOLDER = "grainline-email-preference-link-text-75f8c4d9";

if (!process.env.RESEND_API_KEY) {
  console.warn("[email] RESEND_API_KEY is not set. Emails will be logged but not sent.");
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

// sanitizeText stores "&" as "&amp;", and a re-save can double it. Undo that once
// here so email never shows the entity, in the body or the subject.
function decodeStoredAmpersands(s: string) {
  return s.replace(/&(?:amp;)+/g, "&");
}

function esc(s: string) {
  return decodeStoredAmpersands(normalizeUserText(s))
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

/** Subjects are plain text: strip only line breaks, controls and angle brackets. */
function safeSubject(s: string) {
  return decodeStoredAmpersands(normalizeUserText(s))
    .replace(/[\r\n]+/g, " ")
    .replace(/[\x00-\x1F\x7F<>]/g, "")
    .trim();
}

function truncateSubjectText(s: string, maxLength: number) {
  return safeSubject(truncateTextWithEllipsis(s, maxLength));
}

function shortId(id: string | null | undefined) {
  const normalized = safeSubject(id ?? "");
  return normalized ? orderNumber(normalized) : "";
}

function orderSubjectSuffix(orderId: string) {
  const id = shortId(orderId);
  return id ? ` (Order #${id})` : "";
}

function escapeUrlAttribute(url: string) {
  return url
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function emailPreferencesUrl() {
  return new URL("/account/settings", APP_URL).toString();
}

function sanitizedEmailSentryError(error: unknown) {
  const sanitizedMessage = sanitizeEmailOutboxError(error);
  const sentryError = new Error(sanitizedMessage || "Email send failed");
  if (error instanceof Error) {
    sentryError.name = error.name;
    sentryError.stack = error.stack ? sanitizeEmailOutboxError(error.stack) : sentryError.stack;
  }
  if (error && typeof error === "object") {
    for (const key of ["status", "statusCode", "code"] as const) {
      const value = (error as Record<string, unknown>)[key];
      if (typeof value === "number" || typeof value === "string") {
        Object.assign(sentryError, {
          [key]: typeof value === "string"
            ? sanitizeEmailOutboxError(value).slice(0, 100)
            : value,
        });
      }
    }
  }
  return sentryError;
}

function injectEmailPreferenceLink(html: string, unsubscribeUrl: string | null) {
  return html.replaceAll(
    `href="${UNSUBSCRIBE_HREF_PLACEHOLDER}"`,
    `href="${escapeUrlAttribute(unsubscribeUrl ?? emailPreferencesUrl())}"`,
  ).replaceAll(
    EMAIL_PREFERENCE_LINK_TEXT_PLACEHOLDER,
    unsubscribeUrl ? "Unsubscribe" : "Email preferences",
  );
}

/** Validate and escape a URL for use in img src attributes */
function safeImgUrl(url: string | undefined | null): string | null {
  if (!url || !isFirstPartyMediaUrl(url)) return null;
  return escapeUrlAttribute(url);
}

function fmtCents(cents: number, currency: string | null | undefined = DEFAULT_CURRENCY) {
  return formatCurrencyCents(cents, currency);
}

function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

function normalizeTrackingCarrier(carrier: string | null | undefined) {
  const normalized = normalizeUserText(carrier ?? "").trim().toUpperCase();
  if (normalized === "UPS") return "UPS";
  if (normalized === "USPS") return "USPS";
  if (normalized === "FEDEX") return "FEDEX";
  if (normalized === "DHL") return "DHL";
  return null;
}

function trackingUrl(carrier: string | null | undefined, trackingNumber: string): string | null {
  const normalizedCarrier = normalizeTrackingCarrier(carrier);
  if (!normalizedCarrier) return null;
  let encoded: string;
  try {
    encoded = encodeURIComponent(trackingNumber);
  } catch {
    // A malformed historical number should not prevent the shipment email.
    return null;
  }
  if (normalizedCarrier === "UPS") return `https://www.ups.com/track?tracknum=${encoded}`;
  if (normalizedCarrier === "USPS") return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encoded}`;
  if (normalizedCarrier === "FEDEX") return `https://www.fedex.com/apps/fedextrack/?trknbr=${encoded}`;
  if (normalizedCarrier === "DHL") return `https://www.dhl.com/en/express/tracking.html?AWB=${encoded}`;
  return null;
}

function btn(label: string, url: string): string {
  return `<p style="margin:20px 0 0;"><a href="${escapeUrlAttribute(url)}" style="display:inline-block;background:#2C1F1A;color:#FBF8F3;text-decoration:none;padding:12px 28px;border-radius:999px;font-size:14px;font-weight:600;">${esc(label)}</a></p>`;
}

function baseTemplate(title: string, body: string, footer: "standard" | "newsletter" = "standard"): string {
  const year = new Date().getFullYear();
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#F7F5F0;font-family:system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#3D3D3A;">
<!-- The site's look: cream page, white card, espresso accents and a serif
     wordmark. Georgia stands in for the site's display font, which mail
     clients can't load. -->
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F7F5F0;">
  <tr><td align="center" style="padding:28px 24px 8px;">
    <a href="${APP_URL}" style="text-decoration:none;font-family:Georgia,'Times New Roman',serif;font-size:26px;font-weight:600;color:#2C1F1A;letter-spacing:0.06em;">GRAINLINE</a>
  </td></tr>
</table>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F7F5F0;"><tr><td align="center" style="padding:12px 16px;">
  <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#FFFFFF;border:1px solid #E7E2D8;border-radius:16px;">
    <tr><td style="overflow-wrap:anywhere;padding:32px 28px 28px;">
      <h1 style="margin:0 0 20px;font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:500;line-height:1.25;color:#2C1F1A;">${esc(title)}</h1>
      ${body}
    </td></tr>
  </table>
</td></tr></table>
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:0 16px;">
  <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;padding:12px 0 48px;">
    <tr><td style="font-size:11px;color:#6B6A66;line-height:1.6;">
      © ${year} Grainline LLC &nbsp;·&nbsp;
      <a href="${APP_URL}" style="color:#6B6A66;text-decoration:none;">thegrainline.com</a>
      &nbsp;·&nbsp;
      ${footer === "newsletter"
        ? '<span>To opt out of the newsletter, email <a href="mailto:privacy@thegrainline.com" style="color:#6B6A66;text-decoration:none;">privacy@thegrainline.com</a>.</span>'
        : `<a href="${UNSUBSCRIBE_HREF_PLACEHOLDER}" style="color:#6B6A66;text-decoration:none;">${EMAIL_PREFERENCE_LINK_TEXT_PLACEHOLDER}</a>`}
      &nbsp;·&nbsp;
      <a href="mailto:${SUPPORT_EMAIL}" style="color:#6B6A66;text-decoration:none;">${SUPPORT_EMAIL}</a>
      <br/>
      <span style="font-size:10px;">5900 Balcones Drive STE 100, Austin, TX 78731</span>
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
}

function itemTable(items: { title: string; quantity: number; priceCents: number }[], currency?: string | null): string {
  const rows = items
    .map(
      (it) =>
        `<tr>
        <td style="padding:8px 0;border-bottom:1px solid #E2E0DC;font-size:13px;">${esc(it.title)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #E2E0DC;font-size:13px;text-align:center;">×${it.quantity}</td>
        <td style="padding:8px 0;border-bottom:1px solid #E2E0DC;font-size:13px;text-align:right;">${fmtCents(it.priceCents * it.quantity, currency)}</td>
      </tr>`
    )
    .join("");
  return `<table width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0;">
    <thead><tr>
      <th style="padding:6px 0 8px;border-bottom:2px solid #2C1F1A;font-size:11px;text-align:left;color:#6B6A66;text-transform:uppercase;letter-spacing:0.05em;">Item</th>
      <th style="padding:6px 12px 8px;border-bottom:2px solid #2C1F1A;font-size:11px;text-align:center;color:#6B6A66;text-transform:uppercase;letter-spacing:0.05em;">Qty</th>
      <th style="padding:6px 0 8px;border-bottom:2px solid #2C1F1A;font-size:11px;text-align:right;color:#6B6A66;text-transform:uppercase;letter-spacing:0.05em;">Price</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function totalsTable(order: {
  itemsSubtotalCents: number;
  shippingAmountCents: number;
  taxAmountCents: number;
  giftWrapping?: boolean | null;
  giftWrappingPriceCents?: number | null;
  currency?: string | null;
}): string {
  const giftWrappingPriceCents = order.giftWrappingPriceCents ?? 0;
  const total = orderTotalCents(order);
  const shippingRow = order.shippingAmountCents > 0
    ? `<tr><td style="font-size:12px;color:#6B6A66;padding:3px 0;">Shipping</td><td style="font-size:12px;color:#6B6A66;text-align:right;">${fmtCents(order.shippingAmountCents, order.currency)}</td></tr>`
    : "";
  const taxRow = order.taxAmountCents > 0
    ? `<tr><td style="font-size:12px;color:#6B6A66;padding:3px 0;">Tax</td><td style="font-size:12px;color:#6B6A66;text-align:right;">${fmtCents(order.taxAmountCents, order.currency)}</td></tr>`
    : "";
  const giftWrappingRow = order.giftWrapping || giftWrappingPriceCents > 0
    ? `<tr><td style="font-size:12px;color:#6B6A66;padding:3px 0;">Gift wrapping</td><td style="font-size:12px;color:#6B6A66;text-align:right;">${giftWrappingPriceCents > 0 ? fmtCents(giftWrappingPriceCents, order.currency) : "Included"}</td></tr>`
    : "";
  return `<table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;">
    <tr><td style="font-size:12px;color:#6B6A66;padding:3px 0;">Subtotal</td><td style="font-size:12px;color:#6B6A66;text-align:right;">${fmtCents(order.itemsSubtotalCents, order.currency)}</td></tr>
    ${shippingRow}
    ${taxRow}
    ${giftWrappingRow}
    <tr>
      <td style="font-size:15px;font-weight:700;color:#2C1F1A;padding:10px 0 3px;border-top:1px solid #E2E0DC;">Total</td>
      <td style="font-size:15px;font-weight:700;color:#2C1F1A;text-align:right;padding:10px 0 3px;border-top:1px solid #E2E0DC;">${fmtCents(total, order.currency)}</td>
    </tr>
  </table>`;
}

type RenderedEmail = {
  to: string;
  subject: string;
  html: string;
};
export type QueuedRenderedEmail = RenderedEmail;
type EmailSendOptions = {
  throwOnFailure?: boolean;
  idempotencyKey?: string;
  preferenceKey?: EmailNotificationPreferenceKey;
  unsubscribeIssuedAt?: Date;
  replyTo?: string;
  // Internal outbox-only capability: the generation-fenced database authority
  // rechecked recipient eligibility while locking this exact job immediately
  // before the provider boundary.
  deliveryEligibilityAlreadyVerified?: boolean;
};

async function findInactiveEmailAccount(recipient: string, subject: string) {
  const emailHash = hashEmailForTelemetry(recipient);
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await userEmailAccountStateByEmail(prisma, recipient);
    } catch (err) {
      if (attempt === 2) {
        console.error("[email] inactive-account lookup failed; skipping send:", sanitizeEmailOutboxError(err));
        Sentry.captureException(sanitizedEmailSentryError(err), {
          level: "warning",
          tags: { source: "email_inactive_account_lookup" },
          extra: { emailHash, subjectLength: subject.length },
        });
        throw err;
      }
    }
  }
  return null;
}

function emailDeliverySkippedError(reason: string) {
  return new Error(`Email delivery skipped: ${reason}`);
}

export function isEmailProviderConfigured() {
  return HAS_RESEND;
}

async function send(
  to: string,
  subject: string,
  html: string,
  opts: EmailSendOptions = {},
): Promise<string | null> {
  const sanitizedSubject = safeSubject(subject);
  const recipient = normalizeEmailAddress(to);
  if (!recipient) {
    Sentry.captureMessage("Skipped email with invalid recipient", {
      level: "warning",
      tags: { source: "email_send" },
      extra: { emailHash: hashEmailForTelemetry(to), subjectLength: sanitizedSubject.length },
    });
    if (opts.throwOnFailure) throw emailDeliverySkippedError("invalid recipient");
    return null;
  }
  const emailHash = hashEmailForTelemetry(recipient);

  const unsubscribeUrl = isOptionalEmailPreferenceKey(opts.preferenceKey)
    ? buildUnsubscribeUrl(
        recipient,
        opts.unsubscribeIssuedAt?.getTime() ?? Date.now(),
      )
    : null;
  const htmlForRecipient = injectEmailPreferenceLink(html, unsubscribeUrl);
  if (!HAS_RESEND) {
    console.log("[email:dev]", { emailHash, subjectLength: sanitizedSubject.length });
    if (opts.throwOnFailure) throw emailDeliverySkippedError("email provider not configured");
    return null;
  }
  if (isOptionalEmailPreferenceKey(opts.preferenceKey) && !unsubscribeUrl) {
    const err = new Error("One-click unsubscribe URL unavailable for configured email send");
    Sentry.captureException(sanitizedEmailSentryError(err), {
      level: "error",
      tags: { source: "email_send", reason: "missing_one_click_unsubscribe" },
      extra: { emailHash, subjectLength: sanitizedSubject.length },
    });
    if (opts.throwOnFailure) throw err;
    return null;
  }
  try {
    if (!opts.deliveryEligibilityAlreadyVerified) {
      if (await isEmailDeliverySuppressed(recipient)) {
        console.warn("[email] suppressed recipient skipped", { emailHash, subjectLength: sanitizedSubject.length });
        if (opts.throwOnFailure) throw emailDeliverySkippedError("recipient suppressed");
        return null;
      }
      const accountState = await findInactiveEmailAccount(recipient, sanitizedSubject);
      if (accountState === "banned" || accountState === "deleted") {
        console.warn("[email] inactive recipient skipped", { emailHash, subjectLength: sanitizedSubject.length });
        if (opts.throwOnFailure) throw emailDeliverySkippedError(`recipient ${accountState}`);
        return null;
      }
    }

    const providerResult = await sendEmailProviderRequestWithRetry(
      (idempotencyKey) =>
        resend!.emails.send(
          {
            from: EMAIL_FROM,
            to: recipient,
            subject: sanitizedSubject,
            replyTo: opts.replyTo ?? EMAIL_REPLY_TO,
            html: htmlForRecipient,
            text: htmlToText(htmlForRecipient),
            headers: unsubscribeUrl
              ? {
                  "List-Unsubscribe": `<${unsubscribeUrl}>`,
                  "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
                }
              : undefined,
          },
          { idempotencyKey },
        ),
      {
        idempotencyKey: opts.idempotencyKey,
        onRetry: (err, attempt, delayMs) => {
          Sentry.captureException(sanitizedEmailSentryError(err), {
            level: "warning",
            tags: { source: "email_send_retry" },
            extra: { emailHash, subjectLength: sanitizedSubject.length, attempt, delayMs },
          });
        },
      },
    );
    return providerResult.id!.trim();
  } catch (err) {
    console.error("[email] send failed:", sanitizeEmailOutboxError(err));
    Sentry.captureException(sanitizedEmailSentryError(err), {
      tags: { source: "email_send" },
      extra: { emailHash, subjectLength: sanitizedSubject.length },
    });
    if (opts.throwOnFailure) throw sanitizedEmailSentryError(err);
    return null;
  }
}

export async function sendRenderedEmail(email: RenderedEmail, opts: EmailSendOptions = {}) {
  return send(email.to, email.subject, email.html, opts);
}

export function renderNewsletterConfirmationEmail(opts: { email: string; confirmationUrl: string }) {
  const html = baseTemplate(
    "Confirm your Grainline newsletter subscription",
    `<p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Please confirm that you want to receive Grainline newsletter emails at ${esc(opts.email)}.</p>
    ${btn("Confirm subscription", opts.confirmationUrl)}
    <p style="font-size:12px;line-height:1.6;color:#6B6A66;margin:18px 0 0;">If you did not request this, you can ignore this email and you will not be added to newsletter sends.</p>`,
    "newsletter",
  );
  return {
    to: opts.email,
    subject: "Confirm your Grainline newsletter subscription",
    html,
  };
}

export async function sendNewsletterConfirmationEmail(
  opts: { email: string; confirmationUrl: string },
  sendOpts: { throwOnFailure?: boolean } = {},
) {
  await sendRenderedEmail(renderNewsletterConfirmationEmail(opts), sendOpts);
}

// ─── Transactional emails ────────────────────────────────────────────────────

export function renderOrderConfirmedBuyerEmail(opts: {
  order: {
    id: string;
    itemsSubtotalCents: number;
    shippingAmountCents: number;
    taxAmountCents: number;
    giftWrapping?: boolean | null;
    giftWrappingPriceCents?: number | null;
    currency?: string | null;
    estimatedDeliveryDate?: Date | null;
    shipToName?: string | null;
    shipToLine1?: string | null;
    shipToLine2?: string | null;
    shipToCity?: string | null;
    shipToState?: string | null;
    shipToPostalCode?: string | null;
  };
  buyer: { name?: string | null; email: string };
  seller: { displayName?: string | null };
  items: { title: string; quantity: number; priceCents: number }[];
  multiSellerCheckout?: boolean;
  isPickup?: boolean;
  // Set only for a fresh confirmation. Preserve the label on structured v1 retries.
  recordedAt?: Date;
}) {
  const { order, buyer, seller, items } = opts;
  const name = buyer.name || "there";
  const sellerName = seller.displayName || "your maker";
  const orderUrl = `${APP_URL}/dashboard/orders/${order.id}`;

  const estimateLabel = deliveryEstimatePassed(order.estimatedDeliveryDate, opts.recordedAt)
    ? "Original estimate"
    : "Estimated delivery";
  const stateAndZip = [order.shipToState, order.shipToPostalCode].filter(Boolean).join(" ");
  const address = [order.shipToName, order.shipToLine1, order.shipToLine2, order.shipToCity, stateAndZip]
    .filter(Boolean)
    .join(", ");

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, we confirmed your order from <strong>${esc(sellerName)}</strong>.</p>
    ${itemTable(items, order.currency)}
    ${totalsTable(order)}
    <p style="font-size:13px;color:#6B6A66;margin:0 0 8px;"><strong>Order:</strong> #${esc(shortId(order.id))}</p>
    ${opts.isPickup
      ? `<p style="font-size:13px;color:#6B6A66;margin:0 0 16px;"><strong>Local pickup:</strong> check your order for pickup status and message ${esc(sellerName)} to arrange a time.</p>`
      : `${address ? `<p style="font-size:13px;color:#6B6A66;margin:0 0 8px;"><strong>Shipping to:</strong> ${esc(address)}</p>` : ""}
    ${order.estimatedDeliveryDate ? `<p style="font-size:13px;color:#6B6A66;margin:0 0 16px;"><strong>${estimateLabel}:</strong> ${fmtDate(order.estimatedDeliveryDate)}</p>` : ""}`}
    ${opts.multiSellerCheckout ? `<p style="font-size:12px;color:#6B6A66;margin:0 0 16px;">If you checked out with pieces from more than one maker, each maker is handled as a separate order.</p>` : ""}
    ${btn("View your order", orderUrl)}
  `;

  return {
    to: buyer.email,
    subject: `Your Grainline order is confirmed${orderSubjectSuffix(order.id)}`,
    html: baseTemplate("Order Confirmed", body),
  };
}

export function renderOrderConfirmedSellerEmail(opts: {
  order: {
    id: string;
    itemsSubtotalCents: number;
    shippingAmountCents: number;
    taxAmountCents: number;
    giftWrapping?: boolean | null;
    giftWrappingPriceCents?: number | null;
    currency?: string | null;
    processingDeadline?: Date | null;
  };
  buyer: { name?: string | null };
  seller: { displayName?: string | null; email: string };
  items: { title: string; quantity: number; priceCents: number }[];
  isPickup?: boolean;
}) {
  const { order, buyer, seller, items } = opts;
  const buyerName = buyer.name || "A buyer";
  const sellerName = seller.displayName || "there";
  const orderUrl = `${APP_URL}/dashboard/sales/${order.id}`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(sellerName)}, <strong>${esc(buyerName)}</strong> placed an order with your shop.</p>
    <p style="font-size:13px;color:#6B6A66;margin:0 0 8px;"><strong>Order:</strong> #${esc(shortId(order.id))}</p>
    ${itemTable(items, order.currency)}
    ${totalsTable(order)}
    ${opts.isPickup ? `<p style="font-size:13px;color:#6B6A66;margin:8px 0;"><strong>Local pickup:</strong> the buyer will collect this order.</p>` : ""}
    ${order.processingDeadline ? `<p style="font-size:13px;color:#6B6A66;margin:8px 0 16px;"><strong>${opts.isPickup ? "Ready by" : "Ship by"}:</strong> ${fmtDate(order.processingDeadline)}</p>` : ""}
    ${btn("View order details", orderUrl)}
  `;

  return {
    to: seller.email,
    subject: `New sale on Grainline${orderSubjectSuffix(order.id)}`,
    html: baseTemplate("You sold something", body),
  };
}

export function renderOrderShippedEmail(opts: {
  order: { id: string; estimatedDeliveryDate?: Date | null };
  buyer: { name?: string | null; email: string };
  carrier?: string | null;
  trackingNumber?: string | null;
}, recordedAt = new Date()) {
  const { order, buyer, carrier } = opts;
  const trackingNumber = opts.trackingNumber?.trim() ? opts.trackingNumber : null;
  const trackingLink = trackingNumber ? trackingUrl(carrier, trackingNumber) : null;
  const name = buyer.name || "there";
  const orderUrl = `${APP_URL}/dashboard/orders/${order.id}`;

  const trackingSection =
    trackingNumber
      ? `<p style="font-size:14px;margin:16px 0 8px;"><strong>Carrier:</strong> ${esc(carrier || "Not listed")}</p>
         <p style="font-size:14px;margin:0 0 8px;"><strong>Tracking number:</strong> ${esc(trackingNumber)}</p>
         ${trackingLink ? btn("Track your package", trackingLink) : ""}`
      : "";

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, your maker marked your order as shipped.</p>
    ${trackingSection}
    ${trackingNumber ? `<p style="font-size:13px;color:#6B6A66;margin:0 0 8px;">Tracking updates may start after the first carrier scan.</p>` : ""}
    ${order.estimatedDeliveryDate && !deliveryEstimatePassed(order.estimatedDeliveryDate, recordedAt) ? `<p style="font-size:13px;color:#6B6A66;margin:16px 0 8px;"><strong>Estimated delivery:</strong> ${fmtDate(order.estimatedDeliveryDate)}</p>` : ""}
    <p style="font-size:13px;color:#6B6A66;margin:16px 0 8px;">When it arrives, please confirm delivery on your order page.</p>
    ${btn("View order", orderUrl)}
  `;

  return {
    to: buyer.email,
    subject: `Order marked as shipped${orderSubjectSuffix(order.id)}`,
    html: baseTemplate("Order marked as shipped", body),
  };
}

export function renderReadyForPickupEmail(opts: {
  order: { id: string };
  buyer: { name?: string | null; email: string };
  seller: { displayName?: string | null };
}) {
  const { order, buyer, seller } = opts;
  const name = buyer.name || "there";
  const sellerName = seller.displayName || "your maker";
  const orderUrl = `${APP_URL}/dashboard/orders/${order.id}`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, <strong>${esc(sellerName)}</strong> marked your order ready for pickup.</p>
    <p style="font-size:14px;line-height:1.6;color:#6B6A66;margin:0 0 16px;">Message ${esc(sellerName)} to arrange a pickup time.</p>
    ${btn("View order details", orderUrl)}
  `;

  return {
    to: buyer.email,
    subject: `Order marked ready for pickup${orderSubjectSuffix(order.id)}`,
    html: baseTemplate("Ready for Pickup", body),
  };
}

export function renderCaseOpenedEmail(opts: {
  orderId: string;
  seller: { name?: string | null; email: string };
  buyer: { name?: string | null };
  caseDescription: string;
}): RenderedEmail {
  const { orderId, seller, buyer } = opts;
  const sellerName = seller.name || "there";
  const buyerName = buyer.name || "A buyer";
  const orderUrl = `${APP_URL}/dashboard/sales/${orderId}#case-status`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(sellerName)}, <strong>${esc(buyerName)}</strong> has opened a case regarding order <strong>#${esc(shortId(orderId))}</strong>.</p>
    <p style="font-size:13px;color:#6B6A66;margin:0 0 16px;">The buyer's case details are available in Grainline so the thread stays attached to the order record.</p>
    <p style="font-size:13px;color:#6B6A66;margin:0 0 16px;">You have 48 hours to respond before this is escalated to Grainline staff.</p>
    ${btn("Respond to case", orderUrl)}
  `;

  return {
    to: seller.email,
    subject: `A buyer opened a case${orderSubjectSuffix(orderId)}`,
    html: baseTemplate("Case Opened", body),
  };
}

export function renderCaseMessageEmail(opts: {
  recipientName?: string | null;
  recipientEmail: string;
  senderName?: string | null;
  // Only fresh participant notifications have an authoritative role.
  // Structured v1 retries must keep their original subject and body.
  participantRole?: "buyer" | "maker";
  caseLink: string;
  messageSnippet: string;
  orderId?: string;
  fromStaff?: boolean;
}): RenderedEmail {
  const { recipientName, recipientEmail, senderName, caseLink, orderId, fromStaff } = opts;
  const name = recipientName || "there";
  const sender = opts.participantRole
    ? `the ${esc(opts.participantRole)}${senderName ? ` <strong>${esc(senderName)}</strong>` : ""}`
    : `<strong>${esc(senderName || "Someone")}</strong>`;
  const subject = opts.participantRole
    ? "New message in your case"
    : `${safeSubject(senderName || "Someone")} sent a message in your case`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, ${sender} sent a message in your case.</p>
    <p style="font-size:13px;color:#6B6A66;margin:0 0 16px;">${fromStaff ? "Open Grainline to read it in the case thread." : "Open Grainline to read and reply in the case thread."}</p>
    ${btn("View conversation", `${caseLink}#case-thread`)}
  `;

  return {
    to: recipientEmail,
    subject: `${subject}${orderId ? orderSubjectSuffix(orderId) : ""}`,
    html: baseTemplate("New Case Message", body),
  };
}

export function renderCaseUpdateEmail(opts: {
  to: string;
  recipientName?: string | null;
  orderId: string;
  side: "BUYER" | "SELLER";
  heading: string;
  message: string;
}): RenderedEmail {
  const { to, recipientName, orderId, side, heading, message } = opts;
  const orderUrl = `${APP_URL}/dashboard/${side === "BUYER" ? "orders" : "sales"}/${orderId}#case-thread`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(recipientName || "there")}, this is about your case on order <strong>#${esc(shortId(orderId))}</strong>.</p>
    <p style="font-size:14px;line-height:1.6;margin:0 0 16px;">${esc(message)}</p>
    ${btn("View case", orderUrl)}
  `;

  return {
    to,
    subject: `${heading}${orderSubjectSuffix(orderId)}`,
    html: baseTemplate(heading, body),
  };
}

const REFUND_TIMING = "Once processed, refunds typically appear on your original payment method within 5–10 business days, depending on your bank.";

export function renderCaseResolvedEmail(opts: {
  orderId: string;
  buyer: { name?: string | null; email: string };
  resolution: string;
  refundAmountCents?: number | null;
  currency?: string | null;
}) {
  const { orderId, buyer, resolution, refundAmountCents, currency } = opts;
  const name = buyer.name || "there";
  const orderUrl = `${APP_URL}/dashboard/orders/${orderId}#case-thread`;
  const resolutionCopy = caseResolutionCopy(resolution, refundAmountCents, currency);

  const refundNote =
    resolutionCopy.refunding
      ? `<p style="font-size:13px;color:#6B6A66;margin:0 0 16px;">${REFUND_TIMING}</p>`
      : "";

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, your case has been resolved.</p>
    <p style="font-size:14px;line-height:1.6;margin:0 0 16px;">${esc(resolutionCopy.body)}</p>
    ${refundNote}
    ${btn("View order", orderUrl)}
  `;

  return {
    to: buyer.email,
    subject: `${resolutionCopy.emailSubject}${orderSubjectSuffix(orderId)}`,
    html: baseTemplate(resolutionCopy.emailHeading, body),
  };
}

export function renderCustomOrderRequestEmail(opts: {
  seller: { displayName?: string | null; email: string };
  buyerName?: string | null;
  description: string;
  conversationId: string;
}): RenderedEmail {
  const { seller, buyerName, conversationId } = opts;
  const sellerName = seller.displayName || "there";
  const buyer = buyerName ? `the buyer <strong>${esc(buyerName)}</strong>` : "a buyer";
  const convoUrl = `${APP_URL}/messages/${conversationId}`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(sellerName)}, ${buyer} wants something made.</p>
    <p style="font-size:13px;color:#6B6A66;margin:0 0 16px;">The request details are available in Messages so replies and any private listing stay in one thread.</p>
    ${btn("View request", convoUrl)}
  `;

  return {
    to: seller.email,
    subject: "New custom order request",
    html: baseTemplate("New Custom Order Request", body),
  };
}

export async function sendCustomOrderRequest(opts: Parameters<typeof renderCustomOrderRequestEmail>[0]) {
  await sendRenderedEmail(renderCustomOrderRequestEmail(opts), { preferenceKey: "EMAIL_CUSTOM_ORDER" });
}

export function renderCustomOrderReadyEmail(opts: {
  buyer: { name?: string | null; email: string };
  sellerName?: string | null;
  listingTitle: string;
  priceCents: number;
  currency?: string | null;
  conversationId: string;
}): RenderedEmail {
  const { buyer, sellerName, listingTitle, priceCents, currency, conversationId } = opts;
  const name = buyer.name || "there";
  const seller = sellerName || "Your maker";
  // The private listing is a 404 for a signed-out visitor, and most people open
  // email signed out on a phone. The thread sends them to sign in, then has the card.
  const threadUrl = `${APP_URL}/messages/${conversationId}`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, <strong>${esc(seller)}</strong> made a listing just for you.</p>
    <p style="font-size:16px;font-weight:700;margin:0 0 4px;">${esc(listingTitle)}</p>
    <p style="font-size:18px;font-weight:700;color:#2C1F1A;margin:0 0 20px;">${fmtCents(priceCents, currency)}</p>
    ${btn("Purchase your piece", threadUrl)}
  `;

  return {
    to: buyer.email,
    subject: `Your custom piece is ready: ${truncateSubjectText(listingTitle, 40)}`,
    html: baseTemplate("Your Custom Piece is Ready", body),
  };
}

export async function sendCustomOrderReady(opts: Parameters<typeof renderCustomOrderReadyEmail>[0]) {
  await sendRenderedEmail(renderCustomOrderReadyEmail(opts), { preferenceKey: "EMAIL_CUSTOM_ORDER" });
}

export function renderBackInStockEmail(opts: {
  buyer: { name?: string | null; email: string };
  listingTitle: string;
  listingId: string;
}): RenderedEmail {
  const { buyer, listingTitle, listingId } = opts;
  const name = buyer.name || "there";
  const listingUrl = `${APP_URL}${publicListingPath(listingId, listingTitle)}`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, good news: a piece you were watching is back in stock.</p>
    <p style="font-size:16px;font-weight:700;margin:0 0 20px;">${esc(listingTitle)}</p>
    ${btn("Shop now", listingUrl)}
  `;

  return {
    to: buyer.email,
    subject: `Back in stock: ${truncateSubjectText(listingTitle, 50)}`,
    html: baseTemplate("Back in Stock", body),
  };
}

type GuildBadgeLevel = "GUILD_MEMBER" | "GUILD_MASTER";

function guildBadgeLabel(level: GuildBadgeLevel) {
  return level === "GUILD_MASTER" ? "Guild Master" : "Guild Member";
}

export function renderVerificationApprovedEmail(opts: {
  seller: { displayName?: string | null; email: string };
  profileId: string;
  level?: GuildBadgeLevel;
  reinstated?: boolean;
}): RenderedEmail {
  const { seller, profileId, level = "GUILD_MEMBER", reinstated = false } = opts;
  const name = seller.displayName || "there";
  const profileUrl = `${APP_URL}${publicSellerPath(profileId, name)}`;
  const badge = guildBadgeLabel(level);

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">${reinstated
      ? `Hi ${esc(name)}, your <strong>${badge}</strong> badge has been reinstated.`
      : `Congratulations, ${esc(name)}! You are now a <strong>${badge}</strong> on Grainline.`}</p>
    <p style="font-size:14px;line-height:1.6;color:#6B6A66;margin:0 0 8px;">Your profile now displays the ${badge} badge, which shows buyers your shop profile is complete and in good standing.</p>
    <p style="font-size:14px;line-height:1.6;color:#6B6A66;margin:0 0 20px;">Keep your listings active and your orders on time to keep it.</p>
    ${btn("View your profile", profileUrl)}
  `;

  return {
    to: seller.email,
    subject: reinstated ? `Your ${badge} badge has been reinstated` : `You are now a ${badge}!`,
    html: baseTemplate(reinstated ? `${badge} Badge Reinstated` : `You're a ${badge}!`, body),
  };
}

export async function sendVerificationApproved(opts: Parameters<typeof renderVerificationApprovedEmail>[0]) {
  await sendRenderedEmail(renderVerificationApprovedEmail(opts), { preferenceKey: "EMAIL_VERIFICATION_APPROVED" });
}

export function renderVerificationRejectedEmail(opts: {
  seller: { displayName?: string | null; email: string };
  notes?: string | null;
  level?: GuildBadgeLevel;
}): RenderedEmail {
  const { seller, notes, level = "GUILD_MEMBER" } = opts;
  const name = seller.displayName || "there";
  const applyUrl = `${APP_URL}/dashboard/verification`;
  const badge = guildBadgeLabel(level);

  const notesSection = notes
    ? `<p style="font-size:14px;line-height:1.6;color:#6B6A66;margin:0 0 16px;"><strong>Reviewer notes:</strong> ${esc(notes)}</p>`
    : "";

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, we've reviewed your ${badge} application.</p>
    <p style="font-size:14px;line-height:1.6;color:#6B6A66;margin:0 0 16px;">Unfortunately we weren't able to approve your application at this time. You can update your application and reapply after 30 days.</p>
    ${notesSection}
    ${btn("Reapply", applyUrl)}
  `;

  return {
    to: seller.email,
    subject: `Update on your ${badge} application`,
    html: baseTemplate("Verification Update", body),
  };
}

export async function sendVerificationRejected(opts: Parameters<typeof renderVerificationRejectedEmail>[0]) {
  await sendRenderedEmail(renderVerificationRejectedEmail(opts), { preferenceKey: "EMAIL_VERIFICATION_REJECTED" });
}

export function renderRefundIssuedEmail(opts: {
  buyer: { name?: string | null; email: string };
  refundAmountCents: number;
  currency?: string | null;
  orderId: string;
  checkoutNotCompleted?: boolean;
}): RenderedEmail {
  const { buyer, refundAmountCents, currency, orderId, checkoutNotCompleted } = opts;
  const name = buyer.name || "there";
  const orderUrl = `${APP_URL}/dashboard/orders/${orderId}`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, ${checkoutNotCompleted
      ? "we couldn't complete your order, so we started a full refund."
      : "we started a refund for your order."}</p>
    <p style="font-size:28px;font-weight:700;color:#2C1F1A;margin:0 0 8px;">${fmtCents(refundAmountCents, currency)}</p>
    <p style="font-size:13px;color:#6B6A66;margin:0 0 20px;">${REFUND_TIMING}</p>
    ${btn("View order", orderUrl)}
  `;

  return {
    to: buyer.email,
    subject: `${checkoutNotCompleted ? "Your order could not be completed" : "Refund started"}${orderSubjectSuffix(orderId)}`,
    html: baseTemplate("Refund Started", body),
  };
}

// ─── Lifecycle emails ─────────────────────────────────────────────────────────

export function renderWelcomeBuyerEmail(opts: {
  user: { name?: string | null; email: string };
}): RenderedEmail {
  const { user } = opts;
  const name = user.name || "there";
  const mapUrl = `${APP_URL}/map`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, welcome to Grainline.</p>
    <p style="font-size:14px;line-height:1.6;color:#6B6A66;margin:0 0 20px;">We connect you with makers who craft one-of-a-kind woodworking pieces in your neighborhood.</p>
    <p style="font-size:14px;font-weight:600;margin:0 0 8px;">Three things to get started:</p>
    <ol style="font-size:14px;line-height:1.8;color:#6B6A66;margin:0 0 20px;padding-left:20px;">
      <li>Browse the map to find makers near you</li>
      <li>Heart pieces you love to save them</li>
      <li>Message a maker to ask about custom work</li>
    </ol>
    ${btn("Find makers near you", mapUrl)}
  `;

  return {
    to: user.email,
    subject: "Welcome to Grainline",
    html: baseTemplate("Welcome to Grainline", body),
  };
}

export function renderWelcomeSellerEmail(opts: {
  seller: { displayName?: string | null; email: string };
}): RenderedEmail {
  const { seller } = opts;
  const name = seller.displayName || "there";
  const profileUrl = `${APP_URL}/dashboard/profile`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, welcome to Grainline. Let's get your shop set up.</p>
    <p style="font-size:14px;font-weight:600;margin:0 0 8px;">Your quick-start checklist:</p>
    <ol style="font-size:14px;line-height:1.8;color:#6B6A66;margin:0 0 20px;padding-left:20px;">
      <li>Add a banner photo to your profile</li>
      <li>Write your story. Buyers love knowing who made their piece.</li>
      <li>List your first piece and start selling</li>
    </ol>
    ${btn("Complete your profile", profileUrl)}
  `;

  return {
    to: seller.email,
    subject: "Welcome to Grainline - let's set up your shop",
    html: baseTemplate("Welcome to the workshop", body),
  };
}

export async function sendWelcomeSeller(opts: Parameters<typeof renderWelcomeSellerEmail>[0]) {
  await sendRenderedEmail(renderWelcomeSellerEmail(opts));
}

export function renderListingRemovedEmail(opts: {
  to: string;
  listingTitle: string;
  reason: string;
}): RenderedEmail {
  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Grainline staff removed your listing <strong>${esc(opts.listingTitle)}</strong>.</p>
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Reason: ${esc(opts.reason)}</p>
    <p style="font-size:15px;line-height:1.6;margin:0;">If you think this is a mistake, contact ${esc(SUPPORT_EMAIL)}.</p>
  `;
  return {
    to: opts.to,
    subject: "Your Grainline listing was removed",
    html: baseTemplate("Your listing was removed", body),
  };
}

export function renderFirstListingCongratsEmail(opts: {
  seller: { displayName?: string | null; email: string };
  listing: { id: string; title: string; priceCents: number; currency?: string | null };
}): RenderedEmail {
  const { seller, listing } = opts;
  const name = seller.displayName || "there";
  const listingUrl = `${APP_URL}${publicListingPath(listing.id, listing.title)}`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, your first piece is live. Buyers can find it now.</p>
    <p style="font-size:16px;font-weight:700;margin:0 0 4px;">${esc(listing.title)}</p>
    <p style="font-size:16px;color:#2C1F1A;margin:0 0 20px;">${fmtCents(listing.priceCents, listing.currency)}</p>
    <p style="font-size:14px;font-weight:600;margin:0 0 8px;">Tips for your first sale:</p>
    <ul style="font-size:14px;line-height:1.8;color:#6B6A66;margin:0 0 20px;padding-left:20px;">
      <li>Add more photos so buyers can see the details</li>
      <li>Share it on social media to drive your first traffic</li>
      <li>Enable custom orders to open another sales channel</li>
    </ul>
    ${btn("View your listing", listingUrl)}
  `;

  return {
    to: seller.email,
    subject: "Your first piece is live on Grainline",
    html: baseTemplate("You're live", body),
  };
}

export function renderFirstSaleCongratsEmail(opts: {
  seller: { displayName?: string | null; email: string };
  order: {
    id: string;
    itemsSubtotalCents: number;
    shippingAmountCents: number;
    taxAmountCents: number;
    giftWrappingPriceCents?: number | null;
    currency?: string | null;
  };
}) {
  const { seller, order } = opts;
  const name = seller.displayName || "there";
  const orderUrl = `${APP_URL}/dashboard/sales/${order.id}`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, you made your first sale! 🎉</p>
    <p style="font-size:14px;line-height:1.6;color:#6B6A66;margin:0 0 8px;">This is just the beginning. Every great shop starts with one happy customer.</p>
    <p style="font-size:26px;font-weight:700;color:#2C1F1A;margin:16px 0 4px;">${fmtCents(order.itemsSubtotalCents, order.currency)}</p>
    <p style="font-size:13px;color:#6B6A66;margin:0 0 20px;">Item total, before shipping and tax.</p>
    ${btn("View order details", orderUrl)}
  `;

  return {
    to: seller.email,
    subject: "You made your first sale",
    html: baseTemplate("First sale", body),
  };
}

// ─── Guild verification emails ────────────────────────────────────────────────

export async function sendGuildMasterWarningEmail(opts: {
  seller: { displayName?: string | null; email: string };
  failedCriteria: string[];
}) {
  const { seller, failedCriteria } = opts;
  const name = seller.displayName || "there";
  // The warning asks makers to check their metrics; Verification doesn't show
  // them for an active Guild Master, Analytics does.
  const dashUrl = `${APP_URL}/dashboard/analytics#guild-metrics`;

  const failedList = failedCriteria
    .map((c) => `<li style="margin-bottom:4px;">${esc(c)}</li>`)
    .join("");

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, your Guild Master metrics have fallen below our required standards.</p>
    <p style="font-size:14px;line-height:1.6;color:#6B6A66;margin:0 0 8px;"><strong>Criteria not currently met:</strong></p>
    <ul style="font-size:14px;line-height:1.8;color:#6B6A66;margin:0 0 20px;padding-left:20px;">${failedList}</ul>
    <p style="font-size:14px;line-height:1.6;color:#6B6A66;margin:0 0 20px;">You have until next month's review to bring your metrics back up. If they remain below standard for a second consecutive month, your Guild Master badge will be revoked (your Guild Member badge will remain active).</p>
    ${btn("Check your metrics", dashUrl)}
  `;

  await send(
    seller.email,
    "Your Guild Master status is at risk - Grainline",
    baseTemplate("Guild Master Status at Risk", body),
    { preferenceKey: "EMAIL_VERIFICATION_REJECTED" },
  );
}

export function renderGuildMasterRevokedEmail(opts: {
  seller: { displayName?: string | null; email: string };
  byStaff?: boolean;
}): RenderedEmail {
  const { seller, byStaff = false } = opts;
  const name = seller.displayName || "there";
  const dashUrl = `${APP_URL}/dashboard/verification`;
  const why = byStaff
    ? `Grainline staff removed this badge after reviewing your shop. Your <strong>Guild Member badge remains active</strong>, and you can reapply for Guild Master once the reapplication window reopens. If you have questions, contact ${esc(SUPPORT_EMAIL)}.`
    : `Your metrics fell below Guild Master requirements for two consecutive monthly reviews. Your <strong>Guild Member badge remains active</strong>, and you can reapply for Guild Master once your metrics are back above the required thresholds and the reapplication window reopens.`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, your Guild Master badge has been revoked.</p>
    <p style="font-size:14px;line-height:1.6;color:#6B6A66;margin:0 0 16px;">${why}</p>
    ${btn("View your verification status", dashUrl)}
  `;

  return {
    to: seller.email,
    subject: "Guild Master badge update - Grainline",
    html: baseTemplate("Guild Master Badge Revoked", body),
  };
}

export async function sendGuildMasterRevokedEmail(opts: Parameters<typeof renderGuildMasterRevokedEmail>[0]) {
  await sendRenderedEmail(renderGuildMasterRevokedEmail(opts), { preferenceKey: "EMAIL_VERIFICATION_REJECTED" });
}

export async function sendGuildMemberRevokedEmail(opts: {
  seller: { displayName?: string | null; email: string };
  reason: string;
}) {
  const { seller, reason } = opts;
  const name = seller.displayName || "there";
  const dashUrl = `${APP_URL}/dashboard/verification`;

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, your Guild Member badge has been revoked.</p>
    <p style="font-size:14px;line-height:1.6;color:#6B6A66;margin:0 0 16px;"><strong>Reason:</strong> ${esc(reason)}</p>
    <p style="font-size:14px;line-height:1.6;color:#6B6A66;margin:0 0 20px;">You may reapply for the Guild Member badge once the issue has been resolved and the reapplication window reopens.</p>
    ${btn("View verification requirements", dashUrl)}
  `;

  await send(
    seller.email,
    "Guild Member badge update - Grainline",
    baseTemplate("Guild Member Badge Revoked", body),
    { preferenceKey: "EMAIL_VERIFICATION_REJECTED" },
  );
}

// ─── Shop and listing notices ─────────────────────────────────────────────────

export function renderShopPausedEmail(opts: { to: string; name?: string | null }): RenderedEmail {
  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(opts.name || "there")}, Stripe has paused payments for your shop.</p>
    <p style="font-size:14px;line-height:1.6;color:#6B6A66;margin:0 0 16px;">Your listings are hidden from buyers until this is fixed. Open Shop Settings to see what Stripe needs from you. Open orders are not affected.</p>
    ${btn("Open Shop Settings", `${APP_URL}/dashboard/seller`)}
  `;
  return {
    to: opts.to,
    subject: "Your Grainline shop is paused",
    html: baseTemplate("Your Shop Is Paused", body),
  };
}

export function renderListingDecisionEmail(opts: {
  to: string;
  name?: string | null;
  listingTitle: string;
  approved: boolean;
  reason?: string | null;
  listingUrl: string;
}): RenderedEmail {
  const { to, name, listingTitle, approved, reason, listingUrl } = opts;
  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name || "there")}, ${approved
      ? `your listing <strong>${esc(listingTitle)}</strong> was approved.`
      : `your listing <strong>${esc(listingTitle)}</strong> needs changes before it can go live.`}</p>
    ${!approved && reason ? `<p style="font-size:14px;line-height:1.6;color:#6B6A66;margin:0 0 16px;"><strong>Reason:</strong> ${esc(reason)}</p>` : ""}
    ${btn(approved ? "View your listing" : "Edit your listing", listingUrl)}
  `;
  return {
    to,
    subject: approved ? "Your listing was approved" : "Your listing needs changes",
    html: baseTemplate(approved ? "Listing Approved" : "Listing Needs Changes", body),
  };
}

// ─── Following ────────────────────────────────────────────────────────────────

// Only new notices from a named shop opt in. Structured v1 retries retain
// their original subject and HTML, including the unnamed maker fallback.
function followerEmailName(name: string, namedShop?: boolean) {
  return namedShop
    ? { makerName: `the shop ${name}`, opening: `The shop ${name}` }
    : { makerName: name, opening: name };
}

export function renderNewListingFromFollowedMakerEmail(opts: {
  to: string;
  makerName: string;
  namedShop?: boolean;
  listingTitle: string;
  listingPrice: string;
  listingUrl: string;
  listingImageUrl?: string;
}): RenderedEmail {
  const { to, listingTitle, listingPrice, listingUrl, listingImageUrl } = opts;
  const { makerName, opening } = followerEmailName(opts.makerName, opts.namedShop);

  const validImgUrl = safeImgUrl(listingImageUrl);
  const imageSection = validImgUrl
    ? `<p style="margin:0 0 16px;"><img src="${validImgUrl}" alt="${esc(listingTitle)}" style="max-width:100%;max-height:240px;display:block;" /></p>`
    : "";

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">${esc(opening)} just posted a new piece on Grainline.</p>
    <p style="font-size:12px;color:#6B6A66;margin:0 0 16px;">You're receiving this because you follow ${esc(makerName)} on Grainline.</p>
    ${imageSection}
    <p style="font-size:17px;font-weight:600;color:#2C1F1A;margin:0 0 4px;">${esc(listingTitle)}</p>
    <p style="font-size:15px;color:#6B6A66;margin:0 0 20px;">${esc(listingPrice)}</p>
    ${btn("View Listing", listingUrl)}
  `;

  return {
    to,
    subject: opts.namedShop
      ? `New listing from ${safeSubject(makerName)} on Grainline`
      : `${safeSubject(makerName)} just posted a new listing on Grainline`,
    html: baseTemplate("New Listing", body),
  };
}

export function sellerBroadcastEmailSubject(makerName: string) {
  return `Update from ${safeSubject(makerName)} on Grainline`;
}

export function renderSellerBroadcastEmail(opts: {
  to: string;
  makerName: string;
  namedShop?: boolean;
  message: string;
  imageUrl?: string | null;
}): RenderedEmail {
  const { to, message, imageUrl } = opts;
  const { makerName, opening } = followerEmailName(opts.makerName, opts.namedShop);
  const validImgUrl = safeImgUrl(imageUrl);
  const imageSection = validImgUrl
    ? `<p style="margin:0 0 16px;"><img src="${validImgUrl}" alt="Update from ${esc(makerName)}" style="max-width:100%;max-height:240px;display:block;" /></p>`
    : "";
  const feedUrl = `${APP_URL}/account/feed`;
  const messageHtml = esc(truncateTextWithEllipsis(message, 500)).replace(/\n/g, "<br>");

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">${esc(opening)} shared an update with their followers on Grainline.</p>
    <p style="font-size:12px;color:#6B6A66;margin:0 0 16px;">You're receiving this because you follow ${esc(makerName)} on Grainline and opted into maker broadcast emails.</p>
    ${imageSection}
    <p style="font-size:15px;line-height:1.6;color:#3D3D3A;margin:0 0 20px;">${messageHtml}</p>
    ${btn("View your feed", feedUrl)}
  `;

  return {
    to,
    subject: sellerBroadcastEmailSubject(makerName),
    html: baseTemplate("Maker Update", body),
  };
}

export function renderNewMessageEmail(opts: {
  recipientEmail: string;
  recipientName: string;
  senderName: string;
  senderNameKind?: "shop" | "profile";
  conversationUrl: string;
}) {
  const { recipientEmail, recipientName, senderName, senderNameKind, conversationUrl } = opts;
  const name = recipientName || "there";
  const source = senderNameKind && senderName
    ? `from the ${senderNameKind === "shop" ? "shop" : "profile"} <strong>${esc(senderName)}</strong>`
    : "on Grainline";

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)},<br>You have a new message ${source}.</p>
    <p style="font-size:13px;color:#6B6A66;margin:0 0 16px;">Open the conversation to read and reply.</p>
    ${btn("View Conversation", conversationUrl)}
  `;

  return {
    to: recipientEmail,
    subject: "New message on Grainline",
    html: baseTemplate("New Message", body),
  };
}

export async function sendNewMessageEmail(opts: Parameters<typeof renderNewMessageEmail>[0]) {
  const email = renderNewMessageEmail(opts);
  await send(email.to, email.subject, email.html, {
    preferenceKey: "EMAIL_NEW_MESSAGE",
  });
}

export async function sendNewReviewEmail(opts: {
  sellerEmail: string;
  sellerName: string;
  buyerName: string | null;
  listingTitle: string;
  rating: number;
  reviewPreview: string;
  reviewUrl: string;
}) {
  const { sellerEmail, sellerName, buyerName, listingTitle, rating, reviewUrl } = opts;
  const name = sellerName || "there";
  const buyer = buyerName ? `the buyer ${buyerName}` : "A buyer";
  const ratingDisplay = Number.isInteger(rating) ? `${rating}` : rating.toFixed(1);

  const body = `
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px;">Hi ${esc(name)}, <strong>${esc(buyer)}</strong> left a review on <strong>${esc(listingTitle)}</strong>.</p>
    <p style="font-size:18px;font-weight:600;margin:0 0 8px;">${esc(ratingDisplay)} out of 5 stars</p>
    <p style="font-size:13px;color:#6B6A66;margin:0 0 16px;">Open Grainline to read the full review and reply on the listing page.</p>
    ${btn("View Review", reviewUrl)}
  `;

  await send(
    sellerEmail,
    `New ${ratingDisplay}-star review from ${safeSubject(buyer)} on Grainline`,
    baseTemplate("New Review", body),
    { preferenceKey: "EMAIL_NEW_REVIEW" },
  );
}
