"use client";

import type { ReactNode } from "react";
import LocalDate from "@/components/LocalDate";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";

type Step = {
  label: string;
  date?: string | Date | null;
  detail?: ReactNode;
  completed: boolean;
  current: boolean;
  isRefund?: boolean;
};

type Props = {
  placedAt: string | Date;
  shippedAt?: string | Date | null;
  deliveredAt?: string | Date | null;
  pickupReadyAt?: string | Date | null;
  pickedUpAt?: string | Date | null;
  fulfillmentMethod: string;
  fulfillmentStatus: string;
  trackingNumber?: string | null;
  trackingCarrier?: string | null;
  showCarrierInstructions?: boolean;
  refundedAt?: string | Date | null;
  refundAmountCents?: number | null;
  currency?: string | null;
  estimatedDeliveryDate?: string | Date | null;
  estimateHasPassed: boolean;
  fulfillmentStopped?: boolean;
  processingTimeMinDays?: number | null;
  processingTimeMaxDays?: number | null;
};

function carrierTrackingUrl(
  carrier: string | null | undefined,
  number: string
): string | null {
  const c = (carrier ?? "").toUpperCase();
  const trackingParam = encodeURIComponent(number);
  if (c.includes("UPS"))
    return `https://www.ups.com/track?tracknum=${trackingParam}`;
  if (c.includes("USPS"))
    return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${trackingParam}`;
  if (c.includes("FEDEX") || c.includes("FED EX"))
    return `https://www.fedex.com/fedextrack/?trknbr=${trackingParam}`;
  if (c.includes("DHL"))
    return `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${trackingParam}`;
  return null;
}

function fmtMoney(cents: number, currency = DEFAULT_CURRENCY) {
  return formatCurrencyCents(cents, currency);
}

function processingWindowDetail(
  min?: number | null,
  max?: number | null,
  isPickup = false,
): string | null {
  // Pickup orders are never shipped; the same window is when they're ready.
  const verb = isPickup ? "Ready for pickup" : "Ships";
  const days = (count: number) => count === 1 ? "1 day" : `${count} days`;
  if (typeof min === "number" && typeof max === "number") {
    return min === max ? `${verb} in ${days(min)}` : `${verb} in ${min}-${max} days`;
  }
  if (min === 1) return `${verb} in 1 day or more`;
  if (typeof min === "number") return `${verb} in ${min}+ days`;
  if (typeof max === "number") return `${verb} within ${days(max)}`;
  return null;
}

function buildSteps(props: Props): Step[] {
  const {
    placedAt,
    shippedAt,
    deliveredAt,
    pickupReadyAt,
    pickedUpAt,
    fulfillmentMethod,
    fulfillmentStatus,
    refundedAt,
    refundAmountCents,
    currency,
    estimatedDeliveryDate,
    estimateHasPassed,
    processingTimeMinDays,
    processingTimeMaxDays,
  } = props;

  const isPickup = fulfillmentMethod === "PICKUP";

  const orderPlaced: Step = {
    label: "Order placed",
    date: placedAt,
    detail: processingWindowDetail(processingTimeMinDays, processingTimeMaxDays, isPickup),
    completed: true,
    current: false,
  };

  let steps: Step[];

  if (isPickup) {
    const readyCompleted =
      fulfillmentStatus === "READY_FOR_PICKUP" ||
      fulfillmentStatus === "PICKED_UP" ||
      !!pickupReadyAt;
    const pickedUpCompleted = fulfillmentStatus === "PICKED_UP" || !!pickedUpAt;

    const readyStep: Step = {
      label: !readyCompleted ? "Awaiting pickup notice"
        : props.fulfillmentStopped ? "Previously marked ready for pickup" : "Ready for pickup",
      date: pickupReadyAt,
      completed: readyCompleted,
      current: !readyCompleted && fulfillmentStatus === "PENDING",
    };

    const pickedUpStep: Step = {
      label: pickedUpCompleted ? "Picked up" : readyCompleted ? "Awaiting pickup" : "Pickup to follow",
      date: pickedUpAt,
      completed: pickedUpCompleted,
      current: readyCompleted && !pickedUpCompleted,
    };

    // A historical record can have a final timestamp without the earlier milestone.
    steps = pickedUpCompleted && !readyCompleted
      ? [orderPlaced, pickedUpStep]
      : [orderPlaced, readyStep, pickedUpStep];
  } else {
    // SHIPPING
    const shippedCompleted =
      fulfillmentStatus === "SHIPPED" ||
      fulfillmentStatus === "DELIVERED" ||
      !!shippedAt;
    const deliveredCompleted = fulfillmentStatus === "DELIVERED" || !!deliveredAt;

    // The parent shares one captured-day decision with its shipping detail.
    // Keep an expired checkout estimate as history, never a fresh forecast.
    const shippedDetail = !estimatedDeliveryDate || deliveredCompleted
      ? null
      : (
        <>
          {estimateHasPassed ? "Original estimate: " : "Estimated delivery: "}
          <LocalDate date={estimatedDeliveryDate} dateOnly />
        </>
      );
    const shippedStep: Step = {
      label: shippedCompleted ? "Shipped" : "Awaiting shipment",
      date: shippedAt,
      detail: shippedDetail,
      completed: shippedCompleted,
      current: !shippedCompleted && fulfillmentStatus === "PENDING",
    };

    const deliveredStep: Step = {
      label: deliveredCompleted ? "Delivered" : shippedCompleted ? "Awaiting delivery" : "Delivery to follow",
      date: deliveredAt,
      completed: deliveredCompleted,
      current: shippedCompleted && !deliveredCompleted,
    };

    steps = deliveredCompleted && !shippedCompleted
      ? [orderPlaced, deliveredStep]
      : [orderPlaced, shippedStep, deliveredStep];
  }

  // Keep dated milestones, but do not forecast a handoff while it is paused.
  if (props.fulfillmentStopped) {
    steps = steps.filter(step => step.completed).map(step => ({ ...step, detail: null }));
  }

  // Add refund step if a refund was issued
  if (refundAmountCents != null || refundedAt) {
    const refundStep: Step = {
      label: "Refund issued",
      date: null,
      detail: refundAmountCents != null ? fmtMoney(refundAmountCents, currency ?? DEFAULT_CURRENCY) : null,
      completed: true,
      current: false,
      isRefund: true,
    };
    steps.push(refundStep);
  }

  return steps;
}

export default function OrderTimeline(props: Props) {
  const steps = buildSteps(props);
  const { trackingCarrier } = props;
  const isShipping = props.fulfillmentMethod === "SHIPPING";
  const trackingNumber = isShipping ? props.trackingNumber?.trim() : null;

  const trackUrl =
    trackingNumber ? carrierTrackingUrl(trackingCarrier, trackingNumber) : null;

  return (
    <div className="card-section p-4 sm:p-5">
      <div className="font-medium text-neutral-800 mb-4">Order progress</div>

      <div className="relative">
        {steps.map((step, i) => {
          const isLast = i === steps.length - 1;

          // Dot colors
          let dotClass: string;
          if (step.isRefund) {
            dotClass = "bg-red-500 border-red-500";
          } else if (step.completed) {
            dotClass = "bg-green-500 border-green-500";
          } else if (step.current) {
            // Up next, not done: hollow, so it can't be read as reached.
            dotClass = "bg-white border-neutral-400";
          } else {
            dotClass = "bg-neutral-200 border-neutral-200";
          }

          // Line color (between this dot and the next)
          let lineClass = "bg-neutral-200";
          if (step.completed && !isLast) {
            const next = steps[i + 1];
            if (next.completed || next.current) {
              lineClass = "bg-green-500";
            }
          }

          return (
            <div key={step.label} className="flex gap-3">
              {/* Dot + connecting line column — stretches with the row so the
                  line always reaches the next dot regardless of content height */}
              <div className="flex flex-col items-center self-stretch">
                <div
                  className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 mt-0.5 ${dotClass}`}
                />
                {!isLast && (
                  <div className={`w-0.5 flex-1 min-h-4 ${lineClass}`} />
                )}
              </div>

              {/* Label + date */}
              <div className={isLast ? "pb-0" : "pb-5"}>
                <div
                  className={`text-sm font-medium ${
                    step.isRefund
                      ? "text-red-700"
                      : step.completed
                      ? "text-neutral-900"
                      : step.current
                      ? "text-neutral-800"
                      : "text-neutral-500"
                  }`}
                >
                  {step.label}
                </div>
                {step.date && (
                  <div className="text-xs text-neutral-500 mt-0.5">
                    <LocalDate date={step.date} />
                  </div>
                )}
                {step.detail && (
                  <div className="text-xs text-neutral-500 mt-0.5">
                    {step.detail}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {isShipping && props.fulfillmentStatus === "SHIPPED" && !props.deliveredAt && !trackingNumber && (
        <p className="mt-3 text-sm text-neutral-600">No tracking number is available.</p>
      )}

      {/* Track package button */}
      {trackingNumber && trackUrl && (
        <div className="mt-3 pt-3 border-t border-neutral-100">
          <a
            href={trackUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md border border-neutral-200 px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
          >
            <svg
              width={14}
              height={14}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="1" y="3" width="15" height="13" rx="2" />
              <path d="M16 8h4l3 3v5h-7V8z" />
              <circle cx="5.5" cy="18.5" r="2.5" />
              <circle cx="18.5" cy="18.5" r="2.5" />
            </svg>
            Track package
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
          {props.showCarrierInstructions && (
            <p className="mt-2 text-sm leading-relaxed text-neutral-600">
              If available, add building access instructions directly on the carrier’s tracking page.
            </p>
          )}
        </div>
      )}

      {/* Tracking number without carrier URL */}
      {trackingNumber && !trackUrl && (
        <div className="mt-3 pt-3 border-t border-neutral-100 text-xs text-neutral-500">
          Tracking: {trackingCarrier && <span>{trackingCarrier} &middot; </span>}
          <span className="font-mono">{trackingNumber}</span>
        </div>
      )}
    </div>
  );
}
