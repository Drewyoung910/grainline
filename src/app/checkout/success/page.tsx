// src/app/checkout/success/page.tsx
import Link from "next/link";
import { redirect } from "next/navigation";
import { setTimeout as delay } from "node:timers/promises";
import { stripe } from "@/lib/stripe";
import LocalDate from "@/components/LocalDate";
import CartCountRefresh from "./CartCountRefresh";
import ProcessingRefresh from "./ProcessingRefresh";
import { ensureUserForPage } from "@/lib/pageAuth";
import { checkCheckoutSessionGroup, checkoutReceiptSessionGroups, checkoutSuccessParams, checkoutSuccessSessionIds, isCheckoutSessionId } from "@/lib/checkoutSuccessState";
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
            Shipping{order.shippingTitle ? ` (${order.shippingTitle})` : ""}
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

export default async function CheckoutSuccessPage({
  searchParams,
}: {
  searchParams: Promise<{ session_id?: string | string[]; session_ids?: string | string[] }>;
}) {
  const { sessionId, sessionIds: rawSessionIds } = checkoutSuccessParams(await searchParams);
  if (!isCheckoutSessionId(sessionId)) redirect("/cart");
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

  let s: Awaited<ReturnType<typeof stripe.checkout.sessions.retrieve>>;
  try {
    s = await stripe.checkout.sessions.retrieve(sessionId);
  } catch {
    // A provider timeout is not evidence that the buyer should pay again.
    // Don't expose a receipt or poll unverified session IDs.
    return <PaymentUnconfirmed processing={false} />;
  }

  const sessionMetadata = (s.metadata ?? {}) as Record<string, string | undefined>;
  if (s.id !== sessionId || !sessionMetadata.buyerId || sessionMetadata.buyerId !== me.id) redirect("/cart");
  if (s.payment_status !== "paid") {
    if (s.status === "complete") return <PaymentUnconfirmed processing />;
    redirect("/cart");
  }

  // The other session IDs come from the address, so keep only the ones
  // Stripe says belong to this same checkout: one buyer, one checkout group.
  // Without this, a hand-built link could group unrelated past orders into
  // one "N orders paid" total.
  const primaryGroupId = sessionMetadata.checkoutGroupId ?? null;
  // Three outcomes per extra session: confirmed same checkout (its order
  // counts in this receipt), confirmed elsewhere (dropped), or unconfirmed
  // because payment or lookup is pending. Unknown sessions never add an order to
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
        retrieveSession: (id) => stripe.checkout.sessions.retrieve(id),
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

  if (sessionIds.length > 1 || unconfirmedCount > 0) {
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
              {orders.length} {orders.length === 1 ? "order has" : "orders have"} been paid.
            </p>
          </header>

          {(pendingCount > 0 || unconfirmedCount > 0) && (
            <div className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
              {/* Keeps looking while the rest are recorded. */}
              <ProcessingRefresh />
              {pendingCount > 0 && <p>{pendingCount} {pendingCount === 1 ? "order is" : "orders are"} still being recorded. Please don’t pay again.</p>}
              {unconfirmedCount > 0 && <p>We couldn’t confirm {unconfirmedCount === 1 ? "another checkout session" : `${unconfirmedCount} other checkout sessions`} yet. We’ll check again. The total includes only confirmed receipts.</p>}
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

    return <PaymentProcessing />;
  }

  const order = requestedOrders[0] ?? null;

  if (!order) {
    return <PaymentProcessing />;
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
          has been paid.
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

function PaymentUnconfirmed({ processing }: { processing: boolean }) {
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-4 pb-10 sm:p-8">
      {processing && <ProcessingRefresh recountCart={false} />}
      <h1 className="font-display text-2xl font-semibold">
        {processing ? "Waiting for payment confirmation" : "We couldn’t check your payment"}
      </h1>
      <p className="text-neutral-700">
        {processing ? "We’ll check again for about a minute." : "Refresh this page to check again."}{" "}
        Check your orders before paying again. If you see a charge but no order, contact support.
      </p>
      <div className="flex flex-wrap gap-3">
        <Link href="/dashboard/orders" className="btn btn-primary">View my orders</Link>
        <Link href="/support" className="btn btn-secondary">Contact support</Link>
      </div>
    </main>
  );
}

// Only the primary payment is guaranteed here. Extra links may be unverified.
function PaymentProcessing() {
  return (
    <main className="mx-auto max-w-3xl p-4 pb-10 sm:p-8 space-y-6">
      <ProcessingRefresh />
      <header className="space-y-1">
        <h1 className="font-display text-2xl font-semibold">Payment successful!</h1>
        <p className="text-neutral-600 text-sm">
          We’re waiting for your order to appear. We’ll check for about a minute.
          Please don’t pay again. If the order is still missing, contact support.
        </p>
      </header>
      <div className="flex flex-wrap gap-3">
        <Link href="/dashboard/orders" className="btn btn-primary">View my orders</Link>
        <Link href="/support" className="btn btn-secondary">Contact support</Link>
        <Link href="/browse" className="btn btn-secondary">Keep shopping</Link>
      </div>
    </main>
  );
}
