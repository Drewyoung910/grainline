"use client";

import * as React from "react";
import Link from "next/link";
import RollingAmount from "@/components/RollingAmount";
import RollingNumber from "@/components/RollingNumber";
import SegmentedControl from "@/components/SegmentedControl";
import { ChevronRight } from "@/components/icons";
import { DEFAULT_CURRENCY } from "@/lib/money";

type Range = "last7" | "last30" | "last90" | "alltime";
const RANGES: ReadonlyArray<{ value: Range; label: string }> = [
  { value: "last7", label: "7 days" },
  { value: "last30", label: "30 days" },
  { value: "last90", label: "90 days" },
  { value: "alltime", label: "All time" },
];

type Stats = { range: Range; revenueCents: number; orders: number; views: number; saves: number };

function parseStats(data: unknown, range: Range): Stats | null {
  const body = data as {
    range?: unknown;
    overview?: { totalRevenueCents?: unknown; totalOrders?: unknown };
    engagement?: { totalViews?: unknown; favoritesCount?: unknown };
  } | null;
  if (body?.range !== range) return null;
  const values = [
    body?.overview?.totalRevenueCents,
    body?.overview?.totalOrders,
    body?.engagement?.totalViews,
    body?.engagement?.favoritesCount,
  ];
  if (!values.every((value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0)) return null;
  const [revenueCents, orders, views, saves] = values as number[];
  return { range, revenueCents, orders, views, saves };
}

function StatCard({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="card-section min-w-0 px-4 py-3.5 sm:px-[18px] sm:py-4">
      <p className="text-[13.5px] text-neutral-500">{label}</p>
      <div className="mt-1 min-h-9 text-2xl font-medium tabular-nums tracking-[-0.015em] text-neutral-900 sm:text-[30px] sm:leading-9">
        {children}
      </div>
    </div>
  );
}

// The numbers for a chosen range. Each card keeps its size while loading and
// rolls to the new value, so switching ranges never moves the page.
export default function WorkshopStats() {
  const [range, setRange] = React.useState<Range>("last30");
  const [stats, setStats] = React.useState<Stats | null>(null);
  const [state, setState] = React.useState<"loading" | "ready" | "hidden" | "error">("loading");
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    const controller = new AbortController();
    setState("loading");
    (async () => {
      try {
        const res = await fetch(`/api/seller/analytics?range=${range}&view=workshop`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        // Shops still in setup have nothing to report yet.
        if (res.status === 409 || res.status === 404) {
          setState("hidden");
          return;
        }
        if (!res.ok) throw new Error(`Analytics failed (${res.status})`);
        const parsed = parseStats(await res.json(), range);
        if (controller.signal.aborted) return;
        if (!parsed) throw new Error("Analytics response was not usable");
        setStats(parsed);
        setState("ready");
      } catch {
        if (controller.signal.aborted) return;
        setState("error");
      }
    })();
    return () => controller.abort();
  }, [range, attempt]);

  if (state === "hidden") return null;
  const previousRange = stats && stats.range !== range
    ? RANGES.find(option => option.value === stats.range)?.label
    : null;
  const placeholder = <span aria-hidden="true" className="inline-block h-7 w-16 animate-pulse rounded bg-[#EFEAE0] align-middle motion-reduce:animate-none" />;

  return (
    <section aria-labelledby="workshop-stats-title">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="workshop-stats-title" className="font-display text-[26px] leading-tight">How it&apos;s going</h2>
        <div className="w-full sm:w-80">
          <SegmentedControl
            fullWidth
            dense
            label="Date range"
            size="sm"
            value={range}
            onChange={(value) => setRange(value as Range)}
            options={RANGES.map(({ value, label }) => ({ value, label }))}
          />
        </div>
      </div>
      {state === "error" ? (
        <div className="card-section flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 text-sm text-neutral-600" role="status">
          These numbers didn&apos;t load.
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setState("loading"); setAttempt((value) => value + 1); }}>
            Try again
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-busy={state === "loading"}>
          <StatCard label="Item sales">
            {stats ? <RollingAmount cents={stats.revenueCents} currency={DEFAULT_CURRENCY} /> : placeholder}
          </StatCard>
          <StatCard label="Paid orders">{stats ? <RollingNumber value={stats.orders} /> : placeholder}</StatCard>
          <StatCard label={stats?.range === "alltime" ? "Listing views (up to 730 days)" : "Listing views"}>{stats ? <RollingNumber value={stats.views} /> : placeholder}</StatCard>
          <StatCard label={stats?.range === "alltime" ? "Current saves" : "Saves still active"}>{stats ? <RollingNumber value={stats.saves} /> : placeholder}</StatCard>
        </div>
      )}
      {state !== "error" && (
        <p role="status" className="mt-2 text-xs text-neutral-600">
          {previousRange
            ? `Updating… Showing the previous range (${previousRange}).`
            : "Dates use UTC. Item sales are before fees and exclude shipping, tax and gift wrap. Refund flags can exclude an entire order, even for a partial refund. Saves count individual listings still saved from this period."}
        </p>
      )}
      <Link href={`/dashboard/analytics?range=${range}`} className="group mt-3 inline-flex items-center gap-1 text-sm font-medium text-neutral-800 underline-offset-4 hover:underline">
        Full analytics
        <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
      </Link>
    </section>
  );
}
