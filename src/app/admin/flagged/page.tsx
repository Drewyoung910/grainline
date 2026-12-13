import { notFound } from "next/navigation";
import Link from "next/link";
import { publicSellerPath } from "@/lib/publicPaths";
import { orderTotalCents, staffTotalWarning } from "@/lib/orderTotals";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import AdminPinGate from "@/components/AdminPinGate";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { readStaffOrderPage } from "@/lib/orderStaffReadAuthority";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { ChevronRight } from "@/components/icons";

const PAGE_SIZE = 25;

function fmtMoney(cents: number | null | undefined, currency = DEFAULT_CURRENCY) {
  if (cents == null) return "—";
  return formatCurrencyCents(cents, currency);
}

// Notes written by the payment code say "8335 cents"; staff read dollars.
function readableReviewNote(note: string, currency?: string | null) {
  return note.replace(/\b(\d{1,9}) cents\b/gu, (_match, cents: string) => fmtMoney(Number(cents), currency ?? undefined));
}

export default async function FlaggedOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const staff = await requireAdminPageAccess();
  if (!staff) return <AdminPinGate />;
  const { page: pageParam } = await searchParams;
  const requestedPage = parseBoundedPositiveIntParam(pageParam, 1, 1000);

  const result = await readStaffOrderPage(
    staff.id,
    "REVIEW_NEEDED",
    requestedPage,
    PAGE_SIZE,
    getOrderStaffReadClient(),
  );
  if (!result) notFound();
  const { totalCount: total, safePage, orders } = result;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div>
      <h1 className="mb-1 font-display text-2xl font-semibold">Orders Needing Review</h1>
      <p className="text-sm text-neutral-500 mb-6">
        Orders that need staff reconciliation after payment, shipping, refund, dispute, or checkout review events.
      </p>

      {total === 0 ? (
        <div className="card-section px-6 py-16 text-center text-neutral-500">
          No orders needing review
        </div>
      ) : (
        <>
          <div className="relative rounded-xl border border-neutral-200 bg-white overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Orders needing staff reconciliation</caption>
              <thead className="border-b border-neutral-100 bg-neutral-50 text-left">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Order</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Buyer</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Seller</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500 text-right">Total</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500 text-right">Shipping</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Reason</th>
                  <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {orders.map((order) => {
                  const total = orderTotalCents({
                    chargedTotalCents: order.chargedTotalCents,
                    itemsSubtotalCents: order.itemsSubtotalCents,
                    shippingAmountCents: order.shippingAmountCents,
                    taxAmountCents: order.taxAmountCents,
                    giftWrappingPriceCents: order.giftWrappingPriceCents,
                  });
                  const warning = staffTotalWarning(order);
                  const itemSummary = order.items
                    .slice(0, 3)
                    .map((item) => `${item.quantity}× ${item.title}`)
                    .join(", ");
                  const remainingItems = Math.max(0, order.itemCount - 3);
                  const buyer = order.buyerLabel;
                  return (
                    <tr key={order.id} className="hover:bg-neutral-50">
                      <td className="px-4 py-3 font-mono text-xs text-neutral-500">
                        #{order.id.slice(-8)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-neutral-800">{buyer}</div>
                        {order.buyerEmail && order.buyerEmail !== buyer && (
                          <div className="text-xs text-neutral-500">{order.buyerEmail}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-neutral-700">
                        <div className="font-medium">
                          {order.sellerProfileId ? <Link href={publicSellerPath(order.sellerProfileId, order.sellerLabel)} className="underline-offset-4 hover:underline">{order.sellerLabel}</Link> : order.sellerLabel}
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
                            {fmtMoney(total, order.currency)}
                            {order.chargedTotalCents == null && <div className="text-xs text-neutral-600">Calculated</div>}
                          </>
                        )}
                        {warning && <div className="text-xs text-amber-900">{warning}</div>}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        {fmtMoney(order.shippingAmountCents, order.currency)}
                        {/* The quote matters only when it differs from what was charged. */}
                        {order.quotedShippingAmountCents != null
                          && order.quotedShippingAmountCents !== order.shippingAmountCents && (
                          <div className="text-xs text-amber-700">quoted {fmtMoney(order.quotedShippingAmountCents, order.currency)}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-neutral-600 max-w-xs">
                        <span className="line-clamp-2">{order.reviewNote ? readableReviewNote(order.reviewNote, order.currency) : "—"}</span>
                      </td>
                      <td className="sticky right-0 bg-white px-4 py-3 shadow-[-1px_0_0_#e5e5e5]">
                        <Link
                          href={`/admin/orders/${order.id}`}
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
              {total} order{total !== 1 ? "s" : ""} needing review · Page {safePage} of {totalPages}
            </span>
            <div className="flex gap-2">
              {safePage > 1 ? (
                <Link
                  href={`?page=${safePage - 1}`}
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
                  href={`?page=${safePage + 1}`}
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
