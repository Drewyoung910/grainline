// src/app/dashboard/sales/[orderId]/page.tsx
import PackageTracking, { ShippingDestination, packageName, packageProgress } from "@/components/PackageTracking";
import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import SellerOrderActions from "@/components/SellerOrderActions";
import LabelSection from "@/components/LabelSection";
import CaseReplyBox from "@/components/CaseReplyBox";
import { caseEvidenceAttachmentsEnabled } from "@/lib/caseEvidenceRelease";
import CaseInitialSummary from "@/components/CaseInitialSummary";
import CaseMessageHistoryNav from "@/components/CaseMessageHistoryNav";
import CaseEscalateButton from "@/components/CaseEscalateButton";
import CaseMarkResolvedButton from "@/components/CaseMarkResolvedButton";
import SellerRefundPanel from "@/components/SellerRefundPanel";
import SellerNotesForm from "@/components/SellerNotesForm";
import FulfillmentActionForm from "@/components/FulfillmentActionForm";
import { sellerRefundPreflightConflictResponse } from "@/lib/refundRouteState";
import { ArrowLeft, Gift } from "@/components/icons";
import LocalDate from "@/components/LocalDate";
import OrderTimeline from "@/components/OrderTimeline";
import { caseStatusLabel } from "@/lib/caseLabels";
import { fulfillmentChargeLabel, fulfillmentStatusLabel, participantFulfillmentMethod } from "@/lib/fulfillmentLabels";
import {
  unavailableCaseRecipientMessage,
} from "@/lib/caseMessagingState";
import { caseEscalationAvailable } from "@/lib/caseActionState";
import { publicListingPath } from "@/lib/publicPaths";
import { sellerRefundOutcomes } from "@/lib/orderPaymentEventReadAuthority";
import { orderItemsSubtotalCents, orderTotalCents } from "@/lib/orderTotals";
import { participantPaymentPresentation } from "@/lib/orderPaymentPresentation";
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

function fmtTimeRemaining(deadline: Date, now: Date): string {
  const ms = deadline.getTime() - now.getTime();
  if (ms <= 0) return "Deadline has passed";
  const hours = Math.floor(ms / (1000 * 60 * 60));
  if (hours >= 48) return `${Math.floor(hours / 24)} days`;
  return `${hours} hour${hours !== 1 ? "s" : ""}`;
}

export default async function SellerOrderDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ orderId: string }>;
  searchParams: Promise<{ caseBefore?: string | string[] }>;
}) {
  const [{ orderId }, { caseBefore }] = await Promise.all([params, searchParams]);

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
  const { packages, labelHeld } = order;
  const { summary, partial, replacementBox, hasVoidedLabel } = packageProgress(packages);
  const nextBox = replacementBox ?? packages.find(parcel => !parcel.carrier);
  // Only pass tracking already shown to this seller. The database also
  // checks retired numbers and changes made since the page loaded.
  const usedTracking = packages.flatMap(parcel =>
    parcel.carrier && parcel.tracking && (!parcel.voided || parcel.replacement) ? [parcel.tracking] : []);
  const voidedCostCents = packages.reduce((sum, parcel) => sum + (parcel.voided ? parcel.cents ?? 0 : 0), 0);
  const postageReview = voidedCostCents > 0 || labelHeld;
  const hasOutsidePostage = packages.some(parcel => parcel.replacement || (parcel.carrier && parcel.cents === null));
  const previousCostCents = packages.reduce((sum, parcel) => sum + (parcel.cents ?? 0), 0);
  const externalRefund = (
    await sellerRefundOutcomes(me.id, [order.id])
  ).get(order.id) ?? null;
  const myItems = order.items;

  const currency = order.currency ?? DEFAULT_CURRENCY;
  const myItemsSubtotal = myItems.reduce((s, it) => s + it.priceCents * it.quantity, 0);
  const shipping = order.shippingAmountCents ?? 0;
  const tax = order.taxAmountCents ?? 0;
  const hasStoredSubtotal = (order.itemsSubtotalCents ?? 0) > 0;
  const itemsSubtotal = orderItemsSubtotalCents(order);
  const giftWrapping = order.giftWrappingPriceCents ?? 0;
  const orderTotal = orderTotalCents(order, { itemsSubtotalCents: itemsSubtotal });
  const hasAddress =
    !!(order.shipToLine1 || order.shipToCity || order.shipToPostalCode || order.shipToCountry);
  const shippingDetailsPurged = !!order.buyerDataPurgedAt;
  const hasStreet = !!order.shipToLine1?.trim();
  const method = participantFulfillmentMethod(order);
  const methodUnconfirmed = method === null;
  const isPickup = method === "PICKUP";
  const status = order.fulfillmentStatus ?? "PENDING";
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
  const now = new Date();
  // Display only: use the same captured UTC-day decision in both estimate views.
  // A replacement label has no updated delivery estimate. Keep the
  // checkout date as history without changing case or receipt eligibility.
  const originalEstimateOnly = hasVoidedLabel
    || deliveryEstimatePassed(order.estimatedDeliveryDate, now)
    || deliveryEstimatePassed(order.estimatedDeliveryDate, order.shippedAt);
  const sellerRefundState = order.sellerRefundState;
  const sellerRefundIssued = sellerRefundState === "RECORDED";
  const hasCaseRefund =
    activeCase?.resolution === "REFUND_FULL"
    || activeCase?.resolution === "REFUND_PARTIAL";
  const hasRefund = sellerRefundIssued || hasCaseRefund || !!externalRefund;
  const claimPending = sellerRefundState === "PROCESSING" || sellerRefundState === "AMBIGUOUS";
  const {
    paymentState, paymentLabel, providerStatus, refundAmountCents: refundCents,
    refundHold, onHold, closesHandoff, settled: suppressActiveFulfillment,
  } = participantPaymentPresentation({
    ...order,
    sellerRefundState: hasCaseRefund && !claimPending ? "RECORDED" : sellerRefundState,
    sellerRefundAmountCents: (sellerRefundIssued ? order.sellerRefundAmountCents : null)
      ?? (hasCaseRefund ? activeCase?.refundAmountCents : null) ?? null,
  }, orderTotal, externalRefund);
  const refundProcessing = paymentState === "REFUND_PROCESSING";
  const providerRefundReview = providerStatus === "needs_review";
  const providerRefundPending = refundProcessing && externalRefund != null;
  // A new package or server-confirmed outcome gets fresh controls. A refresh
  // returning the same snapshot must preserve any unresolved submission.
  const actionKey = [
    order.id, hasStoredSubtotal, orderTotal, currency, sellerRefundState, providerStatus,
    status, paymentState, nextBox?.id, order.labelStatus, labelHeld, method, hasStreet, shippingDetailsPurged,
    activeCase?.status, deauthorizedReviewHold, hasCaseRefund,
  ].join(":");
  const shippingPurged = method === "SHIPPING" && shippingDetailsPurged;
  // A Case (including one opened by a bank chargeback) is not a happy ending.
  const caseUnresolved = activeCase != null
    && activeCase.status !== "RESOLVED" && activeCase.status !== "CLOSED";
  // Preserve shipment history. While handoff is blocked, never pair a
  // disabled action with a "To ship" badge or a promised arrival date.
  const postagePaused = labelHeld && method === "SHIPPING" && status === "PENDING";
  const handoffPaused = onHold || (!suppressActiveFulfillment
    && (status === "PENDING" || status === "READY_FOR_PICKUP")
    && (methodUnconfirmed || !order.paidAt || caseUnresolved || deauthorizedReviewHold || shippingPurged || postagePaused));
  const fulfillmentStopped = handoffPaused || (suppressActiveFulfillment && status !== "SHIPPED");
  const canManageFulfillment = !methodUnconfirmed && !!order.paidAt && !shippingPurged && !onHold && !providerRefundReview
    && !suppressActiveFulfillment && !claimPending
    && !(refundProcessing && (refundCents == null || refundCents >= orderTotal));
  // Voiding one of several purchased labels sets reviewNeeded. The maker
  // can still correct that box's tracking without starting another shipment.
  const canRecordReplacement = onHold && order.reviewNeeded && status === "PENDING"
    && method === "SHIPPING" && !!replacementBox && !!order.paidAt && !shippingPurged
    && !order.deliveredAt && !caseUnresolved && !deauthorizedReviewHold && !labelHeld
    && (paymentState === "PAID" || paymentState === "PARTIALLY_REFUNDED");
  // Keep tracking visible after shipment. Printing still requires clearance
  // on this snapshot and a fresh authorization at download time.
  const allowLabelDownload = hasStreet && order.labelDownloadAllowed && order.labelStatus === "PURCHASED"
    && canManageFulfillment && !caseUnresolved && !deauthorizedReviewHold && !order.buyerDataPurgedAt
    && paymentState !== "FULLY_REFUNDED";
  const missingDestination = (
    <p className="text-sm">The shipping address is incomplete. Contact support before buying postage.</p>
  );
  const due = order.paidAt && status === "PENDING" && !fulfillmentStopped
    ? order.processingDeadline : null;
  const overdue = due != null && due < now;
  const buyerId = order.buyerId ?? "";
  const meId = me.id;
  const caseReplyUnavailableReason =
    caseMessagePreflight?.recipientUnavailableReason ?? null;
  const caseReplyUnavailableMessage = caseReplyUnavailableReason
    ? unavailableCaseRecipientMessage(caseReplyUnavailableReason)
    : null;

  return (
    <main className="mx-auto max-w-4xl p-8 space-y-6">
      <ListBackLink href="/dashboard/sales" className="text-sm text-neutral-500 hover:text-neutral-700 mb-4 inline-flex items-center gap-1">
        <ArrowLeft size={14} /> Back to orders
      </ListBackLink>
      <header className="space-y-1">
        <h1 className="font-display page-title">
          Order <span className="text-neutral-500">#{order.id.slice(-8)}</span>
        </h1>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-neutral-600">
          <span>
            Placed <LocalDate date={order.createdAt} /> · {paymentLabel}
          </span>
          <Badge>{methodUnconfirmed ? "Delivery method unconfirmed" : method === "PICKUP" ? "Local pickup" : "Shipping"}</Badge>
          <Badge>
            {handoffPaused ? "On hold" : closesHandoff
              ? paymentLabel
              : fulfillmentStatusLabel(status, { audience: "seller", pickup: isPickup })}
          </Badge>
          {order.reviewNeeded && <Badge>Review needed</Badge>}
        </div>
        <div className="text-neutral-600 text-sm">
          Buyer: {sellerFacingOrderBuyerLabel(order, "Deleted user")}
        </div>
      </header>

      <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-700 font-medium">
        {refundHold ? (
          "A refund is awaiting confirmation. Do not ship, hand over the order or start another refund until it is resolved."
        ) : canRecordReplacement ? (
          "If this box already shipped, add its replacement tracking below. Contact support before shipping anything else."
        ) : closesHandoff ? (
          "Fully refunded. No fulfillment is needed."
        ) : suppressActiveFulfillment ? (
          "This order was marked shipped and has been fully refunded."
        ) : !order.paidAt && handoffPaused ? (
          "Payment has not been confirmed. Wait before preparing this order."
        ) : caseUnresolved ? (
          handoffPaused
            ? "This order has an open case. Wait for resolution before shipping or handing it over."
            : "This order has an open case."
        ) : shippingPurged && status === "PENDING" ? (
          "Shipping details were removed. Contact support before shipping this order."
        ) : postagePaused && !deauthorizedReviewHold ? (
          <span role="status">
            A label is being processed or needs review. Wait before buying more postage or shipping.
            {order.reviewNeeded ? " Contact support for help with the review." : " Refresh to check the status."}
          </span>
        ) : handoffPaused ? (
          "Contact support before preparing or handing over this order."
        ) : providerRefundReview ? (
          "Check the refund status with support before taking further action."
        ) : canManageFulfillment && replacementBox && !labelHeld && !deauthorizedReviewHold && (status === "PENDING" || status === "SHIPPED") ? (
          "Replacement tracking needed. Check the package details below."
        ) : order.reviewNeeded || deauthorizedReviewHold ? (
          `${fulfillmentStatusLabel(status, { audience: "seller", pickup: isPickup })}.`
        ) : status === "PENDING" && partial ? (
          <>{summary}. {method === "SHIPPING" && !shippingDetailsPurged && <a href="#package-tracking" className="underline">View packages</a>}</>
        ) : (
          <>
            {status === "PENDING" && "New order. Someone's waiting on your handiwork."}
            {status === "SHIPPED" && "Marked shipped."}
            {status === "DELIVERED" && "Delivered. It survived the trip."}
            {status === "READY_FOR_PICKUP" && "Ready for pickup. Over to the buyer."}
            {status === "PICKED_UP" && "Picked up. It has left the workshop."}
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

      {deauthorizedReviewHold ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {DEAUTHORIZED_SELLER_FULFILLMENT_HOLD_MESSAGE} Contact support before changing fulfillment.
        </div>
      ) : order.reviewNeeded && (!onHold || refundHold) && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {status === "PENDING" || status === "READY_FOR_PICKUP"
            ? "This order needs staff review before fulfillment. Contact support before shipping."
            : "This order needs staff review. Grainline staff will contact you if they need anything."}
        </div>
      )}

      {(order.giftNote || order.giftWrapping) && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm space-y-1">
          <div className="font-medium text-amber-800 flex items-center gap-1.5"><Gift size={14} className="inline" /> Gift order</div>
          {order.giftWrapping && <div className="text-amber-700">Gift wrapping requested</div>}
          {order.giftNote && <div className="text-amber-700">Note: &ldquo;{order.giftNote}&rdquo;</div>}
        </div>
      )}

      {/* ── Case banners ── */}
      {activeCase?.status === "OPEN" && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 space-y-0.5">
          <div className="font-semibold">A buyer has opened a case on this order</div>
          <div>
            Reason:{" "}
            <span className="font-medium">
              {REASON_LABELS[activeCase.reason] ?? activeCase.reason}
            </span>
          </div>
          <div>
            Respond by:{" "}
            <span className="font-medium">
              {activeCase.sellerRespondBy
                ? `${fmtTimeRemaining(activeCase.sellerRespondBy, now)} remaining`
                : "—"}
            </span>
          </div>
        </div>
      )}

      {activeCase?.status === "IN_DISCUSSION" && (
        <div className="rounded-md border border-blue-300 bg-blue-50 px-4 py-3 text-sm text-blue-900 space-y-0.5">
          <div className="font-semibold">Case in discussion</div>
          <div>
            Reason:{" "}
            <span className="font-medium">
              {REASON_LABELS[activeCase.reason] ?? activeCase.reason}
            </span>
          </div>
          {activeCase.escalateUnlocksAt && activeCase.escalateUnlocksAt > now && (
            <div className="text-xs">
              Escalation available in{" "}
              {fmtTimeRemaining(activeCase.escalateUnlocksAt, now)}
            </div>
          )}
        </div>
      )}

      {activeCase?.status === "PENDING_CLOSE" && (
        <div className="rounded-md border border-teal-300 bg-teal-50 px-4 py-3 text-sm text-teal-900">
          <div className="font-semibold">Resolution pending confirmation</div>
          <div>Reply if this isn&apos;t settled. With no reply for 7 days, the case closes with no refund.</div>
        </div>
      )}

      {activeCase?.status === "UNDER_REVIEW" && (
        <div className="rounded-md border border-purple-300 bg-purple-50 px-4 py-3 text-sm text-purple-900">
          <div className="font-semibold">Case under review</div>
          <div>
            This case is being reviewed by Grainline staff. We will contact you if we need more
            information.
          </div>
        </div>
      )}

      {activeCase?.status === "RESOLVED" && activeCase.resolution === "DISMISSED" && (
        <div className="rounded-md border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-900">
          <div className="font-semibold">Case resolved: dismissed</div>
          <div>The case was reviewed and dismissed. No refund was issued.</div>
        </div>
      )}

      {activeCase?.status === "RESOLVED" &&
        (activeCase.resolution === "REFUND_FULL" ||
          activeCase.resolution === "REFUND_PARTIAL") && (
          <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <div className="font-semibold">
              Case resolved:{" "}
              {activeCase.resolution === "REFUND_FULL" ? "full" : "partial"} refund {providerRefundReview ? "needs review" : refundProcessing ? "processing" : "issued"}
            </div>
            {!refundProcessing && activeCase.refundAmountCents != null && (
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
        <section className="card-section">
          <div className="border-b border-neutral-100 bg-white px-4 py-3 text-sm font-semibold">Case thread</div>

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
                  <li key={msg.id} className="px-4 py-3 space-y-1">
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
            baseHref={`/dashboard/sales/${order.id}`}
            olderCursor={caseMessageHistory.olderCursor}
            isHistoricalPage={caseMessageHistory.isHistoricalPage}
          />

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
                  threadHref={`/dashboard/sales/${order.id}`}
                  caseId={activeCase.id}
                  attachmentsEnabled={caseEvidenceAttachmentsEnabled()}
                />
              )}
            </div>
          )}

          {(activeCase.status === "IN_DISCUSSION" ||
            activeCase.status === "PENDING_CLOSE" ||
            (activeCase.status === "OPEN" &&
              caseEscalationAvailable(activeCase.status, activeCase.escalateUnlocksAt, now, caseReplyUnavailableReason != null))) &&
            !caseMessageHistory.isHistoricalPage && (() => {
            const escalateAvailable = caseEscalationAvailable(
              activeCase.status,
              activeCase.escalateUnlocksAt,
              now,
              caseReplyUnavailableReason != null,
            );
            const waitingForBuyer =
              activeCase.sellerMarkedResolved && !activeCase.buyerMarkedResolved;
            return (
              <div className="border-t border-neutral-100 bg-neutral-50 px-4 py-3 space-y-2">
                {waitingForBuyer ? (
                  <p className="text-sm text-neutral-500">
                    Waiting for buyer to confirm resolution.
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
            );
          })()}

          {activeCase.status === "UNDER_REVIEW" && (
            <div className="border-t border-neutral-100 bg-neutral-50 px-4 py-3 text-sm text-neutral-500">
              Awaiting staff review. You may not add messages at this time.
            </div>
          )}

          {(activeCase.status === "RESOLVED" || activeCase.status === "CLOSED") && (
            <div className="border-t border-neutral-100 bg-neutral-50 px-4 py-3 text-sm text-neutral-500">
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

        {/* Totals */}
        <div className="px-4 py-3 border-t border-neutral-100 text-sm space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-neutral-600">Your items subtotal</span>
            <span className="font-medium">{fmtMoney(myItemsSubtotal, currency)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-neutral-600">
              {fulfillmentChargeLabel(method, order.shippingTitle)}
              {method === "SHIPPING" && (order.shippingCarrier || order.shippingService) ? (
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
            <span className="text-neutral-800">{hasStoredSubtotal ? "Order total" : "Calculated total"}</span>
            <span className="text-base font-semibold">{fmtMoney(orderTotal, currency)}</span>
          </div>
          {hasRefund && refundCents != null && (
            <>
              <div className="flex items-center justify-between text-amber-700">
                <span>{providerRefundReview ? "Refund needs review" : refundProcessing ? "Refund processing" : "Refund issued"}</span>
                <span className="font-medium">{fmtMoney(refundCents, currency)}</span>
              </div>
              <p className="text-xs text-neutral-500">
                {refundProcessing
                  ? "We haven’t confirmed the final refund amount yet."
                  : sellerPrivate.manualStripeReconciliationNeeded
                  ? "We recorded the refund. Grainline staff may need to reconcile the connected-account transfer manually."
                  : "Check your Stripe balance history for any related adjustments."}
              </p>
            </>
          )}
        </div>
      </section>

      {/* Fulfillment context */}
      {isPickup ? (
        !fulfillmentStopped && status !== "PICKED_UP" && !caseUnresolved && !deauthorizedReviewHold && (
          <div className="card-section px-4 py-3 text-sm">
            <div className="font-medium text-neutral-800">Local pickup selected</div>
            <div className="text-neutral-700">Coordinate pickup with the buyer via Messages.</div>
            {due && !order.pickupReadyAt && (
              <div className={`mt-2 font-medium ${overdue ? "text-red-700" : "text-amber-700"}`}>
                {overdue ? "Pickup preparation overdue since " : "Ready for pickup by "}
                <LocalDate date={due} />
              </div>
            )}
            {order.pickupReadyAt && (
              <div className="mt-2 text-neutral-600">
                Ready for pickup since <LocalDate date={order.pickupReadyAt} />
              </div>
            )}
          </div>
        )
      ) : order.buyerDataPurgedAt ? (
        <div className="card-section px-4 py-3 text-sm">
          <div className="font-medium text-neutral-800">Shipping details purged</div>
          <div className="text-neutral-700">
            Street address, buyer contact, and gift note details were removed under the retention policy.
          </div>
          <div className="mt-2 text-neutral-600">
            Purged on <LocalDate date={order.buyerDataPurgedAt} />
          </div>
        </div>
      ) : method === "SHIPPING" && (hasAddress || packages.length > 0) ? (
        <div className="card-section px-4 py-3 text-sm">
          <ShippingDestination order={order} hasPackages={packages.length > 0} />
          {packages.length > 0 && (
            <PackageTracking packages={packages} summary={summary} items={order.items} orderId={order.id}
              showPending={status === "PENDING" && !fulfillmentStopped} allowLabelDownload={allowLabelDownload} />
          )}
          {due && (
            <div className={`mt-2 font-medium ${overdue ? "text-red-700" : "text-amber-700"}`}>
              {overdue ? "Overdue: should have shipped by " : "Ship by "}
              <LocalDate date={due} />
            </div>
          )}
          {order.estimatedDeliveryDate && !fulfillmentStopped && (
            <div className="mt-1 text-xs text-neutral-500">
              {originalEstimateOnly || status === "DELIVERED" || order.deliveredAt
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
          && order.labelStatus !== "PURCHASED" && postageReview && (
          <p className="card-section px-4 py-3 text-sm text-neutral-600">
            {labelHeld
              ? "Refunds are paused while we check the shipping label. Refresh the order before trying again."
              : "Contact support before refunding. We need to check the original label charges and any carrier credits."}
          </p>
        )}
        {order.paidAt && sellerRefundState === "NONE" && !externalRefund && !hasCaseRefund
          && order.labelStatus !== "PURCHASED" && !postageReview && (
          <SellerRefundPanel
            orderId={order.id}
            currency={currency}
            orderTotalCents={orderTotal}
            amountNeedsReview={!hasStoredSubtotal}
            refundState="NONE"
            alreadyRefundedCents={null}
            providerRefundPending={false}
          />
        )}
        {sellerRefundState !== "NONE" && (
          <SellerRefundPanel
            orderId={order.id}
            currency={currency}
            orderTotalCents={orderTotal}
            amountNeedsReview={!hasStoredSubtotal}
            refundState={sellerRefundState}
            alreadyRefundedCents={refundCents}
            providerRefundPending={providerRefundPending}
            providerRefundReview={providerRefundReview}
          />
        )}
        {sellerRefundState === "NONE" && externalRefund && (
          <SellerRefundPanel
            orderId={order.id}
            currency={currency}
            orderTotalCents={orderTotal}
            refundState={paymentState === "REFUND_PROCESSING" ? "PROCESSING" : "RECORDED"}
            alreadyRefundedCents={refundCents}
            providerRefundPending={providerRefundPending}
            providerRefundReview={providerRefundReview}
          />
        )}

        {/* Actions */}
        {(canManageFulfillment || canRecordReplacement) && status !== "DELIVERED" && status !== "PICKED_UP" && (
          <section className="card-section p-4 space-y-3">
            <div className="font-medium">Fulfillment actions</div>

            {deauthorizedReviewHold ? (
              <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-600">
                {DEAUTHORIZED_SELLER_FULFILLMENT_HOLD_MESSAGE}
              </div>
            ) : (
              <>
                {caseUnresolved && (status === "PENDING" || replacementBox) && (
                  <div className="rounded-md border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-600">
                    Shipping, labels and pickup are paused while the case on this order is open.
                  </div>
                )}

                {method === "PICKUP" && status === "PENDING" && !caseUnresolved && (
                  <FulfillmentActionForm orderId={order.id} action="ready_for_pickup" />
                )}

                {method === "PICKUP" && status === "READY_FOR_PICKUP" && !caseUnresolved && (
                  <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-600">
                    Waiting for the buyer to confirm pickup. This keeps the receipt date and case window buyer-controlled.
                  </div>
                )}

                {method === "SHIPPING" && nextBox && !caseUnresolved && !order.buyerDataPurgedAt && !order.deliveredAt &&
                  (status === "PENDING" || (status === "SHIPPED" && replacementBox && order.shippedAt)) && (
                  <section key={nextBox.id} className="space-y-3">
                    <h3 className="font-medium">Package {packages.indexOf(nextBox) + 1} of {packages.length}</h3>
                    <p className="text-sm [overflow-wrap:anywhere]">
                      {packageName(myItems.find(item => item.id === nextBox.itemId), nextBox.unit)}
                    </p>
                    {labelHeld ? (
                      <p className="text-sm">Postage for this package is on hold. Contact support if it stays pending.</p>
                    ) : replacementBox ? (
                      <>
                        <p className="text-sm">The original label was voided or reconciled. If you shipped this box with a replacement label bought elsewhere, enter its new tracking number. This won’t buy postage or issue a credit.</p>
                        {status === "SHIPPED" && <p className="text-sm">The buyer will see the new tracking on this order. The original shipment date and delivery estimate stay the same.</p>}
                        <FulfillmentActionForm orderId={order.id} packageId={replacementBox.id} usedTracking={usedTracking} replacement action="shipped" />
                        <p className="text-xs text-neutral-600">Contact support if you need to cancel or check a postage credit.</p>
                      </>
                    ) : (
                      <>
                        {hasStreet ? <LabelSection allowDownload={false} orderId={order.id} packageId={nextBox.id} previousCostCents={previousCostCents}
                          voidedCostCents={voidedCostCents} hasOutsidePostage={hasOutsidePostage}
                          labelStatus={null} labelCarrier={null} labelTrackingNumber={null} labelPurchasedAt={null}
                          fulfillmentStatus={status} shippingAmountCents={shipping} shippingTitle={order.shippingTitle} currency={currency} /> : missingDestination}
                        <p className="text-sm">Already shipped this box? Enter its tracking number below.</p>
                        <FulfillmentActionForm orderId={order.id} packageId={nextBox.id} usedTracking={usedTracking} action="shipped" />
                        <p className="text-xs text-neutral-600">The order is marked shipped after the last package.</p>
                      </>
                    )}
                  </section>
                )}
                {!packages.length && method === "SHIPPING" && ((status === "PENDING" && !caseUnresolved) || order.labelStatus === "PURCHASED") && (
                  labelHeld && order.labelStatus !== "PURCHASED" ? (
                    <p className="text-sm">Postage is on hold. Contact support if it stays pending.</p>
                  ) : (
                    <div className="space-y-4">
                      {hasStreet || order.labelStatus === "PURCHASED" ? <LabelSection
                        allowDownload={allowLabelDownload}
                        orderId={order.id}
                        labelStatus={order.labelStatus ?? null}
                        labelCarrier={order.labelCarrier ?? null}
                        labelTrackingNumber={order.labelTrackingNumber ?? null}
                        labelPurchasedAt={order.labelPurchasedAt?.toISOString() ?? null}
                        fulfillmentStatus={status}
                        shippingAmountCents={shipping}
                        shippingTitle={order.shippingTitle}
                        currency={currency}
                      /> : missingDestination}

                      {status === "PENDING" && !caseUnresolved && order.labelStatus !== "PURCHASED" && <div className="border-t border-neutral-100 pt-3 space-y-2">
                        <div className="text-xs font-medium text-neutral-500 uppercase tracking-wide">
                          Already shipped? Enter tracking manually
                        </div>
                        <FulfillmentActionForm orderId={order.id} action="shipped" />
                      </div>}
                    </div>
                  )
                )}

                {method === "SHIPPING" && status === "SHIPPED" && !replacementBox && (
                  <div className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-600">
                    Waiting for buyer delivery confirmation. If tracking shows a problem, contact the buyer or support.
                  </div>
                )}
              </>
            )}
          </section>
        )}
      </SellerOrderActions>

      {/* Seller notes */}
      <section className="card-section p-4 space-y-3">
        <div className="font-medium">Seller notes</div>
        {order.buyerDataPurgedAt ? (
          <p className="text-sm text-neutral-500">
            Seller notes were removed under the retention policy.
          </p>
        ) : (
          <SellerNotesForm orderId={order.id} initialNotes={order.sellerNotes ?? ""} />
        )}
      </section>

      <div className="flex gap-3">
        <ListBackLink href="/dashboard/sales" className="btn btn-secondary btn-sm">
          Back to orders
        </ListBackLink>
        {order.buyerId ? (
          <Link
            href={`/messages/new?to=${order.buyerId}`}
            className="btn btn-secondary btn-sm"
          >
            Message buyer
          </Link>
        ) : null}
      </div>
    </main>
  );
}
