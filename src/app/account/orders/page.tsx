// src/app/account/orders/page.tsx
import { orderNumber } from "@/lib/orderNumber";
import { fulfillmentStatusLabel } from "@/lib/fulfillmentLabels";
import OrderIdLookup from "@/components/OrderIdLookup";
import { OrderEmailHint, OrderEmailNumber } from "@/components/OrderEmailNumber";
import Link from "next/link";
import { RememberListUrl } from "@/components/ListBackLink";
import { redirect } from "next/navigation";
import { ensureUserForPage } from "@/lib/pageAuth";
import LocalDate from "@/components/LocalDate";
import { publicListingPath } from "@/lib/publicPaths";
import { buyerRefundOutcomes } from "@/lib/orderPaymentEventReadAuthority";
import { orderTotalCents } from "@/lib/orderTotals";
import {
  orderPaymentPresentationLabel,
  orderRefundPresentation,
  suppressActiveFulfillmentForPaymentState,
} from "@/lib/orderPaymentPresentation";
import { formatCurrencyCents } from "@/lib/money";
import {
  countBuyerOrders,
  readBuyerOrderSummaryPage,
} from "@/lib/orderParticipantReadAuthority";
import {
  buildOrderHistoryCursor,
  orderListCursorFromRow,
  parseOrderHistoryCursor,
} from "@/lib/orderHistoryCursor";
import type { Metadata } from "next";
import { ChevronRight } from "@/components/icons";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

export const metadata: Metadata = {
  title: "My Orders",
  robots: { index: false, follow: false },
};

const PAGE_SIZE = 20;

export default async function AccountOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const me = await ensureUserForPage("/account/orders");

  const { cursor: rawCursor } = await searchParams;
  const historyCursor = parseOrderHistoryCursor(rawCursor);
  const page = historyCursor?.page ?? 1;
  // A full bookmarked page can still be the last one after newer orders arrive.
  const summaryLimit = historyCursor?.direction === "older" ? PAGE_SIZE + 1 : PAGE_SIZE;
  const [totalOrders, orderPage] = await Promise.all([
    countBuyerOrders(me.id),
    readBuyerOrderSummaryPage({
      actorUserId: me.id,
      limit: summaryLimit,
      cursor: historyCursor?.boundary ?? null,
      direction: historyCursor?.direction ?? "older",
    }),
  ]);
  const totalPages = Math.max(1, Math.ceil(totalOrders / PAGE_SIZE));
  const orders = orderPage.rows.slice(0, PAGE_SIZE);
  if (historyCursor && (page > totalPages || (totalOrders > 0 && orders.length === 0))) {
    redirect("/account/orders");
  }
  // Count the extra row only when another page is expected.
  // A new purchase can also leave a saved final page short of its count.
  const expectedRows = Math.min(summaryLimit, totalOrders - (page - 1) * PAGE_SIZE);
  const shortPage = historyCursor?.direction === "older" && orderPage.rows.length < expectedRows;
  const refundOutcomes = await buyerRefundOutcomes(
    me.id,
    orders.map((order) => order.id),
  );
  const firstOrder = orders[0];
  const lastOrder = orders.at(-1);
  const previousHref = page <= 1 || !firstOrder
    ? null
    : page === 2
      ? "/account/orders"
      : `/account/orders?cursor=${encodeURIComponent(buildOrderHistoryCursor({
          direction: "newer",
          page: page - 1,
          boundary: orderListCursorFromRow(firstOrder),
        }))}`;
  const nextHref = page >= totalPages || !lastOrder
    ? null
    : `/account/orders?cursor=${encodeURIComponent(buildOrderHistoryCursor({
        direction: "older",
        page: page + 1,
        boundary: orderListCursorFromRow(lastOrder),
      }))}`;

  function formatStatus(status: string | null) {
    return fulfillmentStatusLabel(status, { audience: "buyer" });
  }

  function statusColor(status: string | null) {
    switch (status) {
      case "DELIVERED":
      case "PICKED_UP":
        return "bg-green-100 text-green-800";
      case "SHIPPED":
        return "bg-blue-100 text-blue-800";
      case "READY_FOR_PICKUP":
        return "bg-amber-100 text-amber-800";
      default:
        return "bg-neutral-100 text-neutral-700";
    }
  }

  return (
    <main className="max-w-7xl mx-auto p-6 md:p-8">
      <RememberListUrl listPath="/account/orders" />
      <WorkspacePageHeader title="Orders" description="Everything you've bought on Grainline." />

      {totalOrders > 0 && <OrderIdLookup pageNumbers={orders.map(row => row.id.slice(-8))} viewerId={me.id} />}
      {orders.length > 0 && <OrderEmailHint />}
      {orders.length === 0 ? (
        <div className="card-section p-8 text-center space-y-3">
          <p className="text-neutral-600">{totalOrders > 0 ? "Your orders aren’t showing. Try reloading this page." : "No orders yet."}</p>
          <p className="text-sm text-neutral-600">
            Just paid? Your order may take a moment to appear. If you see a charge, please don’t pay again.{" "}
            <Link href="/support" prefetch={false} className="underline underline-offset-4">Get help with a missing order</Link>
          </p>
          <Link
            href="/browse"
            className="group btn btn-primary btn-sm inline-flex items-center gap-1"
          >
            Browse pieces
            <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </Link>
        </div>
      ) : (
        <ul className="space-y-4 peer-open:[&_[data-email-reference]]:block">
          {orders.map((order, orderIndex) => {
            const total = orderTotalCents(order);
            const refundOutcome = refundOutcomes.get(order.id) ?? null;
            const { paymentState, refundCents: refundAmountCents, showRefundAmount, conflict } = orderRefundPresentation({
              paid: order.paidAt != null,
              orderTotalCents: total,
              currency: order.currency,
              recordedCents: order.sellerRefundAmountCents,
              refundRecorded: order.sellerRefundAmountCents != null,
              outcome: refundOutcome,
              fulfillmentStatus: order.fulfillmentStatus,
            });
            const paymentLabel = orderPaymentPresentationLabel(paymentState, conflict, refundOutcome);
            const suppressActiveFulfillment = suppressActiveFulfillmentForPaymentState(
              paymentState,
              order.fulfillmentStatus,
            );
            // A refund can hold a purchased label before dispatch.
            const shipped = order.fulfillmentStatus === "SHIPPED" || order.fulfillmentStatus === "DELIVERED";

            return (
              <li key={order.id} className="card-section overflow-hidden">
                {/* Order header */}
                <div className="flex flex-col gap-2 border-b border-neutral-100 bg-white px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <Link
                    id={`listed-order-${orderIndex + 1}`}
                    href={`/dashboard/orders/${order.id}`}
                    className="scroll-mt-28 target:underline text-sm font-medium hover:underline"
                  >
                    Order <span className="text-neutral-500">#{orderNumber(order.id)}</span>
                    <OrderEmailNumber orderId={order.id} inList />
                  </Link>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-xs text-neutral-500">
                      <LocalDate date={order.createdAt} />
                    </span>
                    <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                      suppressActiveFulfillment
                        ? "bg-green-100 text-green-800"
                        : statusColor(order.fulfillmentStatus)
                    }`}>
                      {paymentState === "REFUND_PROCESSING" || suppressActiveFulfillment
                        ? paymentLabel
                        : formatStatus(order.fulfillmentStatus)}
                    </span>
                  </div>
                </div>

                {/* Items */}
                <ul className="divide-y divide-neutral-100">
                  {order.items.map((item) => {
                    const thumb = item.imageUrl;
                    return (
                      <li key={item.id} className="flex items-center gap-3 px-4 py-3">
                        {thumb ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={thumb} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />
                        ) : (
                          <div className="h-12 w-12 shrink-0 rounded-lg bg-neutral-100" />
                        )}
                        <div className="flex-1 min-w-0">
                          <a
                            href={publicListingPath(item.listingId)}
                            referrerPolicy="no-referrer"
                            className="block wrap-anywhere text-sm font-medium"
                          >
                            <span className="underline underline-offset-2">{item.title}</span>{" "}
                            <span className="block text-xs font-normal text-neutral-600">{item.sellerName}</span>
                          </a>
                          <p className="text-xs text-neutral-500 mt-0.5">
                            Qty {item.quantity} ·{" "}
                            {formatCurrencyCents(item.priceCents, order.currency)} each
                          </p>
                        </div>
                      </li>
                    );
                  })}
                  {order.itemCount > order.items.length && (
                    <li className="px-4 py-3 text-sm text-neutral-500">
                      +{order.itemCount - order.items.length} more item{order.itemCount - order.items.length === 1 ? "" : "s"}
                    </li>
                  )}
                </ul>

                {/* Order footer */}
                <div className="flex flex-col gap-3 border-t border-neutral-100 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="text-sm">
                    <span className="text-neutral-500">Total: </span>
                    <span className="font-semibold">
                      {formatCurrencyCents(total, order.currency)}
                    </span>
                    {showRefundAmount && (refundAmountCents ?? 0) > 0 && (
                      <span className="text-sm text-red-600 ml-2">
                        ({paymentState === "REFUND_PROCESSING" ? `${paymentLabel}: ` : "Refund: -"}{formatCurrencyCents(refundAmountCents!, order.currency)})
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {shipped && order.labelTrackingNumber && (
                      <span className="text-xs text-neutral-500">
                        {order.labelCarrier} · {order.labelTrackingNumber}
                      </span>
                    )}
                    <Link
                      href={`/dashboard/orders/${order.id}`}
                      className="btn btn-secondary btn-sm"
                    >
                      {shipped && !order.labelTrackingNumber
                        ? "View details and check for tracking"
                        : "View details"}
                    </Link>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* Pagination */}
      {shortPage ? (
        <p className="mt-8 text-center text-sm text-neutral-600">
          This page no longer matches the order count.{" "}
          {previousHref && previousHref !== "/account/orders" && (
            <Link href={previousHref} className="mr-4 underline">← Previous</Link>
          )}
          <Link href="/account/orders" className="underline">View the latest orders</Link>
        </p>
      ) : totalPages > 1 && (
        <div className="mt-8 flex items-center justify-center gap-4">
          {previousHref && (
            <Link
              href={previousHref}
              className="btn btn-secondary btn-sm"
            >
              ← Previous
            </Link>
          )}
          <span className="text-sm text-neutral-600">
            Page {page} of {totalPages}
          </span>
          {nextHref && (
            <Link
              href={nextHref}
              className="group btn btn-secondary btn-sm inline-flex items-center gap-1"
            >
              Next
              <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
          )}
        </div>
      )}
    </main>
  );
}
