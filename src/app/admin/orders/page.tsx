import LocalDate from "@/components/LocalDate";
import { notFound } from "next/navigation";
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

function fmtMoney(cents: number | null | undefined, currency = DEFAULT_CURRENCY) {
  if (cents == null) return "—";
  return formatCurrencyCents(cents, currency);
}

export default async function AllOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[]; orderId?: string | string[] }>;
}) {
  const staff = await requireAdminPageAccess();
  if (!staff) return <AdminPinGate />;
  const { page: pageParam, orderId } = await searchParams;
  const requestedPage = parseBoundedPositiveIntParam(pageParam, 1, 1000);
  const submitted = typeof orderId === "string" ? orderId.trim() : "";
  const reference = submitted.replace(/^#/, "");
  const searching = Array.isArray(orderId) || submitted !== "";
  // The queue displays an eight-character suffix. Only a full ID can use
  // the exact staff reader without guessing which order the person meant.
  const valid = /^[A-Za-z0-9][A-Za-z0-9._:-]{8,190}$/.test(reference);
  const heading = (page: number) => (
    <>
      <h1 className="mb-4 font-display text-2xl font-semibold">All Orders</h1>
      <form action="/admin/orders" method="get" role="search" className="mb-5">
        <input type="hidden" name="page" value={page} />
        <label htmlFor="order-lookup" className="block text-sm font-medium">Full order ID</label>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <input
            id="order-lookup"
            name="orderId"
            type="search"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-describedby="order-lookup-hint"
            className="min-w-0 flex-1 basis-52 rounded-lg border border-neutral-300 px-3 py-2 text-base sm:text-sm"
            defaultValue={valid ? reference : ""}
            pattern={String.raw`\s*#?[A-Za-z0-9][A-Za-z0-9._:\-]{8,190}\s*`}
            title="Enter the full order ID from a Case or support request."
            required
          />
          <button className="btn btn-primary" type="submit">Find order</button>
          {searching && <Link className="btn btn-secondary" href={`/admin/orders?page=${page}`}>Clear</Link>}
        </div>
        <p className="mt-1 text-xs text-neutral-600" id="order-lookup-hint">
          Copy the full ID from a Case or support request. The table shows only the last eight characters.
        </p>
      </form>
    </>
  );

  if (searching) {
    const order = valid
      ? await readStaffOrderDetail(staff.id, reference, getOrderStaffReadClient())
      : null;
    return (
      <div>
        {heading(requestedPage)}
        {!valid ? (
          <p role="alert">Enter the full order ID from a Case or support request.</p>
        ) : order?.id === reference ? (
          <Link
            href={`/admin/orders/${encodeURIComponent(reference)}?orderPage=${requestedPage}`}
            prefetch={false}
            className="font-medium underline underline-offset-4"
          >
            View order #{reference.slice(-8)}
          </Link>
        ) : (
          <p role="status">No order found. Check the full order ID and try again.</p>
        )}
      </div>
    );
  }

  const result = await readStaffOrderPage(
    staff.id,
    "ALL",
    requestedPage,
    PAGE_SIZE,
    getOrderStaffReadClient(),
  );
  if (!result) notFound();
  const { totalCount: total, safePage, orders } = result;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div>
      {heading(safePage)}
      <p className="text-sm text-neutral-500 mb-6">{total} orders total</p>

      {total === 0 ? (
        <div className="card-section px-6 py-16 text-center text-neutral-500">
          No orders yet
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
                            #{order.id.slice(-8)}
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
                          href={`/admin/orders/${encodeURIComponent(order.id)}?orderPage=${safePage}`}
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
