// src/app/dashboard/orders/page.tsx
import { orderNumber } from "@/lib/orderNumber";
import OrderIdLookup from "@/components/OrderIdLookup";
import { OrderEmailHint, OrderEmailNumber } from "@/components/OrderEmailNumber";
import Link from "next/link";
import { RememberListUrl } from "@/components/ListBackLink";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import LocalDate from "@/components/LocalDate";
import { publicListingPath } from "@/lib/publicPaths";
import { buyerRefundOutcomes } from "@/lib/orderPaymentEventReadAuthority";
import { orderTotalCents } from "@/lib/orderTotals";
import {
  orderPaymentPresentationLabel,
  orderRefundPresentation,
  suppressActiveFulfillmentForPaymentState,
} from "@/lib/orderPaymentPresentation";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { BuyerOrdersSkeleton } from "@/components/SellerRouteSkeletons";
import { Suspense } from "react";
import type { Metadata } from "next";
import {
  countBuyerOrders,
  readBuyerOrderSummaryPage,
} from "@/lib/orderParticipantReadAuthority";
import { ChevronRight } from "@/components/icons";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

export const metadata: Metadata = { robots: { index: false, follow: false } };

function fmtMoney(cents: number, currency = DEFAULT_CURRENCY) {
  return formatCurrencyCents(cents, currency);
}

export default function OrdersPage() {
  return (
    <Suspense fallback={<BuyerOrdersSkeleton />}>
      <OrdersContent />
    </Suspense>
  );
}

async function OrdersContent() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/orders");

  const me = await userIdByClerkId(prisma, userId);
  if (!me) redirect("/sign-in?redirect_url=/dashboard/orders");

  const LIMIT = 20;
  const [totalOrders, orderPage] = await Promise.all([
    countBuyerOrders(me.id),
    readBuyerOrderSummaryPage({ actorUserId: me.id, limit: LIMIT }),
  ]);
  const orders = orderPage.rows;
  const refundOutcomes = await buyerRefundOutcomes(
    me.id,
    orders.map((order) => order.id),
  );

  return (
    <main className="mx-auto max-w-4xl p-8 space-y-6">
      {/* The order page's "Back to orders" link shares the account list's key. */}
      <RememberListUrl listPath="/account/orders" />
      <WorkspacePageHeader
        title="Orders"
        description="Everything you've bought on Grainline."
        actions={
          <Link href="/browse" className="btn btn-secondary btn-sm">
            Continue shopping
          </Link>
        }
      />

      {totalOrders > 0 && <OrderIdLookup pageNumbers={orders.map(row => row.id.slice(-8))} viewerId={me.id} />}
      {orders.length > 0 && <OrderEmailHint />}
      {orders.length === 0 ? (
        <div className="card-section p-8 text-neutral-600">
          <p>{totalOrders > 0 ? "Your orders aren’t showing. Try reloading this page." : "No orders yet."}</p>
          <p className="mt-3 text-sm">
            Just paid? Your order may take a moment to appear. If you see a charge, please don’t pay again.{" "}
            <Link href="/support" prefetch={false} className="underline underline-offset-4">Get help with a missing order</Link>
          </p>
        </div>
      ) : (
        <>
          <ul className="space-y-4 peer-open:[&_[data-email-reference]]:block">
          {orders.map((o, orderIndex) => {
            const currency = o.currency ?? DEFAULT_CURRENCY;
            const itemsSubtotal =
              o.itemsSubtotalCents && o.itemsSubtotalCents > 0
                ? o.itemsSubtotalCents
                : o.items.reduce((s, it) => s + it.priceCents * it.quantity, 0);
            const total = orderTotalCents(o, { itemsSubtotalCents: itemsSubtotal });
            const refundOutcome = refundOutcomes.get(o.id) ?? null;
            const { paymentState, refundCents: refundAmountCents, showRefundAmount, conflict } = orderRefundPresentation({
              paid: o.paidAt != null,
              orderTotalCents: total,
              currency: o.currency,
              recordedCents: o.sellerRefundAmountCents,
              refundRecorded: o.sellerRefundAmountCents != null,
              outcome: refundOutcome,
              fulfillmentStatus: o.fulfillmentStatus,
            });
            const paymentLabel = orderPaymentPresentationLabel(paymentState, conflict, refundOutcome);
            const suppressActiveFulfillment = suppressActiveFulfillmentForPaymentState(
              paymentState,
              o.fulfillmentStatus,
            );

            return (
              <li key={o.id} className="card-section">
                <div className="flex flex-col gap-2 border-b border-neutral-100 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="text-sm">
                    <div className="font-medium">
                      <Link
                        id={`listed-order-${orderIndex + 1}`}
                        href={`/dashboard/orders/${o.id}`}
                        className="scroll-mt-28 target:underline hover:underline"
                      >
                        Order <span className="text-neutral-500">#{orderNumber(o.id)}</span>
                        <OrderEmailNumber orderId={o.id} inList />
                      </Link>
                    </div>
                    <div className="text-neutral-500">
                      <LocalDate date={o.createdAt} />
                      {` · ${paymentLabel}`}
                      {suppressActiveFulfillment ? " · Fulfillment closed" : ""}
                    </div>
                  </div>
                  <div className="text-sm font-semibold">
                    {fmtMoney(total, currency)}
                  </div>
                </div>

                <ul className="divide-y divide-neutral-100">
                  {o.items.map((it) => {
                    const img = it.imageUrl;
                    return (
                      <li key={it.id} className="flex items-center gap-3 px-4 py-3">
                        {img ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={img}
                            alt=""
                            className="h-16 w-16 shrink-0 rounded-lg object-cover"
                          />
                        ) : (
                          <div className="h-16 w-16 shrink-0 rounded-lg bg-neutral-100" />
                        )}
                        <div className="min-w-0 flex-1">
                          <a
                            href={publicListingPath(it.listingId)}
                            referrerPolicy="no-referrer"
                            className="block wrap-anywhere text-sm font-medium underline underline-offset-2"
                          >
                            {it.title}
                          </a>
                          <div className="text-xs text-neutral-500">
                            Maker: {it.sellerName}
                          </div>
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
                  {o.itemCount > o.items.length && (
                    <li className="px-4 py-3 text-sm text-neutral-500">
                      +{o.itemCount - o.items.length} more item{o.itemCount - o.items.length === 1 ? "" : "s"}
                    </li>
                  )}
                </ul>

                {showRefundAmount && (refundAmountCents ?? 0) > 0 && (
                  <div className="flex items-center justify-between px-4 py-3 border-t border-neutral-100 text-sm">
                    <span className="text-red-600">{paymentState === "REFUND_PROCESSING" ? paymentLabel : "Refund"}</span>
                    <span className="text-red-600">
                      {paymentState === "REFUND_PROCESSING" ? "" : "-"}{fmtMoney(refundAmountCents!, currency)}
                    </span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {totalOrders > LIMIT && (
          <div className="text-center pt-4">
            <Link href="/account/orders" className="group inline-flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-700 hover:underline">
              View all {totalOrders} orders
              <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
          </div>
        )}
        </>
      )}
    </main>
  );
}
