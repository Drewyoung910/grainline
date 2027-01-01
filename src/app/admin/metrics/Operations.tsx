import Link from "next/link";
import { packageStage } from "@/lib/packageStage.mjs";
import type { ScheduledReports } from "@/lib/adminScheduledRuns";
import type { readRefundWorkload } from "@/lib/adminRefundWorkload";
import type { OpsSnapshot } from "@/lib/adminOpsSnapshot";
import { date, number, share, times } from "./format";

export function QueueLink({ title, count, href, overdue, hint }: {
  hint?: string;
  title: string;
  count: number | null;
  href: string;
  overdue?: number | null;
}) {
  return (
    <Link href={href} prefetch={false} className="flex items-center justify-between gap-2 rounded-2xl bg-white p-4 shadow-sm hover:shadow-md focus-visible:outline-2">
      <span className="text-sm">
        {title}
        {hint && <span className="block text-neutral-600">{hint}</span>}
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
          <dt>{href ? <Link prefetch={false} className="underline underline-offset-4" href={href}>{label}</Link> : label}</dt>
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

// Use the same closed windows as the detail cards. A usable run may have
// reported an error, and an older payment warning survives a newer gap.
type RefundReport = Awaited<ReturnType<typeof readRefundWorkload>>;

function emailWarnings(snapshot: OpsSnapshot) {
  return snapshot.state === "complete" ? snapshot.issues.filter(issue => issue.emailSignal) : [];
}

export function FollowUpSummary({ reports, operations, workload }: {
  reports: ScheduledReports;
  operations: OpsSnapshot;
  workload: RefundReport;
}) {
  const { checks, retries, disputes, connect, caseBatches, batches } = reports;
  const links: { id: string; title: string; reasons: string[] }[] = [];
  function add(id: string, title: string, report: ScheduledReports[keyof ScheduledReports], ...signals: (string | false)[]) {
    const reasons = signals.filter((message): message is string => Boolean(message));
    if (report?.failed) reasons.unshift("failed runs");
    if (!report) reasons.push("report unavailable");
    else if (report.freshness?.trailingGaps) {
      const gaps = report.freshness.trailingGaps;
      reasons.push(gaps === 1 ? "latest check lacks counts" : `last ${gaps} checks lack counts`);
    }
    if (reasons.length) links.push({ id, title, reasons });
  }

  add("checkout-safeguards", "Checkout", checks,
    checks?.latestPaid != null && "payment without a matching order",
    checks?.paidChecks?.latestUnverified != null && "payment with unknown order status",
    Boolean(checks?.errors) && "repair errors",
    checks?.latestMissingPaymentDetail != null && "incomplete payment detail",
    Boolean(checks?.limited || checks?.timedOut) && "processing limit reached");
  if (workload.state === "unavailable") {
    links.push({ id: "refund-work", title: "Refunds", reasons: ["report unavailable"] });
  } else if (workload.state === "available" && workload.outsideQueue > 0) {
    links.push({ id: "refund-work", title: "Refunds", reasons: ["paid orders without a saved review flag"] });
  }
  for (const [id, title, report] of [
    ["postage-retries", "Label costs", retries],
    ["dispute-recovery", "Disputes", disputes],
  ] as const) {
    add(id, title, report,
      Boolean(report?.totals?.skipped) && "unconfirmed outcomes",
      Boolean(report?.totals?.manualReview) && "failures sent for manual review",
      Boolean(report?.totals && report.totals.failed > report.totals.manualReview) && "failed attempts without referral");
  }
  if (operations.state === "complete") {
    if (operations.issues.length) {
      links.push({ id: "hourly-operations", title: "Hourly check", reasons: ["flagged issues"] });
    }
  } else if (operations.state !== "running") {
    links.push({ id: "hourly-operations", title: "Hourly check", reasons: [{
      delayed: "taking longer than expected", failed: "failed", stale: "latest check missing", unavailable: "report unavailable",
    }[operations.state]] });
  }
  add("connect-check", "Shop payments", connect,
    Boolean(connect?.counts?.failed || connect?.counts?.skippedUnsupported) && "unverified connections",
    Boolean(connect?.counts?.disabled) && "charges disabled locally");
  add("case-follow-up", "Cases", caseBatches,
    Boolean(caseBatches?.noticeIssues) && "notice errors",
    Boolean(caseBatches?.limited) && "processing limit reached");
  add("email-batches", "Email", batches,
    Boolean(batches?.totals?.failed) && "failed attempts",
    ...emailWarnings(operations).map(issue => {
      if (issue.emailSignal === "stopped") return "retries stopped";
      if (issue.emailSignal === "overdue") return "overdue jobs";
      return "webhook alerts";
    }),
    (batches?.runsWithDeferrals ?? 0) > 1 && "repeated deferrals",
    (batches?.runsWithQuotaHolds ?? 0) > 1 && "repeated quota holds",
    (batches?.consecutiveFull ?? 0) > 1 && "consecutive full batches");

  if (!links.length) return null;
  return (
    <nav aria-label="Work to review" className="mt-3 rounded-2xl bg-amber-50 p-4 text-sm text-amber-950">
      <h3 className="font-semibold">Work to review</h3>
      <p className="mt-1">Check current records before acting. Counts can overlap. Earlier warnings may have cleared.
        Missing counts don’t confirm a failure.</p>
      <ul className="mt-2 grid gap-x-5 sm:grid-cols-2">
        {links.map(({ id, title, reasons }) => (
          <li key={id}>
            <a href={`#${id}`} className="block py-2 underline-offset-4 hover:underline">
              <span className="font-medium underline">{title}</span> · {reasons.join(", ")}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function ScheduleFreshness({ coverage }: {
  coverage: Pick<NonNullable<ScheduledReports["checks"]>, "freshness" | "latestFailedRun">;
}) {
  const report = coverage.freshness;
  const label = {
    missing: "has no record",
    failed: "failed",
    unfinished: "hasn’t finished",
    unusable: "has no usable counts",
    reported: "has usable counts",
  }[report.latest];
  return (
    <p className={report.trailingGaps ? "mt-1 font-medium text-amber-900" : "mt-1 text-neutral-600"}>
      The latest scheduled check {label}.
      {coverage.latestFailedRun != null && (
        <span className="mt-1 block font-medium text-amber-900">
          Latest failed run · {times.format(coverage.latestFailedRun)} UTC slot.
          Check what finished before retrying. A later run may cover different work.
        </span>
      )}
      {report.trailingGaps > 1 && ` ${report.trailingGaps} consecutive checks lack usable counts.`}
    </p>
  );
}

export function CheckoutChecks({ report }: { report: ScheduledReports["checks"] }) {
  return (
    <div className="mt-3 rounded-2xl bg-white p-4 text-sm shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id="checkout-safeguards" data-scroll-anchor="" tabIndex={-1} className="font-semibold">Checkout safeguards</h3>
        {report && <span className="text-xs text-neutral-600">{times.formatRange(report.start, report.end)} UTC</span>}
      </div>
      <p className="mt-2 text-neutral-600">
        <strong>Multi-item shipping in this build. </strong>
        {packageStage.PACKAGE_QUOTES_PAUSED
          ? "Shipping quotes are paused. Local pickup may still be available."
          : packageStage.PER_UNIT_SHIPPING
            ? "Carrier quotes use one box per item with the same service for all boxes."
            : "Carrier quotes combine item weights in one box. This can raise rates for heavy items."}
      </p>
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
          {report.completed < 96 && <ScheduleFreshness coverage={report} />}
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
                  {report.latestRepairError != null && (
                    <>Latest check with repair errors ·{" "}
                      <time dateTime={new Date(report.latestRepairError).toISOString()}>{times.format(report.latestRepairError)} UTC slot</time>.{" "}</>
                  )}
                  {report.paidChecks
                    ? `Payment breakdown available for ${report.paidChecks.covered} of ${report.errors} checks with repair errors. Checks with an unverified order after payment in that group: ${report.paidChecks.unverified}.`
                    : "The report can’t tell whether repair errors involved a paid checkout."}
                </p>
              )}
              {report.latestMissingPaymentDetail != null && (
                <p className="mt-2 text-sm text-amber-900">
                  Payment detail missing or inconsistent for {report.errors - (report.paidChecks?.covered ?? 0)} of {report.errors} checks with errors.
                  {" "}Check the repair logs for those windows, starting with{" "}
                  <time dateTime={new Date(report.latestMissingPaymentDetail).toISOString()}>
                    {times.format(report.latestMissingPaymentDetail)} UTC
                  </time>. A missing breakdown alone doesn’t establish that anyone paid.
                </p>
              )}
              {report.causes ? (
                <details className="mt-3 rounded-xl bg-neutral-50 p-3">
                  <summary className="cursor-pointer font-medium">
                    Repair causes available for {report.causes.covered} of {report.errors} checks with errors
                  </summary>
                  <p className="mt-2 text-xs text-neutral-600">
                    Each row counts checks with that issue. One check can appear in several rows.
                  </p>
                  <CheckCounts rows={[
                    ["Couldn’t retrieve checkout", report.causes.retrieveFailed],
                    ["Couldn’t confirm checkout expiration", report.causes.expireFailed],
                    ["Unrecognized checkout state", report.causes.unknownState],
                    ["Local processing error", report.causes.repairFailed],
                    ["Ran out of time", report.causes.budgetSkipped],
                  ]} />
                  <p className="mt-2 text-xs text-neutral-600">
                    Compare checkout status with the order before releasing stock. For local errors, check the repair job logs.
                  </p>
                </details>
              ) : report.errors > 0 && (
                <p className="mt-1 text-xs text-neutral-600">Detailed repair causes unavailable for these checks.</p>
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

export function ConnectCheck({ report }: { report: ScheduledReports["connect"] }) {
  const counts = report?.counts;
  return (
    <div className="mt-3 rounded-2xl bg-white p-4 text-sm shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id="connect-check" data-scroll-anchor="" tabIndex={-1} className="font-semibold">Shop payment status check</h3>
        {report && <span className="text-xs text-neutral-600">Scheduled {times.format(report.start + 17 * 60000)} UTC</span>}
      </div>
      {!counts ? (
        <p className="mt-1 text-amber-900">
          {report?.failed ? "The check failed." : report?.unfinished ? "The check hasn’t finished." :
            report?.missing ? "No scheduled check was recorded." : "Payment status counts unavailable."} Check worker alerts.
        </p>
      ) : (
        <>
          {counts.scanned === 0 ? (
            <p className="mt-2">The check ran but scanned no connections.</p>
          ) : (
            <p className="mt-2 font-medium">
              Charge status verified for {number.format(counts.refreshed)} of {number.format(counts.scanned)} scanned connections ({share(counts.refreshed, counts.scanned)}).
            </p>
          )}
          {counts.scanned > 0 && <CheckCounts rows={[
            ["Verified with charges enabled locally", counts.refreshed - counts.disabled],
            ["Verified with charges disabled locally", counts.disabled],
            ["Could not verify", counts.failed],
            ["Unsupported or missing connection", counts.skippedUnsupported],
          ]} />}
          {(counts.failed > 0 || counts.skippedUnsupported > 0) && (
            <p className="mt-1 text-amber-900">Some connections remain unverified. Check the Stripe Connect job logs before assuming charges are disabled.</p>
          )}
          <p className="mt-1 text-xs text-neutral-600">
            {counts.refreshed > 0 && <>Status changed in either direction for {number.format(counts.changed)} of the verified connections. </>}
            Latest eligible six-hour check. {counts.scanned > 0 && "Changed and disabled counts can overlap. "}
            This checks charges only. Payouts are separate.
          </p>
        </>
      )}
    </div>
  );
}

export function RecoveryChecks({ report, dispute = false }: { dispute?: boolean; report: ScheduledReports["retries"] }) {
  const totals = report?.totals;
  return (
    <div className="mt-3 rounded-2xl bg-white p-4 text-sm shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id={dispute ? "dispute-recovery" : "postage-retries"} data-scroll-anchor="" tabIndex={-1} className="font-semibold">{dispute ? "Dispute recovery" : "Shipping label cost retries"}</h3>
        {report && <span className="text-xs text-neutral-600">{times.formatRange(report.start, report.end)} UTC</span>}
      </div>
      {!report ? <p className="mt-1 text-amber-900">{dispute ? "Recovery" : "Retry"} counts unavailable. Check worker alerts.</p> : (
        <p className={report.completed === 48 ? "mt-1" : "mt-1 text-amber-900"}>
          {report.completed} of 48 half-hour checks reported.
          {report.completed < 48 && <> {report.failed} failed, {report.unfinished} unfinished, {report.missing} missing, {report.unusable} unusable.</>}
        </p>
      )}
      {report && report.completed < 48 && <ScheduleFreshness coverage={report} />}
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
          {totals.failed > totals.manualReview && report.latestOtherFailure != null && (
            <p className="mt-1 text-amber-900">
              Latest failure without a referral ·{" "}
              <time dateTime={new Date(report.latestOtherFailure).toISOString()}>{times.format(report.latestOtherFailure)} UTC slot</time>.
              {" "}Check later runs and current records before retrying. A failed attempt can still have moved money.
            </p>
          )}
          {totals.manualReview > 0 && report.latestReview != null && (
            <p className="mt-1 text-amber-900">
              Last scheduled check reporting a referral for manual review:{" "}
              <time dateTime={new Date(report.latestReview).toISOString()}>{times.format(report.latestReview)} UTC</time>.{" "}
              Check the current {dispute ? "dispute" : "label cost"} status. Some referrals may already be resolved.
            </p>
          )}
          {totals.skipped > 0 && (
            <p className="mt-1 text-amber-900">
              {report?.latestUnconfirmed != null && (
                <>Last scheduled check reporting an unconfirmed outcome:{" "}
                  <time dateTime={new Date(report.latestUnconfirmed).toISOString()}>{times.format(report.latestUnconfirmed)} UTC</time>.{" "}</>
              )}
              Check unconfirmed {dispute ? "actions" : "deductions"} against provider and local records before taking action.
              A later attempt may have resolved the issue.
            </p>
          )}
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

export function ScheduledCases({ report }: { report: ScheduledReports["caseBatches"] }) {
  const totals = report?.totals;
  return (
    <div className="mt-3 rounded-2xl bg-white p-4 text-sm shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id="case-follow-up" data-scroll-anchor="" tabIndex={-1} className="font-semibold">Daily case follow-up</h3>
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
          {report.completed < 7 && <ScheduleFreshness coverage={report} />}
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

function EmailQueueWarnings({ snapshot }: { snapshot: OpsSnapshot }) {
  const warnings = emailWarnings(snapshot);
  if (snapshot.state !== "complete") return (
    <p className="mt-2 text-sm text-neutral-600">
      No current hourly queue check. Batch counts alone can’t rule out waiting or stopped jobs.
    </p>
  );
  if (!warnings.length) return (
    <p className="mt-2 text-xs text-neutral-600">
      The hourly check flagged no email issues. A clean check can miss delayed retries or stalled jobs.
      Check the queue before assuming mail is current.
    </p>
  );
  return (
    <div className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
      <h4 className="font-medium">Hourly email alerts · {times.format(snapshot.started)} UTC</h4>
      <ul className="mt-1 space-y-1">
        {warnings.map(({ emailSignal, count, label }) => (
          <li key={emailSignal}>
            <strong>{label}: {number.format(count)}.</strong>{" "}
            {emailSignal === "stopped"
              ? "Automatic retries ended. Verify the original job and provider record before considering a resend."
              : emailSignal === "overdue"
                ? "Check worker availability and the oldest due jobs. The count can miss delayed retries or stalled jobs."
                : "Check Resend webhook processing. These are unresolved events, not a bounce count."}
          </li>
        ))}
      </ul>
      <p className="mt-2">These are the same alerts as the hourly check. They can overlap with batch counts.</p>
    </div>
  );
}

export function ScheduledEmail({ report, snapshot }: { report: ScheduledReports["batches"]; snapshot: OpsSnapshot }) {
  const heading = <h3 id="email-batches" data-scroll-anchor="" tabIndex={-1} className="text-sm font-semibold">Scheduled email batches</h3>;
  if (!report) return (
    <div className="mt-3 rounded-2xl bg-white p-4 shadow-sm">
      {heading}
      <EmailQueueWarnings snapshot={snapshot} />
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
      {completed < 12 && <ScheduleFreshness coverage={report} />}
      <EmailQueueWarnings snapshot={snapshot} />
      {totals && (
        <>
          <p className="mt-1 text-neutral-600">
            {totals.picked === 0 ? "No jobs claimed in validated runs. The queue may still contain deferred or stopped jobs." :
              <>Validated runs claimed {number.format(totals.picked)} jobs. Retries count again.</>}
          </p>
          {report.consecutiveFull > 1 && (
            <p className="mt-2 font-medium text-amber-900">
              The last {report.consecutiveFull} scheduled runs each claimed the maximum of {report.batchLimit} jobs.
              Check the age of waiting jobs. Full batches alone don’t prove a backlog.
            </p>
          )}
          {report.runsWithQuotaHolds > 1 && (
            <p className="mt-2 font-medium text-amber-900">
              Quota limits held work in {report.runsWithQuotaHolds} runs. Check recipient and service limits
              before changing capacity. These counts can include different jobs.
            </p>
          )}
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
          {report.latestFailedAttempt != null && <>Latest batch reporting failed attempts · {times.format(report.latestFailedAttempt)} UTC slot.{" "}</>}
          A failure can happen before sending or after the provider accepted an email.
          Check the original job and provider records before resending.
        </p>
      )}
      <p className="mt-2 text-xs text-neutral-600">
        <a href="#hourly-operations" className="font-medium underline underline-offset-4">Check hourly operations</a>{" "}
        for overdue jobs and stopped retries. Only completed scheduled runs have counts. Immediate sends are separate.
        Provider acceptance doesn’t confirm inbox delivery. Failed attempts may retry.
      </p>
      <details className="mt-2 text-xs text-neutral-600">
        <summary className="cursor-pointer py-2 font-medium">Why messages and emails don’t match</summary>
        <p>One send can include text and several attachments. A message can be saved without an
          email because of preferences or the shared five-minute conversation limit.
          Bell notifications are separate. These batches include other email types too.</p>
        <p className="mt-2">Skipped jobs can include expired retry windows, changed eligibility or a lost claim.
          Check stopped jobs separately. A skip doesn’t establish whether an earlier send reached the provider.</p>
        <p className="mt-2">The hourly check flags overdue jobs and unacknowledged jobs whose retries stopped.
          A clear check can miss delayed retries, stalled processing and work deferred to a future time. Resend alerts
          count unprocessed webhook records needing attention, not the number of bounced emails.</p>
      </details>
    </div>
  );
}

export function RefundWorkload({ report }: { report: RefundReport }) {
  if (report.state === "disabled") return null;
  if (report.state === "unavailable") {
    return <p id="refund-work" data-scroll-anchor="" tabIndex={-1} role="status" className="mt-3 text-sm text-amber-900">Refund workload unavailable. Check the order and case queues. They can miss open refunds. Retry the report before assuming the queue is clear.</p>;
  }
  const { measuredAt, orders, blocked, cases, makers, other, outsideQueue, recordedCases } = report;
  return (
    <div className="mt-3 rounded-2xl bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id="refund-work" data-scroll-anchor="" tabIndex={-1} className="text-sm font-semibold">Refund work in progress</h3>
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
            <p className="mt-2 text-sm">Includes {number.format(recordedCases)} {recordedCases === 1 ? "case" : "cases"} with a refund record. Check the current case status before closing.</p>
          )}
          <p className="mt-2 text-sm">
            {number.format(orders - outsideQueue)} of {number.format(orders)} with a saved review flag at this check.
            {orders > outsideQueue && (
              <>
                {" "}<Link href="/admin/orders?filter=review" prefetch={false} className="font-medium underline underline-offset-4">
                  View orders needing review
                </Link>{" "}
                (all review reasons, including other work).
              </>
            )}
          </p>
          {outsideQueue > 0 && (
            <p className="mt-1 text-sm text-amber-900">
              {number.format(outsideQueue)} without a saved review flag. Some requests may still be processing.{" "}
              Refund evidence can still put these orders in the review queue. If the gap persists, ask payments support to check the refund records
              using the UTC time above.
            </p>
          )}
        </>
      )}
      <p className="mt-1 text-sm text-neutral-600">
        Each paid order counts once. This report excludes payments without a local order.
        A refund can still need attention in Stripe after its local claim closes.{" "}
        <Link href="/admin/flagged" prefetch={false} className="font-medium underline underline-offset-4">
          Review flagged orders
        </Link>{" "}
        and check the original payment before acting. Don’t retry a refund based on this count.
      </p>
    </div>
  );
}

export function Operations({ snapshot }: { snapshot: OpsSnapshot }) {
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
        <h3 id="hourly-operations" data-scroll-anchor="" tabIndex={-1} className="text-sm font-semibold">Hourly operations check</h3>
        {snapshot.state !== "unavailable" && (
          <time className="text-xs text-neutral-600" dateTime={new Date(snapshot.started).toISOString()}>
            Started {date.format(snapshot.started)} at {new Date(snapshot.started).toISOString().slice(11, 16)} UTC
          </time>
        )}
      </div>
      <p className={attention ? "mt-1 text-sm font-medium text-amber-900" : "mt-1 text-sm text-neutral-600"}>
        {!complete ? status[snapshot.state] : attention
          ? "Review the flagged checks below. Counts may overlap or have changed since this check."
          : "No issues reported by the last check. Scheduled reports cover separate time windows."}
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
