import type { SearchWeek } from "@/lib/searchCoverage";
import type { QuoteWeek } from "@/lib/quoteReliability";
import type { readShopCohorts } from "@/lib/adminMarketplaceSummary";
import type { readRefundWorkload } from "@/lib/adminRefundWorkload";
import { type DatedSnapshot, date, number, portion, share, times } from "./format";

type RefundReport = Awaited<ReturnType<typeof readRefundWorkload>>;

const setupLabels = {
  inactive: ["Paused or inactive", "Includes shops that chose to pause orders. This alone doesn’t indicate a setup problem."],
  payment: ["Payment setup", "Check the connection, account support and ability to accept charges."],
  listing: ["No public listing", "Drafts, archived pieces and private commissions don’t appear in public browse."],
  inventory: ["Stock, options or price", "Check public availability, stock, variant choices and the minimum payout for one item. This estimate excludes shipping and gift wrap. Paid shipping or a larger basket may still qualify."],
  delivery: ["Delivery setup", "Check pickup, flat rates or the shipping origin and package for the same eligible piece."],
  pickup: ["Pickup only", "At least one piece qualifies for pickup. Local sales may be intentional."],
  shipping: ["Shipping configured", "At least one piece passes the shipping checks. Pickup may also be available."],
} as const;

type WeeklyData = Awaited<ReturnType<typeof readShopCohorts>>;
type Week = Extract<WeeklyData, { state: "available" }>["rows"][number];

// The staff reader verifies 12 consecutive weeks in descending order.
function weekRange(rows: Week[]) {
  const oldest = rows.at(-1);
  return oldest ? date.formatRange(Date.parse(oldest.week_start), Date.parse(rows[0].week_start) + 6 * 86400000) + " UTC" : "";
}

// The last entry in a Monday–Sunday cohort needs the full window.
// These dates come from the reporting calendar, even when all counts are hidden.
function cohortClose(week: string, days: 2 | 7 | 30 | 60) {
  return Date.parse(week) + (7 + days) * 86400000;
}

// Keep the reporting calendar intact when intermediate weeks are suppressed.
// Never derive a missing outcome from an earlier payment window.
function WithheldWeek({ start }: { start: string }) {
  return (
    <div className="flex flex-wrap justify-between gap-2 py-2 text-neutral-600">
      <dt>Week of <time dateTime={start}>{date.format(Date.parse(start))}</time></dt>
      <dd>Withheld</dd>
    </div>
  );
}

// A rounded 50% can contradict the interval determined from exact shop counts.
function firstSaleRate(paid: number, total: number, showTotal = true) {
  const rounded = share(paid, total);
  const rate = rounded === "50%" && paid !== total / 2
    ? (paid < total / 2 ? "just under 50%" : "just over 50%")
    : rounded;
  const count = showTotal ? `${number.format(paid)} of ${number.format(total)}` : number.format(paid);
  return `${count} (${rate})`;
}

function LaterSales({ rows, asOf }: { rows: Week[]; asOf: number }) {
  const eligible = rows.filter(row => cohortClose(row.week_start, 60) <= asOf);
  const next = rows.findLast(row => cohortClose(row.week_start, 60) > asOf);
  const firstSaleRows = eligible.map(({ week_start, shops_started, paid_in_30_days, first_paid_days_30_to_60: later }) => {
    if (later === null || shops_started === null || paid_in_30_days === null) {
      return <WithheldWeek key={week_start} start={week_start} />;
    }
    const waiting = shops_started - paid_in_30_days;
    const paidBy60 = paid_in_30_days + later;
    const half = Math.ceil(shops_started / 2);
    const halfway = paid_in_30_days >= half ? "Reached 50% before day 30"
      : paidBy60 >= half ? "Reached 50% during days 30–59"
      : "Below 50% at day 60";
    return (
      <div key={week_start} className="grid gap-3 py-4 tabular-nums lg:grid-cols-[11rem_1fr_1fr_1.3fr]">
        <dt className="font-medium">
          Week of {date.format(Date.parse(week_start))}
          <span className="mt-1 block text-xs font-normal text-neutral-600">{halfway}</span>
        </dt>
        <dd>
          <span className="block text-neutral-600">All shops by day 30</span>
          <strong>{firstSaleRate(paid_in_30_days, shops_started)}</strong>
        </dd>
        <dd>
          <span className="block text-neutral-600">All shops by day 60</span>
          <strong>{firstSaleRate(paidBy60, shops_started)}</strong>
          <span className="block text-xs text-neutral-600">{number.format(shops_started - paidBy60)} still waiting at day 60</span>
        </dd>
        <dd>
          <span className="block text-neutral-600">Of those still waiting at day 30</span>
          <strong>{firstSaleRate(later, waiting)}</strong>
        </dd>
      </div>
    );
  });
  return (
    <>
      <h3 className="mt-6 text-lg font-semibold">First sales within 60 days</h3>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        The first two figures follow all shops that started that week. The week label shows
        the first 30-day period when at least half had made a first sale, if any.
        The last figure shows how many shops
        with no sale in their first 30 days made a first sale in the next 30 days.
        We wait 60 days after the start week ends. At least 10 shops must
        have made a first sale in each period, and at least 10 must still have no sale at 60 days.
      </p>
      <p className="mt-2 text-sm text-neutral-600">
        Eligible start weeks cover {weekRange(eligible)}. Withheld weeks don’t imply zero sales.
        {next && <> The next window closes {date.format(cohortClose(next.week_start, 60))} UTC.</>}
      </p>
      {eligible.some(row => row.first_paid_days_30_to_60 !== null) ? (
        <dl className="mt-3 divide-y divide-neutral-200 rounded-2xl bg-white px-4 text-sm">{firstSaleRows}</dl>
      ) : <p className="mt-3 text-sm">No eligible week meets the group requirements for a 60-day result.</p>}
    </>
  );
}

export function NewAccounts({ rows }: { rows: Week[] }) {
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
        {peak === 0 ? "All weeks are withheld. " + weekRange(rows) + ". " : ""}We withhold counts below 10, including zero.
      </p>
    </section>
  );
}

const setupKeys = Object.keys(setupLabels) as (keyof typeof setupLabels)[];

// A shop that offers both appears under shipping alone. A missing cell
// can be withheld, so neither zero nor subtraction is a safe substitute.
function deliveryShare(row: Week) {
  const { shipping, pickup } = row.setup_now ?? {};
  if (shipping === undefined || pickup === undefined || row.shops_started === null) return null;
  return portion(shipping + pickup, row.shops_started);
}

// Compare only disclosed cells. A gap between weeks is not a zero or a trend.
function SetupComparison({ rows }: { rows: Week[] }) {
  const comparable = setupKeys.filter(key =>
    rows.filter(row => row.setup_now?.[key] !== undefined).length >= 2
  );
  if (!comparable.length) return null;
  return (
    <details className="mt-3 rounded-2xl bg-white px-4 text-sm">
      <summary className="cursor-pointer py-3 font-medium">Compare setup across start weeks</summary>
      <p className="max-w-3xl text-neutral-600">
        Dates are the Mondays of the weeks shops joined. All figures describe today’s setup. Older shops have had more time to set up.
        Only categories with figures for at least two weeks appear here.
      </p>
      <div className="divide-y divide-neutral-200 pb-3">
        {comparable.map(key => (
          <div key={key} className="py-3">
            <h3 className="font-medium">{setupLabels[key][0]}</h3>
            <dl className="mt-1 grid gap-x-6 gap-y-2 tabular-nums sm:grid-cols-2 xl:grid-cols-3">
              {rows.map(({ week_start, setup_now, shops_started }) => {
                const size = setup_now?.[key];
                return (
                  <div key={week_start} className="flex flex-wrap justify-between gap-x-2">
                    <dt><time dateTime={week_start}>{date.format(Date.parse(week_start))}</time></dt>
                    <dd className={size === undefined ? "text-neutral-600" : "font-medium"}>
                      {size === undefined || shops_started === null ? "Withheld" : portion(size, shops_started)}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
        ))}
      </div>
    </details>
  );
}

export function ShopSetup({ rows }: { rows: Week[] }) {
  const firstVisible = rows.find(row => row.setup_now);
  return (
    <section aria-labelledby="shop-setup">
      <h2 id="shop-setup" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Current setup by start week</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        This shows where shops stand today. Start weeks cover {weekRange(rows)}.
        A setup gap today doesn’t show when a shop first became ready or whether its maker abandoned setup.
        Each shop counts once, under the first issue found
        or the best available delivery option. We check one unit at a time, excluding shipping
        and gift wrap from the minimum payout check. A shop’s setup can change after signup.
      </p>
      <p className="mt-2 max-w-3xl text-sm text-neutral-600">
        Shipping means at least one eligible public piece has a flat rate (including zero) or a shipping origin
        and package within checkout limits. Each blank measurement uses the matching shop default.
        A free shipping threshold alone doesn’t qualify. A carrier may still decline a destination.
        Pickup alone can be a working sales channel. A shop can qualify with one piece even if others
        can’t ship. We don’t test a specific buyer, run a live quote or verify payment here.
        Percentages use all shops started that week. We hide small groups and some additional
        counts to protect privacy. A missing group doesn’t mean zero.
      </p>
      <SetupComparison rows={rows} />
      {firstVisible && firstVisible !== rows[0] && (
        <p className="mt-3 text-sm">
          Newer weeks are withheld. The latest available breakdown starts {date.format(Date.parse(firstVisible.week_start))}.
        </p>
      )}
      {firstVisible ? (
        <div className="mt-3 divide-y divide-neutral-200 rounded-2xl bg-white px-4">
          {rows.map(row => {
            const { week_start, setup_now, shops_started } = row;
            const configured = deliveryShare(row);
            return !setup_now || shops_started === null ? (
              <p key={week_start} className="flex flex-wrap justify-between gap-2 py-2 text-sm text-neutral-600">
                <span>Week of <time dateTime={week_start}>{date.format(Date.parse(week_start))}</time></span>
                <span>Withheld</span>
              </p>
            ) : (
              <details key={week_start} open={week_start === firstVisible.week_start} className="py-3 text-sm">
                <summary className="cursor-pointer font-medium">
                  Week of <time dateTime={week_start}>{date.format(Date.parse(week_start))}</time>
                  {" · "}{number.format(shops_started)} shops started
                  {configured && (
                    <span className="mt-1 block text-sm font-normal text-neutral-600">
                      Shipping or pickup configured today · {configured}
                    </span>
                  )}
                </summary>
                <dl className="mt-3 grid gap-x-8 gap-y-2 sm:grid-cols-2">
                  {setupKeys.map((key) => {
                    const size = setup_now[key];
                    if (size === undefined) return null;
                    return (
                      <div key={key} className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 py-1">
                        <dt className="font-medium">{setupLabels[key][0]}</dt>
                        <dd className="font-medium tabular-nums">{portion(size, shops_started)}</dd>
                        <dd className="basis-full text-neutral-600">{setupLabels[key][1]}</dd>
                      </div>
                    );
                  })}
                </dl>
              </details>
            );
          })}
        </div>
      ) : <p className="mt-3 text-sm">No weeks meet the group requirements for a setup breakdown.</p>}
    </section>
  );
}

// Both groups must already be released by the weekly reader. Never infer a
// shorter window from a longer one, or intersect opens with payments.
function listingOpenResult(opened: number | null | undefined, starts: number | null) {
  if (opened == null || starts === null) return undefined;
  return `${portion(opened, starts)} with an open · ${number.format(starts - opened)} without a counted open`;
}

export function NewShops({ data }: { data: WeeklyData }) {
  const hasOpens = data.state === "available" && data.rows.some(row => row.shop_opens !== null);
  const nextOpenWindow = data.state === "available" ? data.rows.findLast(row => !row.mature) : undefined;
  const latestMature = data.state === "available" ? data.rows.find(row => row.mature) : undefined;
  if (data.state === "disabled") return null;
  return (
    <section aria-labelledby="shops">
      <h2 id="shops" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">New shops and first sales</h2>
      {data.state === "unavailable" ? <p role="status">Account and shop trends are temporarily unavailable. Weekly reports for checkout, shipping, order preparation, buyer cases, commission interest and repeat payments are also unavailable.</p> : (
        <>
          <p className="mt-1 max-w-3xl text-sm text-neutral-600">
            Starts count shop profiles still on file, including incomplete setups and internal shops.
            An existing account can start a shop by opening the Workshop, so comparing starts with
            new accounts in the same week can’t tell us what share of signups became makers.
            We measure from profile creation to the first recorded payment with a payment reference.
            An unpaid cancellation doesn’t count. A later cancellation or refund does not change that date.
            Delayed order records can change earlier weeks. These figures do not measure payouts.
            A payment alone doesn’t confirm delivery, pickup or how much the shop kept.
          </p>
          {latestMature && (
            <p className="mt-3 text-sm font-medium">
              Latest complete 30-day window · Week of {date.format(Date.parse(latestMature.week_start))}.{" "}
              {latestMature.paid_in_30_days === null || latestMature.shops_started === null
                ? "Result withheld."
                : <>{firstSaleRate(latestMature.paid_in_30_days, latestMature.shops_started)} recorded a first payment.</>}
            </p>
          )}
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
                    {!mature ? <span className="text-xs text-neutral-600">
                      In progress until {date.format(cohortClose(week_start, 30))} UTC
                    </span> : paid_in_30_days === null || !shops_started ? "Withheld" :
                      <>
                        {firstSaleRate(paid_in_30_days, shops_started, false)}
                        <span className="block text-xs text-neutral-600">
                          {number.format(shops_started - paid_in_30_days)} without a recorded payment by day 30
                        </span>
                        {paid_in_7_days !== null && (
                          <span className="mt-1 block text-xs text-neutral-600">
                            {number.format(paid_in_7_days)} within 7 days,{" "}
                            {number.format(paid_in_30_days - paid_in_7_days)} later in the first 30 days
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
          <LaterSales rows={data.rows} asOf={data.asOf} />
          <h3 className="mt-6 text-lg font-semibold">Listing opens at new shops</h3>
          <p className="mt-1 max-w-3xl text-sm text-neutral-600">
            How many shops in each start week had at least one counted listing open?
            We count the first 7 and 30 full UTC days after profile creation, skipping the partial first day.
            Starts include shops still setting up. Missing opens can reflect unavailable listings,
            deleted records or counting limits. These figures don’t measure search placement or unique visitors.
            We can’t tell which of these shops also went without a payment.
          </p>
          <WeeklyCounts rows={data.rows.slice(1)} labels={{ first: "Within 7 days", month: "Within 30 days" }}
            select={({ shop_opens, shops_started, mature, week_start }) => {
              if (!hasOpens || (!shop_opens && mature)) return null;
              return {
                first: listingOpenResult(shop_opens?.days7, shops_started),
                month: !mature ? `In progress until ${date.format(cohortClose(week_start, 30))} UTC`
                  : listingOpenResult(shop_opens?.days30, shops_started),
              };
            }}
            earlierLabel="Earlier shop start weeks" empty="No start weeks meet the time and group requirements yet." />
          <p className="mt-2 max-w-3xl text-sm text-neutral-600">
            {!hasOpens && nextOpenWindow && (
              <>The next 30-day window closes {date.format(cohortClose(nextOpenWindow.week_start, 30))} UTC
                for shops started the week of {date.format(Date.parse(nextOpenWindow.week_start))}.{" "}</>
            )}
            The most recent start week completes its first 7 full days on{" "}
            {date.format(cohortClose(data.rows[0].week_start, 7))} UTC. We wait for every shop in a week to
            finish each window. Each result requires at least 10 shops
            with an open and 10 without. Showing both also requires 10 more shops with an open after day 7.
          </p>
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
  low: "Under 10% (positive charge)",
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
  if (!rows.some(select)) {
    return (
      <p className="mt-3 text-sm">
        {rows.length > 0 && <span className="block font-medium">{weekRange(rows)}</span>}
        {empty}
      </p>
    );
  }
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

function reportWeek(start: number) {
  return date.formatRange(start, start + 6 * 86400000) + " UTC";
}

function WeeklyCoverage({ week }: { week: Exclude<SearchWeek | QuoteWeek, { state: "disabled" }> }) {
  return (
    <p className="mt-1 text-sm text-neutral-600">
      {reportWeek(week.start)}
      {week.state === "incomplete" && (
        <> · A day with no observations can mean no requests or a collection gap.</>
      )}
    </p>
  );
}

type SearchBands = Extract<SearchWeek, { state: "available" }>["overall"];

function searchRequests(group: SearchBands) {
  return group.empty + group.few + group.many;
}

function searchMissRate(group: SearchBands) {
  const total = searchRequests(group);
  return total ? portion(group.empty, total) : "No requests observed";
}

export function SearchResults({ week }: { week: SearchWeek }) {
  if (week.state === "disabled") return null;
  const filtered = week.state === "available" && week.split ? searchRequests(week.split.filtered) : null;
  function breakdown(title: string, counts: SearchBands) {
    const total = searchRequests(counts);
    if (total === 0) return (
      <div>
        <h3 className="font-semibold">{title}</h3>
        <p className="mt-2 text-sm text-neutral-600">No requests observed in this group.</p>
      </div>
    );
    return <CountBreakdown title={title} total={total} rows={[
      ["No matches", counts.empty], ["1–3 matches", counts.few], ["4 or more matches", counts.many],
    ]} />;
  }
  return (
    <section aria-labelledby="search-coverage">
      <h2 id="search-coverage" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Search results</h2>
      <WeeklyCoverage week={week} />
      {week.state === "available" ? (
        <>
          <p className="mt-1 max-w-3xl text-sm text-neutral-600">
            We counted {number.format(week.total)} first-page
            requests with search text. Reloads, filter changes and background loads can count again.
            Some requests may be missing. Suggestions while typing, category-only browsing and later pages
            are excluded. Sorting or switching views alone doesn’t count as filtering.
          </p>
          {filtered !== null && (
            <p className="mt-2 max-w-3xl text-sm">
              Filters were applied to {portion(filtered, week.total)} requests.
              {filtered > 0 && filtered < week.total && " The groups can have different search terms. A shift in their mix can change the overall no-match rate even if both group rates stay the same."}
            </p>
          )}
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
            {week.overall.empty > 0 && (
              <> Try a representative search before and after removing filters, then check{" "}
                <a href="#coverage-title" className="underline underline-offset-4">category coverage</a>.</>
            )}
          </p>
        </>
      ) : (
        <p role="status" className="mt-2 text-sm">
          {week.state === "withheld" ? "Results are withheld. Reporting needs at least 100 requests and 10 in each nonempty group."
            : week.state === "incomplete" ? "Search coverage is incomplete. No rate is shown."
            : "Search counts are temporarily unavailable."}
        </p>
      )}
    </section>
  );
}

// Pickup can be intentional. Never infer a missing split from the overall option count.
function withoutShipping(week: Extract<QuoteWeek, { state: "available" }>) {
  return week.counts ? portion(week.counts.pickup + week.noOption, week.total) : reportStatus.withheld;
}

export function DeliveryOptions({ week }: { week: QuoteWeek }) {
  if (week.state === "disabled") return null;
  const counts = week.state === "available" ? week.counts : null;
  // Derive shipping only from disclosed outcomes. A withheld pickup count is unknown.
  const shipping = counts && counts.carrier + counts.seller + counts.fallback;
  return (
    <section aria-labelledby="quote-health">
      <h2 id="quote-health" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Delivery options at checkout</h2>
      <WeeklyCoverage week={week} />
      {week.state === "available" ? (
        <>
          <p className="mt-1 max-w-3xl text-sm text-neutral-600">
            Each request reaching rate selection counts once per shop, even when several boxes need rates.
            Each retry or automatic refresh can count again. Some requests may be missing.
            A returned option doesn’t tell us whether the buyer saw it or paid.
            If a price changes before payment, the buyer may need to choose again.
            These counts don’t identify changed prices or rejected selections.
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
                Pickup can still be offered when shipping rates fail.
                {counts.pickup > 0 && <> Across all requests, {withoutShipping(week)} had no shipping offer.
                  Pickup may be intentional. This isn’t a carrier failure rate.</>}
                {counts.fallback > 0 && " A platform fallback can follow a carrier error or an empty rate list."}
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
                  ["Unusable carrier rates or configuration", counts.invalid],
                  ["Package size, weight or lookup limit", counts.packageLimit],
                  ["No usable combined rate", counts.noCommonRate],
                  ["Multi-item shipping paused", counts.paused],
                  ["Empty carrier rate list", counts.empty],
                  ["Other unavailable quotes", counts.error],
                ]} />
                {counts.setup > 0 && (
                  <p className="text-sm text-neutral-600">
                    Check the shipping origin and package details before investigating carrier availability.
                  </p>
                )}
                {counts.filtered > 0 && (
                  <p className="text-sm text-neutral-600">
                    Check the maker’s preferred carriers against the services available for the destination.
                    Retrying the same cart won’t change carrier preferences.
                  </p>
                )}
                {counts.invalid > 0 && (
                  <p className="text-sm text-neutral-600">
                    Check carrier configuration, rate currency and prices before changing maker settings.
                  </p>
                )}
                {counts.empty > 0 && (
                  <p className="text-sm text-neutral-600">
                    Check whether each box has service to the destination. An empty rate list can affect just one box.
                  </p>
                )}
                {counts.paused > 0 && (
                  <p className="text-sm text-neutral-600">
                    Compare the <a className="underline underline-offset-2" href="#checkout-safeguards">shipping rollout status</a> with the build that served these requests.
                  </p>
                )}
                {counts.packageLimit > 0 && (
                  <p className="text-sm text-neutral-600">
                    Check each packed item first. A smaller cart can help with combined weight or too many package sizes.
                    If one item exceeds label limits, ask the maker about delivery.
                  </p>
                )}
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
              <p className="mt-1 text-sm">
                {portion(week.total - week.noOption, week.total)} returned at least one option, including pickup.
                Breakdown withheld because a group is small. We can’t tell how many included shipping.
              </p>
            </>
          )}
        </>
      ) : (
        <p role="status" className="mt-2 text-sm">
          {week.state === "withheld" ? "Counts are withheld to protect small groups. Reporting needs at least 100 requests, including 10 with an option and 10 without."
            : week.state === "incomplete" ? "Delivery coverage is incomplete. No rate is shown."
            : "Delivery option counts are temporarily unavailable."}
        </p>
      )}
    </section>
  );
}

export function Checkout({ rows, quotesDisabled }: { rows: Week[]; quotesDisabled: boolean }) {
  return (
    <section aria-labelledby="checkout">
      <h2 id="checkout" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Checkout and shipping</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Each count needs at least 10 distinct buyers and 10 distinct shops in that UTC week.
        A dash means the count is withheld, which can include zero. Visible counts can omit whole groups.
        Don’t divide paid orders by reservations or quote requests. Each uses a different event and date.
      </p>
      <h3 className="mt-6 text-lg font-semibold">Checkout reservations</h3>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Started {weekRange(rows.slice(0, 2))}. A cart can create a reservation for each shop.
        Resuming the same checkout reuses its reservation. Starting over can create another.
      </p>
      <details className="mt-2 max-w-3xl text-sm text-neutral-600">
        <summary className="cursor-pointer py-2 font-medium">How reservation status changes</summary>
        <p>These are current states. A payment or repair can change an earlier week.
          A session can expire automatically or after cancellation. A delayed payment failure
          counts only when Stripe’s notice released the reservation.</p>
        <p className="mt-2">An open reservation can be past its expiry time.
          A missing session link doesn’t prove that no session existed.
          Neither state confirms a failed payment. Review <a className="underline underline-offset-2" href="#checkout-safeguards">checkout safeguards</a> for payment alerts.</p>
      </details>
      <WeeklyCounts rows={rows.slice(0, 2)} labels={outcomeLabels}
        select={(week) => week.reservation_outcomes} empty="Reservation counts withheld." />
      {quotesDisabled && (
        <p className="mt-3 max-w-3xl text-sm text-neutral-600">
          <strong>Delivery option counts unavailable.</strong> Reservations start after the quote step.
          We don’t have a count of all buyer quote requests.
        </p>
      )}
      <h3 className="mt-6 text-lg font-semibold">Shipping on paid orders</h3>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Paid {weekRange(rows)}. Each shop order counts once, even if it ships in several boxes.
        We compare the buyer’s shipping charge for the whole order with its item subtotal before tax and gift wrap.
        Pickup is separate from free shipping.
      </p>
      <details className="mt-2 max-w-3xl text-sm text-neutral-600">
        <summary className="cursor-pointer py-2 font-medium">What the shipping bands mean</summary>
        <p>For example, $50 shipping on $200 of items falls in the highest band, even if the maker buys two labels.
          The amount the maker spends on postage can differ from what the buyer paid.</p>
        <p className="mt-2">We use recorded USD orders with matching totals, including later refunds.
          These counts can’t show how many buyers declined a quote or which package caused a high price.</p>
      </details>
      <WeeklyCounts rows={rows} labels={shippingLabels}
        select={(week) => week.shipping_bands} empty="Shipping counts withheld." />
    </section>
  );
}

function deadlineResults({ deadline_results: results }: Week) {
  if (!results) return null;
  const { shipping, pickup } = results;
  return {
    shipping: shipping && portion(shipping.met, shipping.met + shipping.missed),
    pickup: pickup && portion(pickup.met, pickup.met + pickup.missed),
  };
}

export function Deadlines({ rows }: { rows: Week[] }) {
  return (
    <section aria-labelledby="deadlines">
      <h2 id="deadlines" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Order preparation</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Orders marked shipped or ready for pickup by their deadline, grouped by week due (UTC).
        A label purchase can mark an order shipped before the carrier has it. A dash means withheld.
      </p>
      <WeeklyCounts rows={rows} labels={{ shipping: "Marked shipped", pickup: "Ready for pickup" }}
        select={deadlineResults} earlierLabel="Earlier deadline weeks" empty="No weeks meet the reporting thresholds yet." />
      <details className="mt-2 max-w-3xl text-sm text-neutral-600">
        <summary className="cursor-pointer py-3 font-medium">How we count orders</summary>
        <p>
          We count an order once. When we track several packages separately, the first label alone doesn’t mark
          the whole order shipped. We use the order’s shipment time.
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

export function DeliveryCases({ rows }: { rows: Week[] }) {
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

export function CommissionInterest({ rows, asOf }: { rows: Week[]; asOf: number }) {
  const latest = Date.parse(rows[0].week_start);
  const closes = cohortClose(rows[0].week_start, 2);
  const pending = closes > asOf;
  return (
    <section aria-labelledby="commission-interest">
      <h2 id="commission-interest" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Commission Room interest</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        How many requests drew interest from a maker in the first 48 hours?
        Each request counts once, even if several makers responded. Interest doesn’t guarantee a sale.
        These figures cover the entire marketplace, including requests that have since closed.{" "}
        <a className="underline underline-offset-4" href="#coverage-title">Category coverage</a> shows open briefs today.
      </p>
      {pending && (
        <p className="mt-3 text-sm">
          Week of {date.format(latest)} · In progress until {date.format(closes)} UTC
        </p>
      )}
      <WeeklyCounts rows={pending ? rows.slice(1) : rows}
        labels={{ interest: "With maker interest", unmatched: "Without recorded interest in time" }}
        select={({ commission_interest: group }) => group && {
          interest: portion(group.with_interest, group.requests),
          unmatched: portion(group.requests - group.with_interest, group.requests),
        }}
        earlierLabel="Earlier posting weeks" empty="No posting weeks meet the time and group requirements yet." />
      <details className="mt-2 max-w-3xl text-sm text-neutral-600">
        <summary className="cursor-pointer py-3 font-medium">How we count interest</summary>
        <p>
          We wait 48 hours after each UTC posting week ends and include requests that closed early.
          A request that closed early may have had less time on the board. Only interest recorded
          before expiry and before hour 48 qualifies. Later replies do not change this measure.
        </p>
        <p className="mt-2">
          A viewer’s blocks can hide makers on the board without changing this report.
          Removed records, suspended accounts and staff status can change which responses count.
          We need at least 10 different buyers on each side and 10 different first responding shops.
        </p>
      </details>
    </section>
  );
}

export function RepeatActivity({ rows, buyers = false }: { rows: Week[]; buyers?: boolean }) {
  const id = buyers ? "buyer-purchases" : "shop-sales";
  // The reader validates 12 descending weeks. Find the last complete block
  // on its UTC calendar even when neither outcome can be disclosed.
  const day = 86400000;
  const anchor = Date.UTC(1970, 0, 5);
  const lastWeek = rows.find(row => (Date.parse(row.week_start) + 7 * day - anchor) % (28 * day) === 0);
  const end = lastWeek ? Date.parse(lastWeek.week_start) + 7 * day : 0;
  const snapshot = buyers ? lastWeek?.buyer_purchases : lastWeek?.shop_sales;
  const period = (n: number) => date.formatRange(end - n * 28 * day, end - ((n - 1) * 28 + 1) * day);
  const result = (segment: "continued" | "returned") => {
    const pair = snapshot?.[segment];
    if (!pair) return "Withheld";
    const active = "bought" in pair ? pair.bought : pair.sold;
    return (
      <>
        {portion(active, active + pair.quiet)}
        <span className="block text-xs font-normal text-neutral-600">
          {number.format(pair.quiet)} {buyers ? "without a qualifying purchase" : "without a qualifying sale"}{" "}
          {segment === "returned" ? "for both of the last two periods (56 days)" : "in the latest period (28 days)"}
        </span>
      </>
    );
  };
  const baseline = buyers ? "Buyers who purchased" : "Shops that sold";
  return (
    <section aria-labelledby={id}>
      <h2 id={id} data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">
        {buyers ? "Buyers purchasing again" : "Shops selling again"}
      </h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Compare paid orders across three complete four-week periods in UTC.{" "}
        {lastWeek && <>The next period closes {date.format(end + 28 * day)} UTC.{" "}</>}
        {buyers
          ? "Count each buyer account once across all shops. Purchases on opposite sides of a period boundary can be minutes apart."
          : "Count each shop once. A shop without a qualifying sale may still be open and taking orders."}
      </p>
      {snapshot ? (
        <>
          <h3 className="mt-4 text-base font-semibold">{buyers ? "Purchased" : "Sold"} during {period(1)}</h3>
          <dl className="mt-2 divide-y divide-neutral-200 rounded-2xl bg-white px-4 text-sm tabular-nums">
            <div className="flex flex-wrap items-baseline justify-between gap-2 py-4">
              <dt><strong>Continued</strong><span className="block">{baseline} in {period(2)}</span></dt>
              <dd className="font-semibold">{result("continued")}</dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2 py-4">
              <dt><strong>After a gap</strong><span className="block">{baseline} in {period(3)} but had no qualifying order in {period(2)}</span></dt>
              <dd className="font-semibold">{result("returned")}</dd>
            </div>
          </dl>
          <details className="mt-2 max-w-3xl text-sm text-neutral-600">
            <summary className="cursor-pointer py-3 font-medium">
              {buyers ? "Which buyers count in each comparison?" : "Which shops count in each comparison?"}
            </summary>
            <p>
              Each total starts with the earlier group and includes those without a qualifying order in the latest period.
              Only USD orders with matching totals between non-staff accounts count.
            </p>
            <p className="mt-2">
              {buyers
                ? "A buyer can return to a different shop. Payments from one split cart can fall in different periods, so they don’t prove separate visits."
                : "A shop can sell to different buyers in each period. Stock, delivery options and seasonal demand can all affect gaps in sales."}
            </p>
          </details>
        </>
      ) : (
        <p className="mt-3 text-sm">
          No groups meet the reporting requirements yet.
          {lastWeek && <> The latest period covers {period(1)} UTC.</>}
        </p>
      )}
      <p className="mt-2 max-w-3xl text-sm text-neutral-600">
        Each outcome needs at least 10 distinct buyers and 10 shops in the qualifying periods.
        Refunded orders count. Missing or anonymized records can change the results.
      </p>
    </section>
  );
}

export function EarlyBuyers({ rows, asOf }: { rows: Week[]; asOf: number }) {
  const eligible = rows.filter(row => row.mature);
  return (
    <section aria-labelledby="early-buyers">
      <h2 id="early-buyers" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">First and repeat payments</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Each account creation week includes only non-staff accounts still on file. Of those who paid in their first 30 days,
        how many paid again at least 24 hours and less than 30 days after the first payment?
        Payments can be at different shops. The 24-hour gap skips quick return purchases.
        A delayed payment from the same split cart can still count. We can’t identify separate visits.
      </p>
      <p className="mt-2 max-w-3xl text-sm text-neutral-600">
        First payments can appear 30 days after the account creation week ends. We require at least 10 first shops
        and 10 accounts outside the buyer group. Repeat results take 60 days and require 10 first shops
        in each group. Refunded orders count. Missing or anonymized records can reduce or hide results.
        If follow-up records are incomplete, we also withhold the repeat result.
        A withheld result doesn’t mean nobody paid again.
      </p>
      <p className="mt-2 max-w-3xl text-sm text-neutral-600">
        Buyer payments require a checkout session reference. Shop first payments can also use a payment intent
        or charge reference alone. These reports group payments by different start dates.
      </p>
      <p className="mt-2 text-sm text-neutral-600">
        The first-payment window has closed for signup weeks covering {weekRange(eligible)}.
        Repeat windows have closed for {weekRange(rows.filter(row => cohortClose(row.week_start, 60) <= asOf))}.
        A withheld first-payment count also hides the repeat result for that week.
      </p>
      {eligible.some(row => row.early_buyers !== null) ? (
        <dl className="mt-3 divide-y divide-neutral-200 rounded-2xl bg-white px-4 text-sm">
          {eligible.map(({ week_start, accounts_created, early_buyers }) => {
            if (!early_buyers || accounts_created === null) return <WithheldWeek key={week_start} start={week_start} />;
            const { paid, again } = early_buyers;
            const start = Date.parse(week_start);
            const closes = cohortClose(week_start, 60);
            return (
              <div key={week_start} className="grid gap-3 py-4 tabular-nums lg:grid-cols-[11rem_1fr_1fr]">
                <dt className="font-medium">Week of <time dateTime={week_start}>{date.format(start)}</time></dt>
                <dd>
                  <span className="block text-neutral-600">First payment within 30 days</span>
                  <strong>{portion(paid, accounts_created)}</strong>
                </dd>
                <dd>
                  <span className="block text-neutral-600">Paid again</span>
                  {again === null
                    ? <span className="text-neutral-600">
                        {closes > asOf ? `In progress until ${date.format(closes)} UTC` : "Withheld"}
                      </span>
                    : <>
                        <strong>{portion(again, paid)}</strong> of early payers
                        <span className="block text-neutral-600">{portion(again, accounts_created)} of eligible accounts created that week</span>
                      </>}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : <p className="mt-3 text-sm">No account creation weeks meet the reporting requirements.</p>}
    </section>
  );
}

const reportStatus = {
  available: "Available",
  disabled: "Off here",
  unavailable: "Couldn’t load",
  incomplete: "Incomplete week",
  withheld: "Withheld for privacy",
};

export function WeeklyReview({ trends, searches, quotes, stats, workload }: {
  stats: DatedSnapshot;
  workload: RefundReport;
  trends: WeeklyData;
  searches: SearchWeek;
  quotes: QuoteWeek;
}) {
  if ([trends, searches, quotes].every(report => report.state === "disabled")) return null;
  const latest = trends.state === "available" ? trends.rows[0] : undefined;
  const mature = trends.state === "available" ? trends.rows.find(row => row.mature) : undefined;
  // Select by time alone. A hidden result must never move the calendar back.
  const latestClosed = (days: 2 | 60) => trends.state === "available"
    ? trends.rows.find(row => cohortClose(row.week_start, days) <= trends.asOf) : undefined;
  const postingWeek = latestClosed(2);
  const repeatWeek = latestClosed(60);
  const repeat = repeatWeek?.early_buyers;
  const interest = postingWeek?.commission_interest;
  const deadlines = latest && deadlineResults(latest);
  // No denominator across suppressed bands. Compare consecutive payment weeks only.
  const highShipping = latest?.shipping_bands?.high;
  const priorHighShipping = trends.state === "available" ? trends.rows[1]?.shipping_bands?.high : undefined;
  // Use the same start week as the shop count, even if only older weeks
  // have a disclosed setup breakdown. Never infer a missing category.
  const shipping = latest?.setup_now?.shipping;
  const pickup = latest?.setup_now?.pickup;
  const configured = latest && deliveryShare(latest);
  const startsThisWeek = latest?.shops_started;
  const gaps = (["payment", "listing", "inventory", "delivery"] as const).flatMap(key => {
    const count = latest?.setup_now?.[key];
    return count === undefined ? [] : [{ key, count }];
  });
  const largest = Math.max(0, ...gaps.map(gap => gap.count));
  const topics = gaps.filter(gap => gap.count === largest);
  const starts = new Set<number>();
  if (latest) starts.add(Date.parse(latest.week_start));
  for (const report of [searches, quotes]) {
    if (report.state !== "disabled") starts.add(report.start);
  }
  const [start] = starts;
  const shops = stats && Number.isSafeInteger(stats.makers) && stats.makers >= 0
    ? stats.makers : reportStatus.unavailable;
  function metric(id: string, label: string, value?: string | number | null, hint?: string) {
    return (
      <div key={label} className="border-t border-neutral-200 py-3">
        <dt><a className="underline underline-offset-4" href={`#${id}`}>{label}</a></dt>
        <dd className="mt-1 font-semibold tabular-nums">{typeof value === "number" ? number.format(value) : value ?? reportStatus.withheld}</dd>
        {hint && <dd className="mt-1 text-neutral-600">{hint}</dd>}
      </div>
    );
  }

  return (
    <details className="text-sm">
      <summary className="w-fit cursor-pointer py-3 font-medium">Weekly review</summary>
      {starts.size > 1 ? (
        <p role="status">Reports cover different weeks. Reload before comparing them.</p>
      ) : (
        <>
          {start !== undefined && <p className="mb-2 font-medium">{reportWeek(start)}</p>}
          <dl className="grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3">
            {trends.state === "unavailable" && metric("shops", "Marketplace activity", reportStatus.unavailable)}
            {latest && metric("new-accounts", "Accounts created", latest.accounts_created)}
            {latest && metric("shops", "Shop profiles created", latest.shops_started,
              "Includes older accounts. Don’t divide this by this week’s new accounts.")}
            {searches.state !== "disabled" && metric("search-coverage", "Search requests without matches",
              searches.state === "available" ? portion(searches.overall.empty, searches.total) : reportStatus[searches.state])}
            {searches.state === "available" && (searches.split ? <>
              {metric("search-coverage", "No matches without filters", searchMissRate(searches.split.plain))}
              {metric("search-coverage", "No matches with filters", searchMissRate(searches.split.filtered))}
            </> : metric("search-coverage", "Search filter breakdown", reportStatus.withheld))}
            {quotes.state !== "disabled" && metric("quote-health", "Quote requests without an option",
              quotes.state === "available" ? portion(quotes.noOption, quotes.total) : reportStatus[quotes.state])}
            {quotes.state === "available" && metric("quote-health", "Requests without shipping (no option or pickup only)",
              withoutShipping(quotes))}
            {latest && metric("checkout", "Reservations started that are still open", latest.reservation_outcomes?.open)}
            {latest && metric("checkout", "Paid orders with shipping at least 25% of item subtotal", highShipping,
              highShipping != null && priorHighShipping != null
                ? `Previous week · ${number.format(priorHighShipping)}. Order volume can change this count.`
                : undefined)}
            {latest && metric("deadlines", "Marked shipped by the due date", deadlines?.shipping)}
            {latest && metric("deadlines", "Ready for pickup by the due date", deadlines?.pickup)}
          </dl>
          {start !== undefined && <p className="max-w-3xl text-neutral-600">
            These groups differ. Requests can repeat. Open reservations can still change and don’t prove a failed payment.
            Shipping charges cover USD orders paid that week, including later refunds.
            Deadlines count orders due that week, regardless of when the carrier received them.
          </p>}
          {searches.state === "available" && searches.split &&
            searchRequests(searches.split.plain) > 0 && searchRequests(searches.split.filtered) > 0 && (
              <p className="max-w-3xl text-neutral-600">
                Each search rate uses its own group. The search terms may differ, so the gap alone can’t tell us whether filters caused a miss.
              </p>
            )}
          {postingWeek && <dl className="mt-4">
            {metric("commission-interest", `Requests without recorded maker interest within 48 hours · Posted ${weekRange([postingWeek])}`,
              interest ? portion(interest.requests - interest.with_interest, interest.requests) : null,
              "Latest posting week with a full 48 hours of follow-up. Includes requests that closed early, across all categories.")}
          </dl>}
          {mature && <>
            <h3 className="mt-5 font-semibold">Shop and payment milestones</h3>
            <p className="mb-2 max-w-3xl text-neutral-600">
              Each measure uses its latest complete week. Repeat payments need a longer follow-up.
              Refunded orders count.
            </p>
            <dl className="grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3">
              {metric("shops", `First payment within 30 days · Shops started ${weekRange([mature])}`,
                mature.paid_in_30_days === null || mature.shops_started === null
                  ? null : firstSaleRate(mature.paid_in_30_days, mature.shops_started))}
              {metric("early-buyers", `First buyer payment within 30 days · Accounts created ${weekRange([mature])}`,
                mature.early_buyers && mature.accounts_created !== null
                  ? portion(mature.early_buyers.paid, mature.accounts_created) : null)}
              {repeatWeek && metric("early-buyers", `Paid again · Accounts created ${weekRange([repeatWeek])}`,
                repeat && repeat.again !== null ? portion(repeat.again, repeat.paid) : "Withheld",
                "Of buyers who paid within 30 days of signup, how many paid again at least 24 hours and less than 30 days later? A delayed split cart can count.")}
            </dl>
          </>}
          <h3 className="mt-5 font-semibold">Latest readings</h3>
          <p className="mb-2 text-neutral-600">
            Active shops can include makers who’ve paused new orders. Check stock and delivery before counting a piece as available.
          </p>
          <dl className="grid gap-x-6 sm:grid-cols-2">
            {metric("snapshot", typeof shops === "number" && stats
              ? `Active shops · ${stats.stale ? "Older snapshot · " : ""}${date.format(stats.time)} at ${stats.measuredAt.slice(11, 16)} UTC` : "Active shops", shops)}
            {workload.state !== "disabled" && metric("refund-work", workload.state === "available"
              ? `Paid orders with open local refund work · ${times.format(workload.measuredAt)} UTC`
              : "Paid orders with open local refund work",
              workload.state === "available" ? workload.orders : reportStatus.unavailable)}
          </dl>
          {latest && (
            <div className="mt-4">
              <h3 className="font-semibold">Today’s setup for shops started {weekRange([latest])}</h3>
              {latest.shops_started !== null && (shipping !== undefined || pickup !== undefined) ? (
                <>
                  <p className="mb-2 max-w-3xl text-neutral-600">
                    Each shop needs one public piece that passes the one-item checks. Shops with both options count under shipping.
                    We show the combined share only when both counts are visible. A buyer may still be unable to check out.
                  </p>
                  <dl className="grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3">
                    {configured && metric("shop-setup", "Shipping or pickup configured", configured)}
                    {metric("shop-setup", setupLabels.shipping[0],
                      shipping === undefined ? null : portion(shipping, latest.shops_started))}
                    {metric("shop-setup", setupLabels.pickup[0],
                      pickup === undefined ? null : portion(pickup, latest.shops_started))}
                  </dl>
                </>
              ) : (
                <p className="text-neutral-600">
                  Shipping and pickup counts withheld for privacy.{" "}
                  <a className="underline underline-offset-4" href="#shop-setup">Review setup by start week</a>
                </p>
              )}
              {startsThisWeek != null && topics.length > 0 && (
                <div className="mt-4">
                  <h4 className="font-medium">Largest visible setup {topics.length === 1 ? "gap" : "gaps"}</h4>
                  <p className="max-w-3xl text-neutral-600">
                    Each shop counts under its first unmet check. Other groups may be hidden for privacy.
                    Paused or inactive shops and shops ready for shipping or pickup are excluded from this comparison.
                  </p>
                  <dl className="mt-2 grid gap-x-6 sm:grid-cols-2">
                    {topics.map(({ key, count }) =>
                      metric("shop-setup", setupLabels[key][0], portion(count, startsThisWeek), setupLabels[key][1]))}
                  </dl>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </details>
  );
}

export function ReportIndex({ trends, quotes, searches, refunds }: {
  refunds: Awaited<ReturnType<typeof readRefundWorkload>>["state"];
  searches: SearchWeek["state"];
  trends: WeeklyData["state"];
  quotes: QuoteWeek["state"];
}) {
  const followUp = <a href="#follow-up" className="underline underline-offset-4">Follow up</a>;
  const guidance = {
    available: "Small groups may still be hidden.",
    unavailable: "Reload once. If the problem persists, report the affected source and request time.",
    incomplete: "At least one day has no observations. Check collection coverage before comparing weeks.",
    withheld: "The week didn’t meet privacy thresholds. Leave the result unreported.",
  };
  const reports = [
    ["Weekly marketplace activity", trends, trends === "disabled"
      ? <>For current figures, see <a href="#snapshot" className="underline underline-offset-4">Marketplace totals</a>.</>
      : guidance[trends]],
    ["Open refund work", refunds, refunds === "available"
      ? "Counts paid orders with work outstanding. Confirm each order before acting."
      : <>Check orders and cases under {followUp}. The queues may omit some refunds.</>],
    ["Catalog searches", searches, searches === "disabled"
      ? <>Requires production search counters. For public supply, see <a href="#coverage-title" className="underline underline-offset-4">Category coverage</a>.</>
      : guidance[searches]],
    ["Delivery quotes", quotes, quotes === "disabled"
      ? <>Requires production quote counters. For payment and order issues, see {followUp}.</>
      : guidance[quotes]],
  ] as const;
  const operations = [["follow-up", "Follow-up queues"]];
  if (refunds !== "disabled") operations.push(["refund-work", "Open refund work"]);
  operations.push(
    ["hourly-operations", "Hourly checks"],
    ["connect-check", "Shop payments"],
    ["checkout-safeguards", "Checkout checks"],
    ["case-follow-up", "Case checks"],
    ["email-batches", "Email batches"],
    ["postage-retries", "Label costs"],
    ["dispute-recovery", "Disputes"],
  );
  const sections = [
    ["snapshot", "Marketplace totals"],
    ["activity-signals", "Marketplace activity signals"],
    ["coverage-title", "Category coverage"],
    ["map-coverage-title", "Map coverage"],
  ];
  if (searches !== "disabled") sections.push(["search-coverage", "Search results"]);
  if (trends === "available") sections.push(["new-accounts", "New accounts"]);
  if (trends !== "disabled") sections.push(["shops", "Shops and first sales"]);
  if (trends === "available") sections.push(["shop-setup", "Current shop setup"], ["shop-sales", "Shops selling again"]);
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
    <div className="mt-1 flex flex-wrap gap-x-5 text-sm">
      <details className="open:w-full">
        <summary className="w-fit cursor-pointer py-3 font-medium">Jump to a section</summary>
        <nav aria-label="Metric sections" className="grid gap-x-6 md:grid-cols-2">
          {([["Operations", operations], ["Marketplace", sections]] as const).map(([title, links]) => (
            <div key={title} className="border-t border-neutral-200 pt-3">
              <p className="font-semibold">{title}</p>
              <ul className="grid grid-cols-2 gap-x-4">
                {links.map(([id, label]) => (
                  <li key={id}>
                    <a href={`#${id}`} className="block py-3 underline underline-offset-4">{label}</a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </details>
      <details className="open:w-full">
        <summary className="w-fit cursor-pointer py-3 font-medium">Optional report status</summary>
        <dl className="grid gap-x-6 sm:grid-cols-2">
          {reports.map(([label, state, hint]) => (
            <div key={label} className="border-t border-neutral-200 py-3">
              <dt className="font-medium">{label}</dt>
              <dd className="mt-1">
                <strong className="font-medium">{reportStatus[state]}</strong>
                <span className="mt-1 block max-w-lg text-neutral-600">{hint}</span>
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-1 text-neutral-600">
          Status reflects this request only. A missing figure doesn’t mean zero activity.
        </p>
      </details>
    </div>
  );
}
