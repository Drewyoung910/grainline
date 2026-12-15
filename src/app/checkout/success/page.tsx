// src/app/checkout/success/page.tsx
import Link from "next/link";
import { redirect } from "next/navigation";
import { setTimeout as delay } from "node:timers/promises";
import { stripe } from "@/lib/stripe";
import LocalDate from "@/components/LocalDate";
import CartCountRefresh from "./CartCountRefresh";
import ProcessingRefresh from "./ProcessingRefresh";
import { ensureUserForPage } from "@/lib/pageAuth";
import { checkCheckoutSessionGroup, checkoutReceiptSessionGroups, checkoutSuccessParams, checkoutSuccessSessionIds } from "@/lib/checkoutSuccessState";
import { publicListingPath } from "@/lib/publicPaths";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { orderTotalCents as calculateOrderTotalCents } from "@/lib/orderTotals";
import { readBuyerCheckoutReceipts } from "@/lib/orderCheckoutReceiptAuthority";
import { checkoutReceiptRatelimit, safeRateLimitOpen } from "@/lib/ratelimit";
import type { OrderCheckoutReceipt } from "@/lib/orderCheckoutReceiptState";
import type { Metadata } from "next";

export const metadata: Metadata = { robots: { index: false, follow: false } };

export const dynamic = "force-dynamic";
export const revalidate = 0;

function fmtMoney(cents: number, currency = DEFAULT_CURRENCY) {
  return formatCurrencyCents(cents, currency);
}

function ReceiptLines({
  order,
  includeTotal,
}: {
  order: OrderCheckoutReceipt;
  includeTotal: boolean;
}) {
  const orderCurrency = order.currency || DEFAULT_CURRENCY;
  const orderTotalCents = calculateOrderTotalCents(order, {
    itemsSubtotalCents: order.itemsSubtotalCents,
  });
  return (
    <>
      <ul className="divide-y divide-neutral-100">
        {order.items.map((item) => {
          const image = item.snapshot.imageUrls[0];
          return (
            <li key={item.id} className="flex items-center gap-3 px-4 py-3">
              {image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={image} alt="" className="h-16 w-16 rounded border object-cover" />
              ) : (
                <div className="h-16 w-16 rounded border bg-neutral-100" />
              )}
              <div className="min-w-0 flex-1">
                {item.listingLinkAvailable ? (
                  <Link
                    href={publicListingPath(item.listingId, item.snapshot.title)}
                    className="block truncate text-sm font-medium hover:underline"
                  >
                    {item.snapshot.title}
                  </Link>
                ) : (
                  <div className="truncate text-sm font-medium">{item.snapshot.title}</div>
                )}
                <div className="text-xs text-neutral-500">
                  Maker: {item.snapshot.sellerName}
                </div>
                {item.selectedVariants && item.selectedVariants.length > 0 && (
                  <div className="text-xs text-neutral-500">
                    {item.selectedVariants.map((v) => `${v.groupName}: ${v.optionLabel}`).join(" · ")}
                  </div>
                )}
                <div className="mt-1 text-sm text-neutral-700">
                  {fmtMoney(item.priceCents, orderCurrency)} × {item.quantity}
                </div>
              </div>
              <div className="text-sm font-medium">
                {fmtMoney(item.priceCents * item.quantity, orderCurrency)}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="space-y-1 border-t border-neutral-100 px-4 py-3">
        <div className="flex items-center justify-between text-sm">
          <div className="text-neutral-600">Items subtotal</div>
          <div className="font-medium">{fmtMoney(order.itemsSubtotalCents, orderCurrency)}</div>
        </div>
        <div className="flex items-center justify-between text-sm">
          <div className="text-neutral-600">
            Shipping{order.shippingTitle ? ` · ${order.shippingTitle}` : ""}
          </div>
          <div className="font-medium">{fmtMoney(order.shippingAmountCents, orderCurrency)}</div>
        </div>
        <div className="flex items-center justify-between text-sm">
          <div className="text-neutral-600">Tax</div>
          <div className="font-medium">{fmtMoney(order.taxAmountCents, orderCurrency)}</div>
        </div>
        {(order.giftWrappingPriceCents ?? 0) > 0 && (
          <div className="flex items-center justify-between text-sm">
            <div className="text-neutral-600">Gift wrapping</div>
            <div className="font-medium">
              {fmtMoney(order.giftWrappingPriceCents ?? 0, orderCurrency)}
            </div>
          </div>
        )}
        {includeTotal ? (
          <>
            <hr className="my-1" />
            <div className="flex items-center justify-between text-base">
              <div className="text-neutral-800">Total charged</div>
              <div className="font-semibold">{fmtMoney(orderTotalCents, orderCurrency)}</div>
            </div>
          </>
        ) : null}
      </div>
    </>
  );
}

function retrieveSession(id: string) {
  return stripe.checkout.sessions.retrieve(id, {}, { timeout: 5000, maxNetworkRetries: 0 });
}

export default async function CheckoutSuccessPage({
  searchParams,
}: {
  searchParams: Promise<{ session_id?: string | string[]; session_ids?: string | string[] }>;
}) {
  const { sessionId, sessionIds: rawSessionIds } = checkoutSuccessParams(await searchParams);
  if (!sessionId) redirect("/cart");
  const { sessionIds: requestedSessionIds, truncatedCount } = checkoutSuccessSessionIds({
    sessionId,
    sessionIds: rawSessionIds,
  });

  // Signing in comes back to the whole group, not just the primary session.
  const others = requestedSessionIds.filter((id) => id !== sessionId);
  const me = await ensureUserForPage(
    `/checkout/success?session_id=${encodeURIComponent(sessionId)}${
      others.length > 0 ? `&session_ids=${encodeURIComponent(others.join(","))}` : ""
    }`,
  );

  const s = await retrieveSession(sessionId).catch(() => null);
  if (!s || s.id !== sessionId) return <PaymentProcessing orderCount={0} />;
  const sessionMetadata = (s.metadata ?? {}) as Record<string, string | undefined>;
  if (!sessionMetadata.buyerId || sessionMetadata.buyerId !== me.id) redirect("/cart");
  if (s.payment_status !== "paid") {
    if (s.payment_status === "unpaid" && (s.status === "open" || s.status === "expired")) {
      redirect("/cart");
    }
    return <PaymentProcessing orderCount={0} />;
  }

  // The other session IDs come from the address, so keep only the ones
  // Stripe says belong to this same checkout: one buyer, one checkout group.
  // Without this, a hand-built link could group unrelated past orders into
  // one "N orders paid" total.
  const primaryGroupId = sessionMetadata.checkoutGroupId ?? null;
  // Three outcomes per extra session: confirmed same checkout (its order
  // counts in this receipt), confirmed elsewhere (dropped), or unknown
  // because Stripe couldn't be asked. Unknown sessions never add an order to
  // the paid total (the receipt read only knows the buyer, not the group);
  // they show as still confirming, and the page keeps checking.
  const groupCheckAllowed = others.length === 0 || (
    await safeRateLimitOpen(
      checkoutReceiptRatelimit,
      `checkout-success-group:${me.id}`,
    )
  ).success;
  const checked = others.length > 0 && primaryGroupId && groupCheckAllowed
    ? await checkCheckoutSessionGroup({
        sessionIds: others,
        buyerId: me.id,
        checkoutGroupId: primaryGroupId,
        retrieveMetadata: async (id) => {
          const other = await retrieveSession(id);
          if (other.id !== id) throw new Error("Unconfirmed checkout identity");
          if (other.metadata?.buyerId !== me.id || other.metadata.checkoutGroupId !== primaryGroupId) return {};
          if (other.payment_status !== "paid") throw new Error("Unconfirmed group payment");
          return (other.metadata ?? {}) as Record<string, string | undefined>;
        },
      })
    : groupCheckAllowed
      ? []
      : others.map((id) => ({ id, status: "unknown" as const }));
  const { sessionIds, unconfirmedCount } = checkoutReceiptSessionGroups(sessionId, checked);

  // A cart checkout with several makers reads the whole group; a single
  // checkout reads its one session.
  const readRequestedReceipts = () =>
    sessionIds.length > 1
      ? readBuyerCheckoutReceipts(me.id, sessionIds)
      : readBuyerCheckoutReceipts(me.id, [sessionId]);
  let requestedOrders = await readRequestedReceipts();
  if (requestedOrders.length === 0) {
    // The webhook is the only order writer. The success page
    // waits briefly before one bounded retry after Stripe verifies
    // this paid session belongs to the signed-in buyer. The retry reads the
    // same group, so a late webhook still shows every maker's receipt and
    // the right count of orders still being recorded.
    await delay(250);
    requestedOrders = await readRequestedReceipts();
  }

  if (sessionIds.length > 1 || unconfirmedCount > 0 || truncatedCount > 0) {
    const orders = requestedOrders;

    if (orders.length > 0) {
      const currencies = [...new Set(orders.map((order) => order.currency || DEFAULT_CURRENCY))];
      const currency = currencies[0] ?? DEFAULT_CURRENCY;
      const totalChargedCents = orders.reduce(
        (sum, order) => sum + calculateOrderTotalCents(order),
        0,
      );
      const pendingCount = Math.max(0, sessionIds.length - orders.length);
      const hasMixedCurrencies = currencies.length > 1;

      return (
        <main className="mx-auto max-w-3xl p-4 pb-10 sm:p-8 space-y-6">
          <CartCountRefresh />
          <header className="space-y-1">
            <h1 className="font-display text-2xl font-semibold">Thanks for buying handmade.</h1>
            <p className="text-neutral-600 text-sm">
              {orders.length} {orders.length === 1 ? "order has" : "orders have"} been paid. We&apos;ll
              email you when each one is on its way or ready for pickup.
            </p>
          </header>

          {(pendingCount > 0 || unconfirmedCount > 0) && (
            <div className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
              {/* Keeps looking while the rest are recorded. */}
              <ProcessingRefresh />
              {pendingCount > 0 && <p>{pendingCount} {pendingCount === 1 ? "order is" : "orders are"} still being processed and will appear here shortly.</p>}
              {unconfirmedCount > 0 && <p>We couldn’t confirm {unconfirmedCount === 1 ? "another checkout session" : `${unconfirmedCount} other checkout sessions`} yet. Only confirmed receipts are included below. Check your orders before paying again.</p>}
              <Link href="/dashboard/orders" className="underline underline-offset-4">See your orders</Link>
            </div>
          )}
          {truncatedCount > 0 && (
            <div className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
              {truncatedCount} additional checkout {truncatedCount === 1 ? "session was" : "sessions were"} omitted from this receipt view. Check your orders for the full list.
            </div>
          )}

          <section className="card-section">
            <div className="flex items-center justify-between border-b border-neutral-100 px-4 py-3">
              <div className="text-sm">
                <div className="font-medium">Receipts</div>
                <div className="text-xs text-neutral-500">
                  Buyer: {orders[0]?.buyerLabel ?? "Guest"}
                </div>
              </div>
              <div className="text-sm font-semibold">
                {hasMixedCurrencies ? `${orders.length} receipts` : fmtMoney(totalChargedCents, currency)}
              </div>
            </div>

            <div className="divide-y divide-neutral-100">
              {orders.map((order) => {
                const orderCurrency = order.currency || currency;
                const orderTotalCents = calculateOrderTotalCents(order);

                return (
                  <div key={order.id}>
                    <div className="flex items-center justify-between bg-neutral-50 px-4 py-3 text-sm">
                      <div>
                        <div className="font-medium">Order #{order.id.slice(-8)}</div>
                        <div className="text-neutral-500"><LocalDate date={order.createdAt} /></div>
                      </div>
                      <div className="font-semibold">{fmtMoney(orderTotalCents, orderCurrency)}</div>
                    </div>
                    <ReceiptLines order={order} includeTotal={false} />
                  </div>
                );
              })}
            </div>
          </section>

          <div className="flex flex-wrap gap-3">
            <Link href="/dashboard/orders" className="btn btn-primary">View my orders</Link>
            <Link href="/browse" className="btn btn-secondary">Keep shopping</Link>
          </div>
        </main>
      );
    }

    return <PaymentProcessing orderCount={sessionIds.length} />;
  }

  const order = requestedOrders[0] ?? null;

  if (!order) {
    return <PaymentProcessing orderCount={1} />;
  }

  const currency = order.currency || DEFAULT_CURRENCY;
  const totalChargedCents = calculateOrderTotalCents(order);

  return (
    <main className="mx-auto max-w-3xl p-4 pb-10 sm:p-8 space-y-6">
      <CartCountRefresh />
      <header className="space-y-1">
        <h1 className="font-display text-2xl font-semibold">Thanks for buying handmade.</h1>
        <p className="text-neutral-600 text-sm">
          Order <span className="font-mono">#{order.id.slice(-8)}</span>{" "}
          has been paid. We&apos;ll email you when it&apos;s on its way or ready
          for pickup.
        </p>
      </header>

      <section className="card-section">
        <div className="flex items-center justify-between border-b border-neutral-100 px-4 py-3">
          <div className="text-sm">
            <div className="font-medium">Receipt</div>
            <div className="text-neutral-500"><LocalDate date={order.createdAt} /></div>
            <div className="text-xs text-neutral-500">Buyer: {order.buyerLabel ?? "Guest"}</div>
          </div>
          <div className="text-sm font-semibold">{fmtMoney(totalChargedCents, currency)}</div>
        </div>
        <ReceiptLines order={order} includeTotal />
      </section>

      <div className="flex flex-wrap gap-3">
        <Link href="/dashboard/orders" className="btn btn-primary">View my orders</Link>
        <Link href="/browse" className="btn btn-secondary">Keep shopping</Link>
      </div>
    </main>
  );
}

// Zero means we cannot confirm payment. Never send the buyer back to pay
// again or notify the cart of a purchase in that state.
function PaymentProcessing({ orderCount }: { orderCount: number }) {
  const confirmed = orderCount > 0;
  return (
    <main className="mx-auto max-w-3xl p-4 pb-10 sm:p-8 space-y-6">
      <header className="space-y-1">
        <h1 className="font-display text-2xl font-semibold">
          {confirmed ? "Payment successful!" : "We couldn’t confirm your payment yet"}
        </h1>
        <p className="text-neutral-600 text-sm">
          {confirmed && (orderCount > 1
            ? `Your ${orderCount} orders are being processed. `
            : "Your order is being processed. ")}
          Please don’t pay again. Check your orders or contact support if your receipt doesn’t appear.
        </p>
      </header>
      <div className="flex flex-wrap gap-3">
        <ProcessingRefresh automatic={confirmed} />
        <Link href="/dashboard/orders" className="btn btn-primary">View my orders</Link>
        <Link href="/support" className="btn btn-secondary">Contact support</Link>
      </div>
    </main>
  );
}
