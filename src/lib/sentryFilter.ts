import type { Breadcrumb, BreadcrumbHint, ErrorEvent, EventHint, TransactionEvent, SpanJSON } from "@sentry/core";

const NOISY_PATTERNS = [
  /ResizeObserver loop/i,
  /AbortError/i,
  /The operation was aborted/i,
  /Load failed/i,
  /Failed to fetch/i,
  /NetworkError/i,
  /ChunkLoadError/i,
  /Loading chunk \d+ failed/i,
];

const SECRET_KEY_PATTERN = /(authorization|cookie|set-cookie|email|ip[_-]?address|token|secret|password|api[_-]?key|session|clerk|stripe|resend)/i;
const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const EMAIL_DETECTION_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const EMAIL_QUERY_PATTERN = /(^|[?&\s])((?:[^?&=\s]*email[^?&=\s]*)=)[^&\s,]+/gi;
const QUERY_VALUE_PATTERN = /(^|[?&\s])([^?&=\s]+)=([^&\s,]+)/gi;
const URL_PATTERN = /https?:\/\/[^\s"'<>]+/gi;
const TOKEN_QUERY_PATTERN = /(^|[?&\s])((?:token|signature|sig|code|session_id|client_secret)=)[^&\s,]+/gi;
const PRIVATE_FIELD = /(?:^|[._-])(?:lat|lng|lon|longitude|latitude|near|coordinates|q|query|query_string|search|fragment|redirect_url|body|address|request_body|response_body|statement)$/i;
const PATH_QUERY_OR_FRAGMENT = /(^|[\s"'(=:])((?:\.{0,2}\/)[^\s"'<>?#]*)[?#][^\s"'<>]*/g;
const PROVIDER_TOKEN_PATTERN = /\b(?:acct_|ch_|cs_|cu_|evt_|in_|pi_|po_|re_|rk_|seti_|sk_|pk_|tr_|txn_|whsec_|svix_|v1_|eyJ)[A-Za-z0-9._~+/=-]{12,}\b/g;
const CUID_PATTERN = /\bc[a-z0-9]{24,}\b/g;
const LONG_HEX_PATTERN = /\b[a-f0-9]{32,}\b/gi;
const EMAIL_HASH_KEY_PATTERN = /(^|[_-])emailHash$/i;
const EMAIL_HASH_VALUE_PATTERN = /^sha256:[a-f0-9]{24}$/;
const HEADER_BAG = /^(?:(?:http[._-])?(?:request|response)[._-]?)?headers$/i;
const HEADER_ATTRIBUTE = /^(?:http[._-])?(?:request|response)[._-]headers?[._-]/i;

function eventText(event: ErrorEvent, hint?: EventHint) {
  const exceptionValues = event.exception?.values?.map((value) => value.value).filter(Boolean).join(" ") ?? "";
  const originalException =
    hint?.originalException instanceof Error
      ? `${hint.originalException.name} ${hint.originalException.message}`
      : typeof hint?.originalException === "string"
        ? hint.originalException
        : "";
  return [event.message, exceptionValues, originalException].filter(Boolean).join(" ");
}

function isKnownBot(value: string) {
  return /\b(googlebot|bingbot|duckduckbot|slurp|baiduspider|yandexbot|spider|crawler|bot)\b/i.test(value);
}

function isBotStripeLoadFailure(event: ErrorEvent, text: string) {
  if (!/Failed to load Stripe\.js/i.test(text)) return false;

  const requestHeaders =
    event.request?.headers && typeof event.request.headers === "object"
      ? Object.values(event.request.headers as Record<string, string>).join(" ")
      : "";
  const tagText =
    event.tags && typeof event.tags === "object"
      ? Object.entries(event.tags as Record<string, unknown>)
          .map(([key, value]) => `${key}:${String(value)}`)
          .join(" ")
      : "";
  return isKnownBot(`${requestHeaders} ${tagText}`);
}

// An address encoded once or more, anywhere in a message or path: name%40host.tld or name%2540host.tld.
const ENCODED_EMAIL_PATTERN = /[A-Z0-9._%+-]+%(?:25)*40[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function containsEmailAfterBoundedDecode(value: string) {
  let candidate = value;
  for (let pass = 0; pass < 3; pass += 1) {
    if (EMAIL_DETECTION_PATTERN.test(candidate)) return true;
    if (!candidate.includes("%")) return false;

    let decoded;
    try {
      decoded = decodeURIComponent(candidate);
    } catch {
      return false;
    }
    if (decoded === candidate) return false;
    candidate = decoded;
  }
  return EMAIL_DETECTION_PATTERN.test(candidate);
}

function scrubEncodedEmailQueryValues(value: string) {
  return value.replace(
    QUERY_VALUE_PATTERN,
    (match, prefix: string, key: string, queryValue: string) =>
      containsEmailAfterBoundedDecode(queryValue)
        ? `${prefix}${key}=[redacted-email]`
        : match,
  );
}

function scrubString(value: string, opts: { redactUrls?: boolean } = {}) {
  let scrubbed = scrubEncodedEmailQueryValues(value)
    .replace(EMAIL_QUERY_PATTERN, "$1$2[redacted-email]")
    .replace(ENCODED_EMAIL_PATTERN, "[redacted-email]")
    .replace(EMAIL_PATTERN, "[redacted-email]")
    .replace(TOKEN_QUERY_PATTERN, "$1$2[redacted]");
  if (opts.redactUrls) scrubbed = scrubbed.replace(URL_PATTERN, "[redacted-url]");
  return scrubbed
    .replace(PATH_QUERY_OR_FRAGMENT, "$1$2")
    .replace(PROVIDER_TOKEN_PATTERN, "[redacted-token]")
    .replace(CUID_PATTERN, "[redacted-token]")
    .replace(LONG_HEX_PATTERN, "[redacted-token]");
}

function scrubValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[redacted-depth]";
  if (typeof value === "string") return scrubString(value, { redactUrls: true });
  if (value == null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (HEADER_BAG.test(key)) {
      out[key] = child && typeof child === "object" && !Array.isArray(child)
        ? scrubHeaders(child as Record<string, unknown>) : "[redacted]";
      continue;
    }
    if (HEADER_ATTRIBUTE.test(key)) {
      out[key] = "[redacted]";
      continue;
    }
    const preserveHashedEmail = EMAIL_HASH_KEY_PATTERN.test(key) &&
      typeof child === "string" &&
      EMAIL_HASH_VALUE_PATTERN.test(child);
    // Preserve SDK correlation IDs, which would otherwise match the long hex filter.
    const traceId = key === "trace_id" && typeof child === "string" && /^[0-9a-f]{32}$/i.test(child);
    out[key] = preserveHashedEmail || traceId ? child
      : SECRET_KEY_PATTERN.test(key) || PRIVATE_FIELD.test(key) ? "[redacted]" : scrubValue(child, depth + 1);
  }
  return out;
}

function scrubHeaders(headers: Record<string, unknown>) {
  const scrubbed: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    // Request headers can include location, routing state and arbitrary input.
    // Keep only bounded trace values. Bot classification runs before this.
    if (/^x-(trace|request)-id$/i.test(key) && typeof value === "string" && /^[a-z0-9_-]{8,128}$/i.test(value)) {
      scrubbed[key] = scrubString(value, { redactUrls: true });
    } else if (/^referer$/i.test(key)) {
      scrubbed[key] = "[redacted-url]";
    } else if (SECRET_KEY_PATTERN.test(key) || /^x-forwarded-for$/i.test(key)) {
      scrubbed[key] = "[redacted]";
    }
  }
  return scrubbed;
}

export function beforeSend(event: ErrorEvent, hint?: EventHint): ErrorEvent | null {
  const text = eventText(event, hint);
  if (isBotStripeLoadFailure(event, text)) return null;
  if (NOISY_PATTERNS.some((pattern) => pattern.test(text))) return null;

  return sanitizeEvent(event);
}

function requestPath(value: string) {
  try {
    const url = new URL(value, "https://local.invalid");
    if (url.protocol !== "https:" && url.protocol !== "http:") return "[redacted-url]";
    const origin = value.startsWith("/") ? "" : url.origin;
    return scrubString(origin + url.pathname);
  } catch {
    return "[redacted-url]";
  }
}

export function beforeSendSpan(span: SpanJSON): SpanJSON {
  // Keep timing, status and trace IDs intact.
  const result = { ...span };
  if (result.description) result.description = scrubString(result.description, { redactUrls: true });
  if (result.data) result.data = scrubValue(result.data) as SpanJSON["data"];
  return result;
}

export function beforeSendTransaction(event: TransactionEvent): TransactionEvent {
  return sanitizeEvent(event);
}

function sanitizeEvent<T extends ErrorEvent | TransactionEvent>(event: T): T {
  if (typeof event.message === "string") event.message = scrubString(event.message, { redactUrls: true });
  if (typeof event.transaction === "string") event.transaction = scrubString(event.transaction, { redactUrls: true });
  if (event.exception) event.exception = scrubValue(event.exception) as ErrorEvent["exception"];
  if (event.spans) event.spans = event.spans.map(beforeSendSpan);
  if (event.breadcrumbs) event.breadcrumbs = scrubValue(event.breadcrumbs) as ErrorEvent["breadcrumbs"];

  if (event.request) {
    // Rebuild from a small allowlist. The SDK allows query strings in multiple
    // representations, and a body or server environment can include arbitrary user data.
    const { url, method, headers, cookies } = event.request;
    event.request = {
      ...(method && { method }),
      ...(url && { url: requestPath(url) }),
      ...(headers && { headers: scrubHeaders(headers) }),
      ...(cookies && { cookies: {} }),
    };
  }

  if (event.user) {
    event.user = event.user.id ? { id: event.user.id } : {};
  }

  if (event.extra) event.extra = scrubValue(event.extra) as ErrorEvent["extra"];
  if (event.contexts) event.contexts = scrubValue(event.contexts) as ErrorEvent["contexts"];
  if (event.tags) event.tags = scrubValue(event.tags) as ErrorEvent["tags"];

  return event;
}

export function beforeBreadcrumb(breadcrumb: Breadcrumb, _hint?: BreadcrumbHint): Breadcrumb | null {
  return scrubValue(breadcrumb) as Breadcrumb;
}
