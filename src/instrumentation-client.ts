// This file configures the initialization of Sentry on the client.
// The added config here will be used whenever a users loads a page in their browser.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from "@sentry/nextjs";
import { beforeBreadcrumb, beforeSend, beforeSendSpan, beforeSendTransaction } from "@/lib/sentryFilter";
import { resolveClientSentryDsn } from "@/lib/sentryDsn";

Sentry.init({
  dsn: resolveClientSentryDsn({
    NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
  }),

  // Define how likely traces are sampled. Adjust this value in production, or use tracesSampler for greater control.
  tracesSampleRate: 0.1,
  // Enable logs to be sent to Sentry
  enableLogs: false,

  // Enable sending user PII (Personally Identifiable Information)
  // https://docs.sentry.io/platforms/javascript/guides/nextjs/configuration/options/#sendDefaultPii
  sendDefaultPii: false,

  beforeSend,
  beforeSendSpan,
  beforeSendTransaction,
  beforeBreadcrumb,
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
