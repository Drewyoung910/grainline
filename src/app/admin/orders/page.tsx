import { orderNumber } from "@/lib/orderNumber";
import LocalDate from "@/components/LocalDate";
import { auth } from "@clerk/nextjs/server";
import { notFound, redirect } from "next/navigation";
import { adminActionRatelimit, safeRateLimit } from "@/lib/ratelimit";
import OrderLookup, { type OrderLookupResult } from "./OrderLookup";
import Link from "next/link";
import { orderTotalCents } from "@/lib/orderTotals";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import AdminPinGate from "@/components/AdminPinGate";
import { fulfillmentStatusLabel } from "@/lib/fulfillmentLabels";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { readStaffOrderDetail, readStaffOrderPage } from "@/lib/orderStaffReadAuthority";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { ChevronRight } from "@/components/icons";
import { publicSellerPath } from "@/lib/publicPaths";

const PAGE_SIZE = 25;

function orderReference(value: unknown) {
  const id = typeof value === "string" && value.length <= 256 ? value.trim().replace(/^#/, "") : "";
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{8,190}$/.test(id) ? id : null;
}

function fmtMoney(cents: number | null | undefined, currency = DEFAULT_CURRENCY) {
  if (cents == null) return "—";
  return formatCurrencyCents(cents, currency);
}

export default async function AllOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[]; orderId?: string | string[]; filter?: string | string[] }>;
}) {
  const staff = await requireAdminPageAccess();
  if (!staff) return <AdminPinGate />;
  const { page: pageParam, orderId, filter } = await searchParams;
  const review = filter === "review";
  if (filter !== undefined && (!review || orderId !== undefined)) notFound();
  const requestedPage = parseBoundedPositiveIntParam(pageParam, 1, 1000);
  // Old bookmarked searches may still carry an ID. Never submit another
  // search to that URL, and do not fetch the whole queue to restore one match.
  if (orderId !== undefined) {
    const id = orderReference(orderId);
    if (!id) redirect(`/admin/orders?page=${requestedPage}`);
    const order = await readStaffOrderDetail(staff.id, id, getOrderStaffReadClient());
    return (
      <div>
        <h1 className="mb-4 font-display text-2xl font-semibold">All Orders</h1>
        {order?.id === id ? (
          <Link
            href={`/admin/orders/${encodeURIComponent(id)}?orderPage=${requestedPage}`}
            prefetch={false}
            className="font-medium underline underline-offset-4"
          >
            View order #{orderNumber(id)}
          </Link>
        ) : (
          <p role="status">No order found. Check the full order ID and try again.</p>
        )}
        <p className="mt-4">
          <Link href={`/admin/orders?page=${requestedPage}`} prefetch={false} className="btn btn-secondary">
            Back to orders
          </Link>
        </p>
      </div>
    );
  }

  const result = await readStaffOrderPage(
    staff.id,
    review ? "REVIEW_NEEDED" : "ALL",
    requestedPage,
    PAGE_SIZE,
    getOrderStaffReadClient(),
  );
  if (!result) notFound();
  const { totalCount: total, safePage, orders } = result;
  if (review && (orders.some(order => !order.reviewNeeded) || (total > 0 && !orders.length))) {
    throw new Error("Order review queue is inconsistent");
  }
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const lastPage = Math.min(1000, totalPages);

  const staffId = staff.id;
  const staffRole = staff.role;
  async function findOrder(_previous: OrderLookupResult, data: FormData): Promise<OrderLookupResult> {
    "use server";
    const { userId } = await auth();
    if (!userId) redirect("/");
    const { success } = await safeRateLimit(adminActionRatelimit, userId);
    if (!success) return "unavailable";
    const viewer = await requireAdminPageAccess();
    if (!viewer || viewer.id !== staffId || viewer.role !== staffRole) {
      redirect(`/admin/orders?page=${safePage}`);
    }

    if (data.get("clear") === "yes") return null;
    const values = data.getAll("orderId");
    const id = values.length === 1 ? orderReference(values[0]) : null;
    if (!id) return "invalid";

    try {
      const order = await readStaffOrderDetail(viewer.id, id, getOrderStaffReadClient());
      // Keep buyer and payment data on the separately guarded detail page.
      return order?.id === id ? { id } : "missing";
    } catch {
      return "unavailable";
    }
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="font-display text-2xl font-semibold">
          {review ? "Orders needing review" : "All Orders"}
        </h1>
        <Link
          href={review ? "/admin/orders" : "/admin/orders?filter=review"}
          prefetch={false}
          className="text-sm font-medium underline underline-offset-4"
        >
          {review ? "Show all orders and search by ID" : "Show only orders needing review"}
        </Link>
      </div>
      {review ? (
        <p className="mb-3 max-w-2xl text-sm text-neutral-600">
          This queue includes all review reasons. It can include orders flagged by refund evidence and may miss other open refunds.{" "}
          <Link href="/admin/flagged" prefetch={false} className="underline underline-offset-4">
            See review reasons
          </Link>
        </p>
      ) : (
        <OrderLookup key={`${staffId}:${staffRole}:${safePage}`} page={safePage} findAction={findOrder} />
      )}
      {totalPages > lastPage && (
        <p className="mb-2 text-sm text-amber-900">
          This list shows the newest {(lastPage * PAGE_SIZE).toLocaleString("en-US")} orders. {review ? "Search all orders by ID for an older order." : "Use the full ID to find an older order."}
        </p>
      )}
      <p className="text-sm text-neutral-500 mb-6">{total} orders total</p>

      {total === 0 ? (
        <div className="card-section px-6 py-16 text-center text-neutral-500">
          {review ? "No orders currently need review." : "No orders yet"}
        </div>
      ) : (
        <>
          <div className="relative rounded-xl border border-neutral-200 bg-white overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Admin order list</caption>
              <thead className="border-b border-neutral-100 bg-neutral-50 text-left">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Order</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Date</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Buyer</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Seller</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500 text-right">Total</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500 text-right">Shipping quote</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500 text-right">Buyer shipping</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Fulfillment</th>
                  <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {orders.map((order) => {
                  const rowTotal = orderTotalCents({
                    chargedTotalCents: order.chargedTotalCents,
                    itemsSubtotalCents: order.itemsSubtotalCents,
                    shippingAmountCents: order.shippingAmountCents,
                    taxAmountCents: order.taxAmountCents,
                    giftWrappingPriceCents: order.giftWrappingPriceCents,
                  });
                  const sellerName = order.sellerLabel;
                  const itemSummary = order.items
                    .slice(0, 3)
                    .map((item) => `${item.quantity}× ${item.title}`)
                    .join(", ");
                  const remainingItems = Math.max(0, order.itemCount - 3);
                  const buyer = order.buyerLabel;
                  const buyerEmail = order.buyerEmail;
                  return (
                    <tr key={order.id} className="hover:bg-neutral-50">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-neutral-500">
                            #{orderNumber(order.id)}
                          </span>
                          {order.reviewNeeded && (
                            <span className="inline-flex items-center rounded-full bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800">
                              Review
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-neutral-500 whitespace-nowrap">
                        <LocalDate date={order.createdAt} dateOnly />
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-neutral-800">{buyer}</div>
                        {buyerEmail && buyerEmail !== buyer && (
                          <div className="text-xs text-neutral-500">{buyerEmail}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-neutral-700">
                        <div className="font-medium">
                          {order.sellerProfileId ? <Link href={publicSellerPath(order.sellerProfileId, sellerName)} className="underline-offset-4 hover:underline">{sellerName}</Link> : sellerName}
                        </div>
                        <div className="mt-0.5 max-w-xs text-xs text-neutral-500">
                          {itemSummary}
                          {remainingItems > 0 ? `, +${remainingItems} more` : ""}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-medium">
                        {fmtMoney(rowTotal, order.currency)}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-neutral-500">
                        {fmtMoney(order.quotedShippingAmountCents, order.currency)}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        {fmtMoney(order.shippingAmountCents, order.currency)}
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-xs text-neutral-500">
                          {fulfillmentStatusLabel(order.fulfillmentStatus)}
                        </span>
                      </td>
                      <td className="sticky right-0 bg-white px-4 py-3 shadow-[-1px_0_0_#e5e5e5]">
                        <Link
                          href={`/admin/orders/${encodeURIComponent(order.id)}?${review ? "reviewPage" : "orderPage"}=${safePage}`}
                          prefetch={false}
                          className="group inline-flex items-center gap-1 py-1.5 font-medium text-[#2C1F1A] hover:underline text-xs whitespace-nowrap"
                        >
                          View
                          <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <nav aria-label="Order pagination" className="mt-4 flex flex-col items-center gap-3 text-sm text-neutral-500 sm:flex-row sm:justify-between">
            <span className="text-center sm:text-left">
              {total} order{total !== 1 ? "s" : ""} · Page {safePage} of {lastPage}
            </span>
            {lastPage > 2 && (
              <form action="/admin/orders" method="get" className="flex items-center gap-2">
                {review && <input type="hidden" name="filter" value="review" />}
                <label htmlFor="order-page">Go to page</label>
                <input
                  id="order-page" name="page" type="number" min={1} max={lastPage} required
                  className="w-20 rounded-lg border border-neutral-300 px-2 py-1 text-base sm:text-sm"
                />
                <button type="submit" className="btn btn-secondary btn-sm">Go</button>
              </form>
            )}
            <div className="flex gap-2">
              {safePage > 1 ? (
                <Link
                  href={`?${review ? "filter=review&" : ""}page=${safePage - 1}`}
                  prefetch={false}
                  className="btn btn-secondary btn-sm"
                >
                  Previous
                </Link>
              ) : (
                <span className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-sm font-medium text-neutral-300 cursor-not-allowed">
                  Previous
                </span>
              )}
              {safePage < lastPage ? (
                <Link
                  href={`?${review ? "filter=review&" : ""}page=${safePage + 1}`}
                  prefetch={false}
                  className="btn btn-secondary btn-sm"
                >
                  Next
                </Link>
              ) : (
                <span className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-sm font-medium text-neutral-300 cursor-not-allowed">
                  Next
                </span>
              )}
            </div>
          </nav>
        </>
      )}
    </div>
  );
}
