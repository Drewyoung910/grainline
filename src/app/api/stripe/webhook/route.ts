// src/app/api/stripe/webhook/route.ts
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import type Stripe from "stripe";
import { checkoutRecoveryOptions, matchesPaymentSession } from "@/lib/checkoutStockReservationRepairState";
import { stripe } from "@/lib/stripe";
import { constructPrimaryStripeWebhookEvent } from "@/lib/stripeWebhookSignatureRotation.mjs";
import { prisma } from "@/lib/db";
import {
  createNotificationOrThrow,
  shouldSendEmail,
} from "@/lib/notifications";
import { NOTIFICATION_SOURCE_TYPES } from "@/lib/notificationSources";
import {
  renderFirstSaleCongratsEmail,
  renderOrderConfirmedBuyerEmail,
  renderOrderConfirmedSellerEmail,
} from "@/lib/email";
import {
  enqueueEmailOutboxOnce,
  processEmailOutboxJobById,
  type QueuedEmail,
} from "@/lib/emailOutbox";
import { processNewlyEnqueuedEmailOutboxJob } from "@/lib/emailOutboxImmediate";
import { releaseCheckoutLock } from "@/lib/checkoutSessionLock";
import { DEFAULT_CURRENCY } from "@/lib/money";
import { recordWebhookFailureSpike } from "@/lib/webhookFailureSpike";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { isRequestBodyTooLargeError, readBoundedText } from "@/lib/requestBody";
import {
  beginStripeWebhookEvent,
  markStripeWebhookEventFailed,
  markStripeWebhookEventProcessed,
} from "@/lib/stripeWebhookEvents";
import { mirrorStripeChargesEnabled } from "@/lib/stripeWebhookMirror";
import { isPickupRateObjectId } from "@/lib/shippingQuoteState";
import { sanitizeEmailOutboxError } from "@/lib/emailOutboxSanitize";
import {
  restoreUnorderedCheckoutStockOnce,
  type CheckoutStockRestoreLineItem,
} from "@/lib/checkoutStockRestore";
import { isStripeSessionUniqueConstraintError } from "@/lib/stripeWebhookEventState";
import { releaseBlockedCheckoutLegacyRefundLock } from "@/lib/orderLegacyRefundLockAuthority";
import { stripeWebhookCreatedSeconds } from "@/lib/stripeConnectV2";
import { processStripePayoutFailedEvent } from "@/lib/stripePayoutWebhook";
import { createOrderFromPaidCheckout } from "@/lib/orderPaidCheckoutAuthority";
import { readCheckoutPostpaymentProjection } from "@/lib/orderCheckoutPostpaymentAuthority";
import { firstSaleCongratsDedupKey } from "@/lib/orderCheckoutPostpaymentState";
import { readExistingCheckoutOrder } from "@/lib/orderCheckoutExistingAuthority";
import { refreshCommittedInventoryCaches } from "@/lib/searchCache";
import {
  checkoutItemsSubtotalCents,
  isLikelyThinStripeEventObject,
  isStaleStripeEvent,
  latestSuccessfulRefund,
  normalizeShippoRateObjectId,
  paidCheckoutShippingTitle,
  parseBoundedPositiveInt,
  parseOptionalNonNegativeInt,
  requireCheckoutChargedTotalCents,
  retrievedStripeEventMatchesSignedEnvelope,
  SHIPPING_ESTIMATED_DAYS_MAX,
} from "@/lib/stripeWebhookState";
import { claimBlockedCheckoutOrderRefund } from "@/lib/orderRefundClaimAuthority";
import {
  orderRefundProviderEvidence,
  type OrderRefundProviderEvidence,
  type OrderRefundRecordResult,
} from "@/lib/orderRefundRecordAuthority";
import { finalizeBlockedCheckoutOrderRefund } from "@/lib/orderRefundFinalization";
import {
  isOrderRefundProviderReconciliationRequiredError,
  resolveOrderRefundProviderOutcome,
} from "@/lib/orderRefundProviderReconciliation";
import { getPrismaRawSqlState } from "@/lib/prismaRawSqlError";
import { markOrderRefundClaimAmbiguous } from "@/lib/orderRefundReconciliationAuthority";
import { bindBlockedCheckoutTransfer } from "@/lib/blockedCheckoutTransferAuthority";
import { assertCheckoutPaymentReference, resolveCheckoutPaymentIntentRefs } from "@/lib/checkoutPaymentIntentRefs";
import {
  applySignedDisputeWebhook,
  applySignedRefundWebhook,
  observeSignedRefund,
} from "@/lib/orderPaymentSignedWebhook";
import { recordCheckoutRefundReview } from "@/lib/orderCheckoutRefundReviewAuthority";
import { claimOrderDisputeRecoveryForEvent } from "@/lib/orderDisputeRecoveryAuthority";
import {
  disputeRecoveryErrorSummary,
  settleOrderDisputeRecovery,
} from "@/lib/orderDisputeRecoveryProvider";
export const runtime = "nodejs";
export const maxDuration = 60;

const STRIPE_WEBHOOK_BODY_MAX_BYTES = 1024 * 1024;
const STRIPE_WEBHOOK_RETRY_AFTER_SECONDS = 30;

type CheckoutSessionShippingDetails = {
  shipping_details?: {
    address?: Record<string, string | null> | null;
  } | null;
};

function checkoutSessionShippingAddress(session: Stripe.Checkout.Session) {
  return (session as Stripe.Checkout.Session & CheckoutSessionShippingDetails).shipping_details?.address ?? null;
}

async function listAllCheckoutSessionLineItems(sessionId: string): Promise<CheckoutStockRestoreLineItem[]> {
  const lineItems: CheckoutStockRestoreLineItem[] = [];
  const seen = new Set<string>();
  let startingAfter: string | undefined;

  do {
    const page = await stripe.checkout.sessions.listLineItems(sessionId, {
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
      expand: ["data.price.product"],
    });
    if (typeof page.has_more !== "boolean" || (!page.data.length && (page.has_more || startingAfter))) {
      throw new Error("Incomplete checkout line item page");
    }
    for (const item of page.data) {
      if (!item.id || seen.has(item.id)) throw new Error("Invalid checkout line item cursor");
      seen.add(item.id);
    }
    lineItems.push(...(page.data as CheckoutStockRestoreLineItem[]));
    startingAfter = page.has_more ? page.data.at(-1)?.id : undefined;
  } while (startingAfter);

  return lineItems;
}

async function checkoutSessionPaymentIntentRefs(session: Stripe.Checkout.Session) {
  return resolveCheckoutPaymentIntentRefs(session, {
    retrievePaymentIntent: (paymentIntentId, params) =>
      stripe.paymentIntents.retrieve(paymentIntentId, params),
    retrieveCharge: (chargeId, params) =>
      stripe.charges.retrieve(chargeId, params),
  });
}

const STRIPE_DISPUTE_EVENT_TYPES = new Set([
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
  "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated",
]);
export async function POST(req: Request) {
  const accountDeadline = Date.now() + 40_000;
  const signature = (await headers()).get("stripe-signature");
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const nextSecret = process.env.STRIPE_WEBHOOK_SECRET_NEXT;
  let event: Stripe.Event;

  if (!secret || (nextSecret !== undefined && (!nextSecret || nextSecret === secret))) {
    Sentry.captureMessage("Stripe webhook secret is not configured", {
      level: "fatal",
      tags: { source: "stripe_webhook_config" },
    });
    await recordWebhookFailureSpike({ webhook: "stripe", kind: "config", status: HTTP_STATUS.SERVICE_UNAVAILABLE });
    return NextResponse.json(
      { error: "Webhook temporarily unavailable" },
      { status: HTTP_STATUS.SERVICE_UNAVAILABLE },
    );
  }
  // Nothing below this point has proved it came from the provider. Junk requests must
  // not spend Sentry events or Redis commands, or a flood could blind monitoring and
  // exhaust the budget the fail-closed limiters depend on.
  if (!signature) {
    return NextResponse.json({ error: "Missing Stripe signature" }, { status: HTTP_STATUS.BAD_REQUEST });
  }

  let body = "";
  try {
    body = await readBoundedText(req, STRIPE_WEBHOOK_BODY_MAX_BYTES);
  } catch (err) {
    if (isRequestBodyTooLargeError(err)) {
      return NextResponse.json({ error: "Payload too large" }, { status: HTTP_STATUS.PAYLOAD_TOO_LARGE });
    }
    throw err;
  }

  try {
    event = constructPrimaryStripeWebhookEvent({ body, signature, primarySecret: secret,
      nextSecret, constructEvent: (payload, header, key) => stripe.webhooks.constructEvent(payload, header, key) });
  } catch (err: unknown) {
    console.error("Stripe webhook signature verification failed:", sanitizeEmailOutboxError(err));
    return NextResponse.json({ error: "Invalid signature" }, { status: HTTP_STATUS.BAD_REQUEST });
  }

  const eventCreatedSeconds = stripeWebhookCreatedSeconds(
    (event as { created?: number | string | null }).created,
  );
  if (eventCreatedSeconds == null || isStaleStripeEvent(eventCreatedSeconds)) {
    Sentry.captureMessage("Stripe webhook event is too old", {
      level: "warning",
      tags: { source: "stripe_webhook_stale_event" },
      extra: { stripeEventId: event.id, stripeEventType: event.type, stripeEventCreated: event.created },
    });
    await recordWebhookFailureSpike({
      webhook: "stripe",
      kind: "stale_event",
      status: HTTP_STATUS.BAD_REQUEST,
      extra: { stripeEventId: event.id, stripeEventType: event.type },
    });
    return NextResponse.json({ error: "Stale Stripe event" }, { status: HTTP_STATUS.BAD_REQUEST });
  }
  const signedPaymentTime = new Date(eventCreatedSeconds * 1000);
  const refundUpdate = event.type === "refund.failed" || event.type === "refund.updated";
  if (refundUpdate) {
    const key = process.env.STRIPE_SECRET_KEY;
    const mode = key?.match(/^(?:sk|rk)_(live|test)_/)?.[1];
    if (!mode || event.livemode !== (mode === "live") || event.account != null || event.context != null) {
      return NextResponse.json({ error: "Unexpected refund source" }, { status: HTTP_STATUS.BAD_REQUEST });
    }
  }

  let reservation: Awaited<ReturnType<typeof beginStripeWebhookEvent>>;
  try {
    const sourceObjectId = (event.data.object as { id?: unknown }).id;
    if (typeof sourceObjectId !== "string" || sourceObjectId.length === 0) {
      throw new Error("Stripe webhook event object is missing its source id");
    }
    reservation = await beginStripeWebhookEvent(
      event.id,
      event.type,
      sourceObjectId,
    );
  } catch (err) {
    Sentry.captureException(err, {
      tags: { source: "stripe_webhook_reservation" },
      extra: { stripeEventId: event.id, stripeEventType: event.type },
    });
    await recordWebhookFailureSpike({
      webhook: "stripe",
      kind: "reservation",
      status: HTTP_STATUS.SERVICE_UNAVAILABLE,
      extra: { stripeEventId: event.id, stripeEventType: event.type },
    });
    return NextResponse.json(
      { error: "Webhook temporarily unavailable" },
      { status: HTTP_STATUS.SERVICE_UNAVAILABLE },
    );
  }
  if (reservation.action === "processed") return NextResponse.json({ ok: true });
  if (reservation.action === "in_progress") {
    return NextResponse.json(
      { ok: false, status: reservation.action },
      { status: HTTP_STATUS.SERVICE_UNAVAILABLE, headers: { "Retry-After": String(STRIPE_WEBHOOK_RETRY_AFTER_SECONDS) } },
    );
  }
  const claimGeneration = reservation.claimGeneration;

  async function markCurrentStripeWebhookEventFailed(handlerErr: unknown) {
    try {
      await markStripeWebhookEventFailed(event.id, claimGeneration, handlerErr);
    } catch (markErr) {
      Sentry.captureException(markErr, {
        tags: { source: "stripe_webhook_mark_failed" },
        extra: { stripeEventId: event.id, stripeEventType: event.type },
      });
    }
  }

  // Handle Stripe Workbench Snapshot thin events:
  // thin events only carry { id, object } (≤3 keys) in data.object. Keep the
  // signed envelope and copy in only the retrieved data.object after matching.
  const rawDataObj = (event as { data?: { object?: unknown } }).data?.object as
    | Record<string, unknown>
    | undefined;
  if (rawDataObj && isLikelyThinStripeEventObject(rawDataObj)) {
    try {
      const retrievedEvent = await stripe.events.retrieve(event.id);
      if (!retrievedStripeEventMatchesSignedEnvelope(event, retrievedEvent)
        || (refundUpdate && (retrievedEvent.livemode !== event.livemode
          || retrievedEvent.account != null || retrievedEvent.context != null
          || rawDataObj.object !== "refund" || !("id" in retrievedEvent.data.object)
          || retrievedEvent.data.object.id !== rawDataObj.id))) {
        Sentry.captureMessage("Stripe thin event retrieve mismatch", {
          level: "warning",
          tags: { source: "stripe_webhook_thin_event_mismatch" },
          extra: {
            signedEventId: event.id,
            signedEventType: event.type,
            signedEventCreated: event.created,
            signedApiVersion: event.api_version,
            retrievedEventId: retrievedEvent.id,
            retrievedEventType: retrievedEvent.type,
            retrievedEventCreated: retrievedEvent.created,
            retrievedApiVersion: retrievedEvent.api_version,
          },
        });
        await recordWebhookFailureSpike({
          webhook: "stripe",
          kind: "thin_event_mismatch",
          status: HTTP_STATUS.BAD_REQUEST,
          extra: { stripeEventId: event.id, stripeEventType: event.type },
        });
        await markCurrentStripeWebhookEventFailed(new Error("Retrieved thin event did not match signed envelope"));
        return NextResponse.json({ error: "Retrieved event mismatch" }, { status: HTTP_STATUS.BAD_REQUEST });
      }
      event = {
        ...event,
        data: {
          ...event.data,
          object: retrievedEvent.data.object,
        },
      } as Stripe.Event;
    } catch (retrieveErr) {
      console.error("Webhook: failed to retrieve full event:", sanitizeEmailOutboxError(retrieveErr));
      Sentry.captureException(retrieveErr, {
        tags: { source: "stripe_webhook_thin_event_retrieve" },
        extra: { stripeEventId: event.id, stripeEventType: event.type },
      });
      await recordWebhookFailureSpike({
        webhook: "stripe",
        kind: "thin_event_retrieve",
        status: HTTP_STATUS.SERVICE_UNAVAILABLE,
        extra: { stripeEventId: event.id, stripeEventType: event.type },
      });
      await markCurrentStripeWebhookEventFailed(retrieveErr);
      return NextResponse.json(
        { error: "Failed to retrieve event" },
        { status: HTTP_STATUS.SERVICE_UNAVAILABLE },
      );
    }
  }

  async function processIdempotentEvent(
    handler: () => Promise<NextResponse>,
  ): Promise<NextResponse> {
    try {
      const response = await handler();
      await markStripeWebhookEventProcessed(event.id, claimGeneration);
      return response;
    } catch (handlerErr) {
      await markCurrentStripeWebhookEventFailed(handlerErr);
      throw handlerErr;
    }
  }

  async function enqueueOrderPostPaymentSideEffects(
    sessionId: string,
    opts: { multiSellerCheckout?: boolean; sessionMetadata?: Record<string, string | undefined> } = {},
  ) {
    const result = await readCheckoutPostpaymentProjection({
      eventId: event.id,
      claimGeneration,
      sessionId,
    });
    if (result.outcome === "blocked") return;
    const order = result.projection;
    const historicalItems = order.items;
    const sellerUserId = order.sellerUserId;
    const sellerName = historicalItems[0]?.snapshot.sellerName ?? order.sellerDisplayName;
    const firstItemTitle = historicalItems[0]?.snapshot.title ?? "an item";
    const buyerDisplayName = order.buyerName ?? "A buyer";

    await Promise.all([
      createNotificationOrThrow({
        userId: order.buyerId,
        type: "NEW_ORDER",
        title: "Order confirmed!",
        body: `Your order from ${sellerName} is being prepared`,
        link: `/dashboard/orders/${order.orderId}`,
        relatedUserId: sellerUserId,
        sourceType: NOTIFICATION_SOURCE_TYPES.ORDER_CHECKOUT,
        sourceId: order.orderId,
      }),
      createNotificationOrThrow({
        userId: sellerUserId,
        type: "NEW_ORDER",
        title: "New sale! Congrats!",
        body: `${buyerDisplayName} purchased ${firstItemTitle}`,
        link: `/dashboard/sales/${order.orderId}`,
        relatedUserId: order.buyerId,
        sourceType: NOTIFICATION_SOURCE_TYPES.ORDER_CHECKOUT,
        sourceId: order.orderId,
      }),
    ]);

    const inStockItems = new Map<string, {
      orderItemId: string;
      title: string;
      stockQuantity: number;
    }>();
    for (const item of historicalItems) {
      if (
        item.snapshot.listingType === "IN_STOCK"
        && item.currentStockQuantity != null
        && item.currentStockQuantity > 0
        && item.currentStockQuantity <= 2
      ) {
        const current = inStockItems.get(item.listingId);
        if (!current || item.id < current.orderItemId) {
          inStockItems.set(item.listingId, {
            orderItemId: item.id,
            title: item.snapshot.title,
            stockQuantity: item.currentStockQuantity,
          });
        }
      }
    }
    for (const sourceItem of inStockItems.values()) {
      await createNotificationOrThrow({
        userId: sellerUserId,
        type: "LOW_STOCK",
        title: `${sourceItem.title} is running low`,
        body: `Only ${sourceItem.stockQuantity} left in stock`,
        link: `/dashboard/inventory`,
        sourceType: NOTIFICATION_SOURCE_TYPES.CHECKOUT_LOW_STOCK,
        sourceId: sourceItem.orderItemId,
      });
    }

    const emailItems = historicalItems.map((item) => ({
      title: item.snapshot.title,
      quantity: item.quantity,
      priceCents: item.priceCents,
    }));
    const orderSummary = {
      id: order.orderId,
      itemsSubtotalCents: order.itemsSubtotalCents,
      shippingAmountCents: order.shippingAmountCents,
      taxAmountCents: order.taxAmountCents,
      giftWrapping: order.giftWrapping,
      giftWrappingPriceCents: order.giftWrappingPriceCents,
      currency: order.currency,
      estimatedDeliveryDate: order.estimatedDeliveryDate,
      processingDeadline: order.processingDeadline,
      shipToLine1: order.shipToLine1,
      shipToCity: order.shipToCity,
      shipToState: order.shipToState,
      shipToPostalCode: order.shipToPostalCode,
      // The fixed projection omits these. Checkout wrote them to the signed session.
      shipToName: opts.sessionMetadata?.quotedToName ?? null,
      shipToLine2: opts.sessionMetadata?.quotedToLine2 ?? null,
    };
    const isPickup = isPickupRateObjectId(opts.sessionMetadata?.selectedRateObjectId);

    await sendOrderTransactionalEmailWithFallback({
      email: renderOrderConfirmedBuyerEmail({
        order: orderSummary,
        buyer: { name: order.buyerName, email: order.buyerEmail },
        seller: { displayName: sellerName },
        items: emailItems,
        multiSellerCheckout: opts.multiSellerCheckout === true,
        isPickup,
      }),
      dedupKey: `order-confirmed-buyer:${order.orderId}`,
      userId: order.buyerId,
      source: "order_confirmed_buyer",
      extra: { orderId: order.orderId, buyerId: order.buyerId },
    });

    if (await shouldSendEmail(sellerUserId, "EMAIL_NEW_ORDER")) {
      await sendOrderTransactionalEmailWithFallback({
        email: renderOrderConfirmedSellerEmail({
          order: orderSummary,
          buyer: { name: buyerDisplayName },
          seller: { displayName: sellerName, email: order.sellerEmail },
          items: emailItems,
          isPickup,
        }),
        dedupKey: `order-confirmed-seller:${order.orderId}`,
        userId: sellerUserId,
        preferenceKey: "EMAIL_NEW_ORDER",
        source: "order_confirmed_seller",
        extra: { orderId: order.orderId, sellerUserId },
      });
    }
    if (order.isFirstLegitimateSale) {
      await sendOrderTransactionalEmailWithFallback({
        email: renderFirstSaleCongratsEmail({
          seller: { displayName: sellerName, email: order.sellerEmail },
          order: orderSummary,
        }),
        dedupKey: firstSaleCongratsDedupKey(order.sellerProfileId),
        userId: sellerUserId,
        source: "first_sale_congrats",
        extra: { orderId: order.orderId, sellerUserId },
      });
    }
  }

  async function sendOrderTransactionalEmailWithFallback({
    email,
    dedupKey,
    userId,
    preferenceKey,
    source,
    extra,
  }: {
    email: Pick<QueuedEmail, "to" | "subject" | "html">;
    dedupKey: string;
    userId?: string | null;
    preferenceKey?: QueuedEmail["preferenceKey"];
    source: QueuedEmail["templateName"];
    extra: Record<string, unknown>;
  }) {
    let enqueued: Awaited<ReturnType<typeof enqueueEmailOutboxOnce>>;
    try {
      enqueued = await enqueueEmailOutboxOnce({
        ...email,
        dedupKey,
        templateName: source,
        userId: userId ?? undefined,
        preferenceKey,
      });
    } catch (outboxError) {
      Sentry.captureException(outboxError, {
        tags: { source: "stripe_webhook_email_outbox", email: source },
        extra,
      });
      throw outboxError;
    }

    try {
      await processNewlyEnqueuedEmailOutboxJob(
        enqueued,
        processEmailOutboxJobById,
      );
    } catch (deliveryError) {
      Sentry.captureException(deliveryError, {
        tags: { source: "stripe_webhook_email_outbox_delivery", email: source },
        extra,
      });
      throw deliveryError;
    }
  }

  type CheckoutLineItem = CheckoutStockRestoreLineItem;

  try {
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      type StripeSession = {
        payment_status?: string | null;
        id: string;
        currency?: string | null;
        amount_total?: number | null;
        amount_subtotal?: number | null;
        shipping_cost?: { amount_total?: number | null; amount_subtotal?: number | null; shipping_rate?: unknown } | null;
        total_details?: { amount_tax?: number | null } | null;
        customer_details?: { email?: string | null; name?: string | null; address?: Record<string, string | null> | null } | null;
        shipping_details?: { address?: Record<string, string | null> | null } | null;
        payment_intent?: string | { id?: string; charges?: { data?: { id?: string; application_fee?: string | { id?: string }; transfer?: string | { id?: string } }[] } } | null;
        metadata?: Record<string, string>;
      };
      const session = event.data.object as StripeSession;
      const sessionId: string = session.id;
      let checkoutLockKey = session.metadata?.checkoutLockKey;
      const initialSessionMeta = (session.metadata ?? {}) as Record<string, string | undefined>;
      const initialCartSellerCount = parseOptionalNonNegativeInt(initialSessionMeta.cartSellerCount) ?? 0;
      const initialMultiSellerCheckout =
        initialSessionMeta.multiSellerCheckout === "true" || initialCartSellerCount > 1;

      return await processIdempotentEvent(async () => {
      let existingBlockedCheckoutRetry: {
        id: string;
        retryReason: string;
        sellerUserIds: string[];
      } | null = null;

      // Idempotency
      const existingOrder = await readExistingCheckoutOrder({
        eventId: event.id,
        claimGeneration,
        sessionId,
      });
      if (existingOrder.outcome !== "absent") {
        if (existingOrder.outcome === "retry") {
          existingBlockedCheckoutRetry = {
            id: existingOrder.orderId,
            retryReason: existingOrder.retryReason,
            sellerUserIds: [...existingOrder.sellerUserIds],
          };
        } else if (existingOrder.outcome === "processing") {
          throw new Error("Blocked checkout automatic refund is still in progress.");
        } else {
          await releaseCheckoutLock(checkoutLockKey, sessionId);
          await enqueueOrderPostPaymentSideEffects(sessionId, {
            multiSellerCheckout: initialMultiSellerCheckout,
            sessionMetadata: initialSessionMeta,
          });
          return NextResponse.json({ ok: true });
        }
      }

      // Retrieve with expansions (line items are paginated separately once payment settles)
      const s = await stripe.checkout.sessions.retrieve(sessionId, {
        expand: ["payment_intent.latest_charge.transfer", "shipping_cost.shipping_rate"],
      });
      if (!matchesPaymentSession(s, sessionId) || s.livemode !== event.livemode || s.status !== "complete") {
        throw new Error("Checkout session does not match the completion event");
      }
      const sessionMeta = (s.metadata ?? {}) as Record<string, string | undefined>;
      checkoutLockKey = sessionMeta.checkoutLockKey ?? checkoutLockKey;

      // A completed event whose current session is not yet paid must not release
      // reserved stock. A later signed async-failure/expiry event or the fenced
      // repair worker owns restoration; reopening stock here can oversell while
      // the same Checkout Session is still capable of settling.
      if (s.payment_status !== "paid") {
        if (s.payment_status !== "unpaid" || session.payment_status === "paid" ||
            event.type === "checkout.session.async_payment_succeeded") {
          throw new Error("Checkout payment status has not converged");
        }
        Sentry.captureMessage("Checkout completion retained stock for an unpaid session", {
          level: "warning",
          tags: { source: "stripe_checkout_completion_unpaid" },
          extra: { stripeEventId: event.id, stripeEventType: event.type, stripeSessionId: sessionId },
        });
        return NextResponse.json({ ok: true });
      }

      const checkoutLineItems: CheckoutLineItem[] = await listAllCheckoutSessionLineItems(sessionId);
      const chargedTotalCents = requireCheckoutChargedTotalCents(s.amount_total);

      // Stripe snapshots
      const currency: string = (s.currency || DEFAULT_CURRENCY).toLowerCase();
      const shippingAmountCents: number = s.shipping_cost?.amount_subtotal ?? 0;
      const shippingRateObj = (s.shipping_cost?.shipping_rate || null) as {
        display_name?: string;
        metadata?: Record<string, string>;
        carrier?: string;
        provider?: string;
        service?: string;
        service_level?: { name?: string };
      } | null;
      const taxAmountCents: number = s.total_details?.amount_tax ?? 0;

      const buyerEmail: string | undefined = s.customer_details?.email || undefined;
      const buyerName: string | undefined = sessionMeta.quotedToName ?? s.customer_details?.name ?? undefined;
      const shipAddress = checkoutSessionShippingAddress(s);
      const shipToLine1 = sessionMeta.quotedToLine1 ?? shipAddress?.line1 ?? null;
      const shipToLine2 = sessionMeta.quotedToLine2 ?? shipAddress?.line2 ?? null;
      const shipToCity = sessionMeta.quotedToCity ?? shipAddress?.city ?? null;
      const shipToState = sessionMeta.quotedToState ?? shipAddress?.state ?? null;
      const shipToPostalCode = sessionMeta.quotedToPostalCode ?? shipAddress?.postal_code ?? null;
      const shipToCountry = sessionMeta.quotedToCountry ?? shipAddress?.country ?? "US";

      // Payment refs
      assertCheckoutPaymentReference(session.payment_intent, s.payment_intent);
      const {
        paymentIntentId,
        stripeChargeId,
        stripeApplicationFeeId,
        stripeTransferId,
      } = await checkoutSessionPaymentIntentRefs(s);

      const buyerId: string | undefined = sessionMeta.buyerId;
      // Quoted snapshot from metadata (typed on-site)
      const quotedShipToPostalCode = sessionMeta.quotedShipToPostalCode || sessionMeta.quotedToPostalCode || "";
      const quotedShipToState = sessionMeta.quotedShipToState || sessionMeta.quotedToState || "";
      const quotedShipToCity = sessionMeta.quotedShipToCity || sessionMeta.quotedToCity || "";
      const quotedShipToCountry = sessionMeta.quotedShipToCountry || sessionMeta.quotedToCountry || "";
      const quotedShippingAmountCents =
        parseOptionalNonNegativeInt(sessionMeta.quotedShippingAmountCents);

      // Gift options from metadata
      const giftNote: string | null = sessionMeta.giftNote || null;
      const giftWrapping: boolean = sessionMeta.giftWrapping === "true";
      const giftWrappingPriceCents = parseOptionalNonNegativeInt(sessionMeta.giftWrappingPriceCents);
      const itemsSubtotalCents = checkoutItemsSubtotalCents({
        lineItems: checkoutLineItems,
        metadataItemsSubtotalCents: parseOptionalNonNegativeInt(sessionMeta.itemsSubtotalCents),
        checkoutAmountSubtotalCents: s.amount_subtotal ?? null,
        giftWrappingPriceCents,
      });
      const cartSellerCount = parseOptionalNonNegativeInt(sessionMeta.cartSellerCount) ?? 0;
      const multiSellerCheckout = sessionMeta.multiSellerCheckout === "true" || cartSellerCount > 1;

      // Shippo IDs from metadata / selected shipping rate
      const shippoShipmentId: string | null = sessionMeta.shippoShipmentId || null;
      const selectedRateObjectId = sessionMeta.selectedRateObjectId || shippingRateObj?.metadata?.objectId || null;
      const shippoRateObjectId = normalizeShippoRateObjectId(selectedRateObjectId);

      // estDays stored in shipping rate metadata at checkout time; default 7 if missing/out-of-range
      const rawEstDays = shippingRateObj?.metadata?.estDays;
      const estDays: number = parseBoundedPositiveInt(rawEstDays, 7, SHIPPING_ESTIMATED_DAYS_MAX);

      // Service info (best-effort)
      const shippingCarrier: string | null =
        (shippingRateObj?.carrier || shippingRateObj?.provider || null) ?? null;
      const shippingService: string | null =
        (shippingRateObj?.service || shippingRateObj?.service_level?.name || null) ?? null;
      async function refundBlockedCheckout(input: {
        orderId: string;
        reason: string;
        sellerUserIds: string[];
      }) {
        const { logSecurityEvent } = await import("@/lib/security");
        for (const sellerUserId of input.sellerUserIds) {
          logSecurityEvent("ownership_violation", {
            userId: sellerUserId,
            route: "/api/stripe/webhook",
            reason: input.reason,
          });
        }

        if (!paymentIntentId) {
          await recordCheckoutRefundReview({
            eventId: event.id,
            claimGeneration,
            sessionId,
            orderId: input.orderId,
            action: "missing_payment_intent",
          });
          Sentry.captureMessage("Blocked checkout missing PaymentIntent for automatic refund", {
            level: "warning",
            tags: { source: "stripe_webhook_blocked_checkout" },
            extra: { stripeSessionId: sessionId, orderId: input.orderId, reason: input.reason },
          });
          return;
        }

        // A paid destination charge can briefly expose its PaymentIntent and
        // Charge before the associated transfer appears. Treating that
        // provider-consistency window as a disconnected seller would fund the
        // refund from Grainline while leaving the seller transfer intact.
        // Fail closed until the exact provider-derived transfer is available,
        // then bind it under this signed webhook generation before claiming
        // refund authority. A Stripe retry can safely replay the binding.
        if (!stripeChargeId || !stripeTransferId) {
          throw new Error(
            "Blocked checkout destination transfer is not yet available; retry the signed event.",
          );
        }
        await bindBlockedCheckoutTransfer({
          eventId: event.id,
          eventClaimGeneration: claimGeneration,
          sessionId,
          orderId: input.orderId,
          paymentIntentId,
          chargeId: stripeChargeId,
          transferId: stripeTransferId,
        });

        let refundId: string | null = null;
        let refundAmountCents: number | null = null;
        let refundIds: string[] = [];
        let refundProviderEvidence: OrderRefundProviderEvidence | null = null;
        let refundRecordResult: OrderRefundRecordResult | null = null;
        let retryBlockedCheckoutRefund = false;
        try {
          await releaseBlockedCheckoutLegacyRefundLock({
            eventId: event.id,
            eventClaimGeneration: claimGeneration,
            sessionId,
            orderId: input.orderId,
          });
          refundAmountCents =
            chargedTotalCents;
          const refundClaim = await claimBlockedCheckoutOrderRefund({
            eventId: event.id,
            eventClaimGeneration: claimGeneration,
            sessionId,
            orderId: input.orderId,
            expectedAmountCents: refundAmountCents,
          });
          if (!refundClaim) {
            const reviewOutcome = await recordCheckoutRefundReview({
              eventId: event.id,
              claimGeneration,
              sessionId,
              orderId: input.orderId,
              action: "claim_conflict",
            });
            if (reviewOutcome === "open_dispute") {
              Sentry.captureMessage("Blocked checkout automatic refund skipped for open Stripe dispute", {
                level: "warning",
                tags: { source: "stripe_webhook_blocked_checkout_dispute_guard" },
                extra: {
                  stripeSessionId: sessionId,
                  orderId: input.orderId,
                  reason: input.reason,
                },
              });
            }
            return;
          }

          // Never acknowledge this signed delivery on a receipt conflict.
          // Staff need the exact active claim to verify the provider outcome.
          const holdReceipt = async (error: unknown): Promise<never> => {
            await markOrderRefundClaimAmbiguous({
              claim: refundClaim,
              reason: "BLOCKED_CHECKOUT_PROVIDER_AMBIGUOUS",
            });
            throw error;
          };
          try {
            const refund = await resolveOrderRefundProviderOutcome(refundClaim);
            refundId = refund.primaryRefundId;
            refundIds = refund.refundIds;
            if (!refundId) {
              throw new Error(
                "Blocked checkout refund completed without a primary refund identifier.",
              );
            }

            refundProviderEvidence = orderRefundProviderEvidence(refund);
            refundRecordResult = await finalizeBlockedCheckoutOrderRefund({
              orderId: input.orderId,
              claim: refundClaim,
              evidence: refundProviderEvidence,
            });
          } catch (refundError) {
            if (refundId) {
              if (getPrismaRawSqlState(refundError) === "G1301") return await holdReceipt(refundError);
              Sentry.captureException(refundError, {
                tags: { source: "stripe_webhook_blocked_checkout_finalize_retry" },
                extra: {
                  stripeSessionId: sessionId,
                  orderId: input.orderId,
                  reason: input.reason,
                  refundId,
                  refundIds,
                  refundAmountCents,
                },
              });
              if (!refundProviderEvidence) {
                throw refundError;
              }
              try {
                refundRecordResult = await finalizeBlockedCheckoutOrderRefund({
                  orderId: input.orderId,
                  claim: refundClaim,
                  evidence: refundProviderEvidence,
                });
              } catch (dbError) {
                if (getPrismaRawSqlState(dbError) === "G1301") return await holdReceipt(dbError);
                Sentry.captureException(dbError, {
                  tags: { source: "stripe_webhook_blocked_checkout_finalize_retry_failed" },
                  extra: { stripeSessionId: sessionId, orderId: input.orderId, reason: input.reason, refundId, refundIds },
                });
                throw dbError;
              }
            } else {
              retryBlockedCheckoutRefund = true;
              if (
                isOrderRefundProviderReconciliationRequiredError(refundError)
              ) {
                try {
                  await markOrderRefundClaimAmbiguous({
                    claim: refundClaim,
                    reason: "BLOCKED_CHECKOUT_PROVIDER_AMBIGUOUS",
                  });
                } catch (dbError) {
                  Sentry.captureException(dbError, {
                    tags: { source: "stripe_webhook_blocked_checkout_refund_ambiguous_record_failed" },
                    extra: { stripeSessionId: sessionId, orderId: input.orderId, reason: input.reason },
                  });
                  throw dbError;
                }
              }
              Sentry.captureException(refundError, {
                tags: { source: "stripe_webhook_blocked_checkout_refund" },
                extra: { stripeSessionId: sessionId, orderId: input.orderId, reason: input.reason },
              });
              throw refundError;
            }
          }
          if (!refundId || !refundRecordResult) {
            throw new Error(
              "Blocked checkout refund completed without durable refund authority.",
            );
          }
          if (refundRecordResult.restoredActiveListingCount > 0) refreshCommittedInventoryCaches();
        } catch (refundError) {
          if (refundId || retryBlockedCheckoutRefund) {
            throw refundError;
          }
          await recordCheckoutRefundReview({
            eventId: event.id,
            claimGeneration,
            sessionId,
            orderId: input.orderId,
            action: "provider_failure",
          });
          Sentry.captureException(refundError, {
            tags: { source: "stripe_webhook_blocked_checkout_refund" },
            extra: { stripeSessionId: sessionId, orderId: input.orderId, reason: input.reason },
          });
          // This branch covers failures before a provider refund outcome exists,
          // including transient local claim and lock-release failures. Preserve
          // the staff-review marker, but fail the signed delivery so Stripe can
          // retry instead of finalizing the event without a refund attempt.
          throw refundError;
        }
      }

      if (existingBlockedCheckoutRetry) {
        await releaseCheckoutLock(checkoutLockKey, sessionId);
        await refundBlockedCheckout({
          orderId: existingBlockedCheckoutRetry.id,
          reason: existingBlockedCheckoutRetry.retryReason,
          sellerUserIds: existingBlockedCheckoutRetry.sellerUserIds,
        });
        return NextResponse.json({ ok: true });
      }

      const cartId: string | undefined = sessionMeta.cartId;
      const sellerIdFromMeta: string | undefined = sessionMeta.sellerId;
      const listingId: string | undefined = sessionMeta.listingId;
      const reservationId: string | undefined = sessionMeta.checkoutReservationId;
      const checkoutMode = cartId && !listingId
        ? "cart"
        : listingId && !cartId
          ? "single"
          : null;

      if (!buyerId || !reservationId || !checkoutMode) {
        Sentry.captureMessage("Stripe checkout completion missing routing metadata", {
          level: "error",
          tags: { source: "stripe_webhook_checkout_metadata" },
          extra: {
            stripeSessionId: sessionId,
            hasBuyerId: Boolean(buyerId),
            hasReservationId: Boolean(reservationId),
            cartId: cartId ?? null,
            sellerId: sellerIdFromMeta ?? null,
            listingId: listingId ?? null,
          },
        });
        throw new Error("Stripe checkout completion missing routing metadata");
      }
      if (!paymentIntentId || !stripeChargeId || !stripeTransferId) {
        throw new Error(
          "Paid checkout payment references are not yet complete; retry the signed event.",
        );
      }

      const paidItems = checkoutLineItems.flatMap((lineItem) => {
        const product = typeof lineItem.price?.product === "object"
          ? lineItem.price.product
          : null;
        const paidListingId = product?.metadata?.listingId;
        if (!paidListingId) return [];
        const sourceKey = checkoutMode === "cart"
          ? product?.metadata?.cartItemId
          : paidListingId === listingId
            ? `single:${paidListingId}`
            : null;
        const quantity = lineItem.quantity;
        const unitAmountCents = lineItem.price?.unit_amount;
        if (
          !sourceKey
          || !Number.isSafeInteger(quantity)
          || !Number.isSafeInteger(unitAmountCents)
        ) {
          throw new Error("Paid checkout line item authority is incomplete");
        }
        return [{
          sourceKey,
          listingId: paidListingId,
          variantKey: product?.metadata?.variantKey ?? "",
          quantity: quantity as number,
          unitAmountCents: unitAmountCents as number,
        }];
      });
      if (paidItems.length === 0) {
        throw new Error("Paid checkout had no source-bound listing line items");
      }

      const createdOrder = await createOrderFromPaidCheckout({
        eventId: event.id,
        claimGeneration,
        reservationId,
        sessionId,
        paidAt: signedPaymentTime,
        provider: {
          currency,
          chargedTotalCents,
          itemsSubtotalCents,
          shippingTitle: paidCheckoutShippingTitle(selectedRateObjectId, shippingRateObj?.display_name),
          shippingAmountCents,
          taxAmountCents,
          buyerEmail: buyerEmail ?? null,
          buyerName: buyerName ?? null,
          shipToLine1,
          shipToLine2,
          shipToCity,
          shipToState,
          shipToPostalCode,
          shipToCountry: shipToCountry?.toUpperCase() ?? null,
          stripePaymentIntentId: paymentIntentId,
          stripeChargeId,
          stripeApplicationFeeId,
          stripeTransferId,
          shippingCarrier,
          shippingService,
          quotedToLine1: sessionMeta.quotedToLine1 ?? null,
          quotedToLine2: sessionMeta.quotedToLine2 ?? null,
          quotedToCity: quotedShipToCity || null,
          quotedToState: quotedShipToState || null,
          quotedToPostalCode: quotedShipToPostalCode || null,
          quotedToCountry: quotedShipToCountry?.toUpperCase() || null,
          quotedToName: sessionMeta.quotedToName ?? null,
          quotedToPhone: sessionMeta.quotedToPhone ?? null,
          quotedShippingAmountCents,
          shippoShipmentId,
          shippoRateObjectId,
          giftNote,
          giftWrapping,
          giftWrappingPriceCents: giftWrapping ? (giftWrappingPriceCents ?? 0) : 0,
          estDays,
          paidItems,
        },
      }).catch((err: unknown) => {
        if (!isStripeSessionUniqueConstraintError(err)) throw err;
        return null;
      });

      // Both a uniqueness race and a database replay can hide a pending
      // blocked-order refund. Re-read under this signed event's own lease.
      if (!createdOrder || createdOrder.outcome === "replayed") {
        const winner = await readExistingCheckoutOrder({ eventId: event.id, claimGeneration, sessionId });
        if (winner.outcome !== "complete") throw new Error("Concurrent checkout is not yet complete");
        await releaseCheckoutLock(checkoutLockKey, sessionId);
        await enqueueOrderPostPaymentSideEffects(sessionId, { multiSellerCheckout, sessionMetadata: sessionMeta });
        return NextResponse.json({ ok: true });
      }

      await releaseCheckoutLock(checkoutLockKey, sessionId);
      if (createdOrder.listingVisibilityChanged) {
        refreshCommittedInventoryCaches();
      }
      if (createdOrder.invalidReason) {
        await refundBlockedCheckout({
          orderId: createdOrder.orderId,
          reason: createdOrder.invalidReason,
          sellerUserIds: [...createdOrder.invalidSellerUserIds],
        });
        return NextResponse.json({ ok: true });
      }

      await enqueueOrderPostPaymentSideEffects(sessionId, { multiSellerCheckout, sessionMetadata: sessionMeta });
      return NextResponse.json({ ok: true });
      });
    }

    if (event.type === "account.updated") {
      return processIdempotentEvent(async () => {
        const account = event.data.object as {
          id: string;
          charges_enabled?: boolean;
          payouts_enabled?: boolean;
          details_submitted?: boolean;
          requirements?: { disabled_reason?: string | null } | null;
        };
        if (account.id) {
          // Stripe separates the ability to accept charges from payout and
          // verification state. Only mirror charges_enabled into Grainline's
          // buyer-facing purchase gate. Retrieve the live account first so
          // delayed snapshot events cannot restore stale checkout availability.
          const options = checkoutRecoveryOptions(accountDeadline);
          if (!options) throw new Error("Account refresh time limit reached");
          const currentAccount = await stripe.accounts.retrieve(account.id, {}, options);
          await mirrorStripeChargesEnabled({
            accountId: account.id,
            account: currentAccount,
            deadline: accountDeadline,
            actorType: "webhook",
            actorId: event.id,
          });
        }
        return NextResponse.json({ received: true });
      });
    }

    if (event.type === "refund.failed" || event.type === "refund.updated") {
      const update = event;
      return await processIdempotentEvent(async () => {
        // The receipt is marked complete only after the observation commits.
        // A lost acknowledgement replays by event ID without moving money.
        await observeSignedRefund(prisma, update, claimGeneration);
        return NextResponse.json({ received: true });
      });
    }

    if (event.type === "charge.refunded") {
      return processIdempotentEvent(async () => {
        const charge = event.data.object as {
          id?: string;
          amount_refunded?: number;
          currency?: string | null;
          refunds?: { data?: Array<{ id?: string; amount?: number; status?: string | null; created?: number | null; reason?: string | null }> };
        };
        if (
          !charge.id
          || typeof charge.amount_refunded !== "number"
          || !Number.isSafeInteger(charge.amount_refunded)
          || charge.amount_refunded <= 0
          || typeof charge.currency !== "string"
          || charge.currency.length === 0
        ) {
          throw new Error("Stripe charge.refunded webhook has an invalid signed source.");
        }
        const chargeId = charge.id;
        const amountRefundedCents = charge.amount_refunded;
        const chargeCurrency = charge.currency;
        await prisma.$transaction(async (tx) => {
          const latestRefund = latestSuccessfulRefund(charge.refunds?.data ?? []);
          await applySignedRefundWebhook(tx, {
            eventId: event.id,
            claimGeneration,
            chargeId,
            eventCreatedSeconds: event.created,
            amountRefundedCents,
            currency: chargeCurrency,
            refundId: latestRefund?.id ?? null,
            refundAmountCents: latestRefund?.amount ?? null,
            refundStatus: latestRefund?.status ?? null,
            refundCreatedSeconds: latestRefund?.created ?? null,
            refundReason: latestRefund?.reason ?? null,
          });
        });
        return NextResponse.json({ received: true });
      });
    }

    if (STRIPE_DISPUTE_EVENT_TYPES.has(event.type)) {
      return processIdempotentEvent(async () => {
        const dispute = event.data.object as {
          id?: string;
          charge?: string | { id?: string } | null;
          amount?: number | null;
          currency?: string | null;
          reason?: string | null;
          status?: string | null;
        };
        const chargeId = typeof dispute.charge === "string" ? dispute.charge : dispute.charge?.id;
        if (
          !chargeId
          || !dispute.id
          || typeof dispute.amount !== "number"
          || !Number.isSafeInteger(dispute.amount)
          || dispute.amount <= 0
          || typeof dispute.currency !== "string"
          || dispute.currency.length === 0
          || typeof dispute.status !== "string"
          || dispute.status.length === 0
        ) {
          throw new Error("Stripe dispute webhook has an invalid signed source.");
        }
        const disputeId = dispute.id;
        const disputeAmountCents = dispute.amount;
        const disputeCurrency = dispute.currency;
        const disputeStatus = dispute.status;
        const { disputeResult, recoveryClaim } = await prisma.$transaction(async (tx) => {
          const result = await applySignedDisputeWebhook(tx, {
            eventId: event.id,
            claimGeneration,
            chargeId,
            disputeId,
            eventCreatedSeconds: event.created,
            amountCents: disputeAmountCents,
            currency: disputeCurrency,
            reason: dispute.reason ?? null,
            status: disputeStatus,
          });
          if (result.notificationAuthorized) {
            await createNotificationOrThrow({
              userId: result.sellerUserId,
              type: "PAYMENT_DISPUTE",
              title: "Payment dispute opened",
              body: `Stripe reported a dispute for order ${result.orderId}.`,
              link: `/dashboard/sales/${result.orderId}`,
              dedupScope: `stripe-dispute:${disputeId}:created`,
              sourceType: NOTIFICATION_SOURCE_TYPES.ORDER_PAYMENT,
              sourceId: event.id,
              relatedUserId: result.buyerUserId,
            }, tx);
          }
          // Replayed Stripe deliveries do not reset a failed claim's backoff.
          // If provider success lost its local acknowledgement, the retry
          // worker reclaims it and rediscovers the exact provider object.
          const recoveryClaim = result.action === "applied"
            ? await claimOrderDisputeRecoveryForEvent(result.paymentEventId, tx)
            : null;
          return { disputeResult: result, recoveryClaim };
        });
        if (recoveryClaim) {
          const recoveryResult = await settleOrderDisputeRecovery(recoveryClaim);
          if (recoveryResult.providerFailed) {
            Sentry.captureMessage("Stripe dispute seller-funds recovery failed", {
              level: "warning",
              tags: { source: "stripe_dispute_recovery" },
              extra: {
                stripeEventId: event.id,
                recoveryId: recoveryClaim.recoveryId,
                orderId: recoveryClaim.orderId,
                disputeId: recoveryClaim.disputeId,
                action: recoveryClaim.action,
                attemptCount: recoveryClaim.attemptCount,
                error: disputeRecoveryErrorSummary(recoveryResult.providerError),
              },
            });
          }
        }
        if (disputeResult.notificationAuthorized) {
          Sentry.captureMessage("Stripe dispute opened", {
            level: "warning",
            tags: {
              source: "stripe_dispute",
              disputeId,
              orderId: disputeResult.orderId,
            },
            extra: {
              stripeEventId: event.id,
              stripeChargeId: chargeId,
              sellerUserId: disputeResult.sellerUserId,
            },
          });
        }
        return NextResponse.json({ received: true });
      });
    }

    if (event.type === "payout.failed") {
      return processIdempotentEvent(async () => {
        await processStripePayoutFailedEvent(event, claimGeneration);
        return NextResponse.json({ received: true });
      });
    }

    // CHECKOUT SESSION EXPIRED / ASYNC PAYMENT FAILED — restore reserved stock
    if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
      return processIdempotentEvent(async () => {
      const expiredSession = event.data.object as { id: string; metadata?: Record<string, string> };
      const expiredMeta = expiredSession.metadata ?? {};
      await restoreUnorderedCheckoutStockOnce({
        eventId: event.id,
        claimGeneration,
        sessionId: expiredSession.id,
        metadata: expiredMeta,
      });

      return NextResponse.json({ ok: true });
      });
    }

    await markStripeWebhookEventProcessed(event.id, claimGeneration);
    return NextResponse.json({ received: true });
  } catch (err) {
    console.error("Stripe webhook handler error:", sanitizeEmailOutboxError(err));
    Sentry.captureException(err, { tags: { source: "stripe_webhook" } });
    await recordWebhookFailureSpike({
      webhook: "stripe",
      kind: "handler",
      status: HTTP_STATUS.INTERNAL_SERVER_ERROR,
      extra: { stripeEventId: event.id, stripeEventType: event.type },
    });
    return NextResponse.json({ error: "Webhook error" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
  }
}
