import { orderNumber } from "@/lib/orderNumber";
import LocalDate from "@/components/LocalDate";
import { notFound } from "next/navigation";
import Link from "next/link";
import { staffReviewNavigation, type StaffReviewParams } from "@/lib/staffReviewNavigation";
import AdminOrderActions from "./AdminOrderActions";
import { publicListingPath, publicSellerPath } from "@/lib/publicPaths";
import { latestRefundLedgerEvent } from "@/lib/refundRouteState";
import { orderTotalCents } from "@/lib/orderTotals";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import AdminPinGate from "@/components/AdminPinGate";
import { fulfillmentStatusLabel } from "@/lib/fulfillmentLabels";
import { caseResolutionLabel, caseStatusLabel } from "@/lib/caseLabels";
import { orderPaymentEventTypeLabel } from "@/lib/orderPaymentEventLabels";
import { getVisibleCaseByOrderId } from "@/lib/caseReadAuthority";
import { staffOrderPaymentTimeline } from "@/lib/orderPaymentEventReadAuthority";
import { readStaffOrderDetail } from "@/lib/orderStaffReadAuthority";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";

function fmtMoney(cents: number | null | undefined, currency = DEFAULT_CURRENCY) {
  if (cents == null) return "—";
  return formatCurrencyCents(cents, currency);
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium text-neutral-500">{label}</dt>
      <dd className="mt-0.5 text-sm text-neutral-800">{value ?? "—"}</dd>
    </div>
  );
}

function PurgedBuyerData({ date }: { date: Date }) {
  return (
    <span className="text-neutral-500">
      Buyer street/contact details purged on <LocalDate date={date} dateOnly />.
    </span>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-neutral-200 bg-white">
      <div className="border-b border-neutral-100 px-5 py-3">
        <h2 className="text-sm font-semibold text-neutral-700">{title}</h2>
      </div>
      <div className="px-5 py-4">{children}</div>
    </section>
  );
}

export default async function AdminOrderDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<StaffReviewParams>;
}) {
  const staff = await requireAdminPageAccess();
  if (!staff) return <AdminPinGate />;
  const [{ id }, queue] = await Promise.all([params, searchParams]);
  const { origin, queueHref, queueLabel } = staffReviewNavigation(queue, "orders");
  if (!/^[A-Za-z0-9._:-]{1,191}$/.test(id)) notFound();

  const order = await readStaffOrderDetail(
    staff.id,
    id,
    getOrderStaffReadClient(),
  );

  if (!order || order.id !== id) notFound();
  const paymentEvents = await staffOrderPaymentTimeline(staff.id, order.id);
  const caseRecord = await getVisibleCaseByOrderId({
    actorUserId: staff.id,
    orderId: order.id,
  });
  const hasCaseRefund =
    caseRecord?.resolution === "REFUND_FULL"
    || caseRecord?.resolution === "REFUND_PARTIAL";

  const currency = order.currency ?? DEFAULT_CURRENCY;
  const total = orderTotalCents(order);
  const buyerName = order.buyerDataPurgedAt
    ? "Buyer data purged"
    : order.buyerName?.trim() || "Name unavailable";
  const buyerEmail = order.buyerDataPurgedAt ? null : order.buyerEmail;

  // Fulfillment timeline entries
  const timeline: { label: string; at: Date | null }[] = [
    { label: "Order placed", at: order.createdAt },
    { label: "Paid", at: order.paidAt },
    { label: "Processing deadline", at: order.processingDeadline },
    { label: "Ready for pickup", at: order.pickupReadyAt },
    { label: "Picked up", at: order.pickedUpAt },
    { label: "Shipped", at: order.shippedAt },
    { label: "Estimated delivery", at: order.estimatedDeliveryDate },
    { label: "Delivered", at: order.deliveredAt },
  ].filter((e) => e.at !== null);

  const historicalItems = order.items;
  const sellers = [{
    id: order.sellerProfileId ?? "legacy-order-seller",
    displayName: order.sellerDisplayName,
  }];
  const refundEvent = latestRefundLedgerEvent(paymentEvents);
  const evidence = paymentEvents[0]?.refundEvidence;
  // A refund can settle between the order read and the timeline read.
  const refundChanged = (evidence?.state === "FULL" || evidence?.state === "PARTIAL")
    && (order.sellerRefundState !== "RECORDED" || order.sellerRefundAmountCents == null
      || order.sellerRefundAmountCents !== evidence.receiptCents);
  const reviewRefund = refundChanged || evidence?.state === "REVIEW";

  return (
    <div className="max-w-4xl space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="font-display text-2xl font-semibold">
              Order <span className="font-sans tabular-nums">#{orderNumber(order.id)}</span>
            </h1>
            {order.reviewNeeded && (
              <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                Needs Review
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-neutral-500">
            {order.createdAt.toLocaleString("en-US")} ·{" "}
            <span className="font-medium">
              {fulfillmentStatusLabel(order.fulfillmentStatus)}
            </span>
            {order.fulfillmentMethod && ` · ${order.fulfillmentMethod}`}
            {caseRecord && (
              <Link className="ml-2 underline" href={`/admin/cases/${encodeURIComponent(caseRecord.id)}${origin}`}>
                View Case ({caseStatusLabel(caseRecord.status)})
              </Link>
            )}
          </p>
        </div>
        <Link
          href={queueHref}
          className="shrink-0 whitespace-nowrap text-sm text-neutral-500 hover:text-neutral-800 hover:underline"
        >
          ← {queueLabel}
        </Link>
      </div>

      {/* Review alert */}
      {order.reviewNeeded && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <strong>Action required:</strong> This order has a staff review hold.
          Check the review notes below before allowing fulfillment, refund, or reconciliation actions.
        </div>
      )}

      {/* Buyer + Seller */}
      <div className="grid gap-4 sm:grid-cols-2">
        <Section title="Buyer">
          <dl className="space-y-3">
            <Field label="Name" value={buyerName} />
            <Field label="Email" value={buyerEmail ?? "—"} />
            <Field label="Stripe email" value={order.buyerDataPurgedAt ? null : order.buyerEmail} />
            <Field
              label="Ship to"
              value={
                order.buyerDataPurgedAt && !order.shipToLine1 ? (
                  <PurgedBuyerData date={order.buyerDataPurgedAt} />
                ) : order.shipToLine1 ? (
                  <span>
                    {order.shipToLine1}
                    {order.shipToLine2 && <>, {order.shipToLine2}</>}
                    <br />
                    {[order.shipToCity, order.shipToState, order.shipToPostalCode]
                      .filter(Boolean)
                      .join(", ")}
                    {order.shipToCountry && `, ${order.shipToCountry}`}
                  </span>
                ) : null
              }
            />
          </dl>
        </Section>

        <Section title={sellers.length === 1 ? "Seller" : "Sellers"}>
          <dl className="space-y-3">
            {sellers.map((s) => (
              <div key={s.id}>
                <Field label="Display name" value={order.sellerProfileId
                  ? <Link href={publicSellerPath(order.sellerProfileId, s.displayName)} className="underline-offset-4 hover:underline">{s.displayName}</Link>
                  : s.displayName} />
              </div>
            ))}
            {order.trackingCarrier || order.trackingNumber ? (
              <Field
                label="Tracking"
                value={[order.trackingCarrier, order.trackingNumber].filter(Boolean).join(" · ")}
              />
            ) : null}
          </dl>
        </Section>
      </div>

      {/* Items */}
      <Section title="Order Items">
        <ul className="divide-y divide-neutral-100 -my-1">
          {historicalItems.map((it) => {
            const img = it.snapshot.imageUrls[0];
            return (
              <li key={it.id} className="flex items-center gap-3 py-3">
                {img ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={img} alt="" className="h-14 w-14 rounded border object-cover shrink-0" />
                ) : (
                  <div className="h-14 w-14 rounded border bg-neutral-100 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  {it.listingActive ? (
                    <Link
                      href={publicListingPath(it.listingId, it.snapshot.title)}
                      className="block truncate text-sm font-medium text-neutral-800 hover:underline"
                    >
                      {it.snapshot.title}
                    </Link>
                  ) : (
                    <span className="block truncate text-sm font-medium text-neutral-800">
                      {it.snapshot.title}
                    </span>
                  )}
                  <div className="mt-0.5 text-xs text-neutral-500">
                    {it.snapshot.sellerName} · {fmtMoney(it.priceCents, currency)} ×{" "}
                    {it.quantity}
                  </div>
                </div>
                <div className="text-sm font-medium tabular-nums">
                  {fmtMoney(it.priceCents * it.quantity, currency)}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="mt-3 space-y-1 border-t border-neutral-100 pt-3 text-sm">
          <div className="flex justify-between text-neutral-600">
            <span>Items subtotal</span>
            <span>{fmtMoney(order.itemsSubtotalCents, currency)}</span>
          </div>
          <div className="flex justify-between text-neutral-600">
            <span>
              Shipping
              {order.shippingTitle ? ` · ${order.shippingTitle}` : ""}
            </span>
            <span>{fmtMoney(order.shippingAmountCents, currency)}</span>
          </div>
          <div className="flex justify-between text-neutral-600">
            <span>Tax</span>
            <span>{fmtMoney(order.taxAmountCents, currency)}</span>
          </div>
          {(order.giftWrappingPriceCents ?? 0) > 0 && (
            <div className="flex justify-between text-neutral-600">
              <span>Gift wrapping</span>
              <span>{fmtMoney(order.giftWrappingPriceCents, currency)}</span>
            </div>
          )}
          <div className="flex justify-between border-t border-neutral-100 pt-2 font-semibold">
            <span>Total</span>
            <span>{fmtMoney(total, currency)}</span>
          </div>
          {evidence && (
            <div className="border-t border-neutral-100 pt-2">
              <p className="font-medium">{reviewRefund && order.sellerRefundState === "AMBIGUOUS"
                ? "Refund evidence"
                : reviewRefund ? "Refund needs review"
                : evidence.state === "PENDING" ? "Refund pending"
                : evidence.state === "FULL" ? "Full refund confirmed" : "Partial refund confirmed"}</p>
              <p>Charge refund total {evidence.chargeCents == null ? "unverified" : fmtMoney(evidence.chargeCents, currency)}</p>
              <p>Distinct successful receipts {evidence.receiptCents == null ? "unverified" : fmtMoney(evidence.receiptCents, currency)}</p>
              {refundChanged && <p>The order and refund history disagree. Reload the order before relying on these totals.</p>}
              {evidence.state === "REVIEW" && <p>Check the charge and each refund before clearing any hold.</p>}
            </div>
          )}
          {order.sellerRefundState === "PROCESSING" || order.sellerRefundState === "AMBIGUOUS" ? (
            <div className="flex justify-between text-amber-700 border-t border-neutral-100 pt-2">
              <span>{order.sellerRefundState === "AMBIGUOUS" ? "Refund needs review" : "Refund processing"}</span>
              <span className="font-medium">{order.sellerRefundState === "AMBIGUOUS" ? "Manual review" : "Pending"}</span>
            </div>
          ) : order.sellerRefundState === "RECORDED" && order.sellerRefundId ? (
            <div className="border-t border-neutral-100 pt-2 text-amber-700">
              <div className="flex justify-between gap-2">
                <span>Order refund amount</span>
                <span className="font-medium">
                  {order.sellerRefundAmountCents != null ? fmtMoney(order.sellerRefundAmountCents, currency) : "Amount unavailable"}
                </span>
              </div>
              <div className="mt-1 text-xs text-neutral-600">
                Saved refund reference <span className="break-all font-mono">{order.sellerRefundId}</span>
              </div>
              {paymentEvents.length === 0 && (
                <p className="mt-1 text-sm">
                  Refund needs review. No payment events are available to verify this refund.
                  Check the charge and refund in Stripe before clearing any hold.
                </p>
              )}
              {order.sellerRefundAmountCents != null && (
                <p className="mt-1 text-xs text-neutral-600">
                  This amount can include multiple refunds.
                  {hasCaseRefund && " The Case decision may already be included."}
                </p>
              )}
            </div>
          ) : null}
          {hasCaseRefund && caseRecord && (
            <div className="flex justify-between text-amber-700 border-t border-neutral-100 pt-2">
              <span>
                Case decision
                {caseRecord.resolution && (
                  <span className="ml-1 text-xs text-neutral-500 font-normal">
                    ({caseResolutionLabel(caseRecord.resolution)})
                  </span>
                )}
              </span>
              <span className="font-medium">{fmtMoney(caseRecord.refundAmountCents, currency)}</span>
            </div>
          )}
          {order.sellerRefundState !== "RECORDED" && !hasCaseRefund && refundEvent && (
            <div className="flex justify-between text-amber-700 border-t border-neutral-100 pt-2">
              <span>
                Refund event
                <span className="ml-1 text-xs text-neutral-500 font-normal">
                  ({refundEvent.stripeObjectId ?? "refund event"})
                </span>
              </span>
              <span className="font-medium">{fmtMoney(refundEvent.amountCents, currency)}</span>
            </div>
          )}
        </div>
      </Section>

      {paymentEvents.length > 0 && (
        <Section title="Stripe Payment Events">
          <div className="space-y-3">
            {paymentEvents.map((event) => {
              const refundAccounting = event.refundAccounting;
              return (
                <div
                  key={event.id}
                  className="rounded-lg border border-neutral-100 bg-neutral-50 px-3 py-2 text-sm"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="font-medium text-neutral-800">
                        {orderPaymentEventTypeLabel(event.eventType)}
                        {event.status ? ` · ${event.status}` : ""}
                      </div>
                      {event.description && (
                        <p className="mt-1 text-neutral-600">{event.description}</p>
                      )}
                      <div className="mt-1 text-xs text-neutral-500">
                        {event.stripeObjectType ?? "stripe"}:{" "}
                        <span className="font-mono">{event.stripeObjectId ?? "—"}</span>
                        {" · "}event: <span className="font-mono">{event.stripeEventId}</span>
                      </div>
                    </div>
                    <div className="text-right text-xs text-neutral-500">
                      <div className="text-sm font-medium text-neutral-800">
                        {fmtMoney(event.amountCents, event.currency)}
                      </div>
                      <div>{event.createdAt.toLocaleString("en-US")}</div>
                    </div>
                  </div>
                  {event.reason && (
                    <div className="mt-2 text-xs text-neutral-500">
                      Reason: <span className="font-mono">{event.reason}</span>
                    </div>
                  )}
                  {refundAccounting && (
                    <div className="mt-2 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-950">
                      <div className="font-medium">Refund accounting</div>
                      <div className="mt-1 grid gap-1 sm:grid-cols-2">
                        <div>
                          Transfer reversal:{" "}
                          <span className="font-mono">
                            {refundAccounting.transferReversalId ?? "—"}
                          </span>
                        </div>
                        <div>
                          Seller recovery:{" "}
                          {fmtMoney(refundAccounting.transferReversalAmountCents, event.currency)}
                        </div>
                        <div>
                          Platform funded:{" "}
                          {fmtMoney(refundAccounting.platformFundedRefundCents, event.currency)}
                        </div>
                        <div>
                          Original seller transfer:{" "}
                          {fmtMoney(refundAccounting.originalTransferAmountCents, event.currency)}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Section>
      )}

      {/* Quoted vs Actual Shipping */}
      <Section title="Quoted vs. Actual Shipping">
        <div className="grid gap-6 sm:grid-cols-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 mb-3">
              Quoted (before checkout)
            </h3>
            <dl className="space-y-3">
              <Field
                label="Amount"
                value={
                  <span
                    className={
                      order.quotedShippingAmountCents !== order.shippingAmountCents &&
                      order.quotedShippingAmountCents != null
                        ? "text-amber-700 font-medium"
                        : undefined
                    }
                  >
                    {fmtMoney(order.quotedShippingAmountCents, currency)}
                  </span>
                }
              />
              <Field
                label="Address"
                value={
                  order.quotedToPostalCode ? (
                    <span>
                      {[order.quotedToCity, order.quotedToState, order.quotedToPostalCode]
                        .filter(Boolean)
                        .join(", ")}
                      {order.quotedToCountry && `, ${order.quotedToCountry}`}
                    </span>
                  ) : null
                }
              />
              <Field
                label="Calculated rates used"
                value={
                  order.quotedUseCalculatedShipping === true
                    ? "Yes"
                    : order.quotedUseCalculatedShipping === false
                    ? "No"
                    : null
                }
              />
            </dl>
          </div>
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 mb-3">
              Actual (from Stripe)
            </h3>
            <dl className="space-y-3">
              <Field
                label="Amount"
                value={
                  <span
                    className={
                      order.quotedShippingAmountCents !== order.shippingAmountCents &&
                      order.quotedShippingAmountCents != null
                        ? "text-amber-700 font-medium"
                        : undefined
                    }
                  >
                    {fmtMoney(order.shippingAmountCents, currency)}
                  </span>
                }
              />
              <Field
                label="Address"
                value={
                  order.buyerDataPurgedAt && !order.shipToLine1 ? (
                    <PurgedBuyerData date={order.buyerDataPurgedAt} />
                  ) : order.shipToPostalCode ? (
                    <span>
                      {order.shipToLine1 && <>{order.shipToLine1}<br /></>}
                      {[order.shipToCity, order.shipToState, order.shipToPostalCode]
                        .filter(Boolean)
                        .join(", ")}
                      {order.shipToCountry && `, ${order.shipToCountry}`}
                    </span>
                  ) : null
                }
              />
              <Field
                label="Service"
                value={[order.shippingCarrier, order.shippingService].filter(Boolean).join(" ")}
              />
            </dl>
          </div>
        </div>
      </Section>

      {/* Review note */}
      <Section title="Review Notes">
        {order.reviewNote && (
          order.labelClawbackStatus === "RETRY_PENDING"
          || order.labelClawbackStatus === "RETRYING"
          || order.labelClawbackStatus === "MANUAL_REVIEW"
          || order.labelClawbackStatus === "REVERSED"
        ) && (
          <p className="mb-2 text-sm text-neutral-700">
            {order.labelClawbackStatus === "REVERSED" && "Grainline records a transfer reversal for the label cost. "}
            Earlier retry instructions do not authorize a label deduction.
          </p>
        )}
        {order.reviewNote ? (
          <pre className="whitespace-pre-wrap font-mono text-xs text-neutral-700 bg-neutral-50 rounded p-3 border border-neutral-100">
            {order.reviewNote}
          </pre>
        ) : (
          <p className="text-sm text-neutral-500">No notes yet.</p>
        )}
      </Section>

      {/* Fulfillment timeline */}
      {timeline.length > 0 && (
        <Section title="Fulfillment History">
          <ol className="space-y-2">
            {timeline.map(({ label, at }) => (
              <li key={label} className="flex items-baseline gap-3 text-sm">
                <span className="w-2 h-2 rounded-full bg-neutral-300 shrink-0 mt-1" />
                <span className="font-medium text-neutral-700 w-40 shrink-0">{label}</span>
                <span className="text-neutral-500 text-xs">{at!.toLocaleString("en-US")}</span>
              </li>
            ))}
          </ol>
        </Section>
      )}

      {/* Admin actions */}
      <Section title="Admin Actions">
        <AdminOrderActions
          key={JSON.stringify([order.id, staff.id, staff.role])}
          staffId={staff.id}
          staffRole={staff.role}
          orderId={order.id}
          reviewNeeded={order.reviewNeeded}
          labelStatus={order.labelStatus ?? null}
          labelClawbackStatus={order.labelClawbackStatus ?? null}
          canReconcileRefundClaim={
            staff.role === "ADMIN" && order.refundClaimState !== null
          }
          refundClaimState={
            order.refundClaimState === null
              ? null
              : order.refundClaimState === "AMBIGUOUS"
                ? "ambiguous"
                : "pending"
          }
        />
      </Section>
    </div>
  );
}
