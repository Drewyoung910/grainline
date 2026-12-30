// src/app/dashboard/orders/[id]/page.tsx
import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import OpenCaseForm from "@/components/OpenCaseForm";
import CaseChangedNotice from "@/components/CaseChangedNotice";
import CaseThreadActivity from "@/components/CaseThreadActivity";
import CaseReplyBox from "@/components/CaseReplyBox";
import { caseEvidenceAttachmentsEnabled } from "@/lib/caseEvidenceRelease";
import CaseDecisionReview from "@/components/CaseDecisionReview";
import CaseInitialSummary from "@/components/CaseInitialSummary";
import CaseMessageHistoryNav, { CaseMessageHistoryStart } from "@/components/CaseMessageHistoryNav";
import CaseUnderReview from "@/components/CaseUnderReview";
import CaseParticipantActions from "@/components/CaseParticipantActions";
import { OrderEmailNumber } from "@/components/OrderEmailNumber";
import CopyReference from "@/components/CopyReference";
import LocalDate from "@/components/LocalDate";
import { ArrowLeft, Truck, Gift } from "@/components/icons";
import OrderTimeline from "@/components/OrderTimeline";
import BuyerPrintOptions from "@/components/BuyerPrintOptions";
import BuyerReceiptConfirmationForm from "@/components/BuyerReceiptConfirmationForm";
import { caseStatusLabel } from "@/lib/caseLabels";
import { fulfillmentStatusLabel, recordedFulfillmentMethod } from "@/lib/fulfillmentLabels";
import { publicListingPath } from "@/lib/publicPaths";
import { buyerRefundOutcomes } from "@/lib/orderPaymentEventReadAuthority";
import { orderTotalCents } from "@/lib/orderTotals";
import {
  orderPaymentPresentationLabel,
  orderRefundPresentation,
  suppressActiveFulfillmentForPaymentState,
} from "@/lib/orderPaymentPresentation";
import {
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
import type { ParticipantOrderItem } from "@/lib/orderParticipantDetailState";
import { readBuyerOrderDetail } from "@/lib/orderParticipantDetailAuthority";
import { canOfferBuyerReceiptConfirmation } from "@/lib/orderReceiptOfferState";
import ListBackLink from "@/components/ListBackLink";
import { deliveryEstimatePassed } from "@/lib/deliveryEstimate";
import { ImageLightbox } from "@/components/ImageLightbox";
import ReviewComposer from "@/components/ReviewComposer";
import { lockReviewEligibleOrderItem } from "@/lib/orderEligibilityAuthority";

// Both buyer order lists remember themselves under the account list's key.
const BUYER_ORDER_LISTS = ["/dashboard/orders"] as const;

export const metadata: Metadata = { robots: { index: false, follow: false } };

function fmtMoney(cents: number, currency = DEFAULT_CURRENCY) {
  return formatCurrencyCents(cents, currency);
}

function selectedOptions(item: ParticipantOrderItem) {
  if (!Array.isArray(item.selectedVariants)) return "";
  return item.selectedVariants.map(v => `${v.groupName}: ${v.optionLabel}`).join(" · ");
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

function trackingUrl(carrier: string | null | undefined, number: string | null | undefined): string | null {
  if (!number) return null;
  const c = (carrier ?? "").toUpperCase();
  const trackingParam = encodeURIComponent(number);
  if (c.includes("UPS")) return `https://www.ups.com/track?tracknum=${trackingParam}`;
  if (c.includes("USPS")) return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${trackingParam}`;
  if (c.includes("FEDEX") || c.includes("FED EX")) return `https://www.fedex.com/fedextrack/?trknbr=${trackingParam}`;
  if (c.includes("DHL")) return `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${trackingParam}`;
  return null;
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

  const me = await userClerkGate(prisma, userId);
  if (!me) redirect("/sign-in?redirect_url=/dashboard/orders");

  const order = await readBuyerOrderDetail(me.id, id);

  if (!order) notFound();
  const historicalItems = order.items;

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

  // An eligible buyer can review a hidden piece here. Existing reviews
  // have separate edit rules, including when a buyer has since joined staff.
  const mayStartReview = me.role === "USER" && me.id !== order.sellerUserId;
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
            const canCreate = mayStartReview && !mine && Boolean(
              await lockReviewEligibleOrderItem({ actorUserId: me.id, listingId: it.listingId, since: reviewSince }),
            );
            if (!mine && !canCreate) return null;
            return {
              listingId: it.listingId,
              title: it.snapshot.title,
              mine,
              canCreate,
              locked: !!mine?.sellerReplyAt || !!mine?.sellerReply || (mine ? Date.now() - new Date(mine.createdAt).getTime() > REVIEW_WINDOW_MS : false),
            };
          }),
        )
      ).filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    : [];
  const method = recordedFulfillmentMethod(order) ?? (hasAddress ? "SHIPPING" : "PICKUP");
  const pickupUnconfirmed = status === "READY_FOR_PICKUP" && order.fulfillmentMethod === null;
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
  if (activeCase && caseMessagePreflight?.status !== activeCase.status) {
    return <CaseChangedNotice href={`/dashboard/orders/${encodeURIComponent(order.id)}`} />;
  }
  // A Case can resolve while this page loads. Read its payment status after
  // the decision so a pending refund cannot look like a legacy receipt.
  const externalRefund = (
    await buyerRefundOutcomes(me.id, [order.id])
  ).get(order.id) ?? null;
  const sellerRefundIssued = order.sellerRefundState === "RECORDED";
  const hasCaseRefund =
    activeCase?.resolution === "REFUND_FULL"
    || activeCase?.resolution === "REFUND_PARTIAL";
  const hasRefund = sellerRefundIssued || hasCaseRefund || !!externalRefund;

  const now = new Date();
  // Display only: preserve the UTC calendar-day policy, independently of Case
  // eligibility, and share this decision with the timeline during hydration.
  const estimateHasPassed = deliveryEstimatePassed(order.estimatedDeliveryDate, now)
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

  const claimPending = order.sellerRefundState === "PROCESSING" || order.sellerRefundState === "AMBIGUOUS";
  const { paymentState, refundCents, showRefundAmount, refundHold, conflict, reportedWhilePending } = orderRefundPresentation({
    claimPending,
    paid: order.paidAt != null,
    orderTotalCents: total,
    currency: order.currency,
    recordedCents: (sellerRefundIssued ? order.sellerRefundAmountCents : null) ?? activeCase?.refundAmountCents ?? null,
    refundRecorded: sellerRefundIssued || hasCaseRefund,
    outcome: externalRefund,
    fulfillmentStatus: order.fulfillmentStatus,
  });
  const suppressActiveFulfillment = suppressActiveFulfillmentForPaymentState(
    paymentState,
    status,
  );
  // Keep the total intact until both the provider and the local refund are settled.
  const refundPending = paymentState === "REFUND_PROCESSING";
  const canOfferReceiptConfirmation = canOfferBuyerReceiptConfirmation({
    fulfillmentMethod: order.fulfillmentMethod,
    fulfillmentStatus: status,
    caseStatus: activeCase?.status ?? null,
    paymentState,
  });

  const pendingMakerUnavailable = status === "PENDING" && order.sellerUserId === null;
  // A purchased label can block opening a Case without establishing a fulfillment hold.
  const reviewedPendingLabel = status === "PENDING" && method === "SHIPPING" && order.paidAt != null
    && order.caseOpenLabelBlocked && order.reviewNeeded && !pendingMakerUnavailable;
  const fulfillmentStopped = deauthorizedPendingCaseAccess || pendingMakerUnavailable
    || refundHold || (suppressActiveFulfillment && status !== "SHIPPED");
  // Reuse the buyer receipt snapshot only when its rows and payment status agree.
  const canPrintOrder = paymentState === "PAID" && order.paidAt != null
    && order.sellerRefundState === "NONE" && !hasRefund && !conflict
    && !fulfillmentStopped && order.reviewNeeded === false
    && (!activeCase || activeCase.status === "RESOLVED" || activeCase.status === "CLOSED")
    && ["PENDING", "READY_FOR_PICKUP", "PICKED_UP", "SHIPPED", "DELIVERED"].includes(order.fulfillmentStatus)
    && Number.isSafeInteger(total) && total > 0 && total === itemsSubtotal + shipping + tax + giftWrapping
    && historicalItems.length > 0
    && historicalItems.reduce((sum, item) => sum + item.priceCents * item.quantity, 0) === itemsSubtotal;
  // Pending alone doesn't establish that work started. Older records can
  // already have a handoff date even when their status still says pending.
  const pendingMethod = order.fulfillmentStatus === "PENDING"
    && !order.shippedAt && !order.deliveredAt && !order.pickupReadyAt && !order.pickedUpAt
    ? order.fulfillmentMethod : null;
  const buyerStatus = deauthorizedPendingCaseAccess
    ? "On hold"
    : pendingMakerUnavailable
      ? "Maker unavailable"
      : fulfillmentStatusLabel(status, { audience: "buyer" });
  const caseOpen =
    activeCase &&
    (activeCase.status === "OPEN" ||
      activeCase.status === "IN_DISCUSSION" ||
      activeCase.status === "PENDING_CLOSE");
  let printUnavailableReason: string | null = null;
  if (paymentState === "PARTIALLY_REFUNDED" || paymentState === "FULLY_REFUNDED") {
    printUnavailableReason = "because this order has a refund";
  } else if (refundPending) {
    printUnavailableReason = "while the refund status is unconfirmed";
  } else if (order.reviewNeeded || activeCase?.status === "UNDER_REVIEW") {
    printUnavailableReason = "while Grainline reviews this order";
  } else if (caseOpen) {
    printUnavailableReason = "while this order has an open Case";
  }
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
      ? `/messages/${encodeURIComponent(convo.id)}?workspace=account`
      : `/messages/new?to=${encodeURIComponent(sellerUserId)}&workspace=account`;
  }

  const deliveryInFuture =
    order.estimatedDeliveryDate != null && order.estimatedDeliveryDate >= now;
  // Early receipt starts the closing clock even while the form waits for the estimate.
  const estimateOutlastsWindow = isTerminal && order.estimatedDeliveryDate != null
    && caseWindowClosedAt != null && order.estimatedDeliveryDate >= caseWindowClosedAt;
  const canShowCaseTiming = order.paidAt != null && order.sellerRefundState === "NONE" && !hasRefund;
  // Use the recorded shipment, not an inferred method or a purchased label.
  const showCarrierInstructions = order.fulfillmentMethod === "SHIPPING" && status === "SHIPPED"
    && order.shippedAt != null && order.shippedAt <= now && !order.deliveredAt
    && !order.pickupReadyAt && !order.pickedUpAt && !fulfillmentStopped
    && paymentState === "PAID" && order.reviewNeeded === false
    && !!order.trackingNumber?.trim()
    && ["UPS", "USPS", "FEDEX", "FED EX", "DHL"].includes(order.trackingCarrier?.trim().toUpperCase() ?? "");
  const lateShipmentHelp = canShowCaseTiming && !activeCase && estimateHasPassed
    && !fulfillmentStopped && !reviewedPendingLabel
    && order.fulfillmentStatus === "PENDING" && order.fulfillmentMethod === "SHIPPING"
    && !order.shippedAt && !order.deliveredAt
    ? { id: "order-help", tabIndex: -1 }
    : undefined;
  // The buyer projection masks the pending-order exemption while a label blocks filing.
  const needsCaseHelp = canShowCaseTiming && (order.caseOpenLabelBlocked ||
    (!caseWindowClosed && (estimateOutlastsWindow || (status === "PENDING" && !order.estimatedDeliveryDate))));
  return (
    <main className="mx-auto max-w-4xl p-8 space-y-6">
      <ListBackLink href="/account/orders" alsoFrom={BUYER_ORDER_LISTS} className="text-sm text-neutral-500 hover:text-neutral-700 mb-4 inline-flex items-center gap-1">
        <ArrowLeft size={14} /> Back to Orders
      </ListBackLink>
      <header className="space-y-1">
        <h1 className="font-display page-title">
          Order <span className="text-neutral-500">#{order.id.slice(-8)}</span>
        </h1>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <OrderEmailNumber orderId={order.id} />
          <CopyReference value={order.id} label="full order ID" />
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-neutral-600">
          <span>
            Placed <LocalDate date={order.createdAt} /> · {reportedWhilePending ? "Refund verification pending" : orderPaymentPresentationLabel(paymentState, conflict, externalRefund)}
          </span>
          <Badge>{method === "PICKUP" ? "Local pickup" : "Shipping"}</Badge>
          <Badge>
            {refundHold ? "On hold" : suppressActiveFulfillment
              ? orderPaymentPresentationLabel(paymentState, conflict, externalRefund)
              : buyerStatus}
          </Badge>
        </div>
      </header>

      <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-700 font-medium">
        {refundHold ? (
          reportedWhilePending
            ? "Fulfillment is on hold until Grainline verifies the refund status."
            : "Fulfillment is on hold until the refund is confirmed."
        ) : suppressActiveFulfillment ? (
          "Fully refunded. No fulfillment is needed."
        ) : activeCase && activeCase.status !== "RESOLVED" && activeCase.status !== "CLOSED" ? (
          `${buyerStatus}. This order has an open case.`
        ) : deauthorizedPendingCaseAccess || reviewedPendingLabel ? (
          <>
            {deauthorizedPendingCaseAccess ? "Fulfillment is paused." : "Shipment has not been confirmed."}{" "}
            <Link href="/support" className="underline hover:text-neutral-900">Contact support</Link> for help with this order.
          </>
        ) : pendingMakerUnavailable ? (
          "The maker is unavailable for messages. Contact support for help with this order."
        ) : lateShipmentHelp ? (
          <>
            Original delivery estimate: <LocalDate date={order.estimatedDeliveryDate!} dateOnly />.{" "}
            This order hasn’t been marked as shipped.{" "}
            <a href={`#${lateShipmentHelp.id}`} className="underline hover:text-neutral-900">Get help with this order</a>.
          </>
        ) : status === "PENDING" ? (
          pendingMethod === "PICKUP"
            ? "This order hasn’t been marked as ready for pickup."
            : pendingMethod === "SHIPPING"
              ? "This order hasn’t been marked as shipped."
              : "Check the order details below for updates."
        ) : (
          <>
            {status === "SHIPPED" && <span className="flex items-center gap-1.5"><Truck size={14} className="inline shrink-0" /> On its way. It&apos;s the carrier&apos;s turn now.</span>}
            {status === "DELIVERED" && "Delivered. Go see it in person."}
            {status === "READY_FOR_PICKUP" && (messageHref && !pickupUnconfirmed
              ? "Ready for pickup. Message the maker to set a time."
              : "The maker marked this order ready for pickup.")}
            {status === "PICKED_UP" && "Picked up. It's officially yours."}
          </>
        )}
      </div>

      <OrderTimeline
        fulfillmentStopped={fulfillmentStopped}
        placedAt={order.createdAt}
        shippedAt={order.shippedAt}
        deliveredAt={order.deliveredAt}
        pickupReadyAt={order.pickupReadyAt}
        pickedUpAt={order.pickedUpAt}
        fulfillmentMethod={method}
        fulfillmentStatus={status}
        trackingNumber={order.trackingNumber}
        trackingCarrier={order.trackingCarrier}
        showCarrierInstructions={showCarrierInstructions}
        estimatedDeliveryDate={order.estimatedDeliveryDate}
        estimateHasPassed={estimateHasPassed}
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

      {hasRefund && (
        <div className={`rounded-md border px-4 py-3 text-sm ${
          paymentState === "REFUND_PROCESSING"
            ? "border-amber-300 bg-amber-50 text-amber-900"
            : "border-green-300 bg-green-50 text-green-900"
        }`}>
          {conflict ? (
            <>
              We can’t confirm this refund yet.{" "}
              <Link href="/support" className="underline hover:text-neutral-900">Contact support</Link> for help with this order.
            </>
          ) : reportedWhilePending ? (
            "Stripe reported a successful refund on this order. Grainline still needs to verify the refund status."
          ) : (
            <>
              {showRefundAmount && refundCents != null ? (
                <>A refund of <span className="font-semibold">{fmtMoney(refundCents, currency)}</span></>
              ) : "Your refund"}{" "}
              {refundPending
                ? "is awaiting confirmation."
                : "has been issued to your original payment method. Please allow 5–10 business days."}
            </>
          )}
        </div>
      )}

      {order.reviewNeeded && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Grainline support is reviewing this order.
        </div>
      )}

      {(order.giftNote || order.giftWrapping) && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm space-y-1">
          <div className="font-medium text-amber-800 flex items-center gap-1.5"><Gift size={14} className="inline" /> Gift order</div>
          {order.giftWrapping && <div className="text-amber-700">Gift wrapping requested</div>}
          {order.giftNote && <div className="whitespace-pre-wrap wrap-anywhere text-amber-700 print:hidden">Note: &ldquo;{order.giftNote}&rdquo;</div>}
        </div>
      )}

      <section className="card-section">
        <div className="flex items-center justify-between border-b border-neutral-100 px-4 py-3">
          <div className="text-sm font-medium">Receipt</div>
          <div className="text-sm font-semibold">{fmtMoney(total, currency)}</div>
        </div>

        {(status === "DELIVERED" || status === "PICKED_UP") && paymentState === "PAID"
          && !order.reviewNeeded && !activeCase && historicalItems.some(item => item.listingLinkAvailable) && (
          <p className="px-4 pt-3 text-sm text-neutral-600 print:hidden">
            Buying again? Open a linked title to check availability and the current price.
            Choose options again and confirm any custom work with the maker.
            {(order.giftNote || order.giftWrapping) && " Gift details won’t carry over."}
          </p>
        )}

        <ul className="divide-y divide-neutral-100">
          {historicalItems.map((it) => {
            const img = it.snapshot.imageUrls[0];
            const options = selectedOptions(it);
            return (
              <li key={it.id} className="flex items-center gap-3 px-4 py-3">
                {img ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={img} alt="" className="h-16 w-16 rounded object-cover" />
                ) : (
                  <div className="h-16 w-16 rounded bg-neutral-100" />
                )}
                <div className="min-w-0 flex-1 wrap-anywhere">
                  {/* A new page starts with fresh choices. Leave the receipt URL and old title behind. */}
                  {it.listingLinkAvailable ? (
                    <a
                      href={publicListingPath(it.listingId)}
                      referrerPolicy="no-referrer"
                      className="block text-sm font-medium underline underline-offset-2"
                    >
                      {it.snapshot.title}
                    </a>
                  ) : (
                    <span className="block text-sm font-medium text-neutral-500">
                      {it.snapshot.title}
                    </span>
                  )}
                  <div className="text-xs text-neutral-500">
                    Maker: {it.snapshot.sellerName}
                  </div>
                  {options && <p className="text-xs text-neutral-500 mt-0.5">{options}</p>}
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
              Delivery option{order.shippingTitle ? ` · ${order.shippingTitle}` : ""}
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
          {hasRefund && showRefundAmount && refundCents != null && (
            refundPending ? (
              <div className="flex items-center justify-between text-neutral-600">
                <div>
                  {reportedWhilePending
                    ? "Reported refund"
                    : orderPaymentPresentationLabel(paymentState, conflict, externalRefund, "Refund pending")}
                </div>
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
              {hasRefund && !refundPending && refundCents != null
                ? paymentState === "PARTIALLY_REFUNDED"
                  ? "Order total less the refund shown"
                  : "Net total"
                : "Total"}
            </div>
            <div className="font-semibold">
              {fmtMoney(
                hasRefund && !refundPending && refundCents != null ? Math.max(0, total - refundCents) : total,
                currency
              )}
            </div>
          </div>
        </div>
        {!canPrintOrder && printUnavailableReason && (
          <p className="border-t border-neutral-100 px-4 py-3 text-sm text-neutral-600 print:hidden">
            The printable receipt and gift insert are unavailable {printUnavailableReason}.
          </p>
        )}
        {canPrintOrder && (
          <BuyerPrintOptions
            reference={order.id}
            currency={currency.toUpperCase()}
            placed={order.createdAt.toISOString()}
            pieceCount={historicalItems.reduce((count, item) => count + item.quantity, 0)}
            items={historicalItems.map(item => ({
              title: item.snapshot.title,
              maker: item.snapshot.sellerName,
              options: selectedOptions(item),
              quantity: `${item.quantity} × ${fmtMoney(item.priceCents, currency)}`,
              amount: fmtMoney(item.priceCents * item.quantity, currency),
            }))}
            subtotal={fmtMoney(itemsSubtotal, currency)}
            delivery={fmtMoney(shipping, currency)}
            tax={fmtMoney(tax, currency)}
            wrap={giftWrapping > 0 ? fmtMoney(giftWrapping, currency) : null}
            total={fmtMoney(total, currency)}
          />
        )}
      </section>

      {method === "PICKUP" ? (
        !fulfillmentStopped && status !== "PICKED_UP" && (
          <section className="card-section px-4 py-3 text-sm">
            <div className="font-medium text-neutral-800">Local pickup</div>
            <div className="text-neutral-700">
              {pickupUnconfirmed ? (
                <><Link href="/support" className="underline">Contact support</Link> to verify pickup before handoff.</>
              ) : messageHref
                ? "Your maker will coordinate pickup with you via Messages."
                : "The maker is unavailable for messages. Contact support for help with pickup."}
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
          {order.trackingNumber && (() => {
            const url = trackingUrl(order.trackingCarrier, order.trackingNumber);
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
            status === "SHIPPED" ? (
              estimateHasPassed ? (
                <div className="mt-2 text-blue-700">
                  <span className="font-medium">In transit.</span> Original estimate:{" "}
                  <LocalDate date={order.estimatedDeliveryDate} dateOnly />
                </div>
              ) : (
                <div className="mt-2 text-blue-700">
                  <span className="font-medium">In transit.</span> Estimated delivery:{" "}
                  <LocalDate date={order.estimatedDeliveryDate} />
                </div>
              )
            ) : (
              <div className="mt-2 text-neutral-600">
                <span className="font-medium">{estimateHasPassed ? "Original estimate:" : "Estimated delivery:"}</span>{" "}
                <LocalDate date={order.estimatedDeliveryDate} />
              </div>
            )
          ) : null}
        </section>
      ) : null}

      {historicalReviews.length > 0 && (
        <section id="reviews" className="card-section space-y-4 px-4 py-4 text-sm">
          <div>
            <h2 className="font-medium text-neutral-800">{mayStartReview ? "Review your purchase" : "Your reviews"}</h2>
            {mayStartReview && (
              <p className="mt-0.5 text-neutral-600">
                The maker isn&apos;t showing this piece in their shop right now. You can still review it here.
              </p>
            )}
          </div>
          {historicalReviews.map((entry) => (
            <div key={entry.listingId} className="space-y-2 border-t border-neutral-100 pt-3 first:border-t-0 first:pt-0">
              <div className="font-medium text-neutral-800">{entry.title}</div>
              {entry.mine ? (
                entry.locked ? (
                  <div className="space-y-2 text-neutral-700">
                    <p className="text-neutral-600">
                      Your review is posted.{" "}
                      {entry.mine.sellerReplyAt || entry.mine.sellerReply ? "The maker has replied, so it can't be changed." : "The 90-day window to change it has ended."}
                    </p>
                    {entry.mine.reviewerAccountActive && !me.banned && !me.deletedAt && (
                      <>
                        <p className="font-medium">Your rating · {(entry.mine.ratingX2 / 2).toFixed(1)} out of 5</p>
                        {entry.mine.comment && <p className="whitespace-pre-wrap wrap-anywhere">{entry.mine.comment}</p>}
                        {entry.mine.photos.length > 0 && (
                          <ImageLightbox
                            itemLabel="review photo"
                            images={entry.mine.photos.map(({ url, altText }) => ({ url, altText }))}
                          />
                        )}
                        {entry.mine.sellerReply && (
                          <div className="border-l-2 border-neutral-300 pl-3">
                            <p className="font-medium">
                              Maker replied{entry.mine.sellerReplyAt && <> · <LocalDate date={entry.mine.sellerReplyAt} dateOnly /></>}
                            </p>
                            <p className="whitespace-pre-wrap wrap-anywhere">{entry.mine.sellerReply}</p>
                          </div>
                        )}
                        <Link className="underline" href={`/account/reviews?review=${encodeURIComponent(entry.mine.id)}`} prefetch={false}>
                          Manage this review
                        </Link>
                      </>
                    )}
                  </div>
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
                          updatedAt: entry.mine.updatedAt.toISOString(),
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
                Confirm receipt once the piece is in your hands.
              </div>
            </div>
            <BuyerReceiptConfirmationForm orderId={order.id} method={method} />
          </div>
        </section>
      )}

      {/* ── Case section ── */}
      {activeCase && caseMessageHistory ? (
        <section id="case-thread" className="scroll-mt-28 card-section space-y-0">
          <div className="flex items-center gap-3 border-b border-neutral-100 bg-white px-4 py-3">
            <div className="text-sm font-semibold">Case</div>
            <CaseStatusBadge status={activeCase.status} />
            <div className="text-xs text-neutral-500">
              {REASON_LABELS[activeCase.reason] ?? activeCase.reason}
            </div>
          </div>

          {activeCase.status === "IN_DISCUSSION" &&
            !escalateAvailable &&
            activeCase.escalateUnlocksAt &&
            activeCase.escalateUnlocksAt > now && (
              <p className="border-b border-neutral-100 bg-white px-4 py-3 text-sm text-neutral-700">
                Escalation available on <LocalDate date={activeCase.escalateUnlocksAt} precise />
              </p>
            )}

          <CaseMessageHistoryStart
            baseHref={`/dashboard/orders/${order.id}`}
            isHistoricalPage={caseMessageHistory.isHistoricalPage}
            messageCount={caseMessageHistory.messages.length}
          />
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
                <li
                  key={msg.id}
                  id={!caseMessageHistory.isHistoricalPage && msg === caseMessageHistory.messages.at(-1) ? "case-latest-message" : undefined}
                  className="scroll-mt-28 px-4 py-3 space-y-1"
                >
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
                  {!caseMessageHistory.isHistoricalPage && (
                    <CaseDecisionReview record={activeCase} message={msg} />
                  )}
                  <CaseMessageAttachments
                    caseId={activeCase.id}
                    attachments={msg.attachments}
                  />
                </li>
              ))}
            </ul>
          )}
          <CaseMessageHistoryNav
            anchor="#case-thread"
            baseHref={`/dashboard/orders/${order.id}`}
            olderCursor={caseMessageHistory.olderCursor}
            isHistoricalPage={caseMessageHistory.isHistoricalPage}
          />

          <CaseThreadActivity key={`${activeCase.id}:${caseMessageHistory.isHistoricalPage}:${!!caseReplyUnavailableMessage}`}>
            {caseOpen && !caseMessageHistory.isHistoricalPage && (
              <div className="border-t border-neutral-100 bg-neutral-50 px-4 py-4">
                {caseReplyUnavailableMessage ? (
                  <p className="text-sm text-neutral-600">{caseReplyUnavailableMessage}</p>
                ) : (
                  <CaseReplyBox
                    key={activeCase.id}
                    threadHref={`/dashboard/orders/${order.id}`}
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
              <CaseParticipantActions
                key={`${activeCase.id}:${activeCase.status}:${activeCase.buyerMarkedResolved}:${escalateAvailable}`}
                caseId={activeCase.id}
                threadHref={`/dashboard/orders/${order.id}`}
                actor="buyer"
                marked={activeCase.buyerMarkedResolved}
                pendingClose={activeCase.status === "PENDING_CLOSE"}
                canMark={activeCase.status !== "OPEN"}
                canEscalate={escalateAvailable}
              />
            )}
          </CaseThreadActivity>

          {activeCase.status === "UNDER_REVIEW" &&
            !caseMessageHistory.isHistoricalPage && (
              <CaseUnderReview orderId={order.id} />
            )}

          {(activeCase.status === "RESOLVED" || activeCase.status === "CLOSED") && (
            <div className="border-t border-neutral-100 bg-neutral-50 px-4 py-3 text-sm text-neutral-500">
              This case is {caseStatusLabel(activeCase.status).toLowerCase()}.
            </div>
          )}
        </section>
      ) : canOpenCase ? (
        <section {...lateShipmentHelp} className="scroll-mt-28 space-y-2">
          {caseWindowClosedAt && !deauthorizedPendingCaseAccess && (
            <p className="text-sm text-neutral-700">
              Submit your case by <LocalDate date={caseWindowClosedAt} precise />.
            </p>
          )}
          <OpenCaseForm key={order.id} orderId={order.id} allowNotReceived={!isTerminal} />
        </section>
      ) : needsCaseHelp ? (
        <div {...lateShipmentHelp} className="scroll-mt-28 space-y-1 rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-700">
          <p>
            {order.caseOpenLabelBlocked
              ? "The shipping status prevents opening a case here right now."
              : estimateOutlastsWindow
                ? "The estimated date falls on or after the case deadline. Don’t wait for that date."
                : "This order has no estimated delivery date, so the case form isn’t available yet."}
            {" "}<Link href="/support" className="underline hover:text-neutral-900">Contact support now</Link>.
          </p>
          {!order.caseOpenLabelBlocked && caseWindowClosedAt && (
            <p>The case deadline is <LocalDate date={caseWindowClosedAt} precise />.</p>
          )}
          <p>A support request does not open a case or extend the deadline.</p>
        </div>
      ) : canShowCaseTiming && caseWindowClosed && caseWindowClosedAt ? (
        <div {...lateShipmentHelp} className="scroll-mt-28 rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-600">
          The case window for this order closed on <LocalDate date={caseWindowClosedAt} precise />.{" "}
          <Link href="/support" className="underline hover:text-neutral-900">Contact support</Link> if you still need help.
        </div>
      ) : claimPending ? (
        <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-600">
          {!reportedWhilePending && "A refund is awaiting confirmation. "}If you need help with this order,{" "}
          <Link href="/support" className="underline hover:text-neutral-900">contact support</Link>.
        </div>
      ) : !isTerminal || deliveryInFuture ? (
        deliveryInFuture && !hasRefund && order.paidAt != null && order.sellerRefundState === "NONE" && !order.caseOpenLabelBlocked ? (
          <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-600">
            You can open a case on eligible orders after the estimated delivery date of{" "}
            <span className="font-medium">
              <LocalDate date={order.estimatedDeliveryDate!} precise />
            </span>.{" "}
            {isTerminal && caseWindowClosedAt && (
              <>The case deadline is <LocalDate date={caseWindowClosedAt} precise />.{" "}</>
            )}
            If you need help sooner,{" "}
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
