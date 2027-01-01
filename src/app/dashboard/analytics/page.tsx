"use client";
// src/app/dashboard/analytics/page.tsx

import { fulfillmentStatusLabel } from "@/lib/fulfillmentLabels";
import React, { useEffect, useLayoutEffect, useState, useRef } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Bell, ChevronRight, Eye, Heart, MousePointer } from "@/components/icons";
import { publicListingPath, publicSellerShopPath } from "@/lib/publicPaths";
import { orderTotalCents } from "@/lib/orderTotals";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { clampTooltipCenter } from "./chartLayout";
// Guild values round down, as on Verification, so a failing metric never
// reads as its threshold.
import { GUILD_MASTER_REQUIREMENTS, floorMetric, guildRateLabel, reportShare, sellerAnalyticsRange, sellerAnalyticsRanges, type SellerAnalyticsRange } from "@/lib/metricsState";
import SegmentedControl from "@/components/SegmentedControl";
import PillSelect from "@/components/PillSelect";

// ── Types ──────────────────────────────────────────────────────────────────────

type ChartMetric = "revenue" | "orders" | "views" | "clicks";

type ChartBucket = {
  label: string;
  timestamp: string;
  revenue: number;
  orders: number;
  views: number | null;
  clicks: number | null;
};

type TopListing = {
  id: string;
  title: string;
  archived: boolean;
  imageUrl: string | null;
  totalRevenueCents: number;
  unitsSold: number;
  avgPriceCents: number;
  viewCount: number;
  clickCount: number;
  favoritesCount: number;
  stockNotificationCount: number;
  revenuePerActiveDayCents: number;
};

type GuildMetrics = {
  averageRating: number;
  reviewCount: number;
  onTimeShippingRate: number;
  responseRate: number;
  accountAgeDays: number;
  activeCaseCount: number;
  totalSalesCents: number;
  completedOrderCount: number;
  lastCalculatedAt: string | null;
};

type AnalyticsData = {
  sellerProfileId: string;
  range: SellerAnalyticsRange;
  startDate: string;
  trafficStart: string;
  endDate: string;
  chartGrouping: "hour" | "day" | "month" | "year";
  overview: {
    totalRevenueCents: number;
    totalOrders: number;
    avgOrderValueCents: number | null;
    activeListings: number;
  };
  engagement: {
    totalViews: number;
    totalClicks: number;
    profileVisits: number;
    conversionRate: number | null;
    clickThroughRate: number | null;
    cartAbandonment: number;
    stockNotificationSubs: number;
    favoritesCount: number;
  };
  totalBuyers: number;
  repeatBuyers: number;
  avgProcessingHours: number | null;
  chartData: ChartBucket[];
  topListings: TopListing[];
  topListingsIncomplete: boolean;
  ratingOverTime: Array<{ label: string; avgRating: number; reviewCount: number }>;
  guildMetrics: GuildMetrics;
  guildMasterMet: boolean;
  guildMasterFailures: string[];
};

// ── Helpers ────────────────────────────────────────────────────────────────────

// A per-100 activity ratio can exceed 100. Preserve small positive results
// when the older API response rounds them to zero.
function activityLabel(rate: number, events: number, digits: 1 | 2) {
  if (events > 0 && rate === 0) return digits === 1 ? "Under 0.1" : "Under 0.01";
  return rate.toFixed(digits);
}

function colorRate(val: number, greenThresh: number, amberThresh: number) {
  if (val === 0) return "text-neutral-700";
  if (val >= greenThresh) return "text-green-700";
  if (val >= amberThresh) return "text-amber-600";
  return "text-red-600";
}

// ── Y-axis tick calculation ────────────────────────────────────────────────────

// Round steps (1, 2, 2.5, 5 × 10ⁿ) so labels read $250, $500, never $972.5.
function getYTicks(maxVal: number): number[] {
  if (!(maxVal > 0)) return [];
  const top = Math.ceil(maxVal);
  if (top <= 5) return Array.from({ length: top + 1 }, (_, i) => i);
  const rough = top / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const normalized = rough / magnitude;
  // 2.5 only from tens up, so counts (orders, views) keep whole-number steps.
  const factor = normalized <= 1 ? 1
    : normalized <= 2 ? 2
    : normalized <= 2.5 && magnitude >= 10 ? 2.5
    : normalized <= 5 ? 5 : 10;
  const step = factor * magnitude;
  const ticks: number[] = [];
  // One step of headroom above the highest value.
  for (let i = 0; i <= top + step; i += step) ticks.push(i);
  return ticks;
}

// ── Skeleton ────────────────────────────────────────────────────────────────────

function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded bg-[#EFEAE0] ${className}`} />;
}

// ── SVG Line Chart ─────────────────────────────────────────────────────────────

const METRIC_COLORS: Record<ChartMetric, string> = {
  revenue: "#D97706",
  orders: "#4F46E5",
  views: "#0D9488",
  clicks: "#9D4D34",
};

const revenueAxisFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: DEFAULT_CURRENCY,
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

function LineChartSection({
  chartData,
  overview,
  onRefresh,
  metric: requestedMetric,
  onMetricChange,
  hourly = false,
}: {
  chartData: ChartBucket[];
  overview: Pick<AnalyticsData["overview"], "totalRevenueCents" | "totalOrders">;
  onRefresh: () => void;
  metric: ChartMetric;
  onMetricChange: (m: ChartMetric) => void;
  /** Traffic is only recorded by day. */
  hourly?: boolean;
}) {
  const missingTraffic = hourly || chartData.some(point => point.views == null || point.clicks == null);
  const metric: ChartMetric = missingTraffic && (requestedMetric === "views" || requestedMetric === "clicks") ? "revenue" : requestedMetric;
  const [width, setWidth] = useState(800);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  // A touch only inspects the chart on a tap or a sideways drag; an up or
  // down swipe is left to the page so it scrolls (touch-action: pan-y).
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const selectedIndexRef = useRef<number | null>(null);
  const pinnedIndexRef = useRef<number | null>(null);
  const keyboardInspectingRef = useRef(false);

  useEffect(() => {
    draggingRef.current = false;
    selectedIndexRef.current = null;
    pinnedIndexRef.current = null;
    keyboardInspectingRef.current = false;
    setActiveIdx(null);
  }, [metric]);

  const metrics: { key: ChartMetric; label: string }[] = [
    { key: "revenue", label: "Sales" },
    { key: "orders", label: "Orders" },
    ...(missingTraffic ? [] : [
      { key: "views" as const, label: "Views" },
      { key: "clicks" as const, label: "Clicks" },
    ]),
  ];

  // The chart and overview use independent reads. A refund between reads
  // can change both measures. Never scale a time series to force agreement.
  const inconsistentSales = (metric === "orders" || metric === "revenue") && (
    chartData.reduce((sum, point) => sum + point.orders, 0) !== overview.totalOrders
    || chartData.reduce((sum, point) => sum + point.revenue, 0) !== overview.totalRevenueCents
  );
  const values = chartData.map((d) => d[metric] ?? 0);
  const rawMax = Math.max(...values, 0);
  const yTicks = getYTicks(rawMax);
  const yMax = yTicks.length > 0 ? yTicks[yTicks.length - 1] : 1;
  const hasData = values.some((v) => v > 0);
  const color = METRIC_COLORS[metric];

  // Match the viewBox to the plot itself. A fixed 800-unit canvas shrank
  // every label and touch target along with the line on narrow screens.
  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    function measure() {
      const next = svg?.clientWidth;
      if (next) setWidth(next);
    }
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    return () => observer.disconnect();
  }, [inconsistentSales]);

  const SVG_W = width;
  const SVG_H = 232;
  const tickLabels = yTicks.map(tick => metric === "revenue"
    ? revenueAxisFormat.format(tick / 100) : tick.toLocaleString("en-US"));
  const PAD_L = Math.max(58, ...tickLabels.map(label => 10 + label.length * 8));
  const PAD_R = 30;
  const PAD_T = 20;
  const PAD_B = 56;
  const X_LABEL_Y = SVG_H - 30;
  const CW = Math.max(1, SVG_W - PAD_L - PAD_R);
  const CH = SVG_H - PAD_T - PAD_B;

  const n = chartData.length;
  const points = chartData.map((d, i) => ({
    x: PAD_L + (n > 1 ? (i / (n - 1)) : 0.5) * CW,
    y: PAD_T + CH - (hasData && yMax > 0 ? ((d[metric] ?? 0) / yMax) * CH : 0),
    value: d[metric] ?? 0,
    label: d.label,
  }));

  const pathD =
    points.length > 1
      ? points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ")
      : "";
  const areaD =
    points.length > 1
      ? pathD +
        ` L ${points[points.length - 1].x.toFixed(1)} ${(PAD_T + CH).toFixed(1)}` +
        ` L ${PAD_L} ${(PAD_T + CH).toFixed(1)} Z`
      : "";

  // Sample labels evenly, including both endpoints. Keep all points for inspection.
  // Round spacing up in whole point intervals before distributing the labels.
  const stride = Math.max(1, Math.ceil(60 * (n - 1) / CW));
  const labelCount = n < 2 ? n : Math.max(2, Math.floor((n - 1) / stride) + 1);
  const labels = new Set(Array.from({ length: labelCount }, (_, i) =>
    Math.round(i * (n - 1) / Math.max(1, labelCount - 1)),
  ));

  function formatValue(v: number) {
    if (metric === "revenue") return formatCurrencyCents(v);
    return v.toLocaleString("en-US");
  }

  function showPoint(index: number) {
    const point = points[index];
    if (!point) return;
    selectedIndexRef.current = index;
    setActiveIdx(index);
  }

  // A pinned selection follows its point even when the dashboard resizes.
  const point = activeIdx === null ? undefined : points[activeIdx];
  const tooltip = point && {
    label: point.label,
    value: formatValue(point.value),
    placement: point.y <= PAD_T + 56 ? "below" : "above",
  };
  const x = point?.x;
  const y = point?.y;
  useLayoutEffect(() => {
    const container = containerRef.current;
    const svg = svgRef.current;
    const tip = tooltipRef.current;
    if (x === undefined || y === undefined || !container || !svg || !tip) return;
    const containerRect = container.getBoundingClientRect();
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    const center = matrix.a * x + matrix.e - containerRect.left;
    tip.style.left = `${clampTooltipCenter(center, container.clientWidth, tip.offsetWidth)}px`;
    tip.style.top = `${matrix.d * y + matrix.f - containerRect.top}px`;
    tip.style.visibility = "visible";
  }, [x, y, SVG_W, tooltip?.value, tooltip?.label]);

  function closestPointIndex(clientX: number) {
    const svg = svgRef.current;
    if (!svg || points.length === 0) return -1;
    // The SVG can be centered inside a wider viewport for a frame before
    // ResizeObserver runs. Use the actual drawing transform, including its offset.
    const matrix = svg.getScreenCTM();
    if (!matrix || matrix.a <= 0) return -1;
    const svgX = (clientX - matrix.e) / matrix.a;
    let nearest = 0;
    let smallestDistance = Math.abs(points[0].x - svgX);
    for (let i = 1; i < points.length; i += 1) {
      const distance = Math.abs(points[i].x - svgX);
      if (distance < smallestDistance) {
        nearest = i;
        smallestDistance = distance;
      }
    }
    return nearest;
  }

  function updatePointerSelection(event: React.PointerEvent<SVGRectElement>) {
    const index = closestPointIndex(event.clientX);
    if (index >= 0) showPoint(index);
  }

  function pinCurrentPoint() {
    pinnedIndexRef.current = selectedIndexRef.current;
  }

  function moveKeyboardSelection(direction: -1 | 1 | "first" | "last") {
    if (points.length === 0) return;
    const current = selectedIndexRef.current ?? pinnedIndexRef.current ?? 0;
    const next =
      direction === "first"
        ? 0
        : direction === "last"
          ? points.length - 1
          : Math.max(0, Math.min(points.length - 1, current + direction));
    showPoint(next);
    keyboardInspectingRef.current = true;
    pinnedIndexRef.current = null;
  }

  return (
    <section>
      <div className="flex items-center justify-between mb-4 flex-wrap gap-3">
        <h2 className="font-display text-xl font-semibold">Performance Over Time</h2>
        <div className="w-full sm:w-80">
          <SegmentedControl
            fullWidth
            dense
            label="Chart metric"
            size="sm"
            options={metrics.map((item) => ({ value: item.key, label: item.label }))}
            value={metric}
            onChange={(value) => onMetricChange(value as ChartMetric)}
          />
        </div>
      </div>

      {hourly && <p className="mb-3 text-sm text-neutral-600">Hours are shown in UTC. Views and card clicks are recorded by day.</p>}
      {!hourly && missingTraffic && <p className="mb-3 text-sm text-neutral-600">
        Traffic history is incomplete. Choose a shorter range to chart views and card clicks.
      </p>}
      {metric === "clicks" && <p className="mb-3 text-sm text-neutral-600">
        Clicks on tracked listing cards. Direct links can bring people to a listing without a card click.
      </p>}
      {inconsistentSales ? (
        <div className="card-section p-4 text-sm" role="status">
          <p>The chart and overview disagree. Sales and order charts are hidden until the totals match.</p>
          <button type="button" onClick={onRefresh} className="btn btn-secondary btn-sm mt-3">Refresh analytics</button>
          <Link href="/dashboard/sales" className="ml-3 underline underline-offset-2">Review orders</Link>
        </div>
      ) : (
      <div className="card-section p-4 relative" ref={containerRef}>
        {!hasData && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
            <p className="px-3 text-center text-sm text-neutral-600">
              {!points.length ? "No data for this period" : {
                revenue: "No qualifying item sales this period",
                orders: "No qualifying paid orders this period",
                views: "No listing views counted for this period",
                clicks: "No card clicks counted for this period",
              }[metric]}
            </p>
          </div>
        )}

        <svg
          ref={svgRef}
          width="100%"
          height={SVG_H}
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          style={{ overflow: "visible", display: "block" }}
        >
          {/* Gradient definition for area fill */}
          <defs>
            <linearGradient id={`areaGradient-${metric}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.15} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>

          {/* Y-axis grid lines + labels */}
          {yTicks.map((tick, index) => {
            const y = PAD_T + CH - (yMax > 0 ? (tick / yMax) * CH : 0);
            return (
              <g key={tick}>
                <line
                  x1={PAD_L}
                  x2={SVG_W - PAD_R}
                  y1={y}
                  y2={y}
                  stroke="currentColor"
                  className="text-stone-200"
                  strokeWidth={1}
                  strokeDasharray="4 4"
                  opacity={0.5}
                />
                <text
                  x={PAD_L - 8}
                  y={y}
                  textAnchor="end"
                  dominantBaseline="middle"
                  fontSize={12}
                  fill="#57534e"
                >
                  {tickLabels[index]}
                </text>
              </g>
            );
          })}

          {/* Baseline (always shown) */}
          <line
            x1={PAD_L}
            x2={SVG_W - PAD_R}
            y1={PAD_T + CH}
            y2={PAD_T + CH}
            stroke="#e5e7eb"
            strokeWidth={1}
          />

          {/* Area fill */}
          {hasData && points.length > 1 && (
            <path d={areaD} fill={`url(#areaGradient-${metric})`} />
          )}

          {/* Line */}
          {hasData && points.length > 1 && (
            <path
              d={pathD}
              fill="none"
              stroke={color}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Dots (≤20 points) — hollow style */}
          {hasData &&
            n <= 20 &&
            points.map((p, i) => (
              <circle
                key={i}
                cx={p.x}
                cy={p.y}
                r={3}
                fill="white"
                stroke={color}
                strokeWidth={2}
                style={{ pointerEvents: "none" }}
              />
            ))}

          {/* Large pointer surface for tap, click, and drag selection. */}
          {hasData && points.length > 0 && (
            <rect
              x={PAD_L - 18}
              y={PAD_T - 14}
              width={CW + 36}
              height={CH + 28}
              fill="transparent"
              className="outline-none focus:outline-none focus-visible:stroke-[#2C1F1A]/40 focus-visible:stroke-[1.5] [stroke-dasharray:4_4]"
              style={{ cursor: "crosshair", touchAction: "pan-y" }}
              role="slider"
              tabIndex={0}
              aria-orientation="horizontal"
              aria-label={`${metrics.find((item) => item.key === metric)?.label ?? metric} over time`}
              aria-valuemin={0}
              aria-valuemax={Math.max(0, points.length - 1)}
              aria-valuenow={activeIdx ?? 0}
              aria-valuetext={
                activeIdx !== null && points[activeIdx]
                  ? `${points[activeIdx].label}: ${formatValue(points[activeIdx].value)}`
                  : "Use the arrow keys to inspect the chart"
              }
              // A mouse or finger never focuses the chart, so no focus ring
              // (Safari draws a blue box) stays behind after a click. Tab
              // still focuses it for keyboard inspection.
              onMouseDown={(event) => event.preventDefault()}
              onPointerDown={(event) => {
                keyboardInspectingRef.current = false;
                if (event.pointerType === "touch") {
                  touchStartRef.current = { x: event.clientX, y: event.clientY };
                  return;
                }
                draggingRef.current = true;
                event.currentTarget.setPointerCapture(event.pointerId);
                updatePointerSelection(event);
              }}
              onPointerMove={(event) => {
                if (event.pointerType === "mouse") {
                  keyboardInspectingRef.current = false;
                  pinnedIndexRef.current = null;
                }
                const touchStart = touchStartRef.current;
                if (event.pointerType === "touch" && touchStart && !draggingRef.current) {
                  const dx = Math.abs(event.clientX - touchStart.x);
                  const dy = Math.abs(event.clientY - touchStart.y);
                  if (dx < 8 || dx <= dy) return;
                  draggingRef.current = true;
                  event.currentTarget.setPointerCapture(event.pointerId);
                }
                if (
                  draggingRef.current ||
                  (event.pointerType === "mouse" && pinnedIndexRef.current === null)
                ) {
                  updatePointerSelection(event);
                }
              }}
              onPointerUp={(event) => {
                // A tap (no drag) selects the point under the finger.
                if (event.pointerType === "touch" && !draggingRef.current && touchStartRef.current) {
                  updatePointerSelection(event);
                }
                touchStartRef.current = null;
                draggingRef.current = false;
                if (event.pointerType === "mouse") {
                  // Desktop is hover-driven: clicking must not strand a
                  // tooltip after the pointer leaves the chart. Touch keeps
                  // the selected point because a thumb obscures hover data.
                  pinnedIndexRef.current = null;
                } else {
                  pinCurrentPoint();
                }
                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                  event.currentTarget.releasePointerCapture(event.pointerId);
                }
              }}
              onPointerCancel={(event) => {
                // The page took the touch to scroll: nothing was selected.
                const wasDragging = draggingRef.current;
                touchStartRef.current = null;
                draggingRef.current = false;
                if (event.pointerType === "mouse") {
                  // Desktop stays hover-driven: a cancelled drag clears like
                  // a release, so no tooltip is stranded once the pointer goes.
                  pinnedIndexRef.current = null;
                  selectedIndexRef.current = null;
                  setActiveIdx(null);
                } else if (wasDragging) {
                  pinCurrentPoint();
                }
                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                  event.currentTarget.releasePointerCapture(event.pointerId);
                }
              }}
              onPointerLeave={() => {
                if (!draggingRef.current && pinnedIndexRef.current === null && !keyboardInspectingRef.current) {
                  selectedIndexRef.current = null;
                  setActiveIdx(null);
                }
              }}
              onFocus={() => {
                keyboardInspectingRef.current = pinnedIndexRef.current === null;
                if (selectedIndexRef.current === null) showPoint(pinnedIndexRef.current ?? 0);
              }}
              onBlur={() => {
                keyboardInspectingRef.current = false;
                if (pinnedIndexRef.current === null) {
                  selectedIndexRef.current = null;
                  setActiveIdx(null);
                }
              }}
              onKeyDown={(event) => {
                if (event.altKey || event.ctrlKey || event.metaKey) return;
                if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
                  event.preventDefault();
                  moveKeyboardSelection(-1);
                } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
                  event.preventDefault();
                  moveKeyboardSelection(1);
                } else if (event.key === "Home") {
                  event.preventDefault();
                  moveKeyboardSelection("first");
                } else if (event.key === "End") {
                  event.preventDefault();
                  moveKeyboardSelection("last");
                }
              }}
            />
          )}

          {/* Active data point: vertical guide line + filled dot */}
          {hasData && activeIdx !== null && points[activeIdx] && (() => {
            const ap = points[activeIdx];
            return (
              <>
                <line
                  x1={ap.x}
                  x2={ap.x}
                  y1={PAD_T}
                  y2={PAD_T + CH}
                  stroke="#d6d3d1"
                  strokeWidth={1}
                  strokeDasharray="3 3"
                  style={{ pointerEvents: "none" }}
                />
                <circle
                  cx={ap.x}
                  cy={ap.y}
                  r={6}
                  fill="white"
                  stroke={color}
                  strokeWidth={2}
                  style={{ pointerEvents: "none" }}
                />
              </>
            );
          })()}

          {/* X-axis labels */}
          {points.map((p, i) => {
            if (!labels.has(i)) return null;
            return (
              <text
                key={i}
                x={p.x}
                y={X_LABEL_Y}
                textAnchor="middle"
                fontSize={12}
                fill="#57534e"
              >
                {p.label}
              </text>
            );
          })}
        </svg>

        {/* Tooltip */}
        {tooltip && (
          <div
            ref={tooltipRef}
            className="absolute z-20 pointer-events-none bg-white text-neutral-900 text-sm px-3 py-2 rounded-lg shadow-md border border-stone-200/60 whitespace-nowrap"
            style={{
              left: 0,
              top: 0,
              visibility: "hidden",
              transform: `translate(-50%, ${
                tooltip.placement === "below" ? "12px" : "calc(-100% - 12px)"
              })`,
            }}
          >
            <div className="font-medium">{tooltip.label}</div>
            <div>{tooltip.value}</div>
          </div>
        )}
      </div>
      )}
    </section>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

// Cart lines age against the database clock, even for a past range.
// Yesterday ends at midnight, so its lines are still aging during today.
function cartLineStat(data: AnalyticsData) {
  const count = data.engagement.cartAbandonment;
  const settling = data.range !== "yesterday" &&
    Date.parse(data.endDate) - Date.parse(data.startDate) < 86_400_000;
  const pending = settling && count === 0;
  return {
    label: "Cart lines still open after 24h",
    value: pending ? "—" : count.toLocaleString("en-US"),
    note: pending ? "No full day has elapsed in this range yet"
      : data.range === "yesterday" ? "More of yesterday’s additions may reach 24h today"
      : "Added this period · excludes the last 24 hours",
  };
}

// Yesterday ends at the next midnight, exclusively. Every other report
// includes the snapshot instant. Use the same bounds for the heading and rows.
function reportDates(data: AnalyticsData) {
  if (typeof data.startDate !== "string" || typeof data.endDate !== "string") return null;
  const start = Date.parse(data.startDate);
  const end = Date.parse(data.endDate) - (data.range === "yesterday" ? 1 : 0);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? { start, end } : null;
}

export default function AnalyticsPage() {
  const requested = useSearchParams().getAll("range");
  const range = (requested.length === 1 ? sellerAnalyticsRange(requested[0]) : undefined) ?? "last30";
  const [chartMetric, setChartMetric] = useState<ChartMetric>("revenue");
  const [result, setData] = useState<AnalyticsData | null>(null);
  // Switching dates can render before the effect starts, or the replacement request can fail.
  const data = result?.range === range ? result : null;
  const dates = data && reportDates(data);
  // The ranking is a subset, read separately. A smaller total is normal.
  // One paid order can contain several units across multiple listings.
  const rankingConflict = data && (
    data.topListings.reduce((sum, listing) => sum + listing.totalRevenueCents, 0) > data.overview.totalRevenueCents
    || (data.overview.totalOrders === 0 && data.topListings.some(listing => listing.unitsSold > 0))
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [setupRequired, setSetupRequired] = useState<{ chargesEnabled: boolean } | null>(null);
  // Explicit refreshes update both reads. A date change only affects the range report.
  const [attempt, setAttempt] = useState(0);

  function refreshAnalytics() {
    setLoading(true);
    setAttempt(value => value + 1);
  }

  useEffect(() => {
    // Only the latest range may update the page: a slower earlier request is
    // aborted so its data can never land under a newer selection.
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setSetupRequired(null);
    fetch(`/api/seller/analytics?range=${range}`, { signal: controller.signal, cache: "no-store" })
      .then(async (r) => {
        const body = await r.json().catch(() => null) as { code?: string; chargesEnabled?: boolean } | null;
        if (controller.signal.aborted) return null;
        if (r.status === 409 && body?.code === "SETUP_REQUIRED") {
          setSetupRequired({ chargesEnabled: body.chargesEnabled === true });
          setData(null);
          setLoading(false);
          return null;
        }
        if (!r.ok) throw new Error("Failed to load analytics");
        const report = body as AnalyticsData | null;
        if (!report || report.range !== range || !reportDates(report)) throw new Error("Failed to load analytics");
        return report;
      })
      .then((d) => {
        if (!d || controller.signal.aborted) return;
        setData(d);
        setLoading(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setData(null);
        setError("Couldn't load your analytics. Check your connection and try again.");
        setLoading(false);
      });
    return () => controller.abort();
  }, [range, attempt]);

  return (
    <main className="max-w-7xl mx-auto p-4 md:p-8 space-y-10">
      {/* ── Header ── */}
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <h1 className="font-display page-title">Analytics</h1>
        <div className="flex flex-wrap items-center gap-2">
          <PillSelect
            label="Date range"
            value={range}
            options={sellerAnalyticsRanges.map((option) => ({ value: option.key, label: option.label }))}
            onChange={value => {
              const url = new URL(window.location.href);
              url.searchParams.set("range", sellerAnalyticsRange(value) ?? "last30");
              window.history.replaceState(null, "", url.pathname + url.search + url.hash);
            }}
            className="pb-1"
          />
          {!setupRequired && !error && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={refreshAnalytics} disabled={loading}>
              Refresh analytics
            </button>
          )}
        </div>
      </header>

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{error}</span>
          <button
            type="button"
            onClick={refreshAnalytics}
            disabled={loading}
            className="btn btn-secondary btn-sm"
          >
            Try again
          </button>
        </div>
      )}

      {setupRequired && (
        <section className="card-section p-8">
          <p className="text-base font-semibold text-neutral-900">
            {setupRequired.chargesEnabled ? "Finish setup to start accepting orders" : "Connect Stripe to start accepting orders"}
          </p>
          <p className="mt-2 text-sm text-neutral-600">
            Analytics open when you finish setup, Stripe enables payments or your shop receives an order.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link
              href="/dashboard/onboarding"
              className="group inline-flex items-center gap-1 btn btn-primary btn-sm"
            >
              Continue setup
              <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
            {!setupRequired.chargesEnabled && (
              <Link
                href="/dashboard/seller"
                className="group inline-flex items-center gap-1 btn btn-secondary btn-sm"
              >
                Connect Stripe Payouts
                <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
              </Link>
            )}
          </div>
        </section>
      )}

      {!setupRequired && !error && (
        <>
      {/* ── Section A: Overview ── */}
      <section>
        <h2 className="font-display text-xl font-semibold mb-4">Overview</h2>
        <p className="mb-3 text-sm text-neutral-600">
          {dates && !loading && (
            <span className="block font-medium">
              {new Date(dates.start).toISOString().slice(0, 10)} through {new Date(dates.end).toISOString().slice(0, 10)} UTC
            </span>
          )}
          Sales use the order creation date. We exclude the whole order while it’s flagged for a refund
          or dispute, even for a partial refund. Earlier totals can change. Check the order in{" "}
          <Link className="underline underline-offset-2" href="/dashboard/sales">Sales</Link> before shipping.
        </p>
        {/* min-w-0 + phone-sized values keep six-figure totals inside the two-up cards at 375px. */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {loading ? (
            <>
              <Skeleton className="h-20" />
              <Skeleton className="h-20" />
              <Skeleton className="h-20" />
              <Skeleton className="h-20" />
            </>
          ) : data ? (
            <>
              <div className="card-section min-w-0 p-4 sm:p-5">
                <p className="text-xl font-bold tabular-nums wrap-anywhere sm:text-2xl">{formatCurrencyCents(data.overview.totalRevenueCents)}</p>
                <p className="text-xs text-neutral-500 mt-0.5">Item sales</p>
                <p className="text-[10px] text-neutral-500">item prices before fees, excluding shipping, tax and gift wrap</p>
              </div>
              <div className="card-section min-w-0 p-4 sm:p-5">
                <p className="text-xl font-bold tabular-nums wrap-anywhere sm:text-2xl">{data.overview.totalOrders.toLocaleString("en-US")}</p>
                <p className="text-xs text-neutral-500 mt-0.5">Paid Orders</p>
                <p className="text-[10px] text-neutral-500">after refund and dispute exclusions</p>
              </div>
              <div className="card-section min-w-0 p-4 sm:p-5">
                <p className="text-xl font-bold tabular-nums wrap-anywhere sm:text-2xl">{data.overview.avgOrderValueCents == null || !data.overview.totalOrders ? "—" : formatCurrencyCents(data.overview.avgOrderValueCents)}</p>
                <p className="text-xs text-neutral-500 mt-0.5">Average item sales per order</p>
              </div>
              <div className="card-section min-w-0 p-4 sm:p-5">
                <p className="text-xl font-bold tabular-nums wrap-anywhere sm:text-2xl">{data.overview.activeListings}</p>
                <p className="text-xs text-neutral-500 mt-0.5">
                  <Link href="/dashboard/listings?status=active" className="underline underline-offset-2">Active listings now</Link>
                </p>
                <p className="text-[10px] text-neutral-500">Includes private listings. Stock may vary.</p>
              </div>
            </>
          ) : null}
        </div>
      </section>

      {/* ── Section B: Engagement ── */}
      <section>
        <h2 className="font-display text-xl font-semibold mb-4">Engagement</h2>
        {data?.range === "alltime" && (
          <p className="mb-3 text-sm text-neutral-600">
            Listing views and clicks use available daily counts from {data.trafficStart?.slice(0, 10) ?? "the retained period"} UTC. Orders can go back further.
          </p>
        )}
        {loading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-16" />
            ))}
          </div>
        ) : data ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {[
              {
                label: "Listing views",
                value: data.engagement.totalViews.toLocaleString("en-US"),
                note: "Page opens after repeat filtering",
              },
              {
                label: "Card clicks",
                value: data.engagement.totalClicks.toLocaleString("en-US"),
                note: "Clicks on tracked listing cards",
              },
              {
                label: "Profile visits",
                value: data.engagement.profileVisits.toLocaleString("en-US"),
                note: data.range === "alltime" ? "all-time total" : "visits this period",
              },
              cartLineStat(data),
              {
                label: "Saves still active",
                value: data.engagement.favoritesCount.toLocaleString("en-US"),
                note: "One per account and listing saved this period",
              },
              {
                label: "Active restock alerts",
                value: data.engagement.stockNotificationSubs.toLocaleString("en-US"),
                note: "Requested during this period",
              },
              {
                label: "Repeat buyers (all time)",
                value: reportShare(data.repeatBuyers, data.totalBuyers),
                note: data.totalBuyers > 0 && Number.isSafeInteger(data.repeatBuyers)
                  ? `${data.repeatBuyers.toLocaleString("en-US")} of ${data.totalBuyers.toLocaleString("en-US")} buyer accounts with 2+ paid orders here`
                  : data.totalBuyers === 0 ? "no eligible buyers yet" : "buyer counts unavailable",
              },
              {
                label: "Average time to mark shipped",
                value:
                  data.avgProcessingHours != null
                    ? data.avgProcessingHours < 24
                      ? "Under 24h"
                      : `${(data.avgProcessingHours / 24).toFixed(1)} days`
                    : "—",
                note: "From order creation to the shipping mark, which can happen when a label is created",
              },
            ].map((stat) => (
              <div key={stat.label} className="card-section p-3">
                <p className="text-xl font-bold tabular-nums wrap-anywhere">{stat.value}</p>
                <p className="text-xs font-medium text-neutral-700 mt-0.5">{stat.label}</p>
                <p className="text-xs text-neutral-600 mt-1">{stat.note}</p>
              </div>
            ))}
          </div>
        ) : null}
        {data && !loading && (
          <div className="smooth-details mt-3 max-w-3xl text-sm text-neutral-600"><details>
            <summary className="min-h-11 cursor-pointer py-2 font-medium">Activity per 100 views and counting rules</summary>
            <p>Views and card clicks are filtered separately, including repeat activity from the same
              browser or network. These comparisons can exceed 100. They don’t measure the percentage
              of visitors who clicked or bought something.</p>
            {data.engagement.totalViews < 20 ? (
              <p className="mt-2">Comparisons appear after 20 counted listing views in the selected period.</p>
            ) : (
              <div className="my-3 grid grid-cols-2 gap-3">
                <div>
                  <p className="font-semibold tabular-nums">{data.engagement.clickThroughRate != null
                    ? activityLabel(data.engagement.clickThroughRate, data.engagement.totalClicks, 1) : "—"}</p>
                  <p>Clicks per 100 views</p>
                </div>
                <div>
                  <p className="font-semibold tabular-nums">{data.range !== "alltime" && data.engagement.conversionRate != null
                    ? activityLabel(data.engagement.conversionRate, data.overview.totalOrders, 2) : "—"}</p>
                  <p>Orders per 100 views</p>
                </div>
              </div>
            )}
            {data.range === "alltime" && <p className="mt-2">Choose a shorter range to compare paid
              orders with views. Daily traffic history is limited to 730 days.</p>}
            <p className="mt-2">Repeat buyers use all dates, even when you change the filter.
              Two paid orders at your shop count even on the same day. Multiple items in one order count once.
              Orders without a buyer ID and orders flagged for refunds or disputes are excluded.</p>
            <p className="mt-2">Saves and restock alerts can drop when someone removes them.
              Restocking can clear requests before an email arrives. These counts don’t measure delivery.
              Each account can save more than one listing. A save can remain on file even if the
              listing is no longer visible to the buyer.</p>
            <p className="mt-2">Each line still in a signed-in cart counts once, regardless of quantity.
              It must have been added during this period at least 24 hours ago. Changing quantity doesn’t
              restart the clock. Removing it or buying the same listing later can lower an earlier count,
              even if the buyer chose a different option. An open line doesn’t tell us whether a buyer gave up.</p>
          </details></div>
        )}
      </section>

      {/* ── Section C: Chart ── */}
      <section>
        {loading ? (
          <Skeleton className="h-64 w-full" />
        ) : data ? (
          <LineChartSection
            key={data.range}
            chartData={data.chartData}
            overview={data.overview}
            onRefresh={refreshAnalytics}
            metric={chartMetric}
            onMetricChange={setChartMetric}
            hourly={data.chartGrouping === "hour"}
          />
        ) : null}
      </section>

      {/* ── Section D: Top Listings ── */}
      <section>
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display text-xl font-semibold">Top Listings</h2>
          <Link
            href={data?.sellerProfileId ? publicSellerShopPath(data.sellerProfileId, null) : "/dashboard"}
            className="group inline-flex items-center gap-1 text-sm text-neutral-600 hover:text-neutral-900 hover:underline"
          >
            View shop
            <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </Link>
        </div>
        {!loading && data && !rankingConflict && data.topListings.length > 0 && (
          <p className="mb-3 text-sm text-neutral-600">
            Up to 8 listings ranked by item sales, then views and card clicks. Saves and restock alerts count only those
            started in this period and still active. Sales per day include paused days and partial UTC dates, starting at listing creation or the start of the period, whichever came later.
          </p>
        )}
        {!loading && !rankingConflict && data?.topListingsIncomplete && (
          <p role="status" className="mb-3 text-sm text-neutral-700">
            Some listings changed while this report loaded. Refresh analytics to check the latest ranking.
          </p>
        )}
        {!loading && !rankingConflict && data?.range === "alltime" && (
          <p className="mb-3 text-sm text-neutral-600">
            Views and clicks here use lifetime listing counters. They can exceed the daily totals in Engagement.
          </p>
        )}
        {loading ? (
          <div className="space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-16" />
            ))}
          </div>
        ) : data ? (
          rankingConflict ? (
            <div role="status" className="card-section p-6 text-sm">
              <p className="font-medium">Listing sales don’t match the overview.</p>
              <p className="mt-1">An order may have changed while the report loaded. Refresh to check the ranking again.</p>
              <button type="button" className="btn btn-secondary btn-sm mt-3" onClick={refreshAnalytics}>
                Refresh ranking
              </button>
            </div>
          ) : data.topListings.length === 0 ? (
            <div className="card-section p-6 text-sm text-neutral-500">
              {data.topListingsIncomplete ? "No listings could be shown."
                : data.overview.totalRevenueCents > 0 ? "No current listings to rank. Earlier orders can still contribute to item sales."
                : "No listing activity for this period."}
            </div>
          ) : (
            <ul className="divide-y divide-neutral-100 card-section">
              {data.topListings.map((l) => (
                <li key={l.id} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 p-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
                  {l.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={l.imageUrl}
                      loading="lazy"
                      alt=""
                      className="size-14 rounded-lg object-cover border border-neutral-200 sm:size-20"
                    />
                  ) : (
                    <div className="size-14 rounded-lg bg-neutral-100 border border-neutral-200 sm:size-20" />
                  )}
                  <div className="flex-1 min-w-0">
                    {l.archived ? (
                      <span className="text-sm font-medium truncate block">{l.title} (archived)</span>
                    ) : (
                      <Link
                        href={publicListingPath(l.id, l.title)}
                        className="text-sm font-medium hover:underline truncate block"
                      >
                        {l.title}
                      </Link>
                    )}
                    <p className="text-xs text-neutral-600 mt-0.5">
                      {l.unitsSold} unit
                      {l.unitsSold !== 1 ? "s" : ""} sold
                      {l.unitsSold > 0 && <> · {formatCurrencyCents(l.avgPriceCents)} avg. per unit</>}
                    </p>
                    <p className="text-xs text-neutral-500 mt-0.5">
                      <Eye size={11} className="inline align-middle" /> {l.viewCount.toLocaleString("en-US")}<span className="sr-only"> views</span> · <MousePointer size={11} className="inline align-middle" /> {l.clickCount.toLocaleString("en-US")}<span className="sr-only"> card clicks</span> · <Heart size={11} className="inline align-middle" />{" "}
                      {l.favoritesCount}<span className="sr-only"> active saves</span> · <Bell size={11} className="inline align-middle" /> {l.stockNotificationCount}<span className="sr-only"> active restock alerts</span>
                      {l.revenuePerActiveDayCents > 0 && (
                        <>
                          {" "}
                          ·{" "}
                          <span className="text-neutral-500">
                            {formatCurrencyCents(l.revenuePerActiveDayCents)}/day
                          </span>
                        </>
                      )}
                    </p>
                  </div>
                  <div className="col-start-2 flex flex-wrap items-baseline gap-x-1 sm:col-start-3 sm:block sm:text-right">
                    <p className="text-xs text-neutral-600">Item sales</p>
                    <p className="text-sm font-semibold tabular-nums wrap-anywhere">{formatCurrencyCents(l.totalRevenueCents)}</p>
                  </div>
                </li>
              ))}
            </ul>
          )
        ) : null}
        {!loading && data && (
          <p className="mt-3 text-sm text-neutral-600">
            <Link href="/dashboard/listings" prefetch={false} className="underline underline-offset-2">
              Review inventory
            </Link>{" "}
            for current saves and restock alerts on non-archived pieces, regardless of date.{" "}
            <Link href="/dashboard/listings?status=soldout" prefetch={false} className="underline underline-offset-2">
              Check sold-out pieces
            </Link>{" "}
            to see which ones have restock requests. A request doesn’t guarantee a sale.
          </p>
        )}
      </section>

      {/* ── Section E: Guild Metrics ── (Guild warnings link here) */}
      <section id="guild-metrics" className="scroll-mt-[calc(var(--site-header-offset)+1rem)]">
        <h2 className="font-display text-xl font-semibold mb-4">Guild Metrics</h2>
        {loading ? (
          <Skeleton className="h-40 w-full" />
        ) : data ? (
          <>
            <div className="card-section divide-y divide-neutral-100">
              {[
                {
                  label: "Average Rating",
                  value:
                    data.guildMetrics.reviewCount > 0
                      ? `${floorMetric(data.guildMetrics.averageRating).toFixed(1)} ★ (${data.guildMetrics.reviewCount} review${data.guildMetrics.reviewCount === 1 ? "" : "s"})`
                      : "No reviews yet",
                  className: "",
                },
                {
                  label: "On-Time Shipping",
                  value: guildRateLabel(data.guildMetrics.onTimeShippingRate),
                  className: colorRate(data.guildMetrics.onTimeShippingRate, GUILD_MASTER_REQUIREMENTS.onTimeShippingRate, 0.8),
                },
                {
                  label: "Response Rate",
                  value: guildRateLabel(data.guildMetrics.responseRate),
                  className: colorRate(data.guildMetrics.responseRate, GUILD_MASTER_REQUIREMENTS.responseRate, 0.7),
                },
                {
                  label: "Account Age",
                  value: `${data.guildMetrics.accountAgeDays} days`,
                  className: "",
                },
                {
                  label: "Open Cases",
                  value: String(data.guildMetrics.activeCaseCount),
                  className:
                    data.guildMetrics.activeCaseCount === 0 ? "text-green-700" : "text-red-600",
                },
                {
                  label: "Completed orders",
                  value: data.guildMetrics.completedOrderCount?.toLocaleString("en-US") ?? "—",
                  className: "",
                },
                {
                  label: "Completed item sales",
                  value: formatCurrencyCents(data.guildMetrics.totalSalesCents),
                  className: "",
                },
              ].map((row) => (
                <div key={row.label} className="flex items-center justify-between px-5 py-3">
                  <span className="text-sm text-neutral-600">{row.label}</span>
                  <span className={`font-semibold ${row.className}`}>{row.value}</span>
                </div>
              ))}
            </div>
            <p className="mt-3 text-sm text-neutral-600">
              Guild metrics are independent of the date filter. Completed item sales cover eligible
              delivered and picked-up orders across all dates, before fees. Shipping and response rates
              use the 90 days before the last calculation. Both thresholds apply even without eligible activity.
            </p>
            <div className="smooth-details mt-2 text-sm text-neutral-600"><details>
              <summary className="min-h-11 cursor-pointer py-2 font-medium">How shipping and replies count</summary>
              <p>Shipping counts orders marked shipped during the window with a preparation deadline.
                Pickup and orders still waiting to ship are outside that rate. We compare the recorded
                shipment time with the deadline, even if the carrier collects the parcel later.</p>
              <p className="mt-2">We count conversations created in those 90 days where the other person
                wrote first. If you answered 9 out of 10, your response rate is 90%.
                Each counts once. Reading alone doesn’t count. Sending a custom order link
                or expressing interest in a commission can count as your answer.</p>
              <p className="mt-2">A new question in an older thread doesn’t restart the clock.
                Archiving or blocking doesn’t remove a conversation from this calculation.
                You never need to contact someone who makes you feel unsafe.</p>
            </details></div>
            {data.guildMetrics.lastCalculatedAt && (
              <p className="text-xs text-neutral-500 mt-1">
                Last updated: {new Date(data.guildMetrics.lastCalculatedAt).toLocaleString("en-US")}
              </p>
            )}

            <div className="card-section mt-3 px-5 py-3">
              {data.guildMasterMet ? (
                <p className="text-sm font-medium">Your last calculation met all Guild Master metrics.</p>
              ) : data.guildMasterFailures.length > 0 ? (
                <>
                  <p className="mb-2 text-sm font-medium">Guild Master metrics below target</p>
                  <ul className="space-y-1">
                    {data.guildMasterFailures.map((failure) => (
                      <li key={failure} className="flex gap-2 text-xs text-neutral-600">
                        <span aria-hidden="true" className="text-red-500">✗</span>
                        {failure}
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              <p className="mt-2 text-sm text-neutral-600">
                Applying requires an active Guild Member badge. We recheck the metrics when you submit.
              </p>
              <Link href="/dashboard/verification" className="group inline-flex items-center gap-1 py-3 text-sm font-medium underline underline-offset-4">
                Check Guild status
                <ChevronRight aria-hidden="true" size={14} className="transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
              </Link>
            </div>
          </>
        ) : null}
      </section>

      {/* ── Section F: Rating Over Time ── */}
      {!loading && data && data.ratingOverTime.length > 0 && (
        <section>
          <h2 className="font-display text-xl font-semibold mb-4">Rating Over Time</h2>
          <p className="mb-3 text-sm text-neutral-600">
            Each row averages reviews from active accounts written during the selected UTC dates.
            Partial months include only those dates. Months without qualifying reviews are omitted.
          </p>
          <div className="card-section divide-y divide-neutral-100">
            {data.ratingOverTime.map((r) => (
              <div key={r.label} className="flex items-center justify-between px-5 py-2 text-sm">
                <span className="text-neutral-600">{r.label}</span>
                <span className="font-medium">
                  {r.avgRating.toFixed(1)} ★
                  <span className="text-xs text-neutral-500 font-normal ml-1">
                    ({r.reviewCount} review{r.reviewCount !== 1 ? "s" : ""})
                  </span>
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

        </>
      )}

      {/* ── Section G: Recent Sales ── */}
      {!setupRequired && <RecentSales key={attempt} range={range} dates={loading || error ? null : dates} />}
    </main>
  );
}

const saleDay = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
});

type RecentSale = {
  id: string;
  createdAt: string;
  itemsSubtotalCents: number;
  shippingAmountCents: number;
  taxAmountCents: number;
  giftWrappingPriceCents: number | null;
  currency: string;
  fulfillmentStatus: string | null;
  buyerLabel: string;
  items: Array<{ title: string }>;
};

function isRecentSale(value: unknown): value is RecentSale {
  if (!value || typeof value !== "object") return false;
  const sale = value as Partial<RecentSale>;
  return typeof sale.id === "string" && sale.id.length > 0
    && typeof sale.createdAt === "string" && Number.isFinite(Date.parse(sale.createdAt))
    && Number.isSafeInteger(sale.itemsSubtotalCents)
    && Number.isSafeInteger(sale.shippingAmountCents)
    && Number.isSafeInteger(sale.taxAmountCents)
    && (sale.giftWrappingPriceCents === null || Number.isSafeInteger(sale.giftWrappingPriceCents))
    && typeof sale.currency === "string"
    && (sale.fulfillmentStatus === null || typeof sale.fulfillmentStatus === "string")
    && typeof sale.buyerLabel === "string"
    && Array.isArray(sale.items) && sale.items.every(item => typeof item?.title === "string");
}

// Recent sales is a separate sub-component (doesn't change with range)
function RecentSales({ dates, range }: { dates: ReturnType<typeof reportDates>; range: SellerAnalyticsRange }) {
  const [sales, setSales] = useState<RecentSale[] | "loading" | "error">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    fetch("/api/seller/analytics/recent-sales", { signal, cache: "no-store" })
      .then(async (response) => {
        // SETUP_REQUIRED can include sales: [] even though the read failed.
        const body = response.ok ? await response.json() : null;
        if (signal.aborted) return;
        const rows = body?.error || body?.code === "SETUP_REQUIRED" ? null : body?.sales;
        setSales(Array.isArray(rows) && rows.every(isRecentSale) ? rows : "error");
      })
      .catch(() => {
        if (!signal.aborted) setSales("error");
      });
    return () => controller.abort();
  }, [attempt]);

  function statusLabel(s: string | null) {
    return fulfillmentStatusLabel(s, { audience: "seller" });
  }
  function statusColor(s: string | null) {
    switch (s) {
      case "DELIVERED":
      case "PICKED_UP":
        return "bg-green-100 text-green-800";
      case "SHIPPED":
        return "bg-blue-100 text-blue-800";
      default:
        return "bg-neutral-100 text-neutral-700";
    }
  }

  return (
    <section>
      <div className="flex items-center justify-between mb-4">
        <h2 className="font-display text-xl font-semibold">Recent Sales</h2>
        <Link
          href="/dashboard/sales"
          className="group inline-flex items-center gap-1 text-sm text-neutral-600 hover:text-neutral-900 hover:underline"
        >
          View all sales
          <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
        </Link>
      </div>
      <p className="mb-3 text-sm text-neutral-600">
        Up to 10 paid orders across all dates, newest first. Totals include shipping, gift wrap and tax.
        They may differ from the original charge or your payout. Review individual orders for holds.
      </p>
      {sales === "loading" ? (
        <Skeleton className="h-40 w-full" />
      ) : sales === "error" ? (
        <div className="card-section flex flex-wrap items-center justify-between gap-3 p-6 text-sm" role="status">
          Couldn’t load recent sales.
          <button
            type="button"
            aria-label="Try again to load recent sales"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setSales("loading");
              setAttempt((previous) => previous + 1);
            }}
          >
            Try again
          </button>
        </div>
      ) : sales.length === 0 ? (
        <div role="status" className="card-section p-6 text-sm text-neutral-600">
          No paid orders appear in this report. Check Sales for all orders.
        </div>
      ) : (
        <div className="card-section overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Recent paid sales across all dates</caption>
            <thead className="bg-stone-50 border-b border-neutral-100">
              <tr>
                <th scope="col" className="text-left px-4 py-2 font-medium text-neutral-600">Ordered (UTC)</th>
                <th scope="col" className="text-left px-4 py-2 font-medium text-neutral-600">Item</th>
                <th scope="col" className="text-left px-4 py-2 font-medium text-neutral-600 hidden sm:table-cell">
                  Buyer
                </th>
                <th scope="col" className="text-right px-4 py-2 font-medium text-neutral-600">Calculated total</th>
                <th scope="col" className="text-left px-4 py-2 font-medium text-neutral-600 hidden md:table-cell">
                  Status
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {sales.map((order) => {
                const ordered = Date.parse(order.createdAt);
                const outside = dates && (ordered < dates.start || ordered > dates.end);
                const total = orderTotalCents({
                  itemsSubtotalCents: order.itemsSubtotalCents,
                  shippingAmountCents: order.shippingAmountCents,
                  taxAmountCents: order.taxAmountCents,
                  giftWrappingPriceCents: order.giftWrappingPriceCents,
                });
                const title = order.items[0]?.title ?? "Order";
                const buyerFirstName = order.buyerLabel.split(" ")[0] || "Buyer";
                return (
                  <tr key={order.id} className="hover:bg-neutral-50">
                    <td className="px-4 py-2 text-neutral-500 whitespace-nowrap">
                      <time dateTime={order.createdAt}>{saleDay.format(ordered)}</time>
                      {outside && <span className="block text-xs text-neutral-600">Outside range (UTC)</span>}
                    </td>
                    <td className="px-4 py-2 max-w-[180px] truncate">
                      <Link
                        href={`/dashboard/sales/${encodeURIComponent(order.id)}?analyticsRange=${range}`}
                        className="hover:underline"
                      >
                        {title}
                      </Link>
                    </td>
                    <td className="px-4 py-2 text-neutral-600 hidden sm:table-cell">
                      {buyerFirstName}
                    </td>
                    <td className="px-4 py-2 text-right font-medium whitespace-nowrap">
                      {formatCurrencyCents(total, order.currency)}
                    </td>
                    <td className="px-4 py-2 hidden md:table-cell">
                      <span
                        className={`text-xs px-2 py-0.5 rounded-full font-medium ${statusColor(order.fulfillmentStatus)}`}
                      >
                        {statusLabel(order.fulfillmentStatus)}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
