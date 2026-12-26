import Link from "next/link";
import AdminPinGate from "@/components/AdminPinGate";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import { getCachedHomepageStats, HOMEPAGE_STATS_REVALIDATE_SECONDS, type HomepageStats } from "@/lib/homepageStats";
import { getStaffActiveCaseCountForRequest, supportDeadlinesForRequest, reviewNeededForRequest } from "@/lib/adminQueueCounts";
import { readSearchWeek, type SearchWeek } from "@/lib/searchCoverage";
import { readQuoteWeek, type QuoteWeek } from "@/lib/quoteReliability";
import { readScheduledReports, type ScheduledReports } from "@/lib/adminScheduledRuns";
import { packageStage } from "@/lib/packageStage.mjs";
import { readRefundWorkload } from "@/lib/adminRefundWorkload";
import { readOpsSnapshot, type OpsSnapshot } from "@/lib/adminOpsSnapshot";
import { readMapCoverage } from "@/lib/adminMapCoverage";
import { readCatalogCoverage } from "@/lib/adminCatalogCoverage";
import { readShopCohorts } from "@/lib/adminMarketplaceSummary";
import { readMarketplaceActivity, type MarketplaceActivity } from "@/lib/adminMarketplaceActivity";

const measures = [
  ["members", "Accounts", "Excludes banned and deleted accounts. Includes staff."],
  ["makers", "Active shops", "Active owner, supported payments enabled, off vacation and at least one active public listing. Stock and delivery can still vary."],
  ["pieces", "Public listings", "Pieces in the public browse catalog, counted once per listing."],
  ["fulfilledOrders", "Fulfilled orders", "All-time paid orders delivered or picked up, excluding recorded seller refunds and refund blocks."],
] as const;

const number = new Intl.NumberFormat("en-US");
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });

// Keep a small but observable outcome distinct from none, and a nearly
// complete one distinct from everyone. Callers pass already disclosed counts.
function share(part: number, total: number) {
  const fraction = part / total;
  if (part > 0 && fraction < 0.001) return "less than 0.1%";
  if (part < total && fraction > 0.999) return "over 99.9%";
  return percent.format(fraction);
}

function portion(part: number, total: number) {
  return `${number.format(part)} of ${number.format(total)} (${share(part, total)})`;
}

function QueueLink({ title, count, href, overdue }: {
  title: string;
  count: number | null;
  href: string;
  overdue?: number | null;
}) {
  return (
    <Link href={href} prefetch={false} className="flex items-center justify-between gap-2 rounded-2xl bg-white p-4 shadow-sm hover:shadow-md focus-visible:outline-2">
      <span className="text-sm">
        {title}
        {overdue !== undefined && (
          <span className={overdue ? "block font-medium text-red-800" : "block text-neutral-600"}>
            {overdue === null ? "Overdue count unavailable" : overdue === 0 ? "None overdue" : `${number.format(overdue)} overdue`}
          </span>
        )}
      </span>
      {count !== null && Number.isSafeInteger(count) && count >= 0
        ? <span className="text-xl font-semibold tabular-nums">{number.format(count)}</span>
        : <span className="text-sm text-neutral-600">Unavailable</span>}
    </Link>
  );
}

function FlaggedChecks({ issues }: { issues: Extract<OpsSnapshot, { state: "complete" }>["issues"] }) {
  return (
    <dl className="mt-2 grid gap-x-6 text-sm sm:grid-cols-2">
      {issues.map(({ label, count, capped, href }) => (
        <div className="flex justify-between gap-3 border-t border-neutral-100 py-2" key={label}>
          <dt>{href ? <Link className="underline underline-offset-4" href={href}>{label}</Link> : label}</dt>
          <dd className="font-semibold tabular-nums">
            {capped && <span className="sr-only">At least </span>}{number.format(count)}{capped && <span aria-hidden="true">+</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function CheckCounts({ rows }: { rows: [string, number][] }) {
  return (
    <dl className="mt-2 grid gap-x-6 sm:grid-cols-2">
      {rows.map(([label, count]) => (
        <div key={label} className="flex justify-between gap-3 border-t border-neutral-100 py-2">
          <dt>{label}</dt>
          <dd className="font-semibold tabular-nums">{number.format(count)}</dd>
        </div>
      ))}
    </dl>
  );
}

const times = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function CheckoutChecks({ report }: { report: ScheduledReports["checks"] }) {
  return (
    <div className="mt-3 rounded-2xl bg-white p-4 text-sm shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="font-semibold">Checkout safeguards</h3>
        {report && <span className="text-xs text-neutral-600">{times.formatRange(report.start, report.end)} UTC</span>}
      </div>
      {!report ? (
        <p className="mt-1 text-amber-900">Checkout checks unavailable. Check the repair job alerts.</p>
      ) : (
        <>
          {report.latestPaid !== null && (
            <p className="mt-2 rounded-xl bg-amber-50 p-3 text-amber-950">
              <strong>Reconcile payments against orders.</strong> Last flagged window began {times.format(report.latestPaid)} UTC.
              A payment notification may have created the order since then.
            </p>
          )}
          {report.paidChecks?.latestUnverified != null && (
            <p className="mt-2 rounded-xl bg-amber-50 p-3 text-amber-950">
              <strong>Payment observed, order status unknown.</strong> Last affected window began {times.format(report.paidChecks.latestUnverified)} UTC.
              Compare payments with orders before taking action. The order may already exist.
            </p>
          )}
          <p className="mt-2 text-neutral-600">
            {report.completed} of 96 checks reported.
            {report.completed < 96 && (
              <span className="text-amber-900">
                {" "}{report.failed} failed, {report.unfinished} unfinished, {report.missing} missing, {report.unusable} unusable.
              </span>
            )}
          </p>
          {report.completed > 0 && (
            <>
              <CheckCounts rows={[
                ["Claimed stale reservations", report.busy],
                ["Paid without a matching order", report.paid],
                ["Completed but unpaid", report.unpaid],
                ["Encountered repair errors", report.errors],
              ]} />
              <p className="text-xs text-neutral-600">
                Counts show 15-minute checks with each outcome. One checkout may appear in several checks.
              </p>
              {report.errors > 0 && (
                <p className="mt-1 text-sm">
                  {report.paidChecks
                    ? `Payment breakdown available for ${report.paidChecks.covered} of ${report.errors} checks with repair errors. Checks with an unverified order after payment in that group: ${report.paidChecks.unverified}.`
                    : "The report can’t tell whether repair errors involved a paid checkout."}
                </p>
              )}
              {report.timedOut > 0 && (
                <p className="mt-1 text-amber-900">
                  The job ran out of time to inspect every hold in at least {report.timedOut} {report.timedOut === 1 ? "check" : "checks"}.
                  {" "}Review the next runs for a backlog. Skipped holds have no confirmed payment outcome.
                </p>
              )}
              {report.limited > 0 && (
                <p className="mt-1 text-amber-900">
                  The job reached its 50-reservation limit in {report.limited} of these checks. Check for a backlog.
                </p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

function ConnectCheck({ report }: { report: ScheduledReports["connect"] }) {
  const counts = report?.counts;
  return (
    <div className="mt-3 rounded-2xl bg-white p-4 text-sm shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="font-semibold">Shop payment status check</h3>
        {report && <span className="text-xs text-neutral-600">Scheduled {times.format(report.start + 17 * 60000)} UTC</span>}
      </div>
      {!counts ? (
        <p className="mt-1 text-amber-900">
          {report?.failed ? "The check failed." : report?.unfinished ? "The check hasn’t finished." :
            report?.missing ? "No scheduled check was recorded." : "Payment status counts unavailable."} Check worker alerts.
        </p>
      ) : (
        <>
          <p className="mt-2">
            {counts.scanned === 0 ? "The check ran but scanned no connections." :
              `Charge status verified for ${number.format(counts.refreshed)} of ${number.format(counts.scanned)} scanned connections.`}
          </p>
          {counts.scanned > 0 && <CheckCounts rows={[
            ["Verified with charges disabled locally", counts.disabled],
            ["Verified with a status change", counts.changed],
            ["Could not verify", counts.failed],
            ["Unsupported or missing connection", counts.skippedUnsupported],
          ]} />}
          {(counts.failed > 0 || counts.skippedUnsupported > 0) && (
            <p className="mt-1 text-amber-900">Some connections remain unverified. Check the Stripe Connect job logs.</p>
          )}
          <p className="mt-1 text-xs text-neutral-600">
            Latest eligible six-hour check. {counts.scanned > 0 && "Changed and disabled counts can overlap. "}
            This checks charges only. Payouts are separate.
          </p>
        </>
      )}
    </div>
  );
}

function RecoveryChecks({ report, dispute = false }: { dispute?: boolean; report: ScheduledReports["retries"] }) {
  const totals = report?.totals;
  return (
    <div className="mt-3 rounded-2xl bg-white p-4 text-sm shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="font-semibold">{dispute ? "Dispute recovery" : "Shipping label cost retries"}</h3>
        {report && <span className="text-xs text-neutral-600">{times.formatRange(report.start, report.end)} UTC</span>}
      </div>
      {!report ? <p className="mt-1 text-amber-900">{dispute ? "Recovery" : "Retry"} counts unavailable. Check worker alerts.</p> : (
        <p className={report.completed === 48 ? "mt-1" : "mt-1 text-amber-900"}>
          {report.completed} of 48 half-hour checks reported.
          {report.completed < 48 && <> {report.failed} failed, {report.unfinished} unfinished, {report.missing} missing, {report.unusable} unusable.</>}
        </p>
      )}
      {totals && (totals.attempted === 0 ? <p>No {dispute ? "recovery" : "retry"} attempts in validated runs.</p> : (
        <>
          <CheckCounts rows={[
            [dispute ? "Recovery attempts" : "Retry attempts", totals.attempted],
            [dispute ? "Finalized actions" : "Postage deductions recorded", totals.finalized],
            ["Failed attempts", totals.failed],
            ["Of those failures, sent for review", totals.manualReview],
            ["Outcome unconfirmed", totals.skipped],
          ]} />
          <p className="mt-1 text-xs text-neutral-600">Repeated attempts count again.{" "}
            {dispute ? "Finalized actions include reversals, restorations and checks that required no transfer." : "Initial purchases are excluded."}</p>
          {totals.skipped > 0 && <p className="mt-1 text-amber-900">Check unconfirmed {dispute ? "actions" : "deductions"} against provider records before taking action.</p>}
        </>
      ))}
      {!dispute && packageStage.PACKAGE_FULFILLMENT === true && (
        <Link href="/admin/orders?filter=labels" prefetch={false} className="mt-2 inline-block font-medium underline underline-offset-4">
          View current label review queue
        </Link>
      )}
    </div>
  );
}

function ScheduledCases({ report }: { report: ScheduledReports["caseBatches"] }) {
  const totals = report?.totals;
  return (
    <div className="mt-3 rounded-2xl bg-white p-4 text-sm shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="font-semibold">Daily case follow-up</h3>
        {report && <span className="text-xs text-neutral-600">{date.formatRange(report.start, report.latest)} UTC</span>}
      </div>
      {!report ? (
        <p className="mt-1 text-amber-900">Case job counts unavailable. Check the job alerts.</p>
      ) : (
        <>
          {report.completed !== 7 && (
            <p className="mt-1 font-medium text-amber-900">
              {report.completed} of 7 runs completed with usable counts. {report.failed} failed, {report.unfinished} unfinished, {report.missing} missing, {report.unusable} unusable.
            </p>
          )}
          {totals && (
            <CheckCounts rows={[
              ["Automatically resolved", totals.resolved],
              ["Escalated after a missed reply deadline", totals.responseDue],
              ["Escalated after 30 days of inactivity", totals.inactive],
            ]} />
          )}
          {totals && (
            <p className={report.noticeIssues ? "mt-2 text-sm font-medium text-amber-900" : "mt-2 text-sm text-neutral-600"}>
              {report.noticeIssues == null ? "Notice failures were not measured." : (
                <>
                  Case changes with a notice error: {report.noticeIssues} across {report.noticeRuns} of {report.completed} usable runs.
                  {report.noticeIssues > 0 && " Check job alerts before contacting participants."}
                </>
              )}
            </p>
          )}
          {report.limited > 0 && (
            <p className="mt-1 text-amber-900">A daily processing limit was reached. Check for remaining cases.</p>
          )}
          <p className="mt-2 text-xs text-neutral-600">
            Only validated runs contribute to totals. Escalations go to staff for review.
          </p>
        </>
      )}
      <Link href="/admin/cases?status=UNDER_REVIEW" prefetch={false} className="mt-2 inline-block font-medium underline underline-offset-4">
        View cases currently under review
      </Link>
    </div>
  );
}

function ScheduledEmail({ report }: { report: ScheduledReports["batches"] }) {
  const heading = <h3 className="text-sm font-semibold">Scheduled email batches</h3>;
  if (!report) return (
    <div className="mt-3 rounded-2xl bg-white p-4 shadow-sm">
      {heading}
      <p className="mt-1 text-sm text-amber-900">Batch counts unavailable. Check the email worker alerts.</p>
    </div>
  );
  const { start, end, completed, failed, unfinished, missing, totals } = report;
  return (
    <div className="mt-3 rounded-2xl bg-white p-4 text-sm shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        {heading}
        <span className="text-xs text-neutral-600">{times.formatRange(start, end)} UTC</span>
      </div>
      <p className={completed === 12 ? "mt-1" : "mt-1 font-medium text-amber-900"}>
        {completed} of 12 scheduled runs completed with usable counts.
        {completed < 12 && <> {failed} failed, {unfinished} unfinished, {missing} missing, {report.unusable} unusable. Check the worker alerts.</>}
      </p>
      {totals && (
        <>
          <p className="mt-1 text-neutral-600">
            {totals.picked === 0 ? "No jobs claimed in validated runs." :
              <>Validated runs claimed {number.format(totals.picked)} jobs. Retries count again.</>}
          </p>
          {report.runsWithDeferrals > 1 && (
            <p className="mt-2 text-sm font-medium text-amber-900">
              {report.runsWithDeferrals} runs deferred work for reasons other than a quota limit.
              Check email configuration and service availability, even if no jobs are overdue.
            </p>
          )}
          {totals.picked > 0 && (
            <CheckCounts rows={[
              ["Provider acceptance recorded", totals.sent],
              ["Failed attempts", totals.failed],
              ["Held by quota", totals.capped],
              ["Other deferrals", totals.deferred],
              ["Skipped or claim changed", totals.skipped],
            ]} />
          )}
        </>
      )}
      {(failed > 0 || unfinished > 0 || report.unusable > 0 || (totals && (totals.failed > 0 || totals.skipped > 0))) && (
        <p className="mt-2 text-sm text-amber-900">
          The provider may accept an email before the worker records the result.
          Check the original job and provider records before resending.
        </p>
      )}
      <p className="mt-2 text-xs text-neutral-600">
        Only completed scheduled runs have counts. Immediate sends are separate.
        Provider acceptance doesn’t confirm inbox delivery. Failed attempts may retry.
      </p>
    </div>
  );
}

function RefundWorkload({ report }: { report: Awaited<ReturnType<typeof readRefundWorkload>> }) {
  if (report.state === "disabled") return null;
  if (report.state === "unavailable") {
    return <p role="status" className="mt-3 text-sm text-amber-900">Refund workload unavailable. Check the order and case queues.</p>;
  }
  const { measuredAt, orders, blocked, cases, makers, other, outsideQueue, recordedCases } = report;
  return (
    <div className="mt-3 rounded-2xl bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-sm font-semibold">Refund work in progress</h3>
        <time className="text-xs text-neutral-600" dateTime={new Date(measuredAt).toISOString()}>
          {times.format(measuredAt)} UTC
        </time>
      </div>
      {orders === 0 ? (
        <p className="mt-1 text-sm">No open refund claims or outstanding blocked checkouts on paid orders.</p>
      ) : (
        <>
          <p className="mt-1 font-semibold tabular-nums">{number.format(orders)} paid {orders === 1 ? "order" : "orders"}</p>
          <CheckCounts rows={[
            ["Blocked checkout", blocked], ["Case refund", cases],
            ["Maker refund", makers], ["Other refund holds", other],
          ]} />
          {recordedCases > 0 && (
            <p className="mt-2 text-sm">Includes {number.format(recordedCases)} {recordedCases === 1 ? "case" : "cases"} with a refund record awaiting case closure.</p>
          )}
          {outsideQueue > 0 && (
            <p className="mt-2 text-sm text-amber-900">
              {number.format(outsideQueue)} outside the order review queue. Some requests may still be processing.
            </p>
          )}
        </>
      )}
      <p className="mt-1 text-sm text-neutral-600">
        Each order counts once. A recorded refund can still be pending in Stripe.
        Check the original payment before taking action.
      </p>
    </div>
  );
}

function Operations({ snapshot }: { snapshot: OpsSnapshot }) {
  const status = {
    unavailable: "Hourly check unavailable. Check the monitoring alerts.",
    stale: "The latest scheduled check is missing. Check the job schedule and alerts.",
    running: "Hourly check in progress. Refresh shortly.",
    delayed: "Hourly check is taking longer than expected. Check the monitoring alerts.",
    failed: "Hourly check failed. Check the monitoring alerts.",
  };
  const complete = snapshot.state === "complete";
  const attention = complete ? snapshot.issues.length > 0 : snapshot.state !== "running";
  return (
    <div className="mt-3 rounded-2xl bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-sm font-semibold">Hourly operations check</h3>
        {snapshot.state !== "unavailable" && (
          <time className="text-xs text-neutral-600" dateTime={new Date(snapshot.started).toISOString()}>
            Started {date.format(snapshot.started)} at {new Date(snapshot.started).toISOString().slice(11, 16)} UTC
          </time>
        )}
      </div>
      <p className={attention ? "mt-1 text-sm font-medium text-amber-900" : "mt-1 text-sm text-neutral-600"}>
        {!complete ? status[snapshot.state] : attention
          ? "Review the flagged checks below. Counts may overlap or have changed since this check."
          : "No issues reported by the last check."}
      </p>
      {complete && attention && (
        <>
          <FlaggedChecks issues={snapshot.issues.slice(0, 4)} />
          {snapshot.issues.length > 4 && (
            <details>
              <summary className="cursor-pointer py-3 text-sm font-medium">
                {snapshot.issues.length - 4} more flagged {snapshot.issues.length === 5 ? "check" : "checks"}
              </summary>
              <FlaggedChecks issues={snapshot.issues.slice(4)} />
            </details>
          )}
        </>
      )}
    </div>
  );
}

function Snapshot({ stats }: { stats: HomepageStats | null }) {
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
        These are independent aggregate signals, not one shopper cohort. Traffic, checkout-reservation and
        paid-order activity cover the current UTC date plus the previous 29 dates. Cart figures are a current
        snapshot because removed and purchased cart lines are not retained as event history.
      </p>
      {!activity ? <p className="mt-3" role="status">Marketplace activity is temporarily unavailable.</p> : (
        <>
          <dl className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {([
              ["Shop profile visits", activity.profileViews, "Retained daily shop-page views"],
              ["Listing opens", activity.listingViews, "Retained daily listing-page views"],
              ["Listing card clicks", activity.listingClicks, "Times a listing card was clicked across the site"],
              ["Seller checkout reservations", activity.checkoutAttempts, `${activity.checkoutOpen} open · ${activity.checkoutCompleted} completed · ${activity.checkoutRestored} released`],
              ["Paid seller orders", activity.paidSellerOrders, `Across ${activity.paidShops} shop${activity.paidShops === 1 ? "" : "s"}`],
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
            One multi-shop checkout can create several seller reservations and seller orders. Site sessions,
            referrers and page speed remain in Vercel Analytics; Grainline does not copy them into this report.
          </p>
        </>
      )}
    </section>
  );
}

function HomepageCounts({ stats }: { stats: HomepageStats }) {
  const time = Date.parse(stats.measuredAt);
  // A request can receive the prior reading while Next refreshes it.
  const older = Date.now() - time >= HOMEPAGE_STATS_REVALIDATE_SECONDS * 1000;
  return (
    <>
      <p className="mt-1 text-sm text-neutral-600">
        {older && <strong>Older snapshot. </strong>}
        {Number.isFinite(time)
          ? <>Read <time dateTime={stats.measuredAt}>{date.format(time)} at {new Date(time).toISOString().slice(11, 16)} UTC</time>. </>
          : "Read time unavailable. "}
        {older ? "Reload to check for updated homepage counts." : "These counts are cached from the homepage."}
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

const setupLabels = {
  inactive: "Paused or inactive",
  payment: "Payment setup",
  listing: "No public listing",
  inventory: "Stock, options or price",
  delivery: "Delivery setup",
  pickup: "Pickup only",
  shipping: "Shipping configured",
} as const;

type WeeklyData = Awaited<ReturnType<typeof readShopCohorts>>;
type Week = Extract<WeeklyData, { state: "available" }>["rows"][number];

function LaterSales({ rows }: { rows: Week[] }) {
  const firstSaleRows = rows.flatMap(({ week_start, shops_started, paid_in_30_days, first_paid_days_30_to_60: later }) => {
    if (later === null || shops_started === null || paid_in_30_days === null) return [];
    const waiting = shops_started - paid_in_30_days;
    return (
      <div key={week_start} className="grid gap-3 py-4 tabular-nums lg:grid-cols-[11rem_1fr_1fr]">
        <dt className="font-medium">Week of {date.format(Date.parse(week_start))}</dt>
        <dd>
          <span className="block text-neutral-600">All shops by day 60</span>
          <strong>{portion(paid_in_30_days + later, shops_started)}</strong>
        </dd>
        <dd>
          <span className="block text-neutral-600">Of those still waiting at day 30</span>
          <strong>{portion(later, waiting)}</strong>
        </dd>
      </div>
    );
  });
  return (
    <>
      <h3 className="mt-6 text-lg font-semibold">First sales within 60 days</h3>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        The first figure covers all shops that started that week. The second shows how many
        shops with no sale in their first 30 days made a first sale in the next 30 days.
        We wait 60 days after the start week ends. At least 10 shops must
        have made a first sale in each period, and at least 10 must still have no sale at 60 days.
      </p>
      {firstSaleRows.length ? (
        <dl className="mt-3 divide-y divide-neutral-200 rounded-2xl bg-white px-4 text-sm">{firstSaleRows}</dl>
      ) : <p className="mt-3 text-sm">No start weeks meet the time and group requirements yet.</p>}
    </>
  );
}

function NewAccounts({ rows }: { rows: Week[] }) {
  const peak = Math.max(...rows.map(row => row.accounts_created ?? 0));
  const latest = rows[0].accounts_created;
  const previous = rows[1].accounts_created;
  const change = latest !== null && previous !== null ? latest - previous : null;
  const recent = rows.slice(0, 4);
  function weekList(weeks: Week[]) {
    return (
      <ol className="grid gap-x-6 gap-y-3 tabular-nums sm:grid-cols-2 xl:grid-cols-4">
        {weeks.map(({ week_start, accounts_created }) => (
          <li key={week_start}>
            <div className="flex flex-wrap justify-between gap-x-2">
              <time dateTime={week_start}>{date.format(Date.parse(week_start))}</time>
              {accounts_created === null
                ? <span className="text-neutral-600">Withheld</span>
                : <strong>{number.format(accounts_created)}</strong>}
            </div>
            {accounts_created !== null && (
              <div aria-hidden="true" className="mt-1 h-1.5 rounded-full bg-neutral-100">
                <div className="h-full rounded-full bg-[#76523A]" style={{ width: `${accounts_created / peak * 100}%` }} />
              </div>
            )}
          </li>
        ))}
      </ol>
    );
  }

  return (
    <section aria-labelledby="new-accounts">
      <h2 id="new-accounts" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">New Grainline accounts</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Weeks start Monday UTC. Grainline may create the account after signup. We exclude
        staff and deleted accounts. Test and suspended accounts can count.
      </p>
      {latest !== null && change !== null && (
        <p className="mt-3 font-medium tabular-nums">
          We recorded {number.format(latest)} accounts last week,{" "}
          {change === 0 ? "the same as" : `${number.format(Math.abs(change))} ${change > 0 ? "more" : "fewer"} than`}
          {" "}the previous week.
        </p>
      )}
      {peak > 0 && (
        <div className="mt-4 rounded-2xl bg-white p-4 text-sm">
          {weekList(recent)}
          <details className="mt-2" open={recent.every(week => week.accounts_created === null)}>
            <summary className="cursor-pointer py-3 font-medium">Earlier account weeks</summary>
            {weekList(rows.slice(4))}
          </details>
        </div>
      )}
      <p className="mt-2 text-sm text-neutral-600">
        {peak === 0 ? "All weeks are withheld. " : ""}We withhold counts below 10, including zero.
      </p>
    </section>
  );
}

function NewShops({ data }: { data: WeeklyData }) {
  if (data.state === "disabled") return null;
  return (
    <section aria-labelledby="shops">
      <h2 id="shops" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">New shops and first sales</h2>
      {data.state === "unavailable" ? <p role="status">Account and shop trends are temporarily unavailable. Weekly reports for checkout, shipping, order preparation, buyer cases, commission interest and repeat payments are also unavailable.</p> : (
        <>
          <p className="mt-1 max-w-3xl text-sm text-neutral-600">
            Starts count shop profiles still on file, including incomplete setups. Opening the Workshop
            can create a profile even for an existing account. We count each shop once, at its first recorded payment
            with a nonblank payment reference. We measure time from profile creation.
            A later refund does not change the first payment date.
          </p>
          <table className="my-4 w-full text-left text-sm tabular-nums">
            <caption className="sr-only">Shop starts and payment outcomes for the last 12 complete weeks</caption>
            <thead><tr className="border-b border-neutral-300">
              <th scope="col" className="py-3">Week of</th>
              <th scope="col" className="px-2 text-right">Starts</th>
              <th scope="col" className="text-right">Paid within 30 days</th>
            </tr></thead>
            <tbody>
              {data.rows.map(({ week_start, shops_started, paid_in_30_days, paid_in_7_days, mature }) => (
                <tr className="border-b border-neutral-200" key={week_start}>
                  <th scope="row" className="py-3 font-medium"><time dateTime={week_start}>{date.format(Date.parse(week_start))}</time></th>
                  <td className="px-2 text-right">{shops_started === null ? "Withheld" : number.format(shops_started)}</td>
                  <td className="text-right">
                    {!mature ? "In progress" : paid_in_30_days === null || !shops_started ? "Withheld" :
                      <>
                        {`${number.format(paid_in_30_days)} (${share(paid_in_30_days, shops_started)})`}
                        {paid_in_7_days !== null && (
                          <span className="mt-1 block text-xs text-neutral-600">
                            {number.format(paid_in_7_days)} within 7 days,{" "}
                            {number.format(paid_in_30_days - paid_in_7_days)} later
                          </span>
                        )}
                      </>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="max-w-3xl text-sm text-neutral-600">
            We wait 30 days after the week ends. We withhold starts below 10, including zero.
            Results require at least 10 shops with a qualifying payment and 10 without one.
            We show timing only when at least 10 shops recorded their first sale in the
            first 7 days and at least 10 more did so in the rest of the 30 days.
          </p>
          <LaterSales rows={data.rows} />
          <h3 className="mt-6 text-lg font-semibold">Listing opens at new shops</h3>
          <p className="mt-1 max-w-3xl text-sm text-neutral-600">
            How many shops in each start week had at least one counted listing open?
            We count the first 7 and 30 full UTC days after profile creation, skipping the partial first day.
            Starts include shops still setting up. Missing opens can reflect unavailable listings,
            deleted records or counting limits. These figures don’t measure search placement or unique visitors.
          </p>
          <WeeklyCounts rows={data.rows.slice(1)} labels={{ first: "Within 7 days", month: "Within 30 days" }}
            select={({ shop_opens, shops_started, mature }) => shop_opens && shops_started !== null ? {
              first: shop_opens.days7 === null ? undefined : portion(shop_opens.days7, shops_started),
              month: !mature ? "In progress" :
                shop_opens.days30 === null ? undefined : portion(shop_opens.days30, shops_started),
            } : null}
            earlierLabel="Earlier shop start weeks" empty="No start weeks meet the time and group requirements yet." />
          <p className="mt-2 max-w-3xl text-sm text-neutral-600">
            The most recent start week is still in progress. We wait for every shop in a week to
            finish each window. Each result requires at least 10 shops
            with an open and 10 without. Showing both also requires 10 more shops with an open after day 7.
          </p>
          <h3 className="mt-6 text-lg font-semibold">Current setup by start week</h3>
          <p className="mt-1 max-w-3xl text-sm text-neutral-600">
            This shows where shops stand today. Each shop counts once, under the first issue found
            or the best available delivery option. We check one unit at a time, excluding shipping
            and gift wrap from the minimum payout check.
          </p>
          <p className="mt-2 max-w-3xl text-sm text-neutral-600">
            Shipping means at least one eligible public piece has a flat rate or a shipping origin
            and package within checkout limits. A carrier may still decline a destination.
            Percentages use all shops started that week. We hide small groups and some additional
            counts to protect privacy. A missing group doesn’t mean zero.
          </p>
          {data.rows.some((row) => row.setup_now) ? (
            <div className="mt-3 divide-y divide-neutral-200 rounded-2xl bg-white px-4">
              {data.rows.map(({ week_start, setup_now, shops_started }) => setup_now && shops_started !== null && (
                <details key={week_start} className="py-3 text-sm">
                  <summary className="cursor-pointer font-medium">
                    Week of <time dateTime={week_start}>{date.format(Date.parse(week_start))}</time>
                  </summary>
                  <dl className="mt-3 grid gap-x-8 gap-y-2 sm:grid-cols-2">
                    {(Object.keys(setupLabels) as (keyof typeof setupLabels)[]).map((key) => {
                      const size = setup_now[key];
                      if (size === undefined) return null;
                      return (
                        <div key={key} className="flex items-baseline justify-between gap-2">
                          <dt>{setupLabels[key]}</dt>
                          <dd className="font-medium tabular-nums">{portion(size, shops_started)}</dd>
                        </div>
                      );
                    })}
                  </dl>
                </details>
              ))}
            </div>
          ) : <p className="mt-3 text-sm">No weeks meet the group requirements for a setup breakdown.</p>}
        </>
      )}
    </section>
  );
}

const outcomeLabels = {
  recorded: "Paid order recorded",
  open: "Still open",
  expired: "Session expired",
  delayed_failure: "Delayed payment failed",
  unbound: "Released without a linked session",
  other_release: "Other releases",
} as const;

const shippingLabels = {
  pickup: "Pickup",
  free: "No shipping charge",
  low: "Under 10%",
  medium: "10% to under 25%",
  high: "25% or more",
} as const;

function WeeklyCounts<Key extends string, Value extends number | string>({
  rows, labels, select, empty, earlierLabel = "Earlier payment weeks",
}: {
  rows: Week[];
  labels: Record<Key, string>;
  select: (week: Week) => Partial<Record<Key, Value>> | null;
  empty: string;
  earlierLabel?: string;
}) {
  if (!rows.some(select)) return <p className="mt-3 text-sm">{empty}</p>;
  function renderWeek(week: Week) {
    const counts = select(week);
    const start = Date.parse(week.week_start);
    return (
      <div key={week.week_start} className="py-4 text-sm lg:grid lg:grid-cols-[11rem_1fr] lg:gap-4">
        <h4 className="font-medium">{date.formatRange(start, start + 6 * 86400000)}</h4>
        {counts === null ? <p className="text-neutral-600">Withheld</p> : (
          <dl className="mt-2 grid gap-x-8 gap-y-2 sm:grid-cols-2 lg:mt-0">
            {(Object.keys(labels) as Key[]).map((key) => {
              const n = counts[key];
              return (
                <div key={key} className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <dt>{labels[key]}</dt>
                  <dd className="font-semibold tabular-nums">
                    {n === undefined ? <><span aria-hidden="true">—</span><span className="sr-only">Withheld</span></>
                      : typeof n === "number" ? number.format(n) : n}
                  </dd>
                </div>
              );
            })}
          </dl>
        )}
      </div>
    );
  }
  const recent = rows.slice(0, 2);
  const earlier = rows.slice(2);
  return (
    <div className="mt-3 divide-y divide-neutral-200 rounded-2xl bg-white px-4">
      {recent.map(renderWeek)}
      {earlier.some(select) && (
        <details open={!recent.some(select)}>
          <summary className="cursor-pointer py-3 text-sm font-medium">{earlierLabel}</summary>
          <div className="divide-y divide-neutral-200">{earlier.map(renderWeek)}</div>
        </details>
      )}
    </div>
  );
}

function CountBreakdown({ title, total, rows }: {
  title: string;
  total: number;
  rows: [string, number][];
}) {
  if (!total) return null;
  return (
    <div>
      <h3 className="font-semibold">{title}</h3>
      <dl className="mt-2 divide-y divide-neutral-200 text-sm">
        {rows.map(([label, count]) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-3 py-2">
            <dt>{label}</dt>
            <dd className="font-medium tabular-nums">{portion(count, total)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function SearchResults({ week }: { week: SearchWeek }) {
  if (week.state === "disabled") return null;
  function breakdown(title: string, counts: { empty: number; few: number; many: number }) {
    return <CountBreakdown title={title} total={counts.empty + counts.few + counts.many} rows={[
      ["No matches", counts.empty], ["1–3 matches", counts.few], ["4 or more matches", counts.many],
    ]} />;
  }
  return (
    <section aria-labelledby="search-coverage">
      <h2 id="search-coverage" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Search results</h2>
      {week.state === "available" ? (
        <>
          <p className="mt-1 max-w-3xl text-sm text-neutral-600">
            {date.formatRange(week.start, week.start + 6 * 86400000)} UTC. We counted {number.format(week.total)} first-page
            requests with search text. Reloads, filter changes and background loads can count again.
            Some requests may be missing.
          </p>
          <div className="mt-4 grid gap-5 rounded-2xl bg-white p-4 shadow-sm lg:grid-cols-3">
            {breakdown("All searches", week.overall)}
            {week.split ? <>
              {breakdown("Without filters", week.split.plain)}
              {breakdown("With filters", week.split.filtered)}
            </> : <p className="text-sm text-neutral-600">Filter breakdown withheld because a group is small.</p>}
          </div>
          <p className="mt-2 max-w-3xl text-sm text-neutral-600">
            Featured suggestions don’t count as matches. These figures measure catalog results.
            They can’t tell us whether a shopper saw, liked or could buy a piece.
          </p>
        </>
      ) : (
        <p role="status" className="mt-2 text-sm">
          {week.state === "withheld" ? "Last week’s results are withheld. Reporting needs at least 100 requests and 10 in each nonempty group."
            : week.state === "incomplete" ? "Last week has days with no search observations. No rate is shown."
            : "Search counts are temporarily unavailable."}
        </p>
      )}
    </section>
  );
}

function DeliveryOptions({ week }: { week: QuoteWeek }) {
  if (week.state === "disabled") return null;
  const counts = week.state === "available" ? week.counts : null;
  // Derive shipping only from disclosed outcomes. A withheld pickup count is unknown.
  const shipping = counts && counts.carrier + counts.seller + counts.fallback;
  return (
    <section aria-labelledby="quote-health">
      <h2 id="quote-health" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Delivery options at checkout</h2>
      {week.state === "available" ? (
        <>
          <p className="mt-1 max-w-3xl text-sm text-neutral-600">
            {date.formatRange(week.start, week.start + 6 * 86400000)} UTC.
            Cart requests count separately for each shop. Each retry or automatic refresh counts again. Some requests may be missing.
            These counts can’t tell us if a buyer left or paid.
          </p>
          {counts && shipping !== null ? (
            <>
              <dl className="mt-4 grid gap-3 sm:grid-cols-3">
                {([["Shipping offered", shipping], ["Pickup only", counts.pickup], ["No option", week.noOption]] as const)
                  .map(([label, count]) => (
                    <div key={label} className="rounded-2xl bg-white p-4 shadow-sm">
                      <dt className="text-sm text-neutral-600">{label}</dt>
                      <dd className="mt-1 font-semibold tabular-nums">{portion(count, week.total)}</dd>
                    </div>
                  ))}
              </dl>
              <p className="mt-2 text-sm text-neutral-600">
                Requests offering both shipping and pickup count once under shipping.
                {counts.fallback > 0 && " A platform fallback can follow a carrier error or a response without a usable price."}
              </p>
              <div className="mt-5 grid gap-5 lg:grid-cols-2 lg:gap-8">
                <CountBreakdown title="Where shipping rates came from" total={shipping} rows={[
                  ["Carrier rate", counts.carrier],
                  ["Maker pricing, including free shipping", counts.seller],
                  ["Platform fallback", counts.fallback],
                ]} />
                <CountBreakdown title="Why no option was returned" total={week.noOption} rows={[
                  ["Incomplete shipping setup", counts.setup],
                  ["No match for preferred carriers", counts.filtered],
                  ["Unusable carrier response", counts.invalid],
                  ["Package size, weight or lookup limit", counts.packageLimit],
                  ["No usable combined rate", counts.noCommonRate],
                  ["Multi-item shipping paused", counts.paused],
                  ["Empty carrier rate list", counts.empty],
                  ["Other unavailable quotes", counts.error],
                ]} />
                {counts.noCommonRate > 0 && (
                  <p className="text-sm text-neutral-600">
                    Check whether the same service covers every box and whether the total fits the quote limits.
                  </p>
                )}
                {counts.error > 0 && (
                  <p className="text-sm text-neutral-600">
                    Other unavailable quotes include technical failures. This count alone cannot confirm an outage.
                  </p>
                )}
              </div>
            </>
          ) : (
            <>
              <p className="mt-3 font-semibold tabular-nums">
                {number.format(week.noOption)} of {number.format(week.total)} observed requests
                returned no option ({share(week.noOption, week.total)}).
              </p>
              <p className="mt-1 text-sm">Pickup alone counts as an option. Breakdown withheld because a group is small.</p>
            </>
          )}
        </>
      ) : (
        <p role="status" className="mt-2 text-sm">
          {week.state === "withheld" ? "Last week’s counts are withheld to protect small groups. Reporting needs at least 100 requests, including 10 with an option and 10 without."
            : week.state === "incomplete" ? "Last week has days with no observations. No rate is shown."
            : "Delivery option counts are temporarily unavailable."}
        </p>
      )}
    </section>
  );
}

function Checkout({ rows, quotesDisabled }: { rows: Week[]; quotesDisabled: boolean }) {
  return (
    <section aria-labelledby="checkout">
      <h2 id="checkout" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Checkout and shipping</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Each count needs at least 10 distinct buyers and 10 distinct shops in that UTC week.
        A dash means the count is withheld, which can include zero. A cart can count once per shop.
      </p>
      <h3 className="mt-6 text-lg font-semibold">Checkout reservations</h3>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Current status of reservations started in the last two complete weeks. A new attempt can
        create another reservation. A session can expire automatically or after cancellation.
        A delayed payment failure counts only when Stripe’s notice released the reservation.
        Missing session links and open reservations don’t prove a payment failed.
      </p>
      <WeeklyCounts rows={rows.slice(0, 2)} labels={outcomeLabels}
        select={(week) => week.reservation_outcomes} empty="Reservation counts withheld." />
      {quotesDisabled && (
        <p className="mt-3 max-w-3xl text-sm text-neutral-600">
          <strong>Quote failure rate unavailable.</strong> Reservations start after the quote step.
          We don’t have a count of all buyer quote requests.
        </p>
      )}
      <h3 className="mt-6 text-lg font-semibold">Shipping on paid orders</h3>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Orders by shipping cost as a share of the item subtotal before tax and gift wrap, by payment week.
        Counts include later refunds and exclude incomplete records. These are recorded USD orders.
        We can’t tell how many people saw a quote and decided against buying.
      </p>
      <WeeklyCounts rows={rows} labels={shippingLabels}
        select={(week) => week.shipping_bands} empty="Shipping counts withheld." />
    </section>
  );
}

function Deadlines({ rows }: { rows: Week[] }) {
  function results({ deadline_results: results }: Week) {
    if (!results) return null;
    const { shipping, pickup } = results;
    return {
      shipping: shipping && portion(shipping.met, shipping.met + shipping.missed),
      pickup: pickup && portion(pickup.met, pickup.met + pickup.missed),
    };
  }
  return (
    <section aria-labelledby="deadlines">
      <h2 id="deadlines" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Order preparation</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Orders marked shipped or ready for pickup by their deadline, grouped by week due (UTC).
        A label purchase can mark an order shipped before the carrier has it. A dash means withheld.
      </p>
      <WeeklyCounts rows={rows} labels={{ shipping: "Marked shipped", pickup: "Ready for pickup" }}
        select={results} earlierLabel="Earlier deadline weeks" empty="No weeks meet the reporting thresholds yet." />
      <details className="mt-2 max-w-3xl text-sm text-neutral-600">
        <summary className="cursor-pointer py-3 font-medium">How we count orders</summary>
        <p>
          Pickup uses the time the maker marked the order ready. The buyer can collect it later.
          Orders still waiting after the deadline count as missed, even if a case paused preparation.
          We exclude orders with recorded refunds, payment blocks or missing deadline information.
        </p>
        <p className="mt-2">
          For each method, we need at least 10 buyers and 10 shops both in the group that met the
          deadline and in the group that missed it. These figures don’t affect Guild standing.
        </p>
      </details>
    </section>
  );
}

function DeliveryCases({ rows }: { rows: Week[] }) {
  return (
    <section aria-labelledby="delivery-cases">
      <h2 id="delivery-cases" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Buyer cases on delivered orders</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        What share of shipped orders marked delivered had a buyer open a case between payment and
        30 days after delivery? Each order counts once, even if the case was resolved or refunded.
      </p>
      <WeeklyCounts rows={rows.filter(row => row.mature)} labels={{ cases: "Buyer opened a case" }}
        select={({ delivery_cases: group }) => group && {
          cases: portion(group.opened, group.opened + group.without_opening),
        }}
        earlierLabel="Earlier delivery weeks" empty="No delivery weeks meet the time and group requirements yet." />
      <details className="mt-2 max-w-3xl text-sm text-neutral-600">
        <summary className="cursor-pointer py-3 font-medium">Which deliveries count?</summary>
        <p>
          We wait 30 days after each UTC delivery week ends. Pickups and orders without a recorded
          delivery are excluded. Only a recorded buyer opening counts, so an automatic payment dispute
          alone doesn’t count as a buyer case. Deleted accounts and cleared buyer data can change totals.
          Both groups need at least 10 distinct buyers and 10 distinct shops each.
        </p>
      </details>
    </section>
  );
}

function CommissionInterest({ rows }: { rows: Week[] }) {
  return (
    <section aria-labelledby="commission-interest">
      <h2 id="commission-interest" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Commission Room interest</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        How many requests drew interest from a maker in the first 48 hours?
        Each request counts once, even if several makers responded. Interest doesn’t guarantee a sale.
      </p>
      <WeeklyCounts rows={rows} labels={{ interest: "With maker interest" }}
        select={({ commission_interest: group }) => group && {
          interest: portion(group.with_interest, group.requests),
        }}
        earlierLabel="Earlier posting weeks" empty="No posting weeks meet the time and group requirements yet." />
      <details className="mt-2 max-w-3xl text-sm text-neutral-600">
        <summary className="cursor-pointer py-3 font-medium">How we count interest</summary>
        <p>
          We wait 48 hours after each UTC posting week ends and include requests that closed early.
          Deleted records, suspended accounts and staff activity can change which responses count.
          We need at least 10 different buyers on each side and 10 different first responding shops.
        </p>
      </details>
    </section>
  );
}

function RepeatActivity({ rows, buyers = false }: { rows: Week[]; buyers?: boolean }) {
  const id = buyers ? "buyer-purchases" : "shop-sales";
  const snapshot = rows.find(row => buyers ? row.buyer_purchases : row.shop_sales);
  const end = snapshot ? Date.parse(snapshot.week_start) + 7 * 86400000 : 0;
  const period = (n: number) => date.formatRange(end - n * 28 * 86400000, end - ((n - 1) * 28 + 1) * 86400000);
  const result = (segment: "continued" | "returned") => {
    const pair = buyers ? snapshot?.buyer_purchases?.[segment] : snapshot?.shop_sales?.[segment];
    if (!pair) return "Withheld";
    const active = "bought" in pair ? pair.bought : pair.sold;
    return portion(active, active + pair.quiet);
  };
  const baseline = buyers ? "Of buyers who purchased" : "Of shops that sold";
  return (
    <section aria-labelledby={id}>
      <h2 id={id} data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">
        {buyers ? "Buyers purchasing again" : "Shops selling again"}
      </h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Compare paid orders across three complete four-week periods in UTC.{" "}
        {buyers
          ? "Count each buyer account once across all shops. Purchases on opposite sides of a period boundary can be minutes apart."
          : "Count each shop once. A shop without a qualifying sale may still be open and taking orders."}
      </p>
      {snapshot ? (
        <>
          <h3 className="mt-4 text-base font-semibold">{buyers ? "Purchased" : "Sold"} during {period(1)}</h3>
          <dl className="mt-2 divide-y divide-neutral-200 rounded-2xl bg-white px-4 text-sm tabular-nums">
            <div className="flex flex-wrap items-baseline justify-between gap-2 py-4">
              <dt>{baseline} in the preceding period ({period(2)})</dt>
              <dd className="font-semibold">{result("continued")}</dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2 py-4">
              <dt>{baseline} during {period(3)} but had no qualifying order in the following four weeks</dt>
              <dd className="font-semibold">{result("returned")}</dd>
            </div>
          </dl>
        </>
      ) : <p className="mt-3 text-sm">No groups meet the reporting requirements yet.</p>}
      <p className="mt-2 max-w-3xl text-sm text-neutral-600">
        Each outcome needs at least 10 distinct buyers and 10 shops in the qualifying periods.
        Refunded orders count. Missing or anonymized records can change the results.
      </p>
    </section>
  );
}

function EarlyBuyers({ rows }: { rows: Week[] }) {
  const available = rows.flatMap(({ week_start, accounts_created, early_buyers }) =>
    accounts_created !== null && early_buyers ? [{ week_start, accounts_created, ...early_buyers }] : []);
  return (
    <section aria-labelledby="early-buyers">
      <h2 id="early-buyers" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">First and repeat payments</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Each row covers one week of account creation. Of those who paid in their first 30 days,
        how many paid again at least 24 hours and less than 30 days after the first payment?
        This skips most split carts and misses same-day returns.
      </p>
      <p className="mt-2 max-w-3xl text-sm text-neutral-600">
        First payments appear 30 days after the signup week ends. We require at least 10 first shops
        and 10 accounts outside the buyer group. Repeat results take 60 days and require 10 first shops
        in each group. Refunded orders count. Missing or anonymized records can reduce or hide results.
      </p>
      {available.length ? (
        <dl className="mt-3 divide-y divide-neutral-200 rounded-2xl bg-white px-4 text-sm">
          {available.map(({ week_start, accounts_created, paid, again }) => {
            const start = Date.parse(week_start);
            return (
              <div key={week_start} className="grid gap-3 py-4 tabular-nums lg:grid-cols-[11rem_1fr_1fr]">
                <dt className="font-medium">{date.formatRange(start, start + 6 * 86400000)}</dt>
                <dd>
                  <span className="block text-neutral-600">First payment within 30 days</span>
                  <strong>{portion(paid, accounts_created)}</strong>
                </dd>
                <dd>
                  <span className="block text-neutral-600">Paid again</span>
                  {again === null
                    ? <span className="text-neutral-600">Pending or withheld</span>
                    : <strong>{portion(again, paid)}</strong>}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : <p className="mt-3 text-sm">No signup weeks meet the time and group requirements yet.</p>}
    </section>
  );
}

function MapCoverage({ report, readAt }: {
  report: Awaited<ReturnType<typeof readMapCoverage>> | undefined;
  readAt: Date | null;
}) {
  const extra = report ? report.full.shops - report.home.shops : 0;
  return (
    <section id="map-coverage" aria-labelledby="map-coverage-title" className="scroll-mt-24">
      <h2 id="map-coverage-title" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Map coverage</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Compare the shops available to signed-out visitors on each map. Shops can share a pin.
        This measures supply, not visits or the number of shops near a visitor.
      </p>
      {report === undefined ? (
        <Link href="/admin/metrics?coverage=map#map-coverage" prefetch={false}
          className="inline-block py-3 text-sm font-medium underline underline-offset-4">
          Check maps now
        </Link>
      ) : report === null ? (
        <p className="mt-3 text-sm" role="status">Map counts are temporarily unavailable.</p>
      ) : (
        <>
          {readAt && (
            <time className="mt-2 block text-xs text-neutral-600" dateTime={readAt.toISOString()}>
              Read {date.format(readAt)} at {readAt.toISOString().slice(11, 16)} UTC
            </time>
          )}
          {report.full.shops === 0 ? (
            <p className="mt-3 text-sm">No shops on either map.</p>
          ) : (
            <>
              <div className="mt-3 rounded-2xl bg-white px-3 sm:px-4">
                <table className="w-full table-fixed text-left text-sm tabular-nums">
                  <caption className="sr-only">Public shop coverage by map</caption>
                  <thead>
                    <tr>
                      <th scope="col" className="w-1/2 py-3">Coverage</th>
                      <th scope="col" className="py-3 text-right">Home</th>
                      <th scope="col" className="py-3 text-right">Full map</th>
                    </tr>
                  </thead>
                  <tbody>
                    {([
                      ["shops", "Shops"],
                      ["states", "States represented"],
                      ["singleShopStates", "States with only one shop"],
                      ["unmatched", "Shops without a recognized state"],
                    ] as const).map(([key, label]) => (
                      <tr key={key} className="border-t border-neutral-100">
                        <th scope="row" className="py-2 font-normal">{label}</th>
                        <td className="py-2 text-right">{report.home[key]}</td>
                        <td className="py-2 text-right">{report.full[key]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 max-w-3xl text-sm text-neutral-600">
                State counts use public shop labels that match one of the 50 U.S. states.
                {" "}{extra > 0 && `The full map includes ${extra} additional shop${extra === 1 ? "" : "s"} beyond the homepage limit of 200. `}
                {report.full.shops === 500 && "The full map reached its 500-shop limit, so more shops may be missing."}
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}

function CategoryCoverage({ rows, readAt }: {
  rows: Awaited<ReturnType<typeof readCatalogCoverage>> | undefined;
  readAt: Date | null;
}) {
  return (
    <section id="category-coverage" aria-labelledby="coverage-title" className="scroll-mt-24">
      <h2 id="coverage-title" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Category coverage</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Compare public listings with open Commission Room requests by category.
        These are signed-out counts. Items without a category are excluded.
      </p>
      {rows === undefined ? (
        <Link href="/admin/metrics?coverage=1#category-coverage" prefetch={false}
          className="inline-block py-3 text-sm font-medium underline underline-offset-4">
          Check categories now
        </Link>
      ) : rows === null ? (
        <p className="mt-3 text-sm" role="status">Category counts are temporarily unavailable.</p>
      ) : (
        <>
          {readAt && (
            <time className="mt-2 block text-xs text-neutral-600" dateTime={readAt.toISOString()}>
              Read {date.format(readAt)} at {readAt.toISOString().slice(11, 16)} UTC
            </time>
          )}
          <div className="mt-3 rounded-2xl bg-white px-3 sm:px-4">
            <table className="w-full table-fixed text-left text-sm tabular-nums [overflow-wrap:anywhere]">
              <caption className="sr-only">Public listings and open custom requests by category</caption>
              <thead>
                <tr>
                  <th scope="col" className="w-2/5 py-3">Category</th>
                  <th scope="col" className="py-3 text-right">Listings</th>
                  <th scope="col" className="py-3 text-right">Requests</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ key, label, listings, requests }) => (
                  <tr key={key} className="border-t border-neutral-100">
                    <th scope="row" className="py-2 font-medium">
                      {label}
                      {listings === 0 && requests > 0 && (
                        <span className="block text-xs text-amber-900">Requests only</span>
                      )}
                    </th>
                    <td className="text-right">{number.format(listings)}</td>
                    <td className="text-right">{requests > 0 ? (
                      <Link href={`/commission?category=${key}`} prefetch={false}
                        aria-label={`View ${label} requests (${number.format(requests)} public)`}
                        className="inline-block min-w-10 py-2 underline underline-offset-4">
                        {number.format(requests)}
                      </Link>
                    ) : 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 max-w-3xl text-sm text-neutral-600">
            A listing can be out of stock. A request may already have replies.
            Open a count to review the requests visible to your account.
          </p>
        </>
      )}
    </section>
  );
}

function ReportIndex({ trends, quotes, searches }: {
  searches: SearchWeek["state"];
  trends: WeeklyData["state"];
  quotes: QuoteWeek["state"];
}) {
  const sections = [
    ["follow-up", "Follow up"],
    ["snapshot", "Marketplace totals"],
    ["activity-signals", "Activity signals"],
    ["coverage-title", "Category coverage"],
    ["map-coverage-title", "Map coverage"],
  ];
  if (searches !== "disabled") sections.push(["search-coverage", "Search results"]);
  if (trends === "available") sections.push(["new-accounts", "New accounts"]);
  if (trends !== "disabled") sections.push(["shops", "Shops and first sales"]);
  if (trends === "available") sections.push(["shop-sales", "Shops selling again"]);
  if (quotes !== "disabled") sections.push(["quote-health", "Delivery options"]);
  if (trends === "available") sections.push(
    ["checkout", "Checkout and shipping"],
    ["deadlines", "Order preparation"],
    ["delivery-cases", "Buyer cases"],
    ["commission-interest", "Commission interest"],
    ["buyer-purchases", "Buyers purchasing again"],
    ["early-buyers", "First and repeat payments"],
  );
  return (
    <details className="mt-1 text-sm">
      <summary className="w-fit cursor-pointer py-3 font-medium">Jump to a section</summary>
      <nav aria-label="Metric sections" className="grid gap-x-4 border-t border-neutral-200 sm:grid-cols-2 lg:grid-cols-3">
        {sections.map(([id, label]) => (
          <a key={id} href={`#${id}`} className="py-3 underline underline-offset-4">{label}</a>
        ))}
      </nav>
    </details>
  );
}

export default async function AdminMetricsPage({ searchParams }: {
  searchParams: Promise<{ coverage?: string | string[] }>;
}) {
  const staff = await requireAdminPageAccess("ADMIN");
  if (!staff) return <AdminPinGate />;
  const request = (await searchParams).coverage;
  const showCoverage = request === "1";
  const showMap = request === "map";
  const coverageReadAt = showCoverage || showMap ? new Date() : null;
  const [stats, activity, cohorts, orders, cases, support, quotes, operations, scheduled, coverage, mapCoverage, workload, searches] = await Promise.all([
    getCachedHomepageStats().catch(() => null),
    readMarketplaceActivity(staff.id),
    readShopCohorts(staff.id),
    reviewNeededForRequest(staff.id).catch(() => null),
    getStaffActiveCaseCountForRequest(staff.id).catch(() => null),
    supportDeadlinesForRequest(staff.id).catch(() => null),
    readQuoteWeek(),
    readOpsSnapshot(),
    readScheduledReports(),
    showCoverage ? readCatalogCoverage() : undefined,
    showMap ? readMapCoverage() : undefined,
    readRefundWorkload(staff.id),
    readSearchWeek(),
  ]);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-3xl">Marketplace metrics</h1>
        <ReportIndex trends={cohorts.state} quotes={quotes.state} searches={searches.state} />
      </div>
      <section aria-labelledby="follow-up">
        <h2 id="follow-up" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Follow up</h2>
        <div className="mt-3 grid gap-3 lg:grid-cols-3">
          <QueueLink href="/admin/flagged" title="Orders needing review" count={orders?.totalCount ?? null} />
          <QueueLink href="/admin/cases" title="Active cases" count={cases} />
          <QueueLink href="/admin/support" title="Open support requests" count={support?.active ?? null} overdue={support?.overdue} />
        </div>
        <RefundWorkload report={workload} />
        <Operations snapshot={operations} />
        <ConnectCheck report={scheduled.connect} />
        <CheckoutChecks report={scheduled.checks} />
        <ScheduledCases report={scheduled.caseBatches} />
        <ScheduledEmail report={scheduled.batches} />
        <RecoveryChecks report={scheduled.retries} />
        <RecoveryChecks report={scheduled.disputes} dispute />
      </section>
      <Snapshot stats={stats} />
      <ActivitySignals activity={activity.state === "available" ? activity.data : null} />
      <CategoryCoverage rows={coverage} readAt={coverageReadAt} />
      <MapCoverage report={mapCoverage} readAt={coverageReadAt} />
      <SearchResults week={searches} />
      {cohorts.state === "available" && <NewAccounts rows={cohorts.rows} />}
      <NewShops data={cohorts} />
      {cohorts.state === "available" && <RepeatActivity rows={cohorts.rows} />}
      <DeliveryOptions week={quotes} />
      {cohorts.state === "available" && (
        <>
          <Checkout rows={cohorts.rows} quotesDisabled={quotes.state === "disabled"} />
          <Deadlines rows={cohorts.rows} />
          <DeliveryCases rows={cohorts.rows} />
          <CommissionInterest rows={cohorts.rows} />
          <RepeatActivity rows={cohorts.rows} buyers />
          <EarlyBuyers rows={cohorts.rows} />
        </>
      )}
    </div>
  );
}
