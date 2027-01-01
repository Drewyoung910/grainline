// src/app/checkout/success/page.tsx
import Link from "next/link";
import { redirect } from "next/navigation";
import { setTimeout as delay } from "node:timers/promises";
import { logServerError } from "@/lib/serverErrorLogger";
import { stripe } from "@/lib/stripe";
import LocalDate from "@/components/LocalDate";
import CartCountRefresh from "./CartCountRefresh";
import ProcessingRefresh from "./ProcessingRefresh";
import { ensureUserForPage } from "@/lib/pageAuth";
import { resumeCheckoutStockReservations } from "@/lib/checkoutStockReservationAuthority";
import { checkoutRecoveryOptions, isCheckoutSessionId, matchesPaymentSession } from "@/lib/checkoutStockReservationRepairState";
import {
  CHECKOUT_SUCCESS_SESSION_LIMIT, checkCheckoutSessionGroup, checkoutReceiptSessionGroups,
  receiptGroupSource, resolveCheckoutReceipt,
} from "@/lib/checkoutSuccessState";
import { extractRouteId, publicListingPath } from "@/lib/publicPaths";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { orderTotalCents as calculateOrderTotalCents } from "@/lib/orderTotals";
import { readBuyerCheckoutReceipts } from "@/lib/orderCheckoutReceiptAuthority";
import { checkoutReceiptRatelimit, safeRateLimitOpen } from "@/lib/ratelimit";
import type { OrderCheckoutReceipt } from "@/lib/orderCheckoutReceiptState";
import type { Metadata } from "next";
import { orderNumber } from "@/lib/orderNumber";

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
      {order.notice && (
        <div className="space-y-1 bg-stone-100 px-4 py-3 text-sm">
          <p className="font-medium">{order.notice}</p>
          <p>Open the order for updates. Please don’t pay again.</p>
        </div>
      )}
      <ul className="divide-y divide-neutral-100">
        {order.items.map((item) => {
          const image = item.snapshot.imageUrls[0];
          return (
            <li key={item.id} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 px-4 py-3 min-[440px]:grid-cols-[auto_minmax(0,1fr)_auto]">
              {image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={image} alt="" className="size-12 rounded border min-[440px]:size-16 object-cover" />
              ) : (
                <div className="size-12 rounded border min-[440px]:size-16 bg-neutral-100" />
              )}
              <div className="wrap-anywhere">
                {item.listingLinkAvailable ? (
                  <a
                    href={publicListingPath(item.listingId)}
                    referrerPolicy="no-referrer"
                    className="block text-sm font-medium underline underline-offset-2"
                  >
                    {item.snapshot.title}
                  </a>
                ) : (
                  <div className="text-sm font-medium">{item.snapshot.title}</div>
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
              <div className="col-start-2 text-right text-sm font-medium tabular-nums min-[440px]:col-auto">
                {fmtMoney(item.priceCents * item.quantity, orderCurrency)}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="space-y-1 border-t border-neutral-100 px-4 py-3 tabular-nums">
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <div className="text-neutral-600">Items subtotal</div>
          <div className="font-medium">{fmtMoney(order.itemsSubtotalCents, orderCurrency)}</div>
        </div>
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <div className="wrap-anywhere text-neutral-600">
            Delivery option{order.shippingTitle ? " · " + order.shippingTitle : ""}
          </div>
          <div className="font-medium">{fmtMoney(order.shippingAmountCents, orderCurrency)}</div>
        </div>
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <div className="text-neutral-600">Tax</div>
          <div className="font-medium">{fmtMoney(order.taxAmountCents, orderCurrency)}</div>
        </div>
        {(order.giftWrappingPriceCents ?? 0) > 0 && (
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <div className="text-neutral-600">Gift wrapping</div>
            <div className="font-medium">
              {fmtMoney(order.giftWrappingPriceCents ?? 0, orderCurrency)}
            </div>
          </div>
        )}
        {includeTotal ? (
          <>
            <hr className="my-1" />
            <div className="flex items-baseline justify-between gap-3 text-base">
              <div className="text-neutral-800">{order.notice ? "Original charge" : "Total charged"}</div>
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
  searchParams: Promise<{ session_id?: string | string[]; session_ids?: string | string[]; partial?: string | string[] }>;
}) {
  const receipt = resolveCheckoutReceipt(await searchParams);
  if (!receipt) redirect("/cart");
  const { sessionId, sessionIds: requestedSessionIds, truncatedCount, partial } = receipt;
  // A single clock survives payment confirmation and the first recorded order.
  const refresh = <ProcessingRefresh key={sessionId} />;
  const retry = <ProcessingRefresh key={sessionId} manualOnly />;

  // Signing in comes back to the whole group, not just the primary session.
  const others = requestedSessionIds.filter((id) => id !== sessionId);
  const me = await ensureUserForPage(receipt.path);
  const receiptNotice = ({
    missingShops = false, showOrderLink = false, recorded = false, coverage = "",
  } = {}) => partial || missingShops ? (
    <p className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
      This may be a partial receipt. {truncatedCount > 0 && (
        <>{truncatedCount} additional checkout {truncatedCount === 1 ? "session was" : "sessions were"} omitted. </>
      )}
      {coverage && <>{coverage}{" "}</>}
      {recorded && "Amounts shown cover only the orders listed here. "}
      {missingShops && "Each maker is paid separately. "}
      {showOrderLink && "Check your orders before paying again. "}
      {showOrderLink && (
        <Link href="/account/orders" prefetch={false} className="underline underline-offset-4">See all orders</Link>
      )}
    </p>
  ) : null;

  // Share a deadline across the primary read and the bounded extra reads.
  const deadline = Date.now() + 10_000;
  const charges = new Map<string, { amount: number | null; currency: string | null; units?: string }>();
  async function retrieveSession(id: string) {
    const options = checkoutRecoveryOptions(deadline, Date.now());
    if (!options) throw new Error("Receipt verification timed out");
    const session = await stripe.checkout.sessions.retrieve(id, {}, options);
    // Older sessions may have no count. Never infer it from today's cart
    // or the number of payment lines, which can include gift wrapping.
    const meta = session.metadata;
    charges.set(id, {
      amount: session.amount_total,
      currency: session.currency,
      units: meta?.cartUnitCount ?? (meta?.listingId ? meta.quantity : undefined),
    });
    return session;
  }

  let s: Awaited<ReturnType<typeof stripe.checkout.sessions.retrieve>>;
  try {
    s = await retrieveSession(sessionId);
  } catch {
    // A provider timeout is not evidence that the buyer should pay again.
    // Don't expose a receipt or poll unverified session IDs.
    return <PaymentUnconfirmed notice={receiptNotice()} retry={retry} />;
  }

  const sessionMetadata = (s.metadata ?? {}) as Record<string, string | undefined>;
  if (s.id !== sessionId || !sessionMetadata.buyerId) {
    return <PaymentUnconfirmed notice={receiptNotice()} retry={retry} />;
  }
  if (sessionMetadata.buyerId !== me.id) redirect("/cart");
  if (!matchesPaymentSession(s, sessionId) || (s.payment_status === "paid" && s.status !== "complete")) {
    return <PaymentUnconfirmed notice={receiptNotice()} />;
  }
  // The return URL names the last shop. Its payment may still be
  // processing after earlier shops in this cart have been paid.
  const primaryPaid = s.payment_status === "paid";
  const primaryPending = s.status === "complete" && s.payment_status === "unpaid";
  const source = receiptGroupSource(s);
  const cartSource = source?.kind === "cart" ? source : null;
  const unfinishedCart = cartSource && s.payment_status === "unpaid" &&
    (s.status === "open" || s.status === "expired") ? s.status : null;
  if (!primaryPaid && !primaryPending && !unfinishedCart) {
    if (s.payment_status !== "unpaid" || (s.status !== "open" && s.status !== "expired")) {
      return <PaymentUnconfirmed notice={receiptNotice()} retry={retry} />;
    }
    // A lost Buy Now hold can still have a verifiable provider status.
    // Returning to the cart would show unrelated items. Never reopen a
    // payment or infer a successful order from an unpaid session.
    const listingId = sessionMetadata.listingId;
    if (s.ui_mode === "embedded" &&
        listingId && extractRouteId(listingId) === listingId &&
        source === null) {
      return <PaymentUnconfirmed notice={null} unpaid={s.status} listingId={listingId} />;
    }
    redirect("/cart");
  }

  // A damaged cart can still show its own verified charge. Do not
  // search other shops or send the buyer back to pay on incomplete evidence.
  const incompleteCart = source?.kind === "incomplete";
  const originalShops = Number(sessionMetadata.cartSellerCount);
  // A provider redirect can return just one ID. Discover siblings only
  // for completed, recent, multi-maker returns with no partial hint.
  // Open and expired forms can show only explicitly supplied earlier IDs.
  const now = Date.now();
  const directCart = !unfinishedCart && !others.length && !partial && cartSource && cartSource.shops > 1 &&
    cartSource.created * 1000 >= now - 2 * 60 * 60 * 1000 && cartSource.created * 1000 <= now ? cartSource : null;
  const groupCheckAllowed = source && (source.kind === "legacy" || (source.kind === "cart" && source.shops > 1)) &&
    (others.length > 0 || directCart) &&
    (await safeRateLimitOpen(
      checkoutReceiptRatelimit,
      `checkout-success-group:${me.id}`,
    )).success;
  let historyUnavailable = !!directCart && !groupCheckAllowed;
  if (directCart && groupCheckAllowed) {
    try {
      const rows = await resumeCheckoutStockReservations({ buyerId: me.id, checkoutGroupId: directCart.groupId });
      const candidates = new Set<string>();
      for (const row of rows) {
        if (row.checkoutGroupId !== directCart.groupId || !isCheckoutSessionId(row.stripeSessionId)) {
          throw new Error("Invalid checkout history");
        }
        if (row.stripeSessionId !== sessionId) candidates.add(row.stripeSessionId);
      }
      if (rows.length >= CHECKOUT_SUCCESS_SESSION_LIMIT || candidates.size >= directCart.shops) {
        throw new Error("Ambiguous checkout history");
      }
      others.push(...candidates);
    } catch {
      historyUnavailable = true;
      logServerError(new Error("Checkout group history unavailable"), { source: "checkout_receipt_history" });
    }
  }
  const checked = groupCheckAllowed
    ? await checkCheckoutSessionGroup({
        sessionIds: others,
        buyerId: me.id,
        source,
        livemode: s.livemode,
        retrieveSession,
      })
    : incompleteCart ? [] : others.map((id) => ({ id, status: "unknown" as const }));
  const groupConflict = incompleteCart || checked.some(entry => entry.status === "conflict");
  const { sessionIds, unconfirmedCount } = checkoutReceiptSessionGroups(primaryPaid ? sessionId : null, checked);
  if (!sessionIds.length) {
    if (unfinishedCart) return (
      <PaymentUnconfirmed unpaid={unfinishedCart} notice={originalShops > 1 || partial ? (
        <p>Each maker is paid separately. Check your orders for any earlier payments.</p>
      ) : null} />
    );
    return <PaymentUnconfirmed notice={receiptNotice()} refresh={refresh} />;
  }

  // A maker count can signal missing history, never a payment.
  const missingShops = Number.isSafeInteger(originalShops) && originalShops > sessionIds.length;

  // Even a single paid order may belong to an earlier maker. The
  // database payment index is relative to this exact list of paid IDs.
  const readRequestedReceipts = () =>
    !primaryPaid || sessionIds.length > 1
      ? readBuyerCheckoutReceipts(me.id, sessionIds)
      : readBuyerCheckoutReceipts(me.id, [sessionId]);
  let orders: OrderCheckoutReceipt[];
  let readFailed = false;
  let chargeMismatch = false;
  try {
    orders = await readRequestedReceipts();
    if (!orders.length) {
      // The webhook is the only order writer. Give it one bounded retry
      // with exactly the same verified group.
      await delay(250);
      orders = await readRequestedReceipts();
    }
    // Each order has a unique checkout session. Never total an inconsistent result.
    if (orders.length > sessionIds.length) throw new Error("Unexpected receipt count");
    // Only IDs accepted by the group check can contribute. The combined sum
    // alone could conceal offsetting discrepancies between two makers.
    let combined = 0;
    for (const order of orders) {
      const charge = charges.get(sessionIds[order.paymentIndex]);
      const total = calculateOrderTotalCents(order);
      const units = order.items.reduce((sum, item) => sum + item.quantity, 0);
      combined += total;
      if (!charge || !Number.isSafeInteger(charge.amount) || !Number.isSafeInteger(combined)
        || charge.amount !== total || charge.currency !== order.currency
        || (charge.units !== undefined && charge.units !== String(units))) {
        chargeMismatch = true;
        throw new Error("Receipt does not match payment");
      }
    }
  } catch {
    // Receipt validation and database failures are not proof of an empty
    // order list. Keep the verified payment count but never infer a total.
    logServerError(new Error(chargeMismatch ? "Buyer receipt payment mismatch" : "Buyer receipt lookup failed"),
      { source: "checkout_receipt_read" });
    orders = [];
    readFailed = true;
  }

  const pendingCount = sessionIds.length - orders.length;
  const hasNotice = orders.some(order => order.notice);
  // Never poll just because a form is open or expired. A confirmed
  // earlier payment can still be waiting for its order to be recorded.
  // Extra IDs still warrant a warning when verification is unavailable.
  // Only an attempted group lookup can justify polling for those IDs.
  const pendingPaymentOrOrder = pendingCount > 0 || primaryPending;
  const needsRefresh = pendingPaymentOrOrder || (groupCheckAllowed && !unfinishedCart && unconfirmedCount > 0);
  const showStatus = groupConflict || historyUnavailable || pendingPaymentOrOrder || unconfirmedCount > 0 || !!unfinishedCart;
  const notice = receiptNotice({
    missingShops,
    showOrderLink: !showStatus,
    recorded: orders.length > 0,
    // Count only verified payments. A missing shop could be paid elsewhere.
    coverage: missingShops && cartSource && !groupConflict && !historyUnavailable && !chargeMismatch && !unconfirmedCount
      ? `This page confirms payment for ${sessionIds.length} of ${cartSource.shops} shops.`
      : "",
  });
  // Keep checking a known pending payment even if optional history failed.
  // Never poll a failed receipt read or encourage a retry on a mismatch.
  const checks = chargeMismatch ? null
    : readFailed ? retry
    : needsRefresh ? refresh
    : historyUnavailable && groupCheckAllowed ? retry : null;
  const confirmation = (
    <p className="text-neutral-600 text-sm">
      {sessionIds.length} {sessionIds.length === 1 ? "payment" : "payments"} confirmed.
    </p>
  );
  const status = showStatus ? (
    <div className="space-y-2 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
      {unfinishedCart && (
        <p>{unfinishedCart === "open"
          ? "One shop’s checkout is still open."
          : "One shop’s checkout has expired."} No payment was confirmed for that shop.</p>
      )}
      {groupConflict && <p>We couldn’t match all the checkout details. Check your orders for other payments.</p>}
      {historyUnavailable && <p>We couldn’t check the other shops. Check your orders before paying again.</p>}
      {primaryPending && <p>One payment is unconfirmed. It’s excluded from this receipt.</p>}
      {chargeMismatch ? (
        <p>We couldn’t load a receipt that matches your payment.</p>
      ) : readFailed ? (
        <p>We couldn’t load your receipts.</p>
      ) : (
        pendingCount > 0 && <p>{pendingCount} {pendingCount === 1 ? "receipt is" : "receipts are"} unavailable right now.</p>
      )}
      {unconfirmedCount > 0 && <p>We couldn’t confirm {unconfirmedCount === 1 ? "another checkout session" : `${unconfirmedCount} other checkout sessions`} yet.</p>}
      <p>Please don’t pay again. {chargeMismatch ? (
        <Link href="/support" className="underline underline-offset-4">Contact support</Link>
      ) : (
        <>If an order is missing, <Link href="/support" className="underline underline-offset-4">contact support</Link>.</>
      )}</p>
    </div>
  ) : null;

  // A missing maker can mean a separate unpaid shop, a delayed order or
  // incomplete history. Offer cart review only after all known orders arrive.
  const canReviewCart = !showStatus && !partial && !hasNotice &&
    (missingShops || sessionMetadata.otherMakersInCart === "true");
  const actions = (
    <div className="flex flex-wrap gap-3">
      <Link href="/account/orders" prefetch={false} className="btn btn-primary">View my orders</Link>
      {canReviewCart ? (
        <Link href="/cart" prefetch={false} className="btn btn-secondary">
          {missingShops ? "Review your cart" : "Return to remaining makers"}
        </Link>
      ) : (
        <Link href="/browse" className="btn btn-secondary">Keep shopping</Link>
      )}
    </div>
  );

  if (!orders.length) {
    return (
      <main className="mx-auto max-w-3xl p-4 pb-10 sm:p-8 space-y-6">
        <header className="space-y-1">
          <h1 className="font-display text-2xl font-semibold">{!primaryPaid ? "Payment status" : "Payment received"}</h1>
          {confirmation}
        </header>
        {status}
        {checks}
        {notice}
        {actions}
      </main>
    );
  }

  if (sessionIds.length > 1 || showStatus) {
    const currencies = [...new Set(orders.map((order) => order.currency || DEFAULT_CURRENCY))];
    const currency = currencies[0] ?? DEFAULT_CURRENCY;
    const totalChargedCents = orders.reduce(
      (sum, order) => sum + calculateOrderTotalCents(order),
      0,
    );
    const hasMixedCurrencies = currencies.length > 1;

    return (
      <main className="mx-auto max-w-3xl p-4 pb-10 sm:p-8 space-y-6">
        <CartCountRefresh recordedOrders={orders.length} />
        <header className="space-y-1">
          <h1 className="font-display text-2xl font-semibold">{hasNotice || showStatus ? "Payment receipts" : "Thanks for buying handmade."}</h1>
          {confirmation}
        </header>
        {status}
        {checks}
        {notice}

        <section className="card-section">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 border-b border-neutral-100 px-4 py-3">
            <div className="wrap-anywhere text-sm">
              <div className="font-medium">Receipts</div>
              <div className="text-xs text-neutral-500">
                Buyer: {orders[0]?.buyerLabel ?? "Guest"}
              </div>
            </div>
            <div className="text-right text-sm font-semibold tabular-nums">
              {!hasMixedCurrencies && (showStatus || partial || missingShops) && (
                <div className="text-xs font-normal text-neutral-600">Recorded orders only</div>
              )}
              {hasNotice && !hasMixedCurrencies && <div className="text-xs font-normal">Original charges</div>}
              {hasMixedCurrencies ? `${orders.length} receipts` : fmtMoney(totalChargedCents, currency)}
            </div>
          </div>

          <div className="divide-y divide-neutral-100">
            {orders.map((order) => {
              const orderCurrency = order.currency || currency;
              const orderTotalCents = calculateOrderTotalCents(order);

              return (
                <div key={order.id}>
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-neutral-50 px-4 py-3 text-sm">
                    <div>
                      <Link href={`/dashboard/orders/${order.id}`} prefetch={false} className="font-medium underline underline-offset-4">
                        Order #{orderNumber(order.id)}
                      </Link>
                      <div className="text-neutral-500"><LocalDate date={order.createdAt} /></div>
                    </div>
                    <div className="text-right font-semibold">
                      {order.notice && <div className="text-xs font-normal">Original charge</div>}
                      {fmtMoney(orderTotalCents, orderCurrency)}
                    </div>
                  </div>
                  <ReceiptLines order={order} includeTotal={false} />
                </div>
              );
            })}
          </div>
        </section>

        {actions}
      </main>
    );
  }

  const order = orders[0]!;
  const currency = order.currency || DEFAULT_CURRENCY;
  const totalChargedCents = calculateOrderTotalCents(order);

  return (
    <main className="mx-auto max-w-3xl p-4 pb-10 sm:p-8 space-y-6">
      <CartCountRefresh recordedOrders={orders.length} />
      <header className="space-y-1">
        <h1 className="font-display text-2xl font-semibold">{hasNotice ? "Payment receipt" : "Thanks for buying handmade."}</h1>
        <p className="text-neutral-600 text-sm">
          <Link href={`/dashboard/orders/${order.id}`} prefetch={false} className="underline underline-offset-4">
            Order <span className="font-mono">#{orderNumber(order.id)}</span>
          </Link>{" "}
          {!hasNotice && "has been paid."}
        </p>
      </header>

      {notice}
      <section className="card-section">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 border-b border-neutral-100 px-4 py-3">
          <div className="wrap-anywhere text-sm">
            <div className="font-medium">Receipt</div>
            <div className="text-neutral-500"><LocalDate date={order.createdAt} /></div>
            <div className="text-xs text-neutral-500">Buyer: {order.buyerLabel ?? "Guest"}</div>
          </div>
          <div className="text-right text-sm font-semibold tabular-nums">
            {order.notice && <div className="text-xs font-normal">Original charge</div>}
            {fmtMoney(totalChargedCents, currency)}
          </div>
        </div>
        <ReceiptLines order={order} includeTotal />
      </section>

      {actions}
    </main>
  );
}

function unpaidTitle(status: "open" | "expired") {
  return status === "open" ? "This checkout is still open" : "This checkout has expired";
}

function PaymentUnconfirmed({ refresh, retry, notice, unpaid, listingId }: {
  refresh?: React.ReactElement;
  retry?: React.ReactElement;
  notice: React.ReactNode;
  unpaid?: "open" | "expired";
  listingId?: string;
}) {
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-4 pb-10 sm:p-8">
      <h1 className="font-display text-2xl font-semibold">
        {unpaid ? unpaidTitle(unpaid)
          : refresh ? "Waiting for payment confirmation" : "We couldn’t check your payment"}
      </h1>
      <p className="text-neutral-700">
        {unpaid ? "No completed payment was found for this attempt. " : !refresh && !retry && "Refresh this page to check again. "}
        Check your orders before paying again. If you see a charge but no order, contact support.
      </p>
      {refresh ?? retry}
      {notice}
      <div className="flex flex-wrap gap-3">
        <Link href="/account/orders" prefetch={false} className="btn btn-primary">View my orders</Link>
        {listingId && (
          <Link href={publicListingPath(listingId)} prefetch={false} className="btn btn-secondary">Back to listing</Link>
        )}
        <Link href="/support" className="btn btn-secondary">Contact support</Link>
      </div>
    </main>
  );
}
