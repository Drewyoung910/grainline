import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { beforeBreadcrumb, beforeSend } = await import("../src/lib/sentryFilter.ts");

describe("Sentry beforeSend filtering", () => {
  it("drops common browser and network noise before upload", () => {
    assert.equal(beforeSend({ message: "ResizeObserver loop completed with undelivered notifications." }), null);
    assert.equal(beforeSend({ exception: { values: [{ value: "ChunkLoadError: Loading chunk 7 failed" }] } }), null);
  });

  it("drops bot-only Stripe.js load failures without hiding buyer checkout failures", () => {
    assert.equal(
      beforeSend({
        exception: { values: [{ value: "Error: Failed to load Stripe.js" }] },
        tags: { browser: "Googlebot 2.1", "browser.name": "Googlebot", device: "Smartphone" },
      }),
      null,
    );

    const buyerEvent = beforeSend({
      exception: { values: [{ value: "Error: Failed to load Stripe.js" }] },
      tags: { browser: "Mobile Safari 26.0.1", "browser.name": "Mobile Safari" },
    });
    assert.equal(buyerEvent?.exception?.values?.[0]?.value, "Error: Failed to load Stripe.js");
  });

  it("redacts sensitive headers, cookies, query params, and user PII", () => {
    const event = beforeSend({
      request: {
        headers: {
          authorization: "Bearer secret",
          cookie: "session=abc",
          referer: "https://thegrainline.com/legal/data-request?email=buyer@example.com&token=secret-token",
          "x-forwarded-for": "203.0.113.7, 198.51.100.9",
          "x-trace-id": "trace-123",
        },
        cookies: { session: "abc" },
        query_string: "token=secret-token&safe=value",
        url: "https://thegrainline.com/unsubscribe?signature=abc&email=buyer@example.com",
      },
      user: {
        id: "user_123",
        email: "buyer@example.com",
        ip_address: "127.0.0.1",
      },
    });

    assert.deepEqual(event.request.headers, {
      authorization: "[redacted]",
      cookie: "[redacted]",
      referer: "[redacted-url]",
      "x-forwarded-for": "[redacted]",
      "x-trace-id": "trace-123",
    });
    assert.deepEqual(event.request.cookies, {});
    assert.equal(event.request.query_string, undefined);
    assert.equal(
      event.request.url,
      "https://thegrainline.com/unsubscribe",
    );
    assert.deepEqual(event.user, { id: "user_123" });
  });

  it("redacts percent-encoded emails outside query values", () => {
    const event = {
      message: "Failed for jane.doe%40gmail.com and buyer%252Btag%2540example.com",
      transaction: "/admin/users/jane.doe%40gmail.com/edit",
    };
    const scrubbed = beforeSend(event);
    assert.doesNotMatch(JSON.stringify(scrubbed), /jane\.doe|gmail|example\.com/u);
  });

  it("redacts percent-encoded email query values", () => {
    const event = beforeSend({
      message: "Request failed for /legal/data-request?email=buyer%2Btag%40example.com",
      request: {
        query_string: "email=buyer%2Btag%40example.com&safe=value",
        url: "https://thegrainline.com/legal/data-request?email=buyer%2Btag%40example.com",
      },
    });

    assert.equal(
      event.message,
      "Request failed for /legal/data-request",
    );
    assert.equal(event.request.query_string, undefined);
    assert.equal(
      event.request.url,
      "https://thegrainline.com/legal/data-request",
    );
  });

  it("redacts nested query values whose bounded decoding contains an email", () => {
    const nested =
      "%2Flegal%2Fdata-request%3Femail%3Dbuyer%252Btag%2540example.com";
    const event = beforeSend({
      request: {
        query_string: `redirect_url=${nested}&safe=value`,
        url: `https://thegrainline.com/sign-in?redirect_url=${nested}&safe=value`,
      },
    });

    assert.equal(event.request.query_string, undefined);
    assert.equal(
      event.request.url,
      "https://thegrainline.com/sign-in",
    );

    const safeNested = "%2Fbrowse%3Fq%3Dwalnut";
    const safeEvent = beforeSend({
      request: {
        query_string: `redirect_url=${safeNested}&safe=value`,
      },
    });
    assert.equal(safeEvent.request.query_string, undefined);
  });

  it("redacts address autocomplete query text from request context", () => {
    const event = beforeSend({
      transaction: "GET /api/address/autocomplete?q=123%20Main%20St&safe=1",
      request: {
        query_string: "q=123%20Main%20St%20Apt%204&safe=1",
        url: "https://thegrainline.com/api/address/autocomplete?q=123%20Main%20St%20Apt%204&safe=1",
      },
    });

    assert.equal(event.transaction, "GET /api/address/autocomplete");
    assert.equal(event.request.query_string, undefined);
    assert.equal(
      event.request.url,
      "https://thegrainline.com/api/address/autocomplete",
    );
  });

  it("redacts nested extra/context/tag payloads", () => {
    const event = beforeSend({
      extra: {
        email: "seller@example.com",
        emailHash: "sha256:0123456789abcdef01234567",
        badEmailHash: "seller@example.com",
        nested: { stripeSecret: "sk_test_123", note: "Contact buyer@example.com" },
      },
      contexts: {
        app: { token: "secret", visible: "ok" },
      },
      tags: {
        path: "/dashboard",
        session: "abc",
      },
    });

    assert.deepEqual(event.extra, {
      email: "[redacted]",
      emailHash: "sha256:0123456789abcdef01234567",
      badEmailHash: "[redacted]",
      nested: { stripeSecret: "[redacted]", note: "Contact [redacted-email]" },
    });
    assert.deepEqual(event.contexts, {
      app: { token: "[redacted]", visible: "ok" },
    });
    assert.deepEqual(event.tags, {
      path: "/dashboard",
      session: "[redacted]",
    });
  });

  it("redacts sensitive data from top-level messages, transactions, and exception values", () => {
    const event = beforeSend({
      message: "Failed to email buyer@example.com for /checkout/success?session_id=cs_test_123 after https://api.stripe.com/v1/payment_intents/pi_1234567890abcdef",
      transaction: "GET /unsubscribe?token=secret-token&email=seller@example.com",
      exception: {
        values: [
          {
            type: "Error",
            value:
              "Stripe rejected customer buyer@example.com with client_secret=secret_123, transfer tr_1234567890abcdef, event svix_1234567890abcdef, cuid c123456789012345678901234, and 0123456789abcdef0123456789abcdef",
            stacktrace: {
              frames: [
                {
                  filename: "route.ts",
                  vars: {
                    email: "buyer@example.com",
                    safe: "visible",
                  },
                },
              ],
            },
          },
        ],
      },
    });

    assert.equal(
      event.message,
      "Failed to email [redacted-email] for /checkout/success after [redacted-url]",
    );
    assert.equal(event.transaction, "GET /unsubscribe");
    assert.equal(
      event.exception.values[0].value,
      "Stripe rejected customer [redacted-email] with client_secret=[redacted], transfer [redacted-token], event [redacted-token], cuid [redacted-token], and [redacted-token]",
    );
    assert.deepEqual(event.exception.values[0].stacktrace.frames[0].vars, {
      email: "[redacted]",
      safe: "visible",
    });
  });

  it("redacts URLs and sensitive breadcrumb data before upload", () => {
    const breadcrumb = beforeBreadcrumb({
      category: "fetch",
      message: "POST /api/account/export?token=secret",
      data: {
        url: "https://thegrainline.com/checkout/success?session_id=cs_test_123&safe=1",
        requestHeaders: { cookie: "session=abc", "x-trace-id": "trace-123" },
      },
    });

    assert.equal(breadcrumb.message, "POST /api/account/export");
    assert.equal(
      breadcrumb.data.url,
      "[redacted-url]",
    );
    assert.deepEqual(breadcrumb.data.requestHeaders, {
      cookie: "[redacted]",
      "x-trace-id": "trace-123",
    });
  });
});

describe("location and search privacy", () => {
  it("removes bodies, raw params, fragment and coordinates from error diagnostics", () => {
    for (const query_string of ["lat=36.98765&q=canary", [["lng", "-96.12345"]], { near: "canary" }]) {
      const result = beforeSend({
        transaction: "GET /browse?lat=36.98765&q=canary",
        request: { url: "https://canary:abc@thegrainline.com/browse?lat=36.98765#canary", query_string,
          data: { address: "canary" }, env: { QUERY_STRING: "canary" } },
        breadcrumbs: [{ data: { from: "/map?near=canary", to: "/browse?tag=canary" } }],
        contexts: { map: { latitude: 36.98765, lng: -96.12345, q: "canary" } },
      });
      assert.doesNotMatch(JSON.stringify(result), /canary|36\.98765|96\.12345/);
      assert.equal(result.request.url, "https://thegrainline.com/browse");
      assert.equal(result.transaction, "GET /browse");
    }
  });
  it("keeps trace identifiers but strips nested location and search data", async () => {
    const { beforeSendTransaction, beforeSendSpan } = await import("../src/lib/sentryFilter.ts");
    const span = { span_id: "fabcfa1234567890", trace_id: "a".repeat(32),
      description: "GET /browse?q=canary", data: { "url.query": "q=canary", "url.fragment": "canary", lat: 36.98765 } };
    const filtered = beforeSendSpan(span);
    const trace = beforeSendTransaction({ type: "transaction", transaction: "/map?near=canary",
      request: { data: "canary" }, contexts: { trace: { trace_id: span.trace_id, data: span.data } }, spans: [span] });
    assert.doesNotMatch(JSON.stringify([trace, filtered]), /canary|36\.98765/);
    assert.equal(trace.contexts.trace.trace_id, span.trace_id);
    assert.equal(trace.spans[0].trace_id, span.trace_id);
    assert.equal(filtered.span_id, span.span_id);
  });
});

it("does not forward routing and location headers in requests, spans or breadcrumbs", async () => {
  const { beforeSendTransaction, beforeSendSpan } = await import("../src/lib/sentryFilter.ts");
  const headers = {
    "x-vercel-ip-latitude": "34.67891",
    "X-Vercel-IP-City": "city-canary",
    "x-nextjs-matched-path": "/map?near=city-canary",
    "x-unknown-contact": "street-canary",
    "x-trace-id": "trace-123",
  };
  const event = beforeSendTransaction({
    transaction: "POST /map",
    request: { headers },
    contexts: { trace: { data: { "http.request.header.x-vercel-ip-city": "city-canary" } } },
  });
  const breadcrumb = beforeBreadcrumb({ data: { requestHeaders: headers } });
  const span = beforeSendSpan({ data: { "http.request.header.x-contact": "street-canary" } });
  assert.doesNotMatch(JSON.stringify([event, breadcrumb, span]), /34\.67891|canary/);
  assert.equal(event.request.headers["x-trace-id"], "trace-123");
  assert.equal(breadcrumb.data.requestHeaders["x-trace-id"], "trace-123");
});
