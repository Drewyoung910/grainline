import { PACKAGE_FULFILLMENT } from "@/lib/shipping-token";
import LocalDate from "@/components/LocalDate";
import { notFound } from "next/navigation";
import Link from "next/link";
import { orderTotalCents, staffTotalWarning } from "@/lib/orderTotals";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import AdminPinGate from "@/components/AdminPinGate";
import { fulfillmentStatusLabel } from "@/lib/fulfillmentLabels";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { readStaffOrderPage } from "@/lib/orderStaffReadAuthority";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { ChevronRight } from "@/components/icons";
import { publicSellerPath } from "@/lib/publicPaths";

const PAGE_SIZE = 25;

function fmtMoney(cents: number | null | undefined, currency = DEFAULT_CURRENCY) {
  if (cents == null) return "—";
  return formatCurrencyCents(cents, currency);
}

export default async function AllOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; filter?: string }>;
}) {
  const staff = await requireAdminPageAccess();
  if (!staff) return <AdminPinGate />;
  const { page: pageParam, filter } = await searchParams;
  const labels = filter === "labels";
  if (labels && PACKAGE_FULFILLMENT !== true) notFound();
  const pageHref = (page: number) => `?${labels ? "filter=labels&" : ""}page=${page}`;
  const requestedPage = parseBoundedPositiveIntParam(pageParam, 1, 1000);

  const result = await readStaffOrderPage(
    staff.id,
    labels ? "LABEL_REVIEW" : "ALL",
    requestedPage,
    PAGE_SIZE,
    getOrderStaffReadClient(),
  );
  if (!result) notFound();
  const { totalCount: total, safePage, orders } = result;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div>
      <h1 className="mb-1 font-display text-2xl font-semibold">{labels ? "Label review" : "All Orders"}</h1>
      {PACKAGE_FULFILLMENT === true && (
        <Link href={labels ? "/admin/orders" : "/admin/orders?filter=labels"} className="text-sm underline underline-offset-4">
          {labels ? "View all orders" : "Review label purchases and costs"}
        </Link>
      )}
      {labels && (
        <p className="my-3 max-w-prose text-sm">
          This list updates when you reload. The hourly report may show an earlier count.
          For a purchase, ask support to confirm the carrier outcome before anyone buys another label. For a cost review, check the postage deduction.
        </p>
      )}
      <p className="text-sm text-neutral-500 mb-6">{total} orders total</p>

      {total === 0 ? (
        <div className="card-section px-6 py-16 text-center text-neutral-500">
          {labels ? "No label purchases or costs need review." : "No orders yet"}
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
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500 text-right">Quoted Ship</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500 text-right">Actual Ship</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Status</th>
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
                  const warning = staffTotalWarning(order);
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
                            #{order.id.slice(-8)}
                          </span>
                          {labels && order.labelReview && (
                            <span className="text-xs font-medium">
                              {order.labelReview === "purchase" ? "Check purchase" : "Check cost"}
                            </span>
                          )}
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
                        {order.chargedTotalCents == null && !order.itemsSubtotalCents ? (
                          <span className="text-xs text-neutral-600">See details</span>
                        ) : (
                          <>
                            {fmtMoney(rowTotal, order.currency)}
                            {order.chargedTotalCents == null && <div className="text-xs text-neutral-600">Calculated</div>}
                          </>
                        )}
                        {warning && <div className="text-xs text-amber-900">{warning}</div>}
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
                          href={`/admin/orders/${order.id}${labels ? `?labelPage=${safePage}` : ""}`}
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
          <div className="mt-4 flex flex-col items-center gap-3 text-sm text-neutral-500 sm:flex-row sm:justify-between">
            <span className="text-center sm:text-left">
              {total} order{total !== 1 ? "s" : ""} · Page {safePage} of {totalPages}
            </span>
            <div className="flex gap-2">
              {safePage > 1 ? (
                <Link
                  href={pageHref(safePage - 1)}
                  className="btn btn-secondary btn-sm"
                >
                  Previous
                </Link>
              ) : (
                <span className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-sm font-medium text-neutral-300 cursor-not-allowed">
                  Previous
                </span>
              )}
              {safePage < totalPages ? (
                <Link
                  href={pageHref(safePage + 1)}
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
          </div>
        </>
      )}
    </div>
  );
}
