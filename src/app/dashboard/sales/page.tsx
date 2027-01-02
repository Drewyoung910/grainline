// src/app/dashboard/sales/page.tsx
import { orderNumber } from "@/lib/orderNumber";
import OrderIdLookup from "@/components/OrderIdLookup";
import { OrderEmailHint, OrderEmailNumber } from "@/components/OrderEmailNumber";
import Link from "next/link";
import { RememberListUrl } from "@/components/ListBackLink";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import SalesCsvButton, { type SalesCsvResult } from "@/components/SalesCsvButton";
import { accountFeedRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { userClerkGate, userIdByClerkId } from "@/lib/userIdentityAccess";
import type { FulfillmentStatus } from "@prisma/client";
import LocalDate from "@/components/LocalDate";
import { sellerRefundOutcomes } from "@/lib/orderPaymentEventReadAuthority";
import { orderTotalCents } from "@/lib/orderTotals";
import {
  orderPaymentPresentationLabel,
  orderRefundPresentation,
  suppressActiveFulfillmentForPaymentState,
} from "@/lib/orderPaymentPresentation";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { fulfillmentStatusLabel } from "@/lib/fulfillmentLabels";
import { titleImpliesLocalPickup } from "@/lib/shippingRateBounds";
import { sellerFacingOrderBuyerLabel } from "@/lib/sellerFacingUser";
import type { Metadata } from "next";
import { Suspense } from "react";
import { SalesListSkeleton } from "@/components/CommerceRouteSkeletons";
import {
  countSellerOrders,
  readSellerOrderGroupCounts,
  readSellerOrderGroupPage,
  readSellerOrderSummaryPage,
} from "@/lib/orderParticipantReadAuthority";
import type {
  SellerOrderGroupCounts,
  SellerOrderListGroup,
} from "@/lib/orderParticipantReadState";
import SegmentedControl from "@/components/SegmentedControl";
import { isMissingDatabaseFunction } from "@/lib/databaseErrors";
import {
  buildOrderHistoryCursor,
  orderListCursorFromRow,
  parseOrderHistoryCursor,
} from "@/lib/orderHistoryCursor";
import { sellerOwnerPrivateState } from "@/lib/sellerOwnerPrivateAccess";
import { sellerOwnerCore } from "@/lib/sellerProfileOwnerAccess";
import { ChevronRight } from "@/components/icons";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

export const metadata: Metadata = { robots: { index: false, follow: false } };

const PAGE_SIZE = 25;

// URL value -> database tab. "All" is the bare path.
const TAB_PARAMS: Record<string, Exclude<SellerOrderListGroup, "ALL">> = {
  "to-ship": "TO_SHIP",
  hold: "ON_HOLD",
  sent: "SENT",
  done: "DONE",
};
const TAB_LABELS: Record<SellerOrderListGroup, string> = {
  ALL: "All",
  TO_SHIP: "To ship",
  ON_HOLD: "On hold",
  SENT: "Sent",
  DONE: "Done",
};
const TAB_EMPTY: Record<SellerOrderListGroup, string> = {
  ALL: "No orders yet. Every shop starts at zero.",
  TO_SHIP: "Nothing to ship. Enjoy it while it lasts.",
  ON_HOLD: "No orders on hold.",
  SENT: "Nothing on its way right now.",
  DONE: "No finished orders yet.",
};

function tabParam(group: SellerOrderListGroup) {
  return Object.entries(TAB_PARAMS).find(([, value]) => value === group)?.[0] ?? null;
}

function salesHref(group: SellerOrderListGroup, cursor?: string) {
  const params = new URLSearchParams();
  const tab = tabParam(group);
  if (tab) params.set("tab", tab);
  if (cursor) params.set("cursor", cursor);
  const query = params.toString();
  return query ? `/dashboard/sales?${query}` : "/dashboard/sales";
}

function fmtMoney(cents: number, currency = DEFAULT_CURRENCY) {
  return formatCurrencyCents(cents, currency);
}

function StatusBadge({ status, preparationOnly }: { status: FulfillmentStatus; preparationOnly: boolean }) {
  const styles: Record<FulfillmentStatus, string> = {
    PENDING:          "bg-amber-100 text-amber-800",
    READY_FOR_PICKUP: "bg-blue-100 text-blue-800",
    PICKED_UP:        "bg-green-100 text-green-800",
    SHIPPED:          "bg-blue-100 text-blue-800",
    DELIVERED:        "bg-green-100 text-green-800",
  };
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${styles[status]}`}>
      {fulfillmentStatusLabel(status, { audience: "seller", pickup: preparationOnly })}
    </span>
  );
}

function RefundedBadge() {
  return (
    <span className="inline-flex items-center rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800">
      Fully refunded
    </span>
  );
}

async function readSalesPage(
  pageInput: Parameters<typeof readSellerOrderSummaryPage>[0],
  group: SellerOrderListGroup | null,
) {
  const orderPage = group
    ? await readSellerOrderGroupPage({ ...pageInput, group })
    : await readSellerOrderSummaryPage(pageInput);
  const orders = orderPage.rows.slice(0, PAGE_SIZE);
  const refundOutcomes = await sellerRefundOutcomes(pageInput.actorUserId, orders.map(o => o.id));
  const cards = orders.map(o => {
    const mySubtotalCents = o.itemsSubtotalCents;
    const currency = o.currency ?? DEFAULT_CURRENCY;
    // Orders are durably single-seller; use the complete checkout subtotal,
    // not the five item summaries rendered on this list card.
    const orderTotal = orderTotalCents(o, { itemsSubtotalCents: mySubtotalCents });
    const status = o.fulfillmentStatus ?? "PENDING";
    const refundOutcome = refundOutcomes.get(o.id) ?? null;
    const { paymentState, refundCents: refundAmountCents, showRefundAmount, refundHold, conflict } = orderRefundPresentation({
      paid: o.paidAt != null,
      orderTotalCents: orderTotal,
      currency: o.currency,
      recordedCents: o.sellerRefundAmountCents,
      refundRecorded: o.sellerRefundAmountCents != null,
      outcome: refundOutcome,
      fulfillmentStatus: o.fulfillmentStatus,
    });
    const paymentLabel = orderPaymentPresentationLabel(paymentState, conflict, refundOutcome);
    // The group and refund reads can straddle a claim or settlement. Check
    // membership only. The payment presenter still decides what is confirmed.
    const completed = status === "DELIVERED" || status === "PICKED_UP";
    const groupChanged = group !== null && "listGroup" in o && !completed && (
      (o.listGroup === "ON_HOLD") !== Boolean(refundHold)
      || (o.listGroup === "DONE") !== (paymentState === "FULLY_REFUNDED")
      || (refundOutcome?.evidence === "FULL" && o.listGroup !== "DONE")
    );
    return { o, orderTotal, currency, status, groupChanged, paymentState, refundAmountCents, showRefundAmount, refundHold, paymentLabel };
  });

  // Only fixed payment labels and UTC timestamps. Prefix every reference to
  // keep legacy punctuation and long numeric IDs literal in spreadsheets.
  const seen = new Set<string>();
  const lines = ["Order reference,Placed (UTC),Payment status"];
  const valid = cards.length > 0 && cards.every(({ o, paymentLabel }) => {
    if (!/^[A-Za-z0-9._:-]{1,191}$/.test(o.id) || seen.has(o.id)
      || !(o.createdAt instanceof Date) || !(o.createdAt.getTime() >= 0 && o.createdAt.getUTCFullYear() <= 9999)
      || !/^[A-Za-z ]+$/.test(paymentLabel)) return false;
    seen.add(o.id);
    lines.push(`#${o.id},${o.createdAt.toISOString()},${paymentLabel}`);
    return true;
  });
  const changed = cards.some(card => card.groupChanged);
  const csv = valid && (!changed || group === "ALL") ? lines.join("\r\n") + "\r\n" : null;
  // The page previews up to five lines. Use the stored subtotal and full line
  // count before refunds, never a sum of the preview or a payout estimate.
  // Older orders can have a zero placeholder. Keep the plain file available.
  let subtotalCsv: string | null = null;
  if (csv && orders.every(o => o.currency === DEFAULT_CURRENCY
    && Number.isSafeInteger(o.itemCount) && o.itemCount > 0
    && Number.isSafeInteger(o.itemsSubtotalCents) && o.itemsSubtotalCents > 0)) {
    const detail = [lines[0] + ",Order lines,Original item subtotal (USD before refunds)"];
    orders.forEach((order, i) => {
      const cents = String(order.itemsSubtotalCents).padStart(3, "0");
      detail.push(`${lines[i + 1]},${order.itemCount},${cents.slice(0, -2)}.${cents.slice(-2)}`);
    });
    subtotalCsv = detail.join("\r\n") + "\r\n";
  }
  return { orders, cards, csv, subtotalCsv, changed, hasLookahead: orderPage.rows.length > PAGE_SIZE };
}

export default function SalesPage(props: {
  searchParams: Promise<{ cursor?: string | string[]; tab?: string | string[] }>;
}) {
  return (
    <Suspense fallback={<SalesListSkeleton />}>
      <SalesContent {...props} />
    </Suspense>
  );
}

async function SalesContent({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[]; tab?: string | string[] }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/sales");

  const me = await userIdByClerkId(prisma, userId);
  if (!me) redirect("/sign-in?redirect_url=/dashboard/sales");

  const seller = await sellerOwnerCore(me.id);
  if (!seller) redirect("/dashboard/seller");
  const sellerPrivate = await sellerOwnerPrivateState(me.id, seller.sellerProfileId);
  if (!sellerPrivate) redirect("/dashboard/seller");

  // A maker can have a real order before finishing setup, because publishing only
  // needs Stripe. Show the setup panel only when Stripe is off and there is
  // nothing to fulfil.
  const setupTotal = !sellerPrivate.onboardingComplete && !seller.chargesEnabled
    ? await countSellerOrders(me.id)
    : null;
  if (setupTotal === 0) {
    return (
      <main className="mx-auto max-w-4xl p-8 space-y-6">
        <header>
          <h1 className="font-display page-title">Orders</h1>
          <p className="text-sm text-neutral-600">Orders containing your listings.</p>
        </header>
        <section className="card-section p-8">
          <p className="text-base font-semibold text-neutral-900">
            Connect Stripe to start accepting orders
          </p>
          <p className="mt-2 text-sm text-neutral-600">
            Your sales dashboard will unlock after your shop setup is complete and buyers can pay you.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link
              href="/dashboard/onboarding"
              className="group inline-flex items-center gap-1 btn btn-primary btn-sm"
            >
              Continue setup
              <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
            <Link
              href="/dashboard/seller"
              className="group inline-flex items-center gap-1 btn btn-secondary btn-sm"
            >
              Connect Stripe Payouts
              <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
          </div>
        </section>
      </main>
    );
  }

  const { cursor: rawCursor, tab: rawTab } = await searchParams;
  const historyCursor = parseOrderHistoryCursor(rawCursor);
  const page = historyCursor?.page ?? 1;
  // A full bookmarked page can still be the last one after newer orders arrive.
  const summaryLimit = historyCursor?.direction === "older" ? PAGE_SIZE + 1 : PAGE_SIZE;
  // Tabs need the grouped database functions. Until that release is applied,
  // show the single list exactly as before.
  let groupCounts: SellerOrderGroupCounts | null = null;
  try {
    groupCounts = await readSellerOrderGroupCounts(me.id);
  } catch (error) {
    if (!isMissingDatabaseFunction(error)) throw error;
  }
  const requestedGroup: SellerOrderListGroup =
    typeof rawTab === "string" && Object.hasOwn(TAB_PARAMS, rawTab) ? TAB_PARAMS[rawTab] : "ALL";
  const group: SellerOrderListGroup = groupCounts ? requestedGroup : "ALL";
  const pageInput = {
    actorUserId: me.id,
    limit: summaryLimit,
    cursor: historyCursor?.boundary ?? null,
    direction: historyCursor?.direction ?? "older",
  } as const;
  const groupTotal = groupCounts ? groupCounts[group] : (setupTotal ?? await countSellerOrders(me.id));
  const selectedGroup = groupCounts ? group : null;
  const { orders, cards, csv, subtotalCsv, changed, hasLookahead } = await readSalesPage(pageInput, selectedGroup);
  const totalPages = Math.max(1, Math.ceil(groupTotal / PAGE_SIZE));
  if (historyCursor && (page > totalPages || (groupTotal > 0 && orders.length === 0))) {
    redirect(salesHref(group));
  }
  // Counts can change between reads. On a bookmark even a fresh count
  // can disagree with the old page number because the boundary stays fixed.
  const expectedRows = Math.min(groupTotal - (page - 1) * PAGE_SIZE, PAGE_SIZE);
  const missingNext = historyCursor?.direction === "older" && page < totalPages
    && !hasLookahead && orders.length === PAGE_SIZE;
  // The size of All can stay the same while orders move between tabs.
  const staleGroups = changed || (groupCounts !== null && group === "ALL" &&
    (["TO_SHIP", "ON_HOLD", "SENT", "DONE"] as const).some(tab =>
      orders.filter(o => "listGroup" in o && o.listGroup === tab).length > groupCounts[tab]));
  const showCounts = !staleGroups && orders.length === expectedRows && !missingNext;
  const nowMs = Date.now();
  const sellerProfileId = seller.sellerProfileId;

  async function downloadAction(includeSubtotals = false): Promise<SalesCsvResult> {
    "use server";
    try {
      const { userId, sessionId } = await auth();
      if (!userId || !sessionId) return { state: "expired" };
      const { success } = await safeRateLimit(accountFeedRatelimit, `sales-export:${userId}`);
      if (!success) return { state: "limited" };
      const viewer = await userClerkGate(prisma, userId);
      if (!viewer || viewer.id !== pageInput.actorUserId || viewer.deletedAt || viewer.banned) return { state: "expired" };
      const shop = await sellerOwnerCore(viewer.id);
      if (!shop || shop.sellerProfileId !== sellerProfileId
        || !await sellerOwnerPrivateState(viewer.id, sellerProfileId)) return { state: "expired" };

      // A bookmark can now point to different orders or payment evidence.
      const fresh = await readSalesPage(pageInput, selectedGroup);
      if (!fresh.csv || fresh.csv !== csv) return { state: "changed" };
      if (includeSubtotals === true) {
        if (!fresh.subtotalCsv || fresh.subtotalCsv !== subtotalCsv) return { state: "changed" };
        return { state: "ready", csv: fresh.subtotalCsv };
      }
      return { state: "ready", csv: fresh.csv };
    } catch {
      return { state: "error" };
    }
  }

  const firstOrder = orders[0];
  const lastOrder = orders.at(-1);
  const previousHref = page <= 1 || !firstOrder
    ? null
    : page === 2
      ? salesHref(group)
      : salesHref(group, buildOrderHistoryCursor({
          direction: "newer",
          page: page - 1,
          boundary: orderListCursorFromRow(firstOrder),
        }));
  const nextHref = page >= totalPages || !lastOrder
    ? null
    : salesHref(group, buildOrderHistoryCursor({
        direction: "older",
        page: page + 1,
        boundary: orderListCursorFromRow(lastOrder),
      }));

  return (
    <main className="mx-auto max-w-7xl p-8 space-y-6">
      <RememberListUrl listPath="/dashboard/sales" scope={JSON.stringify([me.id, seller.sellerProfileId])} />
      <WorkspacePageHeader title="Orders" description="Orders containing your listings." />

      {groupCounts && (groupCounts.ALL > 0 || orders.length > 0) && (
        <div className="-mx-1 overflow-x-auto px-1 pb-1">
        <SegmentedControl
          label="Filter orders"
          value={group}
          resetKey={`${group}:${page}`}
          size="sm"
          linkScroll={false}
          options={(["ALL", "TO_SHIP", "ON_HOLD", "SENT", "DONE"] as const).map((value) => ({
            value,
            href: salesHref(value),
            label: showCounts ? `${TAB_LABELS[value]} (${groupCounts[value]})` : TAB_LABELS[value],
            ariaLabel: showCounts
              ? `${TAB_LABELS[value]}, ${groupCounts[value]} order${groupCounts[value] === 1 ? "" : "s"}`
              : TAB_LABELS[value],
          }))}
        />
        </div>
      )}

      {(groupCounts?.ALL ?? groupTotal) > 0 && <OrderIdLookup pageNumbers={orders.map(row => row.id.slice(-8))} viewerId={me.id} sellerProfileId={seller.sellerProfileId} />}
      {csv && <SalesCsvButton tab={TAB_LABELS[group]} page={page} count={orders.length} canIncludeSubtotals={subtotalCsv !== null} downloadAction={downloadAction} />}
      {orders.length > 0 && <OrderEmailHint />}
      {orders.length === 0 ? (
        <div className="card-section p-8 text-neutral-600">{TAB_EMPTY[group]}</div>
      ) : (
        <>
          <ul className="space-y-4 peer-open:[&_[data-email-reference]]:block">
            {cards.map(({ o, orderTotal, currency, status, groupChanged, paymentState, refundAmountCents, showRefundAmount, refundHold, paymentLabel }, orderIndex) => {
              const myItems = o.items;
              const refundProcessing = paymentState === "REFUND_PROCESSING";
              const showRefundBadge = status !== "SHIPPED" && suppressActiveFulfillmentForPaymentState(
                paymentState,
                status,
              );
              // The list has a rate title but no fulfillment method. Use neutral
              // preparation wording for pickup and missing titles, never a handoff instruction.
              const pickupTitle = titleImpliesLocalPickup(o.shippingTitle ?? "");
              const preparationOnly = status === "PENDING" && (!o.shippingTitle?.trim() || pickupTitle);
              const shipBy: Date | null =
                "shipBy" in o && o.shipBy instanceof Date && status === "PENDING" && !showRefundBadge && !refundHold && !groupChanged
                  ? o.shipBy
                  : null;
              const shipLate = shipBy !== null && shipBy.getTime() < nowMs;

              return (
                <li key={o.id} className="card-section">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 px-4 py-3">
                    <div className="text-sm">
                      <div className="flex flex-wrap items-center gap-2 font-medium">
                        <Link
                          id={`listed-order-${orderIndex + 1}`}
                          href={`/dashboard/sales/${o.id}`}
                          className="scroll-mt-28 target:underline hover:underline"
                        >
                          Order <span className="text-neutral-500">#{orderNumber(o.id)}</span>
                          <OrderEmailNumber orderId={o.id} inList />
                        </Link>
                        {refundHold ? (
                          <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-900">On hold</span>
                        ) : showRefundBadge ? <RefundedBadge />
                          : groupChanged && status !== "SHIPPED" ? <span>Check order status</span>
                          : <StatusBadge status={status} preparationOnly={preparationOnly} />}
                        {o.sellerNotesPresent && (
                          <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
                            Notes
                          </span>
                        )}
                      </div>
                      <div className="text-neutral-500">
                        <LocalDate date={o.createdAt} />
                        {/* The badge already says Fully refunded; don't repeat it. */}
                        {!showRefundBadge && ` · ${paymentLabel}`}
                      </div>
                      {status === "PENDING" && paymentState === "PARTIALLY_REFUNDED" && !pickupTitle && (
                        <p className="mt-1 max-w-sm text-sm text-neutral-700">
                          Open the order to check for holds.
                        </p>
                      )}
                      <div className="text-xs text-neutral-500">
                        Buyer: {sellerFacingOrderBuyerLabel(o, "Deleted user", "Name unavailable")}
                      </div>
                      {shipBy && (
                        <div className={`text-xs font-medium ${shipLate ? "text-red-700" : "text-neutral-700"}`}>
                          {preparationOnly
                            ? (shipLate ? "Preparation was due " : "Ready by ")
                            : (shipLate ? "Late: was due " : "Ship by ")}
                          <LocalDate date={shipBy} />
                        </div>
                      )}
                    </div>
                    <div className="text-sm font-semibold">
                      {fmtMoney(orderTotal, currency)}
                    </div>
                  </div>

                  <ul className="divide-y divide-neutral-100">
                    {myItems.map((it) => {
                      const img = it.imageUrl;
                      return (
                        <li key={it.id} className="flex items-center gap-3 px-4 py-3">
                          {img ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={img} alt="" className="h-16 w-16 rounded-lg object-cover" />
                          ) : (
                            <div className="h-16 w-16 rounded-lg bg-neutral-100" />
                          )}
                          <div className="min-w-0 flex-1">
                            <Link
                              href={`/dashboard/sales/${o.id}`}
                              className="block truncate text-sm font-medium hover:underline"
                            >
                              {it.title}
                            </Link>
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
                      <span className={refundProcessing ? "text-amber-700" : "text-red-600"}>
                        {refundProcessing ? paymentLabel : "Refund issued"}
                      </span>
                      <span className={refundProcessing ? "text-amber-700" : "text-red-600"}>
                        {refundProcessing ? "" : "-"}{fmtMoney(refundAmountCents!, currency)}
                      </span>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {/* Pagination */}
          {(staleGroups || (historyCursor && !showCounts)) && (
            <p className="text-sm text-neutral-600">
              {staleGroups ? "Order statuses and filters don’t match. Reload before shipping or arranging pickup."
                : "This page no longer matches the order count."}{" "}
              {historyCursor?.direction === "older" && previousHref && previousHref !== salesHref(group) && (
                <Link href={previousHref} className="mr-4 underline">Previous</Link>
              )}
              {staleGroups ? (
                <>
                  <a href={salesHref("ALL")} className="underline">Reload all orders</a>
                  {group !== "ON_HOLD" && cards.some(card => card.refundHold) && (
                    <Link href={salesHref("ON_HOLD")} prefetch={false} className="ml-4 underline">View orders on hold</Link>
                  )}
                </>
              ) : (
                <Link href={salesHref(group)} className="underline">View the latest orders</Link>
              )}
            </p>
          )}
          {showCounts && <div className="flex items-center justify-between text-sm text-neutral-500">
            <span>
              {groupTotal} order{groupTotal !== 1 ? "s" : ""} · Page {page} of {totalPages}
            </span>
            <div className="flex gap-2">
              {previousHref ? (
                <Link
                  href={previousHref}
                  className="btn btn-secondary btn-sm pointer-coarse:min-h-11"
                >
                  Previous
                </Link>
              ) : (
                <span className="inline-flex items-center rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-sm font-medium text-neutral-300 cursor-not-allowed pointer-coarse:min-h-11">
                  Previous
                </span>
              )}
              {nextHref ? (
                <Link
                  href={nextHref}
                  className="btn btn-secondary btn-sm pointer-coarse:min-h-11"
                >
                  Next
                </Link>
              ) : (
                <span className="inline-flex items-center rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-sm font-medium text-neutral-300 cursor-not-allowed pointer-coarse:min-h-11">
                  Next
                </span>
              )}
            </div>
          </div>}
        </>
      )}
    </main>
  );
}
