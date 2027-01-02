import AdminPinGate from "@/components/AdminPinGate";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import { getCachedHomepageStats } from "@/lib/homepageStats";
import { getStaffActiveCaseCountForRequest, supportDeadlinesForRequest, reviewNeededForRequest } from "@/lib/adminQueueCounts";
import { readSearchWeek } from "@/lib/searchCoverage";
import { readQuoteWeek } from "@/lib/quoteReliability";
import { readScheduledReports } from "@/lib/adminScheduledRuns";
import { readRefundWorkload } from "@/lib/adminRefundWorkload";
import { readOpsSnapshot } from "@/lib/adminOpsSnapshot";
import { readMapCoverage } from "@/lib/adminMapCoverage";
import { readCatalogCoverage } from "@/lib/adminCatalogCoverage";
import { readMarketplaceActivity, type MarketplaceActivity } from "@/lib/adminMarketplaceActivity";
import { readShopCohorts } from "@/lib/adminMarketplaceSummary";

import { datedSnapshot, type DatedSnapshot, date, number } from "./format";
import { MapCoverage, CategoryCoverage, catalogViews } from "./Coverage";
import {
  QueueLink, FollowUpSummary, RefundWorkload, Operations, ConnectCheck,
  CheckoutChecks, ScheduledCases, ScheduledEmail, RecoveryChecks,
} from "./Operations";
import {
  WeeklyReview, ReportIndex, SearchResults, NewAccounts, NewShops, ShopSetup,
  RepeatActivity, DeliveryOptions, Checkout, Deadlines, DeliveryCases,
  CommissionInterest, EarlyBuyers,
} from "./WeeklyReports";

const measures = [
  ["members", "Accounts", "Excludes banned and deleted accounts. Includes staff."],
  ["makers", "Active shops", "Active owner, supported payments enabled, off vacation and at least one active public listing. Shops can count even when they’ve paused new orders. Stock and delivery can still vary."],
  ["pieces", "Public listings", "Pieces in the public browse catalog, counted once per listing."],
  ["fulfilledOrders", "Fulfilled orders", "All-time paid orders delivered or picked up, excluding recorded seller refunds and refund blocks."],
] as const;

function Snapshot({ stats }: { stats: DatedSnapshot }) {
  return (
    <section aria-labelledby="snapshot">
      <h2 id="snapshot" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Marketplace totals</h2>
      {stats ? <HomepageCounts stats={stats} /> : <p role="status">Marketplace totals are temporarily unavailable.</p>}
    </section>
  );
}

function ActivitySignals({ activity }: { activity: MarketplaceActivity | null }) {
  return (
    <section aria-labelledby="activity-signals">
      <h2 id="activity-signals" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">
        Marketplace activity signals
      </h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        These are independent aggregate signals, not one shopper cohort. Traffic, checkout and
        paid-order activity cover the current UTC date plus the previous 29 dates. Cart figures are a current
        snapshot because removed and purchased cart lines are not retained as event history.
      </p>
      {!activity ? <p className="mt-3" role="status">Marketplace activity is temporarily unavailable.</p> : (
        <>
          <dl className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {([
              ["Shop profile visits", activity.profileViews, "Retained daily shop-page views"],
              ["Listing opens", activity.listingViews, "Retained daily listing-page views"],
              ["Listing card clicks", activity.listingClicks, "Repeat clicks are filtered and daily limits apply"],
              ["Checkout attempts by shop", activity.checkoutAttempts, `${activity.checkoutOpen} open · ${activity.checkoutCompleted} completed · ${activity.checkoutRestored} released`],
              ["Orders marked paid", activity.paidSellerOrders, `Across ${activity.paidShops} shop${activity.paidShops === 1 ? "" : "s"}. Includes test orders and orders later blocked or refunded.`],
              ["Carts right now", activity.currentCarts, `${activity.currentCartLines} lines · ${activity.currentCartUnits} units · ${activity.currentCartLinesOlder24h} lines older than 24 hours`],
            ] as const).map(([label, value, hint]) => (
              <div key={label} className="rounded-2xl bg-white p-4 shadow-sm">
                <dt className="text-sm text-neutral-600">{label}</dt>
                <dd className="mt-1 text-2xl font-semibold tabular-nums">{number.format(value)}</dd>
                <dd className="mt-1 text-xs text-neutral-600">{hint}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 max-w-3xl text-xs text-neutral-600">
            Each shop in a cart counts separately. Checkout attempts include made-to-order pieces even when no stock is held.
            Site sessions,
            referrers and page speed remain in Vercel Analytics; Grainline does not copy them into this report.
          </p>
        </>
      )}
    </section>
  );
}

function HomepageCounts({ stats }: { stats: NonNullable<DatedSnapshot> }) {
  const { time } = stats;
  return (
    <>
      <p className="mt-1 text-sm text-neutral-600">
        {stats.stale && <strong>Older snapshot. </strong>}
        Read <time dateTime={stats.measuredAt}>{date.format(time)} at {stats.measuredAt.slice(11, 16)} UTC</time>.{" "}
        {stats.stale
          ? "Reload to check for updated totals before using these counts."
          : "These cached homepage counts can change between refreshes."}
      </p>
      <dl className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {measures.map(([key, title, hint]) => (
          <div key={key} className="rounded-2xl bg-white p-5 shadow-sm">
            <dt className="text-sm font-medium text-neutral-700">{title}</dt>
            <dd className="my-2 text-3xl font-semibold tabular-nums">
              {Number.isSafeInteger(stats[key]) && stats[key] >= 0 ? number.format(stats[key]) : "Unavailable"}
            </dd>
            <dd className="text-sm text-neutral-600">{hint}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

export default async function AdminMetricsPage({ searchParams }: {
  searchParams: Promise<{ coverage?: string | string[] }>;
}) {
  const staff = await requireAdminPageAccess("ADMIN");
  if (!staff) return <AdminPinGate />;
  const request = (await searchParams).coverage;
  const catalogView = catalogViews.find(view => view.key === request);
  const showMap = request === "map";
  const requestedAt = new Date(Date.now());
  const [cachedStats, cohorts, activity, orders, cases, support, quotes, operations, scheduled, coverage, mapCoverage, workload, searches] = await Promise.all([
    getCachedHomepageStats().catch(() => null),
    readShopCohorts(staff.id),
    readMarketplaceActivity(staff.id),
    reviewNeededForRequest(staff.id).catch(() => null),
    getStaffActiveCaseCountForRequest(staff.id).catch(() => null),
    supportDeadlinesForRequest(staff.id).catch(() => null),
    readQuoteWeek(),
    readOpsSnapshot(),
    readScheduledReports(),
    catalogView ? readCatalogCoverage(catalogView.type) : undefined,
    showMap ? readMapCoverage() : undefined,
    readRefundWorkload(staff.id),
    readSearchWeek(),
  ]);
  const stats = datedSnapshot(cachedStats, Date.now());

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-3xl">Marketplace metrics</h1>
        <p className="mt-1 text-sm text-neutral-600">
          Requested <time dateTime={requestedAt.toISOString()}>
            {date.format(requestedAt)} at {requestedAt.toISOString().slice(11, 16)} UTC
          </time>. Reload for updates. Each report shows its own measurement window.
        </p>
        <ReportIndex refunds={workload.state} trends={cohorts.state} quotes={quotes.state} searches={searches.state} />
        <WeeklyReview stats={stats} workload={workload} trends={cohorts} quotes={quotes} searches={searches} />
      </div>
      <section aria-labelledby="follow-up">
        <h2 id="follow-up" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Follow up</h2>
        <div className="mt-3 grid gap-3 lg:grid-cols-3">
          <QueueLink href="/admin/flagged" title="Orders needing review" count={orders?.totalCount ?? null} />
          <QueueLink href="/admin/cases" title="Active cases" hint="Opens all cases, including resolved and closed" count={cases} />
          <QueueLink href="/admin/support" title="Open support requests" count={support?.active ?? null} overdue={support?.overdue} />
        </div>
        <FollowUpSummary reports={scheduled} operations={operations} workload={workload} />
        <RefundWorkload report={workload} />
        <Operations snapshot={operations} />
        <ConnectCheck report={scheduled.connect} />
        <CheckoutChecks report={scheduled.checks} />
        <ScheduledCases report={scheduled.caseBatches} />
        <ScheduledEmail report={scheduled.batches} snapshot={operations} />
        <RecoveryChecks report={scheduled.retries} />
        <RecoveryChecks report={scheduled.disputes} dispute />
      </section>
      <Snapshot stats={stats} />
      <ActivitySignals activity={activity.state === "available" ? activity.data : null} />
      <CategoryCoverage listingType={catalogView?.type} report={coverage} requestedAt={requestedAt} interestAvailable={cohorts.state === "available"} />
      <MapCoverage report={mapCoverage} requestedAt={requestedAt} />
      <SearchResults week={searches} />
      {cohorts.state === "available" && <NewAccounts rows={cohorts.rows} />}
      <NewShops data={cohorts} />
      {cohorts.state === "available" && <ShopSetup rows={cohorts.rows} />}
      {cohorts.state === "available" && <RepeatActivity rows={cohorts.rows} />}
      <DeliveryOptions week={quotes} />
      {cohorts.state === "available" && (
        <>
          <Checkout rows={cohorts.rows} quotesDisabled={quotes.state === "disabled"} />
          <Deadlines rows={cohorts.rows} />
          <DeliveryCases rows={cohorts.rows} />
          <CommissionInterest rows={cohorts.rows} asOf={cohorts.asOf} />
          <RepeatActivity rows={cohorts.rows} buyers />
          <EarlyBuyers rows={cohorts.rows} asOf={cohorts.asOf} />
        </>
      )}
    </div>
  );
}
