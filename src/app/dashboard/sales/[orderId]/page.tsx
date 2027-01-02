// src/app/dashboard/sales/[orderId]/page.tsx
import { orderNumber } from "@/lib/orderNumber";
import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import MakerPackingChecklist from "@/components/MakerPackingChecklist";
import SellerOrderActions from "@/components/SellerOrderActions";
import LabelSection from "@/components/LabelSection";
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
import SellerRefundPanel from "@/components/SellerRefundPanel";
import { sellerNotesVersion } from "@/lib/orderFulfillmentAuthority";
import SellerNotesForm from "@/components/SellerNotesForm";
import FulfillmentActionForm from "@/components/FulfillmentActionForm";
import { sellerRefundPreflightConflictResponse } from "@/lib/refundRouteState";
import { ArrowLeft, Gift } from "@/components/icons";
import LocalDate from "@/components/LocalDate";
import OrderTimeline from "@/components/OrderTimeline";
import { caseStatusLabel } from "@/lib/caseLabels";
import { fulfillmentStatusLabel, recordedFulfillmentMethod } from "@/lib/fulfillmentLabels";
import {
  unavailableCaseRecipientMessage,
} from "@/lib/caseMessagingState";
import { caseEscalationAvailable } from "@/lib/caseActionState";
import { publicListingPath } from "@/lib/publicPaths";
import { sellerRefundOutcomes } from "@/lib/orderPaymentEventReadAuthority";
import { canOfferBuyerReceiptConfirmation } from "@/lib/orderReceiptOfferState";
import { orderTotalCents } from "@/lib/orderTotals";
import {
  orderPaymentPresentationLabel,
  orderRefundPresentation,
  suppressActiveFulfillmentForPaymentState,
} from "@/lib/orderPaymentPresentation";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import {
  DEAUTHORIZED_SELLER_FULFILLMENT_HOLD_MESSAGE,
} from "@/lib/orderReviewHolds";
import { sellerFacingOrderBuyerLabel } from "@/lib/sellerFacingUser";
import type { Metadata } from "next";
import { findCaseMessageHistoryPage } from "@/lib/caseMessageHistory";
import { caseMessageAuthorLabel } from "@/lib/caseMessageAuthor";
import CaseMessageAttachments from "@/components/CaseMessageAttachments";
import { getVisibleCaseByOrderId } from "@/lib/caseReadAuthority";
import { getCaseMessagePreflight } from "@/lib/caseMessagePreflightAuthority";
import {
  historicalProcessingTimeDays,
} from "@/lib/orderItemSnapshot";
import { readSellerOrderDetail } from "@/lib/orderParticipantDetailAuthority";
import { sellerOwnerPrivateState } from "@/lib/sellerOwnerPrivateAccess";
import { sellerOwnerCore } from "@/lib/sellerProfileOwnerAccess";
import ListBackLink from "@/components/ListBackLink";
import { sellerAnalyticsRange } from "@/lib/metricsState";
import { deliveryEstimatePassed } from "@/lib/deliveryEstimate";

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

const REASON_LABELS: Record<string, string> = {
  NOT_RECEIVED: "Item not received",
  NOT_AS_DESCRIBED: "Not as described",
  DAMAGED: "Item arrived damaged",
  WRONG_ITEM: "Wrong item received",
  OTHER: "Other",
};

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

export default async function SellerOrderDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ orderId: string }>;
  searchParams: Promise<{ caseBefore?: string | string[]; analyticsRange?: string | string[] }>;
}) {
  const [{ orderId }, { caseBefore, analyticsRange }] = await Promise.all([params, searchParams]);

  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/sales");

  const me = await userIdByClerkId(prisma, userId);
  if (!me) redirect("/sign-in?redirect_url=/dashboard/sales");

  const seller = await sellerOwnerCore(me.id);
  if (!seller) redirect("/dashboard/seller");
  const sellerPrivate = await sellerOwnerPrivateState(me.id, seller.sellerProfileId);
  if (!sellerPrivate) redirect("/dashboard/seller");

  const order = await readSellerOrderDetail(me.id, orderId);

  if (!order) notFound();
  const range = sellerAnalyticsRange(analyticsRange);
  const orderHref = `/dashboard/sales/${encodeURIComponent(order.id)}${range ? `?analyticsRange=${range}` : ""}`;
  const BackLink = range ? Link : ListBackLink;
  const backProps = range
    ? { href: `/dashboard/analytics?range=${range}` }
    : { href: "/dashboard/sales", scope: JSON.stringify([me.id, seller.sellerProfileId]) };
  const backLabel = range ? "Back to analytics" : "Back to orders";
  const myItems = order.items;

  const currency = order.currency ?? DEFAULT_CURRENCY;
  const myItemsSubtotal = myItems.reduce((s, it) => s + it.priceCents * it.quantity, 0);
  const shipping = order.shippingAmountCents ?? 0;
  const tax = order.taxAmountCents ?? 0;
  const itemsSubtotal =
    order.itemsSubtotalCents && order.itemsSubtotalCents > 0
      ? order.itemsSubtotalCents
      : order.items.reduce((s, it) => s + it.priceCents * it.quantity, 0);
  const giftWrapping = order.giftWrappingPriceCents ?? 0;
  const orderTotal = orderTotalCents(order, { itemsSubtotalCents: itemsSubtotal });
  const hasAddress =
    !!(order.shipToLine1 || order.shipToCity || order.shipToPostalCode || order.shipToCountry);
  const shippingDetailsPurged =
    !!order.buyerDataPurgedAt && !order.shipToLine1 && !order.shipToLine2;
  // Keep the existing fallback for pending orders without a recorded method.
  const status = order.fulfillmentStatus ?? "PENDING";
  const method = recordedFulfillmentMethod(order) ?? (
    order.shippingTitle?.toLowerCase().includes("pickup") ||
      (shipping === 0 && !hasAddress && !shippingDetailsPurged) ? "PICKUP" : "SHIPPING"
  );
  const isPickup = method === "PICKUP";
  const pickupUnconfirmed = status === "READY_FOR_PICKUP" && order.fulfillmentMethod === null;
  const deauthorizedReviewHold = order.deauthorizedReviewHold;
  const processingMins = myItems
    .map((item) => historicalProcessingTimeDays(item.snapshot).min)
    .filter((value): value is number => typeof value === "number");
  const processingMaxes = myItems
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
    throw new TypeError("Case message preflight denied a visible seller case");
  }
  if (activeCase && caseMessagePreflight?.status !== activeCase.status) {
    return <CaseChangedNotice href={orderHref} />;
  }
  // A Case can resolve while this page loads. Read its payment status after
  // the decision so a pending refund cannot look like a legacy receipt.
  const externalRefund = (
    await sellerRefundOutcomes(me.id, [order.id])
  ).get(order.id) ?? null;
  const now = new Date();
  // Display only: use the same captured UTC-day decision in both estimate views.
  const estimateHasPassed = deliveryEstimatePassed(order.estimatedDeliveryDate, now)
    || deliveryEstimatePassed(order.estimatedDeliveryDate, order.shippedAt);
  const sellerRefundState = order.sellerRefundState;
  const sellerRefundIssued = sellerRefundState === "RECORDED";
  const hasCaseRefund =
    activeCase?.resolution === "REFUND_FULL"
    || activeCase?.resolution === "REFUND_PARTIAL";
  const hasRefund = sellerRefundIssued || hasCaseRefund || !!externalRefund;
  const claimPending = sellerRefundState === "PROCESSING" || sellerRefundState === "AMBIGUOUS";
  const { paymentState, refundCents, showRefundAmount, refundHold, conflict, reportedWhilePending } = orderRefundPresentation({
    claimPending,
    paid: order.paidAt != null,
    orderTotalCents: orderTotal,
    currency: order.currency,
    recordedCents: (sellerRefundIssued ? order.sellerRefundAmountCents : null) ?? activeCase?.refundAmountCents ?? null,
    refundRecorded: sellerRefundIssued || hasCaseRefund,
    outcome: externalRefund,
    fulfillmentStatus: order.fulfillmentStatus,
  });
  const refundProcessing = paymentState === "REFUND_PROCESSING";
  const paymentLabel = orderPaymentPresentationLabel(paymentState, conflict, externalRefund);
  const providerRefundPending = refundProcessing && externalRefund != null && !reportedWhilePending;
  const suppressActiveFulfillment = suppressActiveFulfillmentForPaymentState(
    paymentState,
    status,
  );
  // A label bought during a refund can be retained for staff without dispatch.
  // Match the pending reprint check in sellerLabelDownload.
  const labelReviewHold = status === "PENDING" && order.labelStatus === "PURCHASED"
    && order.reviewNeeded && sellerRefundState !== "NONE";
  const pendingPaymentHold = status === "PENDING" && order.pendingPaymentHold && !suppressActiveFulfillment;
  const fulfillmentHold = refundHold || labelReviewHold || pendingPaymentHold;
  const caseUnresolved = activeCase != null
    && activeCase.status !== "RESOLVED" && activeCase.status !== "CLOSED";
  // Retention can hide a buyer ID even when the buyer can still confirm receipt.
  const buyerUnavailable = order.buyerId === null && !order.buyerDataPurgedAt;
  const canOfferReceiptConfirmation = !buyerUnavailable && canOfferBuyerReceiptConfirmation({
    fulfillmentMethod: order.fulfillmentMethod,
    fulfillmentStatus: status,
    caseStatus: activeCase?.status ?? null,
    paymentState,
  });
  // When the actions below are paused, suppress the corresponding prompts.
  // Preserve progress and tracking after dispatch or pickup readiness.
  const pendingHold = status === "PENDING" && (deauthorizedReviewHold || caseUnresolved);
  const fulfillmentStopped = pendingHold || fulfillmentHold || (suppressActiveFulfillment && status !== "SHIPPED");
  const sellerStatus = pendingHold
    ? "On hold"
    : fulfillmentStatusLabel(status, { audience: "seller", pickup: isPickup });
  // A first pending refund has no recorded amount yet. Showing its status
  // must not make the purchased label available for reprint.
  const firstRefundPending = externalRefund?.evidence === "PENDING" && externalRefund.observedSavedCents === null;
  const allowLabelDownload = !!order.paidAt && !caseUnresolved && !order.buyerDataPurgedAt
    && !claimPending && !firstRefundPending && !conflict && !deauthorizedReviewHold && paymentState !== "FULLY_REFUNDED"
    && !(refundProcessing && (refundCents ?? 0) >= orderTotal);
  const actionKey = [
    order.id, orderTotal, currency, sellerRefundState, paymentState, status,
    order.labelStatus, caseUnresolved, deauthorizedReviewHold, pendingPaymentHold,
  ].join(":");
  const buyerId = order.buyerId ?? "";
  const meId = me.id;
  const caseReplyUnavailableReason =
    caseMessagePreflight?.recipientUnavailableReason ?? null;
  const caseReplyUnavailableMessage = caseReplyUnavailableReason
    ? unavailableCaseRecipientMessage(caseReplyUnavailableReason)
    : null;

  const replyDeadline = activeCase?.status === "OPEN" && !caseReplyUnavailableMessage
    && activeCase.sellerRespondBy instanceof Date && Number.isFinite(activeCase.sellerRespondBy.getTime())
    ? activeCase.sellerRespondBy : null;

  // Workshop copy only. Never substitute the current listing for an incomplete purchase.
  const canPreviewPacking = order.fulfillmentStatus === "PENDING"
    && !order.shippedAt && !order.deliveredAt && !order.pickupReadyAt && !order.pickedUpAt
    && typeof order.giftWrapping === "boolean"
    && paymentState === "PAID" && sellerRefundState === "NONE" && !hasRefund
    && !fulfillmentStopped && order.reviewNeeded === false && deauthorizedReviewHold === false
    && sellerPrivate.manualStripeReconciliationNeeded === false
    && !!buyerId && order.buyerDeletedAt === null && order.buyerDataPurgedAt === null
    && caseReplyUnavailableReason === null
    && myItems.length > 0 && myItems.every(({ snapshot, quantity, selectedVariants }) => {
      if (!snapshot.complete || !snapshot.title.trim() || !Number.isSafeInteger(quantity) || quantity < 1) return false;
      // The participant reader returns null for both missing and unreadable options.
      return selectedVariants === null || selectedVariants?.every(({ groupName, optionLabel }) =>
        groupName.trim() && optionLabel.trim(),
      );
    });

  const escalateAvailable = activeCase
    ? caseEscalationAvailable(
        activeCase.status,
        activeCase.escalateUnlocksAt,
        now,
        caseReplyUnavailableReason != null,
      )
    : false;

  return (
    <main className="mx-auto max-w-4xl p-8 space-y-6">
      <BackLink key={backProps.scope} {...backProps} className="text-sm text-neutral-500 hover:text-neutral-700 mb-4 inline-flex items-center gap-1">
        <ArrowLeft size={14} /> {backLabel}
      </BackLink>
      <header className="space-y-1">
        <h1 className="font-display page-title">
          Order <span className="text-neutral-500">#{orderNumber(order.id)}</span>
        </h1>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <OrderEmailNumber orderId={order.id} />
          <CopyReference value={order.id} label="full order ID" />
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-neutral-600">
          <span>
            Placed <LocalDate date={order.createdAt} /> · {reportedWhilePending ? "Refund verification pending" : paymentLabel}
          </span>
          <Badge>{method === "PICKUP" ? "Local pickup" : "Shipping"}</Badge>
          <Badge>
            {fulfillmentHold ? "On hold" : suppressActiveFulfillment
              ? paymentLabel
              : sellerStatus}
          </Badge>
          {order.reviewNeeded && <Badge>Review needed</Badge>}
        </div>
        <div className="text-neutral-600 text-sm">
          Buyer: {sellerFacingOrderBuyerLabel(order, "Deleted user", "Name unavailable")}
        </div>
      </header>

      <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-700 font-medium">
        {labelReviewHold ? (
          "Postage was purchased, but the order is still on hold. Do not use this label or buy another one. Contact support."
        ) : refundHold ? (
          claimPending ? "Fulfillment is on hold. Check the refund status before shipping or handing over this order." : "Refund confirmation is pending. Wait for confirmation before shipping or handing over the order. Do not issue another refund."
        ) : suppressActiveFulfillment ? (
          "Fully refunded. No fulfillment is needed."
        ) : pendingPaymentHold ? (
          "Fulfillment is on hold. Do not ship or hand over this order. Contact support."
        ) : caseUnresolved ? (
          `${sellerStatus}. This order has an open case.`
        ) : pendingHold ? (
          isPickup
            ? "Fulfillment is paused. Wait for staff review before arranging pickup."
            : "Fulfillment is paused. Wait for staff review before shipping."
        ) : order.reviewNeeded || (status === "READY_FOR_PICKUP" && !canOfferReceiptConfirmation) ? (
          `${sellerStatus}.`
        ) : (
          <>
            {status === "PENDING" && "New order. Someone's waiting on your handiwork."}
            {status === "SHIPPED" && "Marked as shipped. A carrier scan may take time to appear."}
            {status === "DELIVERED" && "Delivered. It survived the trip."}
            {status === "READY_FOR_PICKUP" && "Ready for pickup. Over to the buyer."}
            {status === "PICKED_UP" && "Picked up. It has left the workshop."}
          </>
        )}
        {caseUnresolved && (
          <a href="#case-status" className="mt-1 block w-fit py-2 underline underline-offset-4 print:hidden">
            {replyDeadline ? "View case and reply deadline" : `View case · ${caseStatusLabel(activeCase.status)}`}
          </a>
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

      {deauthorizedReviewHold && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {DEAUTHORIZED_SELLER_FULFILLMENT_HOLD_MESSAGE} Contact support before changing fulfillment.
        </div>
      )}
      {order.labelAfterShipment ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          This label arrived after you entered tracking. Do not use this label.
          Contact support about the postage. Your original tracking is unchanged.
        </div>
      ) : !deauthorizedReviewHold && order.reviewNeeded && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {status === "PENDING" || status === "READY_FOR_PICKUP"
            ? suppressActiveFulfillment
              ? `Refund recorded. Do not ${isPickup ? "hand over" : "ship"} this order. Contact support about the staff review.`
              : `This order needs staff review before fulfillment. Contact support before ${isPickup ? "handoff" : "shipping"}.`
            : "This order needs staff review. Grainline staff will contact you if they need anything."}
        </div>
      )}

      {(order.giftNote || order.giftWrapping) && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm space-y-1">
          <div className="font-medium text-amber-800 flex items-center gap-1.5"><Gift size={14} className="inline" /> Gift order</div>
          {order.giftWrapping && <div className="text-amber-700">Gift wrapping requested</div>}
          {order.giftNote && <div className="whitespace-pre-wrap wrap-anywhere text-amber-700 print:hidden">Note: &ldquo;{order.giftNote}&rdquo;</div>}
        </div>
      )}

      {/* ── Case banners ── */}
      {activeCase?.status === "OPEN" && (
        <div id="case-status" className="scroll-mt-28 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 space-y-0.5">
          <div className="font-semibold">A buyer has opened a case on this order</div>
          <div>
            Reason:{" "}
            <span className="font-medium">
              {REASON_LABELS[activeCase.reason] ?? activeCase.reason}
            </span>
          </div>
          {replyDeadline && (
            <div className="font-medium">
              Reply deadline: <LocalDate date={replyDeadline} precise />
            </div>
          )}
        </div>
      )}

      {activeCase?.status === "IN_DISCUSSION" && (
        <div id="case-status" className="scroll-mt-28 rounded-md border border-blue-300 bg-blue-50 px-4 py-3 text-sm text-blue-900 space-y-0.5">
          <div className="font-semibold">Case in discussion</div>
          <div>
            Reason:{" "}
            <span className="font-medium">
              {REASON_LABELS[activeCase.reason] ?? activeCase.reason}
            </span>
          </div>
          {!escalateAvailable && activeCase.escalateUnlocksAt && activeCase.escalateUnlocksAt > now && (
            <div className="text-xs">
              Escalation available on <LocalDate date={activeCase.escalateUnlocksAt} precise />
            </div>
          )}
        </div>
      )}

      {activeCase?.status === "PENDING_CLOSE" && (
        <div id="case-status" className="scroll-mt-28 rounded-md border border-teal-300 bg-teal-50 px-4 py-3 text-sm text-teal-900">
          <div className="font-semibold">Resolution pending confirmation</div>
          <div>Check the latest case messages below. After 7 days of inactivity the case can close without a refund.</div>
        </div>
      )}

      {activeCase?.status === "UNDER_REVIEW" && (
        <div id="case-status" className="scroll-mt-28 rounded-md border border-purple-300 bg-purple-50 px-4 py-3 text-sm text-purple-900">
          <div className="font-semibold">Case under review</div>
          <div>
            This case is being reviewed by Grainline staff. We will contact you if we need more
            information.
          </div>
        </div>
      )}

      {activeCase?.status === "RESOLVED" && activeCase.resolution === "DISMISSED" && (
        <div id="case-status" className="scroll-mt-28 rounded-md border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-900">
          <div className="font-semibold">Case resolved: dismissed</div>
        </div>
      )}

      {activeCase?.status === "RESOLVED" &&
        (activeCase.resolution === "REFUND_FULL" ||
          activeCase.resolution === "REFUND_PARTIAL") && (
          <div id="case-status" className="scroll-mt-28 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <div className="font-semibold">
              Case resolved:{" "}
              {activeCase.resolution === "REFUND_FULL" ? "full refund approved" : "partial refund approved"}
            </div>
            {activeCase.refundAmountCents != null && (
              <div>
                Refund amount:{" "}
                <span className="font-medium">
                  {fmtMoney(activeCase.refundAmountCents, currency)}
                </span>
              </div>
            )}
          </div>
        )}

      {/* ── Case thread ── */}
      {activeCase && caseMessageHistory && (
        <section id="case-thread" className="scroll-mt-28 card-section">
          <div className="border-b border-neutral-100 bg-white px-4 py-3 text-sm font-semibold">Case thread</div>

          <CaseMessageHistoryStart
            baseHref={orderHref}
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
              {caseMessageHistory.messages.map((msg) => {
                const label = caseMessageAuthorLabel({
                  authorKind: msg.authorKind,
                  authorId: msg.authorId,
                  buyerId,
                  sellerId: activeCase.sellerId,
                  viewerId: meId,
                });
                const isMe = label === "You (Seller)";
                return (
                  <li
                    key={msg.id}
                    id={!caseMessageHistory.isHistoricalPage && msg === caseMessageHistory.messages.at(-1) ? "case-latest-message" : undefined}
                    className="scroll-mt-28 px-4 py-3 space-y-1"
                  >
                    <div className="flex items-center gap-2 text-xs text-neutral-500">
                      <span
                        className={`font-medium ${
                          isMe
                            ? "text-neutral-900"
                            : label === "Grainline Staff"
                            ? "text-purple-700"
                            : "text-neutral-700"
                        }`}
                      >
                        {label}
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
                );
              })}
            </ul>
          )}
          <CaseMessageHistoryNav
            anchor="#case-thread"
            baseHref={orderHref}
            olderCursor={caseMessageHistory.olderCursor}
            isHistoricalPage={caseMessageHistory.isHistoricalPage}
          />

          <CaseThreadActivity key={`${activeCase.id}:${caseMessageHistory.isHistoricalPage}:${!!caseReplyUnavailableMessage}`}>
            {(activeCase.status === "OPEN" ||
              activeCase.status === "IN_DISCUSSION" ||
              activeCase.status === "PENDING_CLOSE") &&
              !caseMessageHistory.isHistoricalPage && (
              <div className="border-t border-neutral-100 bg-neutral-50 px-4 py-4">
                {caseReplyUnavailableMessage ? (
                  <p className="text-sm text-neutral-600">{caseReplyUnavailableMessage}</p>
                ) : (
                  <CaseReplyBox
                    key={activeCase.id}
                    threadHref={orderHref}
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
                key={`${activeCase.id}:${activeCase.status}:${activeCase.sellerMarkedResolved}:${escalateAvailable}`}
                caseId={activeCase.id}
                threadHref={orderHref}
                actor="seller"
                marked={activeCase.sellerMarkedResolved}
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
            <div
              id={activeCase.status === "CLOSED" ? "case-status" : undefined}
              className="scroll-mt-28 border-t border-neutral-100 bg-neutral-50 px-4 py-3 text-sm text-neutral-500"
            >
              This case is {caseStatusLabel(activeCase.status).toLowerCase()}.
            </div>
          )}
        </section>
      )}

      {/* Items */}
      <section className="card-section">
        <div className="flex items-center justify-between border-b border-neutral-100 px-4 py-3">
          <div className="text-sm font-medium">Items you sold in this order</div>
          <div className="text-sm font-semibold">{fmtMoney(myItemsSubtotal, currency)}</div>
        </div>

        <ul className="divide-y divide-neutral-100">
          {myItems.map((it) => {
            const img = it.snapshot.imageUrls[0];
            return (
              <li key={it.id} className="flex items-center gap-3 px-4 py-3">
                {img ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={img} alt="" className="h-16 w-16 rounded object-cover" />
                ) : (
                  <div className="h-16 w-16 rounded bg-neutral-100" />
                )}
                <div className="min-w-0 flex-1 wrap-anywhere">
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
                  {it.selectedVariants && Array.isArray(it.selectedVariants) && (it.selectedVariants as { groupName: string; optionLabel: string }[]).length > 0 && (
                    <p className="whitespace-pre-wrap text-xs text-neutral-500 mt-0.5">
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

        {canPreviewPacking && (
          <MakerPackingChecklist
            shortOrderId={orderNumber(order.id)}
            giftWrapping={order.giftWrapping}
            hasGiftNote={Boolean(order.giftNote?.trim())}
            items={myItems.map(({ snapshot, quantity, selectedVariants }) => ({
              title: snapshot.title,
              quantity,
              options: selectedVariants?.map(({ groupName, optionLabel }) => `${groupName}: ${optionLabel}`) ?? [],
            }))}
          />
        )}

        {/* Totals */}
        <div className="px-4 py-3 border-t border-neutral-100 text-sm space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-neutral-600">Your items subtotal</span>
            <span className="font-medium">{fmtMoney(myItemsSubtotal, currency)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-neutral-600">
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
            </span>
            <span className="font-medium">{fmtMoney(shipping, currency)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-neutral-600">Tax</span>
            <span className="font-medium">{fmtMoney(tax, currency)}</span>
          </div>
          {giftWrapping > 0 && (
            <div className="flex items-center justify-between">
              <span className="text-neutral-600">Gift wrapping</span>
              <span className="font-medium">{fmtMoney(giftWrapping, currency)}</span>
            </div>
          )}
          <div className="flex items-center justify-between pt-2 border-t border-neutral-100">
            <span className="text-neutral-800">Order total</span>
            <span className="text-base font-semibold">{fmtMoney(orderTotal, currency)}</span>
          </div>
          {order.paidAt && (
            <p className="text-xs text-neutral-600">
              Your payout may differ from this total because of taxes, fees, refunds or disputes.
              {order.fulfillmentMethod === "SHIPPING" && status !== "READY_FOR_PICKUP" && status !== "PICKED_UP"
                && " Postage may differ from the delivery price shown here."}
            </p>
          )}
          {hasRefund && (refundCents != null || conflict) && (
            <>
              <div className="flex items-center justify-between text-amber-700">
                <span>{conflict ? "Refund needs review" : reportedWhilePending ? "Reported refund" : refundProcessing ? paymentLabel : "Refund issued"}</span>
                {showRefundAmount && refundCents != null && <span className="font-medium">{fmtMoney(refundCents, currency)}</span>}
              </div>
              <p className="text-xs text-neutral-500">
                {conflict
                  ? "We can’t confirm this refund. Contact support before shipping or trying another refund."
                  : reportedWhilePending
                  ? <>
                      Stripe reported a successful refund on this order.{" "}
                      {sellerRefundState === "AMBIGUOUS"
                        ? "Staff must review the order."
                        : "Grainline still needs to verify the refund status."}{" "}
                      Do not issue another refund.
                    </>
                  : refundProcessing
                  ? "Grainline can’t confirm the final refund status yet."
                  : sellerPrivate.manualStripeReconciliationNeeded
                  ? "This refund is recorded; staff may need to reconcile the connected-account transfer manually."
                  : "Check your Stripe balance to see whether this refund affected your payout."}
              </p>
            </>
          )}
        </div>
      </section>

      {/* Fulfillment context */}
      {isPickup ? (
        !fulfillmentStopped && status !== "PICKED_UP" && (
          <div className="card-section px-4 py-3 text-sm">
            <div className="font-medium text-neutral-800">{pickupUnconfirmed ? "Pickup details" : "Local pickup selected"}</div>
            <div className="text-neutral-700">
              {pickupUnconfirmed || (status === "READY_FOR_PICKUP" && order.buyerId && !canOfferReceiptConfirmation) ? (
                <><Link href="/support" className="underline">Contact support</Link> to verify pickup before handoff.</>
              ) : order.buyerId
                ? "Coordinate pickup with the buyer via Messages."
                : "Contact support for help arranging pickup."}
            </div>
            {status === "PENDING" && !order.pickupReadyAt && order.processingDeadline && (
              <div className={order.processingDeadline < now ? "mt-2 font-medium text-red-700" : "mt-2 font-medium"}>
                {order.processingDeadline < now ? "Pickup preparation was due " : "Ready by "}
                <LocalDate date={order.processingDeadline} />
              </div>
            )}
            {order.pickupReadyAt && (
              <div className="mt-2 text-neutral-600">
                Ready for pickup since <LocalDate date={order.pickupReadyAt} />
              </div>
            )}
          </div>
        )
      ) : shippingDetailsPurged && order.buyerDataPurgedAt ? (
        <div className="card-section px-4 py-3 text-sm">
          <div className="font-medium text-neutral-800">Shipping details purged</div>
          <div className="text-neutral-700">
            Street address, buyer contact, and gift note details were removed under the retention policy.
          </div>
          <div className="mt-2 text-neutral-600">
            Purged on <LocalDate date={order.buyerDataPurgedAt} />
          </div>
        </div>
      ) : hasAddress ? (
        <div className="card-section px-4 py-3 text-sm">
          <div className="font-medium text-neutral-800 mb-1">{pendingPaymentHold || refundHold || (status === "PENDING" && suppressActiveFulfillment)
            ? "Shipping address" : "Ship to"}</div>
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
          {!pendingHold && !fulfillmentHold && !suppressActiveFulfillment && order.processingDeadline &&
            !["SHIPPED", "DELIVERED", "PICKED_UP"].includes(status) && (() => {
            const overdue = order.processingDeadline < now;
            return (
              <div className={`mt-2 font-medium ${overdue ? "text-red-700" : "text-amber-700"}`}>
                {overdue ? "Overdue: should have shipped by " : "Ship by "}
                <LocalDate date={order.processingDeadline} />
              </div>
            );
          })()}
          {order.estimatedDeliveryDate && !fulfillmentStopped && (
            <div className="mt-1 text-xs text-neutral-500">
              {estimateHasPassed || status === "DELIVERED" || order.deliveredAt
                ? "Original estimate:"
                : "Estimated delivery to buyer:"}{" "}
              <LocalDate date={order.estimatedDeliveryDate} />
            </div>
          )}
        </div>
      ) : null}

      <SellerOrderActions key={actionKey}>
      {/* Refund panel — shown when order is paid and not already fully refunded (by seller or admin) */}
      {/* A purchased label always makes the seller refund refuse (LABEL_BLOCKED
          in grainline_seller_refund_preflight), so say so instead of a button. */}
      {order.paidAt && sellerRefundState === "NONE" && !externalRefund && !hasCaseRefund
        && order.labelStatus === "PURCHASED" && (
        <div className="card-section px-4 py-3 text-sm text-neutral-600">
          {sellerRefundPreflightConflictResponse("LABEL_BLOCKED")?.error}
        </div>
      )}
      {order.paidAt && sellerRefundState === "NONE" && !externalRefund && !hasCaseRefund
        && order.labelStatus !== "PURCHASED" && (
        <SellerRefundPanel
          orderId={order.id}
          currency={currency}
          orderTotalCents={orderTotal}
          refundState="NONE"
          alreadyRefundedCents={null}
          providerRefundPending={false}
        />
      )}
      {!conflict && !reportedWhilePending && sellerRefundState !== "NONE" && (
        <SellerRefundPanel
          orderId={order.id}
          currency={currency}
          orderTotalCents={orderTotal}
          refundState={sellerRefundState}
          alreadyRefundedCents={order.sellerRefundAmountCents ?? null}
          providerRefundPending={providerRefundPending}
        />
      )}
      {!conflict && sellerRefundState === "NONE" && externalRefund && (
        <SellerRefundPanel
          orderId={order.id}
          currency={currency}
          orderTotalCents={orderTotal}
          refundState={paymentState === "REFUND_PROCESSING" ? "PROCESSING" : "RECORDED"}
          alreadyRefundedCents={refundCents ?? null}
          providerRefundPending={providerRefundPending}
        />
      )}

      {/* Actions */}
      {!fulfillmentHold && !suppressActiveFulfillment && status !== "DELIVERED" && status !== "PICKED_UP" && (
        <section className="card-section p-4 space-y-3">
          <div className="font-medium">Fulfillment actions</div>

          {deauthorizedReviewHold ? (
            <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-600">
              {DEAUTHORIZED_SELLER_FULFILLMENT_HOLD_MESSAGE}
            </div>
          ) : (
            <>
              {caseUnresolved && status === "PENDING" && (
                <div className="rounded-md border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-600">
                  Shipping, labels and pickup are paused while the case on this order is open.
                </div>
              )}

              {method === "PICKUP" && status === "PENDING" && !caseUnresolved && (
                <FulfillmentActionForm orderId={order.id} action="ready_for_pickup" />
              )}

              {method === "PICKUP" && status === "READY_FOR_PICKUP" && (
                <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-600">
                  {canOfferReceiptConfirmation
                    ? "Waiting for the buyer to confirm pickup. This keeps the receipt date and case window buyer-controlled."
                    : "Pickup confirmation is paused."}
                </div>
              )}

              {!order.labelAfterShipment && method === "SHIPPING" && ((status === "PENDING" && !caseUnresolved) || order.labelStatus === "PURCHASED") && (
                <div className="space-y-4">
                  <LabelSection
                    allowDownload={allowLabelDownload}
                    orderId={order.id}
                    labelStatus={order.labelStatus ?? null}
                    labelCarrier={order.labelCarrier ?? null}
                    labelTrackingNumber={order.labelTrackingNumber ?? null}
                    labelPurchasedAt={order.labelPurchasedAt?.toISOString() ?? null}
                    fulfillmentStatus={status}
                    shippingAmountCents={shipping}
                    currency={currency}
                  />

                  {status === "PENDING" && order.labelStatus !== "PURCHASED" && !caseUnresolved && <div className="border-t border-neutral-100 pt-3 space-y-2">
                    <div className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
                      Already shipped? Enter tracking manually
                    </div>
                    <FulfillmentActionForm orderId={order.id} action="shipped" />
                  </div>}
                </div>
              )}

              {method === "SHIPPING" && status === "SHIPPED" && (
                <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-600">
                  {canOfferReceiptConfirmation
                    ? "Waiting for buyer delivery confirmation."
                    : "Delivery confirmation is paused."}{" "}
                  {order.buyerId
                    ? "If tracking shows a problem, contact the buyer or support."
                    : "If tracking shows a problem, contact support."}
                </div>
              )}
            </>
          )}
        </section>
      )}
      </SellerOrderActions>

      {/* Seller notes */}
      <section id="seller-notes" className="scroll-mt-28 card-section p-4 space-y-3 print:hidden">
        <div className="font-medium">Seller notes</div>
        {order.buyerDataPurgedAt ? (
          <p className="text-sm text-neutral-500">
            Seller notes were removed under the retention policy.
          </p>
        ) : (
          <SellerNotesForm
            key={order.id}
            orderId={order.id}
            initialNotes={order.sellerNotes ?? ""}
            initialVersion={sellerNotesVersion(order.id, order.sellerNotes)}
          />
        )}
      </section>

      <div className="flex gap-3">
        <BackLink key={backProps.scope} {...backProps} className="btn btn-secondary btn-sm">
          {backLabel}
        </BackLink>
        {order.buyerId ? (
          <Link
            href={`/messages/new?to=${encodeURIComponent(order.buyerId)}&workspace=workshop`}
            className="btn btn-secondary btn-sm"
          >
            Message buyer
          </Link>
        ) : buyerUnavailable && status !== "DELIVERED" && status !== "PICKED_UP" ? (
          <Link href="/support" className="btn btn-secondary btn-sm">
            Contact support
          </Link>
        ) : null}
      </div>
    </main>
  );
}
