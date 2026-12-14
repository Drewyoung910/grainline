import { PACKAGE_FULFILLMENT } from "@/lib/shipping-token";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import PostageReview from "./PostageReview";
import { readPostagePanel } from "@/lib/postageStaff";
import StaffPackageTracking from "@/components/StaffPackageTracking";
import LocalDate from "@/components/LocalDate";
import { notFound } from "next/navigation";
import Link from "next/link";
import AdminOrderActions from "./AdminOrderActions";
import { publicListingPath, publicSellerPath } from "@/lib/publicPaths";
import { orderItemsSubtotalCents, orderTotalCents } from "@/lib/orderTotals";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import AdminPinGate from "@/components/AdminPinGate";
import { fulfillmentStatusLabel } from "@/lib/fulfillmentLabels";
import { caseResolutionLabel } from "@/lib/caseLabels";
import { orderPaymentEventTypeLabel } from "@/lib/orderPaymentEventLabels";
import { getVisibleCaseByOrderId } from "@/lib/caseReadAuthority";
import { staffOrderPaymentTimeline } from "@/lib/orderPaymentEventReadAuthority";
import { readStaffOrderDetail } from "@/lib/orderStaffReadAuthority";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";

function fmtMoney(cents: number | null | undefined, currency = DEFAULT_CURRENCY) {
  if (cents == null) return "—";
  return formatCurrencyCents(cents, currency);
}

function paymentAmountLabel(event: Awaited<ReturnType<typeof staffOrderPaymentTimeline>>[number]) {
  if (event.eventType === "DISPUTE") return "Dispute amount";
  if (event.stripeEventId.startsWith("local:")) return "Grainline record";
  // The signed writer stores the charge snapshot when it lacks a refund ID.
  if (event.stripeObjectId === `external:${event.stripeEventId}`) return "Refunded on charge at event time";
  if (event.stripeObjectId.startsWith("re_")) return "Individual refund";
  return "Recorded amount";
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
  searchParams: Promise<{ receipts?: string | string[]; labelPage?: string | string[] }>;
  params: Promise<{ id: string }>;
}) {
  const staff = await requireAdminPageAccess();
  if (!staff) return <AdminPinGate />;
  const { id } = await params;
  if (!/^[A-Za-z0-9._:-]{1,191}$/.test(id)) notFound();

  const order = await readStaffOrderDetail(
    staff.id,
    id,
    getOrderStaffReadClient(),
  );

  if (!order) notFound();
  const { receipts, labelPage } = await searchParams;
  const returnToLabels = PACKAGE_FULFILLMENT === true && labelPage !== undefined;
  const postage = process.env.NODE_ENV === "test" && process.env.POSTAGE_REHEARSAL === "1"
    && staff.role === "ADMIN" && order.reviewNeeded
    ? await readPostagePanel(getOrderStaffReadClient(), staff.id, order.id,
        parseBoundedPositiveIntParam(receipts, 1, 50)
      ).catch(() => "unavailable" as const)
    : null;
  const paymentEvents = await staffOrderPaymentTimeline(staff.id, order.id);
  const caseRecord = await getVisibleCaseByOrderId({
    actorUserId: staff.id,
    orderId: order.id,
  });
  const hasCaseRefund =
    caseRecord?.resolution === "REFUND_FULL"
    || caseRecord?.resolution === "REFUND_PARTIAL";

  const currency = order.currency ?? DEFAULT_CURRENCY;
  // Older orders may only retain the line prices. Never present a
  // reconstruction as the amount observed at checkout.
  const itemSubtotal = orderItemsSubtotalCents(order);
  const lineTotal = orderItemsSubtotalCents({ items: order.items });
  const canCalculate = order.itemsSubtotalCents > 0 || order.items.length > 0;
  const components = canCalculate ? orderTotalCents({ ...order, chargedTotalCents: null }) : null;
  const total = orderTotalCents(order);
  const buyerName = order.buyerDataPurgedAt
    ? "Buyer data purged"
    : order.buyerName ?? "Deleted user";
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
  // This history is limited and ordered by receipt time. Older observations
  // can arrive last, and one charge can have several overlapping records.
  const hasRefundHistory = paymentEvents.some(event => event.eventType === "REFUND");

  return (
    <div className="max-w-4xl space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="font-display text-2xl font-semibold">
              Order <span className="font-sans tabular-nums">#{order.id.slice(-8)}</span>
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
          </p>
        </div>
        <Link
          href={returnToLabels ? `/admin/orders?filter=labels&page=${parseBoundedPositiveIntParam(labelPage, 1, 1000)}` : "/admin/orders"}
          className="shrink-0 whitespace-nowrap text-sm text-neutral-500 hover:text-neutral-800 hover:underline"
        >
          ← {returnToLabels ? "Label review" : "All orders"}
        </Link>
      </div>

      {/* Review alert */}
      {order.reviewNeeded && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <strong>Action required:</strong> This order needs staff review. The review flag alone does not stop shipment.
          {order.reviewReason && <p className="mt-1 font-medium">{order.reviewReason}</p>}
          <p className="mt-1">Read the review notes before fulfillment or a refund. The payment timeline shows historical events.</p>
        </div>
      )}

      {postage === "unavailable"
        ? <p role="alert">Postage evidence is unavailable. Keep this review open.</p>
        : postage && <PostageReview orderId={order.id} panel={postage} />}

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
            {order.packages?.length ? (
              <Field label="Package tracking" value={<StaffPackageTracking order={order} />} />
            ) : !order.buyerDataPurgedAt && (order.trackingCarrier || order.trackingNumber) ? (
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
            <span>Items subtotal{!order.itemsSubtotalCents && canCalculate ? " from lines" : ""}</span>
            <span>{fmtMoney(canCalculate ? itemSubtotal : null, currency)}</span>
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
          <div className="flex flex-wrap justify-between gap-2 border-t border-neutral-100 pt-2 font-semibold">
            {order.chargedTotalCents != null || canCalculate ? (
              <>
                <span>{order.chargedTotalCents == null ? "Calculated total" : "Recorded checkout total"}</span>
                <span>{fmtMoney(total, currency)}</span>
              </>
            ) : <span>Order total unavailable</span>}
          </div>
          {order.chargedTotalCents == null && (
            <p className="text-xs text-neutral-600">The original checkout total was not saved. Verify the charge in Stripe.</p>
          )}
          {order.items.length > 0 && itemSubtotal !== lineTotal && (
            <p className="text-sm text-amber-900">
              Item lines add up to {fmtMoney(lineTotal, currency)}. Check the saved subtotal before acting.
            </p>
          )}
          {components !== null && components !== total && (
            <p className="text-sm text-amber-900">
              The saved components add up to {fmtMoney(components, currency)}. Check the difference against the original charge.
            </p>
          )}
          {order.sellerRefundState === "PROCESSING" || order.sellerRefundState === "AMBIGUOUS" ? (
            <div className="flex flex-wrap justify-between gap-2 border-t border-neutral-100 pt-2 text-amber-800 wrap-anywhere">
              <span>{order.sellerRefundState === "AMBIGUOUS" ? "Refund needs review" : "Refund processing"}</span>
              <span className="font-medium">{order.sellerRefundState === "AMBIGUOUS" ? "Manual review" : "Pending"}</span>
            </div>
          ) : order.sellerRefundState === "RECORDED" && order.sellerRefundId ? (
            <div className="flex flex-wrap justify-between gap-2 border-t border-neutral-100 pt-2 text-amber-800 wrap-anywhere">
              <span>
                Order refund record
                <span className="ml-1 text-xs text-neutral-500 font-normal">
                  ({order.sellerRefundId})
                </span>
              </span>
              <span className="font-medium">
                {order.sellerRefundAmountCents != null ? fmtMoney(order.sellerRefundAmountCents, currency) : "Amount unavailable"}
              </span>
            </div>
          ) : null}
          {hasCaseRefund && caseRecord && (
            <div className="flex flex-wrap justify-between gap-2 border-t border-neutral-100 pt-2 text-amber-800 wrap-anywhere">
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
          {(hasRefundHistory || hasCaseRefund || order.sellerRefundState !== "NONE") && (
            <p className="pt-2 text-xs text-neutral-600">
              The order record can cover multiple refunds. The order, case and payment history can describe the same refund. Do not add these amounts.
              Verify the current refund status and total in Stripe before acting.
            </p>
          )}
        </div>
      </Section>

      {paymentEvents.length > 0 && (
        <Section title="Stripe Payment Events">
          <p className="mb-3 text-sm text-neutral-600">
            Up to 25 events, newest recorded first. Events can arrive out of order.
          </p>
          <div className="space-y-3">
            {paymentEvents.map((event) => {
              const refundAccounting = event.refundAccounting;
              return (
                <div
                  key={event.id}
                  className="rounded-lg border border-neutral-100 bg-neutral-50 px-3 py-2 text-sm wrap-anywhere"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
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
                    <div className="text-xs text-neutral-600 sm:shrink-0 sm:text-right">
                      <div>{paymentAmountLabel(event)}</div>
                      <div className="text-sm font-medium text-neutral-800">
                        {fmtMoney(event.amountCents, event.currency)}
                      </div>
                      <time dateTime={event.createdAt.toISOString()}>
                        Recorded {event.createdAt.toISOString().slice(0, 19).replace("T", " ")} UTC
                      </time>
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
          key={order.id}
          orderId={order.id}
          reviewNeeded={order.reviewNeeded}
          reviewVersion={postage ? null : order.reviewVersion}
          postageReady={!!postage && postage !== "unavailable" && !!postage.closeVersion}
          canInspectClosedRefund={
            !postage && process.env.ADMIN_REFUND_COMPARISON === "test" && staff.role === "ADMIN"
            && order.reviewNeeded && !order.reviewVersion && order.refundClaimState === null
          }
          labelStatus={order.labelStatus ?? null}
          packageLabels={order.packages?.length ? order.packages.flatMap((parcel, index) =>
            parcel.labelPackageId ? [{
              id: parcel.labelPackageId,
              description: [`Package ${index + 1}`, parcel.carrier, parcel.tracking].filter(Boolean).join(" · "),
            }] : []) : null}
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
