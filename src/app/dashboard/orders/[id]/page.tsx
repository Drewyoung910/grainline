// src/app/dashboard/orders/[id]/page.tsx
import { carrierTrackingUrl } from "@/lib/carrierTracking";
import PackageTracking, { packageProgress } from "@/components/PackageTracking";
import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import OpenCaseForm from "@/components/OpenCaseForm";
import CaseReplyBox from "@/components/CaseReplyBox";
import { caseEvidenceAttachmentsEnabled } from "@/lib/caseEvidenceRelease";
import CaseInitialSummary from "@/components/CaseInitialSummary";
import CaseMessageHistoryNav from "@/components/CaseMessageHistoryNav";
import CaseEscalateButton from "@/components/CaseEscalateButton";
import CaseMarkResolvedButton from "@/components/CaseMarkResolvedButton";
import LocalDate from "@/components/LocalDate";
import { ArrowLeft, Truck, Gift } from "@/components/icons";
import OrderTimeline from "@/components/OrderTimeline";
import BuyerReceiptConfirmationForm from "@/components/BuyerReceiptConfirmationForm";
import { caseStatusLabel } from "@/lib/caseLabels";
import { fulfillmentStatusLabel } from "@/lib/fulfillmentLabels";
import { publicListingPath } from "@/lib/publicPaths";
import { buyerRefundOutcomes } from "@/lib/orderPaymentEventReadAuthority";
import { orderTotalCents } from "@/lib/orderTotals";
import { participantPaymentPresentation } from "@/lib/orderPaymentPresentation";
import {
  caseWindowClosedMessage,
  caseWindowClosesAt,
  isOrderCaseWindowClosed,
} from "@/lib/caseCreateState";
import { caseEscalationAvailable } from "@/lib/caseActionState";
import {
  unavailableCaseRecipientMessage,
} from "@/lib/caseMessagingState";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import type { CaseStatus } from "@prisma/client";
import type { Metadata } from "next";
import { findActorConversationPair } from "@/lib/conversationMessageAuthority";
import { findCaseMessageHistoryPage } from "@/lib/caseMessageHistory";
import { caseMessageAuthorLabel } from "@/lib/caseMessageAuthor";
import CaseMessageAttachments from "@/components/CaseMessageAttachments";
import { getVisibleCaseByOrderId } from "@/lib/caseReadAuthority";
import { getCaseMessagePreflight } from "@/lib/caseMessagePreflightAuthority";
import {
  historicalProcessingTimeDays,
} from "@/lib/orderItemSnapshot";
import { readBuyerOrderDetail } from "@/lib/orderParticipantDetailAuthority";
import { canOfferBuyerReceiptConfirmation } from "@/lib/orderReceiptOfferState";
import ListBackLink from "@/components/ListBackLink";
import { deliveryEstimatePassed } from "@/lib/deliveryEstimate";
import ReviewComposer from "@/components/ReviewComposer";
import { lockReviewEligibleOrderItem } from "@/lib/orderEligibilityAuthority";

// Both buyer order lists remember themselves under the account list's key.
const BUYER_ORDER_LISTS = ["/dashboard/orders"] as const;

export const metadata: Metadata = { robots: { index: false, follow: false } };

function fmtMoney(cents: number, currency = DEFAULT_CURRENCY) {
  return formatCurrencyCents(cents, currency);
}

function Badge({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center whitespace-nowrap rounded-full border border-neutral-200 px-2 py-0.5 text-xs font-medium">
      {children}
    </span>
  );
}

function CaseStatusBadge({ status }: { status: CaseStatus }) {
  const color =
    status === "OPEN"
      ? "bg-amber-100 text-amber-800"
      : status === "IN_DISCUSSION"
      ? "bg-blue-100 text-blue-800"
      : status === "PENDING_CLOSE"
      ? "bg-teal-100 text-teal-800"
      : status === "UNDER_REVIEW"
      ? "bg-purple-100 text-purple-800"
      : status === "RESOLVED"
      ? "bg-green-100 text-green-800"
      : "bg-neutral-100 text-neutral-700"; // CLOSED

  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${color}`}
    >
      {caseStatusLabel(status)}
    </span>
  );
}

const REASON_LABELS: Record<string, string> = {
  NOT_RECEIVED: "Item not received",
  NOT_AS_DESCRIBED: "Not as described",
  DAMAGED: "Item arrived damaged",
  WRONG_ITEM: "Wrong item received",
  OTHER: "Other",
};

export default async function BuyerOrderDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ caseBefore?: string | string[] }>;
}) {
  const [{ id }, { caseBefore }] = await Promise.all([params, searchParams]);

  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/orders");

  const me = await userIdByClerkId(prisma, userId);
  if (!me) redirect("/sign-in?redirect_url=/dashboard/orders");

  const order = await readBuyerOrderDetail(me.id, id);

  if (!order) notFound();
  const { packages } = order;
  const { summary, partial, replacementBox, hasVoidedLabel } = packageProgress(packages);
  const historicalItems = order.items;
  const externalRefund = (
    await buyerRefundOutcomes(me.id, [order.id])
  ).get(order.id) ?? null;

  const currency = order.currency ?? DEFAULT_CURRENCY;
  const itemsSubtotal =
    order.itemsSubtotalCents && order.itemsSubtotalCents > 0
      ? order.itemsSubtotalCents
      : historicalItems.reduce((s, it) => s + it.priceCents * it.quantity, 0);
  const shipping = order.shippingAmountCents ?? 0;
  const tax = order.taxAmountCents ?? 0;
  const giftWrapping = order.giftWrappingPriceCents ?? 0;
  const total = orderTotalCents(order, { itemsSubtotalCents: itemsSubtotal });

  const hasAddress =
    !!(order.shipToLine1 || order.shipToCity || order.shipToPostalCode || order.shipToCountry);
  const shippingDetailsPurged =
    !!order.buyerDataPurgedAt && !order.shipToLine1 && !order.shipToLine2;

  const status = order.fulfillmentStatus ?? "PENDING";

  // A piece whose public page is gone (hidden, private, archived) can still
  // be reviewed by its buyer: the review write rules only need the purchase.
  // Offer the review here, where the buyer can still reach it.
  const REVIEW_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
  const reviewSince = new Date(Date.now() - REVIEW_WINDOW_MS);
  const historicalReviews = status === "DELIVERED" || status === "PICKED_UP"
    ? (
        await Promise.all(
          [...new Map(
            historicalItems
              .filter((it) => !it.listingLinkAvailable)
              .map((it) => [it.listingId, it] as const),
          ).values()].map(async (it) => {
            const mine = await prisma.review.findFirst({
              where: { listingId: it.listingId, reviewerId: me.id },
              include: { photos: { orderBy: { sortOrder: "asc" } } },
            });
            const canCreate = !mine && Boolean(
              await lockReviewEligibleOrderItem({ actorUserId: me.id, listingId: it.listingId, since: reviewSince }),
            );
            if (!mine && !canCreate) return null;
            return {
              listingId: it.listingId,
              title: it.snapshot.title,
              mine,
              canCreate,
              locked: !!mine?.sellerReply || (mine ? Date.now() - new Date(mine.createdAt).getTime() > REVIEW_WINDOW_MS : false),
            };
          }),
        )
      ).filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    : [];
  const method = order.fulfillmentMethod ?? (hasAddress ? "SHIPPING" : "PICKUP");
  const processingMins = historicalItems
    .map((item) => historicalProcessingTimeDays(item.snapshot).min)
    .filter((value): value is number => typeof value === "number");
  const processingMaxes = historicalItems
    .map((item) => historicalProcessingTimeDays(item.snapshot).max)
    .filter((value): value is number => typeof value === "number");
  const activeCase = await getVisibleCaseByOrderId({
    actorUserId: me.id,
    orderId: order.id,
  });
  const [caseMessageHistory, caseMessagePreflight] = activeCase
    ? await Promise.all([
        findCaseMessageHistoryPage(me.id, activeCase.id, caseBefore),
        getCaseMessagePreflight({
          actorUserId: me.id,
          caseId: activeCase.id,
        }),
      ])
    : [null, null];
  if (activeCase && !caseMessagePreflight) {
    throw new TypeError("Case message preflight denied a visible buyer case");
  }
  const sellerRefundIssued = order.sellerRefundState === "RECORDED";
  const hasCaseRefund =
    activeCase?.resolution === "REFUND_FULL"
    || activeCase?.resolution === "REFUND_PARTIAL";
  // A provider warning without a posted refund must not close the buyer's Case path.
  const hasRefund = sellerRefundIssued || hasCaseRefund ||
    (!!externalRefund && !(externalRefund.status === "needs_review" && externalRefund.amountCents === null));

  const now = new Date();
  // Display only: preserve the UTC calendar-day policy, independently of Case
  // eligibility, and share this decision with the timeline during hydration.
  // A replacement label has no updated delivery estimate. Keep the
  // checkout date as history without changing case or receipt eligibility.
  const originalEstimateOnly = hasVoidedLabel
    || deliveryEstimatePassed(order.estimatedDeliveryDate, now)
    || deliveryEstimatePassed(order.estimatedDeliveryDate, order.shippedAt);
  // Case eligibility
  const terminalStatuses = ["DELIVERED", "PICKED_UP"];
  const isTerminal = terminalStatuses.includes(status);
  const caseWindowClosedAt = caseWindowClosesAt(order);
  const deauthorizedPendingCaseAccess =
    order.deauthorizedCaseAccess && status === "PENDING";
  const caseWindowClosed =
    !deauthorizedPendingCaseAccess && isOrderCaseWindowClosed(order, now);
  // Mirror grainline_case_open until CASE-04 ships. A recorded handoff starts
  // the closing clock, but the current function still checks a future estimate.
  const deliveryPassed = status === "PENDING"
    ? order.estimatedDeliveryDate != null && order.estimatedDeliveryDate < now
    : order.estimatedDeliveryDate == null || order.estimatedDeliveryDate <= now;
  // A null maker user id here means the account is banned or deleted.
  const canOpenCase =
    (deliveryPassed || order.deauthorizedCaseAccess || order.sellerUserId === null || order.reviewNeeded) &&
    order.paidAt != null &&
    order.sellerRefundState === "NONE" &&
    !order.caseOpenLabelBlocked &&
    !caseWindowClosed &&
    !activeCase &&
    !hasRefund;

  // A proposed Case amount is not evidence of a completed refund.
  const claimPending = order.sellerRefundState === "PROCESSING" || order.sellerRefundState === "AMBIGUOUS";
  const {
    paymentState, paymentLabel, providerStatus, refundAmountCents: refundCents,
    onHold, refundHold, settled: suppressActiveFulfillment,
  } = participantPaymentPresentation({
    ...order,
    sellerRefundState: hasCaseRefund && !claimPending ? "RECORDED" : order.sellerRefundState,
    sellerRefundAmountCents: (sellerRefundIssued ? order.sellerRefundAmountCents : null)
      ?? (hasCaseRefund ? activeCase?.refundAmountCents : null) ?? null,
  }, total, externalRefund);
  const caseUnresolved = activeCase && activeCase.status !== "RESOLVED" && activeCase.status !== "CLOSED";
  const handoffPaused = !suppressActiveFulfillment
    && (status === "PENDING" || status === "READY_FOR_PICKUP")
    && (!order.paidAt || caseUnresolved || order.deauthorizedCaseAccess
      || (!!order.buyerDataPurgedAt && order.fulfillmentMethod !== "PICKUP"));
  const fulfillmentStopped = onHold || handoffPaused || (suppressActiveFulfillment && status !== "SHIPPED");
  const refundReview = providerStatus === "needs_review";
  const refundPending = paymentState === "REFUND_PROCESSING";
  const canOfferReceiptConfirmation = canOfferBuyerReceiptConfirmation({
    fulfillmentMethod: method,
    fulfillmentStatus: status,
    caseStatus: activeCase?.status ?? null,
    paymentState,
  });

  const caseOpen =
    activeCase &&
    (activeCase.status === "OPEN" ||
      activeCase.status === "IN_DISCUSSION" ||
      activeCase.status === "PENDING_CLOSE");
  const caseReplyUnavailableReason =
    caseMessagePreflight?.recipientUnavailableReason ?? null;
  const caseReplyUnavailableMessage = caseReplyUnavailableReason
    ? unavailableCaseRecipientMessage(caseReplyUnavailableReason)
    : null;

  const escalateAvailable = activeCase
    ? caseEscalationAvailable(
        activeCase.status,
        activeCase.escalateUnlocksAt,
        now,
        caseReplyUnavailableReason != null,
      )
    : false;

  // Conversation link for "contact seller" fallback
  const sellerUserId = order.sellerUserId;
  let messageHref: string | null = null;
  if (sellerUserId) {
    const convo = await findActorConversationPair(me.id, sellerUserId);
    messageHref = convo
      ? `/messages/${convo.id}`
      : `/messages/new?to=${sellerUserId}`;
  }

  const deliveryInFuture =
    order.estimatedDeliveryDate != null && order.estimatedDeliveryDate >= now;
  return (
    <main className="mx-auto max-w-4xl p-8 space-y-6">
      <ListBackLink href="/account/orders" alsoFrom={BUYER_ORDER_LISTS} className="text-sm text-neutral-500 hover:text-neutral-700 mb-4 inline-flex items-center gap-1">
        <ArrowLeft size={14} /> Back to Orders
      </ListBackLink>
      <header className="space-y-1">
        <h1 className="font-display page-title">
          Order <span className="text-neutral-500">#{order.id.slice(-8)}</span>
        </h1>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-neutral-600">
          <span>
            Placed <LocalDate date={order.createdAt} /> · {paymentLabel}
          </span>
          <Badge>{method === "PICKUP" ? "Local pickup" : "Shipping"}</Badge>
          <Badge>
            {refundHold || handoffPaused ? "On hold" : onHold ? "Review in progress" : suppressActiveFulfillment
              ? paymentLabel
              : fulfillmentStatusLabel(status, { audience: "buyer" })}
          </Badge>
        </div>
      </header>

      <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-700 font-medium">
        {refundHold ? (
          "Fulfillment is on hold while a refund is awaiting confirmation."
        ) : onHold ? (
          "This order is under review. Contact support before arranging a handoff."
        ) : suppressActiveFulfillment ? (
          "Fully refunded. No fulfillment is needed."
        ) : handoffPaused && !order.paidAt ? (
          "Payment has not been confirmed. Contact support before paying again."
        ) : handoffPaused && !caseUnresolved ? (
          "Fulfillment is on hold. Contact support before arranging a handoff."
        ) : handoffPaused ? (
          "This order has an open case. Fulfillment is on hold."
        ) : caseUnresolved ? (
          `${fulfillmentStatusLabel(status, { audience: "buyer" })}. This order has an open case.`
        ) : replacementBox && (status === "PENDING" || status === "SHIPPED") ? (
          <>Tracking unavailable for one or more packages. <Link className="underline" href={messageHref ?? "/support"}>
            {messageHref ? "Message the maker" : "Contact support"}
          </Link></>
        ) : status === "PENDING" && partial ? (
          <>{summary}. {hasAddress && <a href="#package-tracking" className="underline">View packages</a>}</>
        ) : (
          <>
            {status === "PENDING" && "It's in the workshop. Your maker is on it."}
            {status === "SHIPPED" && <span className="flex items-center gap-1.5"><Truck size={14} className="inline shrink-0" /> Marked shipped.</span>}
            {status === "DELIVERED" && "Delivered. Go see it in person."}
            {status === "READY_FOR_PICKUP" && "Ready for pickup. Message the maker to set a time."}
            {status === "PICKED_UP" && "Picked up. It's officially yours."}
          </>
        )}
      </div>

      <OrderTimeline
        placedAt={order.createdAt}
        shippedAt={order.shippedAt}
        deliveredAt={order.deliveredAt}
        pickupReadyAt={order.pickupReadyAt}
        pickedUpAt={order.pickedUpAt}
        fulfillmentMethod={method}
        fulfillmentStatus={status}
        trackingNumber={packages.length ? null : order.trackingNumber}
        trackingCarrier={packages.length ? null : order.trackingCarrier}
        estimatedDeliveryDate={order.estimatedDeliveryDate}
        estimateHasPassed={originalEstimateOnly}
        fulfillmentStopped={fulfillmentStopped}
        // The whole order is ready only when its slowest piece is, so the
        // earliest day is the largest minimum, not the smallest.
        processingTimeMinDays={processingMins.length > 0 ? Math.max(...processingMins) : null}
        processingTimeMaxDays={processingMaxes.length > 0 ? Math.max(...processingMaxes) : null}
        refundAmountCents={
          paymentState === "PARTIALLY_REFUNDED" || paymentState === "FULLY_REFUNDED"
            ? refundCents
            : null
        }
        currency={currency}
      />

      {(hasRefund || refundReview) && (
        <div className={`rounded-md border px-4 py-3 text-sm ${
          paymentState === "REFUND_PROCESSING"
            ? "border-amber-300 bg-amber-50 text-amber-900"
            : "border-green-300 bg-green-50 text-green-900"
        }`}>
          A refund{refundCents != null && <> of <span className="font-semibold">{fmtMoney(refundCents, currency)}</span></>}{" "}
          {refundReview
            ? <>needs review. The payment provider has not confirmed the final outcome. <Link href="/support" className="underline">Contact support</Link> with your order number for an update.</>
            : paymentState === "REFUND_PROCESSING"
            ? "is awaiting confirmation. If you need an update, contact Grainline support with your order number."
            : "has been issued to your original payment method. Please allow 5–10 business days."}
        </div>
      )}

      {order.reviewNeeded && (!onHold || refundHold) && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          This order has been flagged for review.
        </div>
      )}

      {(order.giftNote || order.giftWrapping) && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm space-y-1">
          <div className="font-medium text-amber-800 flex items-center gap-1.5"><Gift size={14} className="inline" /> Gift order</div>
          {order.giftWrapping && <div className="text-amber-700">Gift wrapping requested</div>}
          {order.giftNote && <div className="text-amber-700">Note: &ldquo;{order.giftNote}&rdquo;</div>}
        </div>
      )}

      <section className="card-section">
        <div className="flex items-center justify-between border-b border-neutral-100 px-4 py-3">
          <div className="text-sm font-medium">Receipt</div>
          <div className="text-sm font-semibold">{fmtMoney(total, currency)}</div>
        </div>

        <ul className="divide-y divide-neutral-100">
          {historicalItems.map((it) => {
            const img = it.snapshot.imageUrls[0];
            return (
              <li key={it.id} className="flex items-center gap-3 px-4 py-3">
                {img ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={img} alt="" className="h-16 w-16 rounded object-cover" />
                ) : (
                  <div className="h-16 w-16 rounded bg-neutral-100" />
                )}
                <div className="min-w-0 flex-1">
                  {it.listingLinkAvailable ? (
                    <Link
                      href={publicListingPath(it.listingId, it.snapshot.title)}
                      className="block truncate text-sm font-medium hover:underline"
                    >
                      {it.snapshot.title}
                    </Link>
                  ) : (
                    <span className="block truncate text-sm font-medium text-neutral-500">
                      {it.snapshot.title}
                    </span>
                  )}
                  <div className="text-xs text-neutral-500">
                    Maker: {it.snapshot.sellerName}
                  </div>
                  {it.selectedVariants && Array.isArray(it.selectedVariants) && (it.selectedVariants as { groupName: string; optionLabel: string }[]).length > 0 && (
                    <p className="text-xs text-neutral-500 mt-0.5">
                      {(it.selectedVariants as { groupName: string; optionLabel: string }[]).map((v) => `${v.groupName}: ${v.optionLabel}`).join(" · ")}
                    </p>
                  )}
                  <div className="mt-1 text-sm text-neutral-700">
                    {fmtMoney(it.priceCents, currency)} × {it.quantity}
                  </div>
                </div>
                <div className="text-sm font-medium">
                  {fmtMoney(it.priceCents * it.quantity, currency)}
                </div>
              </li>
            );
          })}
        </ul>

        <div className="px-4 py-3 border-t border-neutral-100 space-y-1 text-sm">
          <div className="flex items-center justify-between">
            <div className="text-neutral-600">Items subtotal</div>
            <div className="font-medium">{fmtMoney(itemsSubtotal, currency)}</div>
          </div>
          <div className="flex items-center justify-between">
            <div className="text-neutral-600">
              Shipping{order.shippingTitle ? ` · ${order.shippingTitle}` : ""}
              {order.shippingCarrier || order.shippingService ? (
                <>
                  {" "}
                  ·{" "}
                  <span className="text-neutral-700">
                    {[order.shippingCarrier, order.shippingService].filter(Boolean).join(" ")}
                  </span>
                </>
              ) : null}
            </div>
            <div className="font-medium">{fmtMoney(shipping, currency)}</div>
          </div>
          <div className="flex items-center justify-between">
            <div className="text-neutral-600">Tax</div>
            <div className="font-medium">{fmtMoney(tax, currency)}</div>
          </div>
          {giftWrapping > 0 && (
            <div className="flex items-center justify-between">
              <div className="text-neutral-600">Gift wrapping</div>
              <div className="font-medium">{fmtMoney(giftWrapping, currency)}</div>
            </div>
          )}
          <hr className="my-1 border-neutral-100" />
          {hasRefund && refundCents != null && (
            refundPending ? (
              <div className="flex items-center justify-between text-neutral-600">
                <div>{refundReview ? "Refund needs review" : "Refund pending"}</div>
                <div className="font-medium">{fmtMoney(refundCents, currency)}</div>
              </div>
            ) : (
              <div className="flex items-center justify-between text-red-600">
                <div>Refund issued</div>
                <div className="font-medium">−{fmtMoney(refundCents, currency)}</div>
              </div>
            )
          )}
          <div className="flex items-center justify-between text-base">
            <div className="text-neutral-800">
              {hasRefund && !refundPending ? "Net total" : "Total"}
            </div>
            <div className="font-semibold">
              {fmtMoney(
                hasRefund && !refundPending && refundCents != null ? Math.max(0, total - refundCents) : total,
                currency
              )}
            </div>
          </div>
        </div>
      </section>

      {method === "PICKUP" ? (
        !fulfillmentStopped && status !== "PICKED_UP" && (!activeCase || activeCase.status === "RESOLVED" || activeCase.status === "CLOSED") && (
          <section className="card-section px-4 py-3 text-sm">
            <div className="font-medium text-neutral-800">Local pickup</div>
            <div className="text-neutral-700">
              Your maker will coordinate pickup with you via Messages.
            </div>
            {order.pickupReadyAt && (
              <div className="mt-2 text-neutral-600">
                Ready for pickup since <LocalDate date={order.pickupReadyAt} />
              </div>
            )}
          </section>
        )
      ) : shippingDetailsPurged && order.buyerDataPurgedAt ? (
        <section className="card-section px-4 py-3 text-sm">
          <div className="font-medium text-neutral-800">Shipping details purged</div>
          <div className="text-neutral-700">
            Street address, buyer contact, and gift note details were removed under the retention policy.
          </div>
          <div className="mt-2 text-neutral-600">
            Purged on <LocalDate date={order.buyerDataPurgedAt} />
          </div>
        </section>
      ) : hasAddress ? (
        <section className="card-section px-4 py-3 text-sm">
          <div className="font-medium text-neutral-800 mb-1">Ship to</div>
          <div className="text-neutral-700">
            {order.shipToLine1}
            {order.shipToLine2 ? (
              <>
                <br />
                {order.shipToLine2}
              </>
            ) : null}
            <br />
            {[order.shipToCity, order.shipToState, order.shipToPostalCode]
              .filter(Boolean)
              .join(", ")}
            <br />
            {order.shipToCountry}
          </div>
          {packages.length > 0 ? <PackageTracking packages={packages} summary={summary} items={order.items} orderId={order.id}
            showPending={status === "PENDING" && !fulfillmentStopped && !caseUnresolved} /> : order.trackingNumber && (() => {
            const url = carrierTrackingUrl(order.trackingCarrier, order.trackingNumber);
            return (
              <div className="mt-2 text-neutral-700">
                <span className="font-medium">Tracking:</span>{" "}
                {order.trackingCarrier && <span>{order.trackingCarrier} · </span>}
                {url ? (
                  <a href={url} target="_blank" rel="noopener noreferrer" className="underline hover:text-neutral-900">
                    {order.trackingNumber}
                  </a>
                ) : (
                  <span>{order.trackingNumber}</span>
                )}
              </div>
            );
          })()}
          {order.shippedAt && (
            <div className="mt-2 text-neutral-700">
              <span className="font-medium">Shipped on:</span>{" "}
              <LocalDate date={order.shippedAt} />
            </div>
          )}
          {status === "DELIVERED" ? (
            <div className="mt-2 font-medium text-green-700">Delivered</div>
          ) : order.estimatedDeliveryDate && !fulfillmentStopped ? (
            status === "SHIPPED" && !hasVoidedLabel ? (
              originalEstimateOnly ? (
                <div className="mt-2 text-blue-700">
                  The original estimate (
                  <LocalDate date={order.estimatedDeliveryDate} dateOnly />) has passed.
                </div>
              ) : (
                <div className="mt-2 text-blue-700">
                  <span className="font-medium">Estimated delivery:</span>{" "}
                  <LocalDate date={order.estimatedDeliveryDate} />
                </div>
              )
            ) : (
              <div className="mt-2 text-neutral-600">
                <span className="font-medium">{originalEstimateOnly ? "Original estimate:" : "Estimated delivery:"}</span>{" "}
                <LocalDate date={order.estimatedDeliveryDate} />
              </div>
            )
          ) : null}
        </section>
      ) : null}

      {historicalReviews.length > 0 && (
        <section id="reviews" className="card-section space-y-4 px-4 py-4 text-sm">
          <div>
            <h2 className="font-medium text-neutral-800">Review your purchase</h2>
            <p className="mt-0.5 text-neutral-600">
              The maker isn&apos;t showing this piece in their shop right now. You can still review it here.
            </p>
          </div>
          {historicalReviews.map((entry) => (
            <div key={entry.listingId} className="space-y-2 border-t border-neutral-100 pt-3 first:border-t-0 first:pt-0">
              <div className="font-medium text-neutral-800">{entry.title}</div>
              {entry.mine ? (
                entry.locked ? (
                  <p className="text-neutral-600">
                    Your review is posted.{" "}
                    {entry.mine.sellerReply ? "The maker has replied, so it can't be changed." : "The 90-day window to change it has ended."}
                  </p>
                ) : (
                  <details>
                    <summary className="cursor-pointer text-neutral-700 underline-offset-4 hover:underline">
                      Edit your review
                    </summary>
                    <div className="mt-3">
                      <ReviewComposer
                        listingId={entry.listingId}
                        canReview
                        hasReview
                        isEditing
                        existing={{
                          id: entry.mine.id,
                          ratingX2: entry.mine.ratingX2,
                          comment: entry.mine.comment ?? "",
                          photos: entry.mine.photos.map((p) => ({ id: p.id, url: p.url })),
                          locked: entry.locked,
                        }}
                      />
                    </div>
                  </details>
                )
              ) : (
                <ReviewComposer listingId={entry.listingId} canReview={entry.canCreate} hasReview={false} />
              )}
            </div>
          ))}
        </section>
      )}

      {canOfferReceiptConfirmation && (
        <section className="card-section bg-white px-4 py-3 text-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="font-medium text-neutral-800">
                {method === "PICKUP" ? "Picked up your order?" : "Received your order?"}
              </div>
              <div className="mt-0.5 text-neutral-600">
                {packages.length > 1
                  ? "Wait until every package has arrived before confirming delivery."
                  : "Confirm receipt once the piece is in your hands."}
              </div>
            </div>
            <BuyerReceiptConfirmationForm orderId={order.id} method={method} packageCount={packages.length} />
          </div>
        </section>
      )}

      {/* ── Case section ── */}
      {activeCase && caseMessageHistory ? (
        <section className="card-section space-y-0">
          <div className="flex items-center gap-3 border-b border-neutral-100 bg-white px-4 py-3">
            <div className="text-sm font-semibold">Case</div>
            <CaseStatusBadge status={activeCase.status} />
            <div className="text-xs text-neutral-500">
              {REASON_LABELS[activeCase.reason] ?? activeCase.reason}
            </div>
          </div>

          {caseMessageHistory.messages.length === 0 ? (
            <div className="bg-white px-4 py-3">
              {caseMessageHistory.isHistoricalPage ? (
                <p className="text-sm text-neutral-500">No older messages found.</p>
              ) : (
                <CaseInitialSummary description={activeCase.description} />
              )}
            </div>
          ) : (
            <ul className="divide-y divide-neutral-100 bg-white">
              {caseMessageHistory.messages.map((msg) => (
                <li key={msg.id} className="px-4 py-3 space-y-1">
                  <div className="flex items-center gap-2 text-xs text-neutral-500">
                    <span className="font-medium text-neutral-700">
                      {caseMessageAuthorLabel({
                        authorKind: msg.authorKind,
                        authorId: msg.authorId,
                        buyerId: activeCase.buyerId,
                        sellerId: activeCase.sellerId,
                        viewerId: me.id,
                      })}
                    </span>
                    <span>·</span>
                    <span><LocalDate date={msg.createdAt} /></span>
                  </div>
                  <p className="text-sm text-neutral-800 whitespace-pre-wrap">{msg.body}</p>
                  <CaseMessageAttachments
                    caseId={activeCase.id}
                    attachments={msg.attachments}
                  />
                </li>
              ))}
            </ul>
          )}
          <CaseMessageHistoryNav
            baseHref={`/dashboard/orders/${order.id}`}
            olderCursor={caseMessageHistory.olderCursor}
            isHistoricalPage={caseMessageHistory.isHistoricalPage}
          />

          {/* Same warning the maker's page shows: the buyer has to act, or the
              case closes on its own. */}
          {activeCase.status === "PENDING_CLOSE" && !activeCase.buyerMarkedResolved && !caseMessageHistory.isHistoricalPage && (
            <div className="border-t border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-900">
              <div className="font-semibold">The maker marked this case resolved</div>
              <div>
                If it&apos;s settled, confirm below. If not, reply. With no reply for 7 days, the case closes with no refund.
              </div>
            </div>
          )}

          {caseOpen && !caseMessageHistory.isHistoricalPage && (
            <div className="border-t border-neutral-100 bg-neutral-50 px-4 py-4">
              {caseReplyUnavailableMessage ? (
                <p className="text-sm text-neutral-600">{caseReplyUnavailableMessage}</p>
              ) : (
                <CaseReplyBox
                  caseId={activeCase.id}
                  attachmentsEnabled={caseEvidenceAttachmentsEnabled()}
                />
              )}
            </div>
          )}

          {(activeCase.status === "IN_DISCUSSION" ||
            activeCase.status === "PENDING_CLOSE" ||
            (activeCase.status === "OPEN" && escalateAvailable)) &&
            !caseMessageHistory.isHistoricalPage && (
            <div className="border-t border-neutral-100 bg-neutral-50 px-4 py-3 space-y-2">
              {activeCase.buyerMarkedResolved && !activeCase.sellerMarkedResolved ? (
                <p className="text-sm text-neutral-500">
                  Waiting for maker to confirm resolution.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {activeCase.status !== "OPEN" && <CaseMarkResolvedButton caseId={activeCase.id} />}
                </div>
              )}
              {escalateAvailable && (
                <CaseEscalateButton caseId={activeCase.id} />
              )}
            </div>
          )}

          {activeCase.status === "UNDER_REVIEW" && (
            <div className="border-t border-neutral-100 bg-neutral-50 px-4 py-3 text-sm text-neutral-500">
              This case is under review by Grainline staff.
            </div>
          )}

          {(activeCase.status === "RESOLVED" || activeCase.status === "CLOSED") && (
            <div className="border-t border-neutral-100 bg-neutral-50 px-4 py-3 text-sm text-neutral-500">
              This case is {caseStatusLabel(activeCase.status).toLowerCase()}.
            </div>
          )}
        </section>
      ) : canOpenCase ? (
        <section>
          <OpenCaseForm orderId={order.id} allowNotReceived={!isTerminal} />
        </section>
      ) : caseWindowClosed ? (
        <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-600">
          {caseWindowClosedMessage(caseWindowClosedAt)}
        </div>
      ) : claimPending ? (
        <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-600">
          A refund is awaiting confirmation. If you need help with this order,{" "}
          <Link href="/support" className="underline hover:text-neutral-900">contact support</Link>.
        </div>
      ) : !isTerminal || deliveryInFuture ? (
        deliveryInFuture && !hasRefund && order.paidAt != null && !order.caseOpenLabelBlocked ? (
          <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-600">
            You can open a case on eligible orders after the estimated delivery date of{" "}
            <span className="font-medium">
              <LocalDate date={order.estimatedDeliveryDate!} />
            </span>. If you need help sooner,{" "}
            <Link href="/support" className="underline hover:text-neutral-900">contact support now</Link>.
          </div>
        ) : messageHref ? (
          <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-600">
            If you have an issue with your order, please{" "}
            <Link href={messageHref} className="underline hover:text-neutral-900">
              contact the maker directly via messages
            </Link>
            .
          </div>
        ) : (
          <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-600">
            The maker&apos;s account is not available for messages. Please{" "}
            <Link href="/support" className="underline hover:text-neutral-900">
              contact Grainline support
            </Link>
            {" "}if you need help with this order.
          </div>
        )
      ) : null}

      <div className="flex gap-3">
        <ListBackLink href="/account/orders" alsoFrom={BUYER_ORDER_LISTS} className="btn btn-secondary btn-sm">
          Back to orders
        </ListBackLink>
        {messageHref ? (
          <Link
            href={messageHref}
            className="btn btn-secondary btn-sm"
          >
            Message maker
          </Link>
        ) : (
          <Link
            href="/support"
            className="btn btn-secondary btn-sm"
          >
            Contact support
          </Link>
        )}
      </div>
    </main>
  );
}
