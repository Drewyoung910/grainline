// src/app/dashboard/page.tsx
import { orderNumber } from "@/lib/orderNumber";
import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { Suspense } from "react";
import DismissibleBanner from "@/components/DismissibleBanner";
import LocalDate from "@/components/LocalDate";
import MediaImage from "@/components/MediaImage";
import WorkshopStats from "@/components/WorkshopStats";
import { AlertTriangle, ChevronRight, MessageCircle, Tag, Truck } from "@/components/icons";
import { WorkshopSkeleton } from "@/components/RouteSkeletons";
import { countActorUnreadMessages } from "@/lib/conversationMessageAuthority";
import { ensureSeller } from "@/lib/ensureSeller";
import type { SellerOrderSummaryRow } from "@/lib/orderParticipantReadState";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { publicSellerPath, publicSellerShopPath } from "@/lib/publicPaths";
import { sellerFacingOrderBuyerLabel } from "@/lib/sellerFacingUser";
import { sellerOwnerPrivateState, sellerOwnerProfileEditorState, sellerOwnerShopSettingsState } from "@/lib/sellerOwnerPrivateAccess";
import { hasSupportedStripeLink } from "@/lib/stripeConnectV2State";
import { reviewListingPackages, sellerDeliveryReady } from "@/lib/sellerDeliveryReadiness";
import { sellerOwnerDashboardState } from "@/lib/sellerProfileOwnerAccess";
import { readWorkshopListingAttention, readWorkshopOrderQueue } from "@/lib/workshopData";
import { workshopOrderSummary, workshopAttentionRows, workshopShopStatus, type WorkshopAttentionRow } from "@/lib/workshopQueue";
import { logServerError } from "@/lib/serverErrorLogger";
import { getCaseSellerActiveCount } from "@/lib/caseSellerAggregateAuthority";

export const metadata: Metadata = { robots: { index: false, follow: false } };
type DashboardPageProps = {
  searchParams?: Promise<{ setup?: string }>;
};

const ATTENTION_ICONS: Record<WorkshopAttentionRow["icon"], typeof Truck> = {
  truck: Truck,
  message: MessageCircle,
  alert: AlertTriangle,
  tag: Tag,
};

// These fill in the overview but aren't needed to use it, so one failing read
// must not take the banners and sidebar down with it.
async function readOptional<T>(part: string, read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    logServerError(error, { source: "workshop_overview", extra: { part } });
    return null;
  }
}
export default function DashboardPage(props: DashboardPageProps) {
  return (
    <Suspense fallback={<WorkshopSkeleton />}>
      <DashboardPageContent {...props} />
    </Suspense>
  );
}

async function DashboardPageContent({
  searchParams,
}: DashboardPageProps) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard");
  const params = searchParams ? await searchParams : {};

  const { me, seller } = await ensureSeller();

  const sellerPrivate = await sellerOwnerPrivateState(seller.userId, seller.id);
  const onboardingComplete = sellerPrivate?.onboardingComplete ?? false;
  const forceSetupBanner = params.setup === "required";

  const [dashboardSeller, listingAttention, orderQueue, unreadMessages, shopEditorState, openCases, deliverySettings] = await Promise.all([
    sellerOwnerDashboardState(me.id),
    readOptional("listing_attention", () => readWorkshopListingAttention(me.id)),
    readOptional("order_queue", () => readWorkshopOrderQueue(me.id)),
    readOptional("unread_messages", () => countActorUnreadMessages(me.id)),
    readOptional("shop_editor_state", () => sellerOwnerProfileEditorState(seller.id, seller.userId)),
    readOptional("open_cases", () => getCaseSellerActiveCount(seller.id)),
    readOptional("delivery_settings", () => sellerOwnerShopSettingsState(seller.id, seller.userId)),
  ]);
  if (!dashboardSeller || dashboardSeller.sellerProfileId !== seller.id) {
    throw new Error("Seller dashboard authority returned an unexpected owner");
  }
  const vacationMode = dashboardSeller.vacationMode;
  const vacationReturnDate = dashboardSeller.vacationReturnDate;
  const chargesEnabled = dashboardSeller.chargesEnabled && hasSupportedStripeLink(sellerPrivate);
  const deliveryReady = deliverySettings ? sellerDeliveryReady(deliverySettings) : null;

  const attentionOrder = (order: SellerOrderSummaryRow) => ({
    id: order.id,
    name: order.items[0]?.title || sellerFacingOrderBuyerLabel(order, "Buyer"),
  });
  const awaiting = (orderQueue?.awaiting ?? []).map(attentionOrder);
  const attentionRows = workshopAttentionRows({
    awaiting,
    refundReviews: orderQueue?.refundReviews.map(attentionOrder),
    shippingReviews: orderQueue?.shippingReviews.map(attentionOrder),
    ordersToShip: orderQueue?.awaiting.length ?? 0,
    ordersToShipCapped: orderQueue?.capped ?? false,
    // What to make or pack, not who bought it.
    orderNames: awaiting.map(order => order.name),
    orderImageUrl: orderQueue?.awaiting[0]?.items[0]?.imageUrl ?? null,
    unreadMessages: unreadMessages ?? 0,
    underReview: listingAttention?.underReview ?? 0,
    underReviewTitle: listingAttention?.underReviewTitle ?? null,
    rejected: listingAttention?.rejected ?? 0,
    lowStock: listingAttention?.lowStock ?? [],
    listingCount: listingAttention?.listingCount ?? null,
    openCases,
    // The setup banner already offers Connect payouts; don't repeat it below.
    chargesEnabled: !onboardingComplete && !chargesEnabled ? null : chargesEnabled,
    liveListingCount: listingAttention?.liveListingCount ?? null,
    unpublishedCount: listingAttention?.unpublishedCount ?? null,
    deliveryReady,
  });
  // Never claim there's nothing to do when part of the answer failed to load.
  const attentionIncomplete = !orderQueue || !listingAttention || unreadMessages === null || openCases === null || deliveryReady === null || shopEditorState === null;

  const packageTab = (listingAttention?.liveListingCount ?? 0) > 0
    ? "active"
    : listingAttention?.draftCount ? "draft" : null;
  // Keep the draft link after the maker saves the address in the other tab.
  const reviewingSetup = deliveryReady === false || (packageTab === "draft" && deliverySettings?.useCalculatedShipping);
  const shopStatus = workshopShopStatus({
    vacationMode,
    chargesEnabled,
    acceptingNewOrders: shopEditorState?.acceptingNewOrders ?? null,
    liveListingCount: listingAttention?.liveListingCount ?? null,
    deliveryReady,
  });

  return (
    <main className="mx-auto max-w-5xl space-y-7">
      {/* Publishing only needs Stripe, so once charges are on the wizard is
          optional and this banner would be false ("can't go live"). */}
      {!onboardingComplete && !chargesEnabled && (
        <DismissibleBanner
          dismissFocusTargetId="workshop-title"
          className="rounded-lg border border-amber-200 bg-amber-50 px-5 py-4 pr-10 text-sm text-amber-950"
          rejectedIds={forceSetupBanner ? [] : [`dashboard-onboarding:${seller.id}:${chargesEnabled ? "setup" : "stripe"}`]}
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-semibold">Finish setup to start selling</p>
              <p className="mt-1 text-amber-800">
                You can keep editing drafts and shop settings now. Connect Stripe before publishing a listing.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {!chargesEnabled && (
                <Link
                  href="/dashboard/seller"
                  className="btn btn-primary btn-sm group inline-flex items-center gap-1"
                >
                  Connect payouts
                  <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                </Link>
              )}
            </div>
          </div>
        </DismissibleBanner>
      )}


      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 id="workshop-title" tabIndex={-1} className="font-display page-title focus:outline-none">Workshop</h1>
          <p className="mt-2 flex flex-wrap items-center gap-2 text-neutral-500">
            <span className={`rounded-full px-2.5 py-0.5 text-[12.5px] font-medium ${shopStatus.open ? "bg-green-100 text-green-800" : shopStatus.unknown ? "bg-[#EFEAE0] text-neutral-700" : "bg-amber-100 text-amber-900"}`}>{shopStatus.label}</span>
            <span className="min-w-0 truncate">{seller.displayName}</span>
          </p>
          {packageTab && (shopStatus.open || reviewingSetup) && reviewListingPackages(deliverySettings) && (
            <Link href={`/dashboard/listings?status=${packageTab}&setup=packages`} prefetch={false}
              className="mt-2 inline-block text-sm underline underline-offset-4">
              Check listing packages for calculated shipping
            </Link>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {/* Keep setup available after dismissal and when payouts are already connected. */}
          {!onboardingComplete && (
            <Link
              href="/dashboard/onboarding"
              prefetch={false}
              className="btn btn-secondary btn-sm group inline-flex items-center gap-1"
            >
              Continue setup
              <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
          )}
          <Link href={publicSellerPath(seller.id, seller.displayName)} className="btn btn-secondary btn-sm">
            View profile
          </Link>
          {(listingAttention?.liveListingCount ?? 1) > 0 && (
            <Link href={publicSellerShopPath(seller.id, seller.displayName)} className="btn btn-secondary btn-sm">
              View shop
            </Link>
          )}
          <Link href="/dashboard/listings/new" className="btn btn-primary btn-sm">
            New listing
          </Link>
        </div>
      </header>

      {/* Without payouts the attention list below says so ("Connect payouts
          to go live"), so there is no second banner here. */}

      {/* Vacation mode active banner */}
      {vacationMode && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-5 py-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-medium text-amber-900 text-sm">Vacation mode is active</p>
            <p className="text-amber-800 text-sm mt-0.5">
              Your listings are hidden and new orders are blocked.
              {vacationReturnDate && (
                <> Return date: {new Date(vacationReturnDate).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}.</>
              )}
              {!vacationReturnDate && <> No return date set.</>}
            </p>
          </div>
          <a
            href="/dashboard/seller"
            className="group inline-flex items-center gap-1 shrink-0 self-start rounded-md text-xs border border-amber-400 bg-white px-3 py-1.5 text-amber-900 hover:bg-amber-100 transition-colors sm:self-auto"
          >
            Turn off vacation mode
            <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </a>
        </div>
      )}

      <section aria-labelledby="workshop-attention-title" className="card-section p-5 sm:p-[22px]">
        <h2 id="workshop-attention-title" className="mb-3.5 font-display text-[26px] leading-tight">
          {attentionRows.length > 0 ? "Needs your attention" : attentionIncomplete ? "Your shop" : "All caught up"}
        </h2>
        {attentionIncomplete && (
          <p className={`text-sm text-neutral-600${attentionRows.length > 0 ? " mb-3" : ""}`}>
            Some updates couldn&apos;t load just now. Refresh to try again.
          </p>
        )}
        {attentionRows.length === 0 ? (
          attentionIncomplete ? null : (
            <p className="text-sm text-neutral-600">No orders to fulfill, messages waiting or listings to fix right now.</p>
          )
        ) : (
          <ul className="divide-y divide-neutral-100">
            {attentionRows.map((row) => {
              const Icon = ATTENTION_ICONS[row.icon];
              // The setup banner suppresses the payout row and may have been dismissed.
              const continueSetup = row.key === "nothing-live" && !onboardingComplete && !chargesEnabled;
              return (
                <li key={row.key}>
                  <Link
                    href={continueSetup ? "/dashboard/onboarding" : row.href}
                    prefetch={false}
                    className="group flex items-center gap-3.5 py-3"
                  >
                    {row.imageUrl ? (
                      <MediaImage
                        src={row.imageUrl}
                        alt=""
                        width={38}
                        height={38}
                        className="size-[38px] shrink-0 rounded-[10px] bg-[#EFEAE0] object-cover"
                        fallbackClassName="size-[38px] shrink-0 rounded-[10px] bg-[#EFEAE0]"
                      />
                    ) : (
                      <span className="flex size-[38px] shrink-0 items-center justify-center rounded-full bg-[#EFEAE0] text-[#2C1F1A]">
                        <Icon size={18} />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-neutral-900">{row.title}</span>
                      <span className="block text-sm text-neutral-500 sm:truncate">
                        {continueSetup ? "Continue setup to connect Stripe before publishing" : row.detail}
                      </span>
                    </span>
                    <ChevronRight size={18} className="shrink-0 text-neutral-400 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                  </Link>
                  {orderQueue?.capped && (row.key === "orders" || row.key === "older-orders") && (
                    <div className="mb-2 ml-[52px] text-sm">
                      <Link href="/dashboard/sales?tab=to-ship" prefetch={false} className="inline-block py-3 underline">
                        Open Sales (To ship when available)
                      </Link>
                      <p className="text-neutral-600">Check payment and holds before shipping or pickup.</p>
                    </div>
                  )}
                  {row.orderLinks && row.orderLinks.length > 0 && (
                    <details className="mb-2 ml-[52px] text-sm">
                      <summary className="tool-toggle min-h-11 w-fit cursor-pointer py-3 font-medium">View listed orders ({row.orderLinks.length})</summary>
                      <ul>
                        {row.orderLinks.map(order => (
                          <li key={order.href}>
                            <Link href={order.href} prefetch={false} className="block break-words py-3 underline">
                              {order.label}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Shops still in setup have nothing to report, and the numbers would
          only show placeholders and vanish. A shop that can take payments or
          already has orders is not in setup, wizard or not. */}
      {(onboardingComplete || chargesEnabled || (orderQueue?.recent.length ?? 0) > 0) && <WorkshopStats />}

      <section aria-labelledby="workshop-recent-title" className="card-section p-5 sm:p-[22px]">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
          <h2 id="workshop-recent-title" className="font-display text-[26px] leading-tight">Recent orders</h2>
          <Link href="/dashboard/sales" className="group inline-flex items-center gap-1 text-sm font-medium text-neutral-800 underline-offset-4 hover:underline">
            All orders
            <ChevronRight size={14} className="transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </Link>
        </div>
        {!orderQueue ? (
          <p className="py-2 text-sm text-neutral-600">Your recent orders couldn&apos;t load just now.</p>
        ) : orderQueue.recent.length === 0 ? (
          <p className="py-2 text-sm text-neutral-600">No orders yet. Every shop starts at zero.</p>
        ) : (
          <ul className="divide-y divide-neutral-100">
            {orderQueue.recent.map((order) => {
              const refund = orderQueue.refundOutcomes.get(order.id) ?? null;
              const summary = workshopOrderSummary(order, refund, openCases);
              const item = order.items[0];
              const extraItems = order.itemCount - 1;
              return (
                <li key={order.id}>
                  <Link href={`/dashboard/sales/${order.id}`} className="group flex items-center gap-3.5 py-3">
                    <MediaImage
                      src={item?.imageUrl}
                      alt=""
                      width={56}
                      height={56}
                      loading="lazy"
                      className="size-14 shrink-0 rounded-xl bg-[#EFEAE0] object-cover"
                      fallbackClassName="size-14 shrink-0 rounded-xl bg-[#EFEAE0]"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-neutral-900 group-hover:underline">
                        {item?.title ?? `Order #${orderNumber(order.id)}`}
                        {extraItems > 0 ? ` and ${extraItems} more` : ""}
                      </span>
                      <span className="block truncate text-sm text-neutral-500">
                        {sellerFacingOrderBuyerLabel(order, "Buyer")} · <LocalDate date={order.createdAt} dateOnly />
                      </span>
                    </span>
                    <span className="hidden shrink-0 rounded-full bg-[#EFEAE0] px-2.5 py-0.5 text-[12.5px] font-medium text-neutral-700 sm:inline">
                      {summary.statusLabel}
                    </span>
                    <span className="flex shrink-0 flex-col items-end text-right">
                      {summary.hasRefund && summary.total != null && (
                        <span className="text-xs text-neutral-600">Original total</span>
                      )}
                      <span className="font-medium tabular-nums text-neutral-900">
                        {summary.total == null ? "See details" : formatCurrencyCents(summary.total, order.currency ?? DEFAULT_CURRENCY)}
                      </span>
                      {summary.refundLabel && <span className="text-xs text-neutral-700">{summary.refundLabel}</span>}
                      {/* Below sm the pill is hidden, so keep the status readable. */}
                      <span className="text-xs text-neutral-500 sm:hidden">
                        {summary.statusLabel}
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </main>
  );
}
