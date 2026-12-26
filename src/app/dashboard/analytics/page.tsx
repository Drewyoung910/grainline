"use client";
// src/app/dashboard/analytics/page.tsx

import LocalDate from "@/components/LocalDate";
import { fulfillmentStatusLabel } from "@/lib/fulfillmentLabels";
import React, { useEffect, useLayoutEffect, useState, useRef } from "react";
import Link from "next/link";
import { Bell, ChevronRight, Eye, Heart, MousePointer } from "@/components/icons";
import { publicListingPath, publicSellerShopPath } from "@/lib/publicPaths";
import { orderTotalCents } from "@/lib/orderTotals";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { clampTooltipCenter } from "./chartLayout";
// Guild values round down, as on Verification, so a failing metric never
// reads as its threshold.
import { floorMetric } from "@/lib/metricsState";
import SegmentedControl from "@/components/SegmentedControl";
import PillSelect from "@/components/PillSelect";

// ── Types ──────────────────────────────────────────────────────────────────────

type RangeKey =
  | "today"
  | "yesterday"
  | "week"
  | "last7"
  | "month"
  | "last30"
  | "last90"
  | "year"
  | "last365"
  | "alltime";
type ChartMetric = "revenue" | "orders" | "views";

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
  lastCalculatedAt: string | null;
};

type AnalyticsData = {
  sellerProfileId: string;
  range: RangeKey;
  trafficStart: string;
  startDate: string;
  endDate: string;
  chartGrouping: "hour" | "day" | "month" | "year";
  overview: {
    totalRevenueCents: number;
    totalOrders: number;
    avgOrderValueCents: number;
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
  repeatBuyerRate: number;
  avgProcessingHours: number | null;
  chartData: ChartBucket[];
  topListings: TopListing[];
  ratingOverTime: Array<{ label: string; avgRating: number; reviewCount: number }>;
  guildMetrics: GuildMetrics;
  guildMasterMet: boolean;
  guildMasterFailures: string[];
};

type SetupRequiredState = {
  chargesEnabled: boolean;
};

// ── Helpers ────────────────────────────────────────────────────────────────────

function fmt(cents: number, currency = DEFAULT_CURRENCY) {
  return formatCurrencyCents(cents, currency);
}

function fmtExact(cents: number, currency = DEFAULT_CURRENCY) {
  return formatCurrencyCents(cents, currency);
}

function pct(val: number, decimals = 1) {
  return val.toFixed(decimals) + "%";
}

function colorRate(val: number, greenThresh: number, amberThresh: number) {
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
};

const revenueAxisFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: DEFAULT_CURRENCY,
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

function LineChartSection({
  chartData,
  metric: requestedMetric,
  onMetricChange,
  hourly = false,
}: {
  chartData: ChartBucket[];
  metric: ChartMetric;
  onMetricChange: (m: ChartMetric) => void;
  /** Views are only recorded per day, so an hourly chart cannot show them. */
  hourly?: boolean;
}) {
  const missingTraffic = hourly || chartData.some((point) => point.views === null);
  const metric: ChartMetric = missingTraffic && requestedMetric === "views" ? "revenue" : requestedMetric;
  const [tooltip, setTooltip] = useState<{
    label: string;
    value: string;
    xSvg: number;
    ySvg: number;
    placement: "above" | "below";
  } | null>(null);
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
    setTooltip(null);
  }, [metric]);

  const metrics: { key: ChartMetric; label: string }[] = [
    { key: "revenue", label: "Sales" },
    { key: "orders", label: "Orders" },
    ...(missingTraffic ? [] : [{ key: "views" as ChartMetric, label: "Views" }]),
  ];

  const values = chartData.map((d) => d[metric] ?? 0);
  const rawMax = Math.max(...values, 0);
  const yTicks = getYTicks(rawMax);
  const yMax = yTicks.length > 0 ? yTicks[yTicks.length - 1] : 1;
  const hasData = values.some((v) => v > 0);
  const color = METRIC_COLORS[metric];

  const SVG_W = 800;
  const SVG_H = 232;
  const PAD_L = 58;
  const PAD_R = 20;
  const PAD_T = 20;
  const PAD_B = 56;
  const X_LABEL_Y = SVG_H - 30;
  const CW = SVG_W - PAD_L - PAD_R;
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

  // X-axis: show every Nth label to avoid crowding
  const xStep =
    n > 20 ? Math.ceil(n / 8) : n > 14 ? Math.ceil(n / 7) : 1;
  const shouldRotate = n > 14;

  function formatValue(v: number) {
    if (metric === "revenue") return fmtExact(v);
    return v.toLocaleString("en-US");
  }

  function showPoint(index: number) {
    const point = points[index];
    if (!point) return;
    selectedIndexRef.current = index;
    setActiveIdx(index);
    setTooltip({
      label: point.label,
      value: formatValue(point.value),
      xSvg: point.x,
      ySvg: point.y,
      placement: point.y <= PAD_T + 56 ? "below" : "above",
    });
  }

  useLayoutEffect(() => {
    const activeTooltip = tooltip;
    const container = containerRef.current;
    const svg = svgRef.current;
    const tooltipElement = tooltipRef.current;
    if (!activeTooltip || !container || !svg || !tooltipElement) return;
    const chartContainer = container;
    const chartSvg = svg;
    const visibleTooltip = tooltipElement;
    const tooltipPosition = activeTooltip;

    function positionTooltip() {
      const containerRect = chartContainer.getBoundingClientRect();
      const svgRect = chartSvg.getBoundingClientRect();
      const desiredCenter =
        svgRect.left - containerRect.left + (tooltipPosition.xSvg / SVG_W) * svgRect.width;
      const pointTop =
        svgRect.top - containerRect.top + (tooltipPosition.ySvg / SVG_H) * svgRect.height;
      const clampedCenter = clampTooltipCenter(
        desiredCenter,
        chartContainer.clientWidth,
        visibleTooltip.offsetWidth,
      );

      visibleTooltip.style.left = `${clampedCenter}px`;
      visibleTooltip.style.top = `${pointTop}px`;
      visibleTooltip.style.visibility = "visible";
    }

    positionTooltip();
    window.addEventListener("resize", positionTooltip);
    return () => window.removeEventListener("resize", positionTooltip);
  }, [tooltip]);

  function closestPointIndex(clientX: number) {
    const svg = svgRef.current;
    if (!svg || points.length === 0) return -1;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return -1;
    const svgX = ((clientX - rect.left) / rect.width) * SVG_W;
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
        <SegmentedControl
          label="Chart metric"
          size="sm"
          options={metrics.map((item) => ({ value: item.key, label: item.label }))}
          value={metric}
          onChange={(value) => onMetricChange(value as ChartMetric)}
        />
      </div>

      {hourly && (
        <p className="mb-3 text-sm text-neutral-600">Views are recorded by day, so hourly charts show sales and orders only.</p>
      )}
      {!hourly && missingTraffic && (
        <p className="mb-3 text-sm text-neutral-600">Traffic history is incomplete. Choose a shorter range to chart listing views.</p>
      )}

      <div className="card-section p-4 relative" ref={containerRef}>
        {!hasData && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
            <p className="text-sm text-neutral-500">No data for this period</p>
          </div>
        )}

        <svg
          ref={svgRef}
          width="100%"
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
          {yTicks.map((tick) => {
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
                  fontSize={11}
                  fill="#9ca3af"
                >
                  {metric === "revenue"
                    ? revenueAxisFormat.format(tick / 100)
                    : tick.toLocaleString("en-US")}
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
                  setTooltip(null);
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
                  setTooltip(null);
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
                  setTooltip(null);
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
            const show = i % xStep === 0 || i === n - 1;
            if (!show) return null;
            return (
              <text
                key={i}
                x={p.x}
                y={X_LABEL_Y}
                textAnchor={shouldRotate ? "end" : "middle"}
                fontSize={11}
                fill="#9ca3af"
                transform={
                  shouldRotate ? `rotate(-35, ${p.x.toFixed(1)}, ${X_LABEL_Y.toFixed(1)})` : undefined
                }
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
    </section>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

const RANGE_OPTIONS: { key: RangeKey; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "week", label: "This week" },
  { key: "last7", label: "Last 7 days" },
  { key: "month", label: "This month" },
  { key: "last30", label: "Last 30 days" },
  { key: "last90", label: "Last 90 days" },
  { key: "year", label: "This year" },
  { key: "last365", label: "Last 365 days" },
  { key: "alltime", label: "All time" },
];

function reportDates(report: AnalyticsData) {
  if (typeof report.startDate !== "string" || typeof report.endDate !== "string") return null;
  const start = Date.parse(report.startDate);
  // Yesterday ends at the following midnight, exclusively.
  const end = Date.parse(report.endDate) - (report.range === "yesterday" ? 1 : 0);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return { start: report.startDate.slice(0, 10), end: new Date(end).toISOString().slice(0, 10) };
}

export default function AnalyticsPage() {
  const [range, setRange] = useState<RangeKey>("last30");
  const [chartMetric, setChartMetric] = useState<ChartMetric>("revenue");
  const [result, setResult] = useState<AnalyticsData | null>(null);
  // The selected range renders before its effect can start the next request.
  const data = result?.range === range ? result : null;
  const dates = data && reportDates(data);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [setupRequired, setSetupRequired] = useState<SetupRequiredState | null>(null);
  // Bumped by Try again: choosing the selected range again sends nothing.
  const [attempt, setAttempt] = useState(0);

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
          setResult(null);
          setLoading(false);
          return null;
        }
        const report = body as AnalyticsData | null;
        if (!r.ok || !report || report.range !== range || !reportDates(report)) {
          throw new Error("Failed to load analytics");
        }
        return report;
      })
      .then((d) => {
        if (!d || controller.signal.aborted) return;
        setResult(d);
        setLoading(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setResult(null);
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
        {/* One compact range menu instead of a strip of nine pills. */}
        <PillSelect
          label="Date range"
          value={range}
          options={RANGE_OPTIONS.map((option) => ({ value: option.key, label: option.label }))}
          onChange={(value) => setRange(value as RangeKey)}
          className="pb-1"
        />

      </header>

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setAttempt((value) => value + 1)}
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
            Analytics unlock after your shop setup is complete and buyers can pay you.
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
              {dates.start} through {dates.end} UTC
            </span>
          )}
          Orders are grouped by creation date. Refunds and payment holds can change earlier totals.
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
                <p className="text-xl font-bold tabular-nums wrap-anywhere sm:text-2xl">{fmt(data.overview.totalRevenueCents)}</p>
                <p className="text-xs text-neutral-500 mt-0.5">Sales</p>
                <p className="text-[10px] text-neutral-500">item prices before fees, excluding shipping and tax</p>
              </div>
              <div className="card-section min-w-0 p-4 sm:p-5">
                <p className="text-xl font-bold tabular-nums wrap-anywhere sm:text-2xl">{data.overview.totalOrders.toLocaleString("en-US")}</p>
                <p className="text-xs text-neutral-500 mt-0.5">Paid Orders</p>
                <p className="text-[10px] text-neutral-500">excludes orders flagged for refunds or disputes</p>
              </div>
              <div className="card-section min-w-0 p-4 sm:p-5">
                <p className="text-xl font-bold tabular-nums wrap-anywhere sm:text-2xl">{fmt(data.overview.avgOrderValueCents)}</p>
                <p className="text-xs text-neutral-500 mt-0.5">Avg. Order Value</p>
              </div>
              <div className="card-section min-w-0 p-4 sm:p-5">
                <p className="text-xl font-bold tabular-nums wrap-anywhere sm:text-2xl">{data.overview.activeListings}</p>
                <p className="text-xs text-neutral-500 mt-0.5">Active listings now</p>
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
            Listing views and clicks cover up to 730 days of available history. Orders can go back further.
          </p>
        )}
        {loading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-16" />
            ))}
          </div>
        ) : data ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
            <div className="card-section p-3">
              <p className="text-xl font-bold">{data.engagement.totalViews.toLocaleString("en-US")}</p>
              <p className="text-xs font-medium text-neutral-700 mt-0.5">Listing Views</p>
              <p className="text-[10px] text-neutral-500">counted listing page opens</p>
              <p className="text-[10px] text-neutral-500">repeat opens filtered by browser and network</p>
            </div>
            {[
              {
                label: "Listing Clicks",
                value: data.engagement.totalClicks.toLocaleString("en-US"),
                note: "times a listing card was clicked across the site",
              },
              {
                label: "Clicks per 100 views",
                value: data.engagement.clickThroughRate !== null && data.engagement.totalViews >= 20
                  ? data.engagement.clickThroughRate.toFixed(1)
                  : "—",
                note: data.engagement.totalViews < 20 ? "shown after 20 listing views" : "card clicks per 100 counted opens",
              },
              {
                label: "Orders per 100 views",
                value: data.range !== "alltime" && data.engagement.conversionRate !== null && data.engagement.totalViews >= 20
                  ? data.engagement.conversionRate.toFixed(2)
                  : "—",
                note: data.range === "alltime" ? "choose a shorter range to compare"
                  : data.engagement.totalViews < 20 ? "shown after 20 listing views" : "paid orders per 100 counted opens",
              },
              {
                label: "Profile Visits",
                value: data.engagement.profileVisits.toLocaleString("en-US"),
                note: data.range === "alltime" ? "all-time total" : "visits this period",
              },
              {
                label: "Items still in carts after 24h",
                value: data.engagement.cartAbandonment.toLocaleString("en-US"),
                note: "added during this period and still unpurchased",
              },
              {
                label: "Saved",
                value: data.engagement.favoritesCount.toLocaleString("en-US"),
                note: "current saves added this period",
              },
              {
                label: "Watching",
                value: data.engagement.stockNotificationSubs.toLocaleString("en-US"),
                note: "current watchers added this period",
              },
              {
                label: "Repeat buyers (all time)",
                value: data.totalBuyers > 0 ? pct(data.repeatBuyerRate) : "—",
                note: data.totalBuyers > 0
                  ? `${data.repeatBuyers.toLocaleString("en-US")} of ${data.totalBuyers.toLocaleString("en-US")} buyers ordered again`
                  : "no eligible buyers yet",
              },
              {
                label: "Avg Processing",
                value:
                  data.avgProcessingHours != null
                    ? data.avgProcessingHours < 24
                      ? "Under 24h"
                      : `${(data.avgProcessingHours / 24).toFixed(1)} days`
                    : "—",
                note: "order to shipped · this period",
              },
            ].map((stat) => (
              <div key={stat.label} className="card-section p-3">
                <p className="text-xl font-bold">{stat.value}</p>
                <p className="text-xs font-medium text-neutral-700 mt-0.5">{stat.label}</p>
                <p className="text-[10px] text-neutral-500">{stat.note}</p>
              </div>
            ))}
          </div>
        ) : null}
      </section>

      {/* ── Section C: Chart ── */}
      <section>
        {loading ? (
          <Skeleton className="h-64 w-full" />
        ) : data ? (
          <LineChartSection
            key={data.range}
            chartData={data.chartData}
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
            View all
            <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </Link>
        </div>
        {!loading && data?.range === "alltime" && (
          <p className="mb-3 text-sm text-neutral-600">
            These cards use lifetime listing counters. They can exceed the daily totals in Engagement.
          </p>
        )}
        {loading ? (
          <div className="space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-16" />
            ))}
          </div>
        ) : data ? (
          data.topListings.length === 0 ? (
            <div className="card-section p-6 text-sm text-neutral-500">
              No listing activity for this period.
            </div>
          ) : (
            <ul className="divide-y divide-neutral-100 card-section">
              {data.topListings.slice(0, 5).map((l) => (
                <li key={l.id} className="flex items-center gap-4 p-3">
                  {l.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={l.imageUrl}
                      alt=""
                      className="h-20 w-20 object-cover border border-neutral-200 shrink-0"
                    />
                  ) : (
                    <div className="h-20 w-20 bg-neutral-100 border border-neutral-200 shrink-0" />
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
                      {fmtExact(l.totalRevenueCents)} total · {l.unitsSold} unit
                      {l.unitsSold !== 1 ? "s" : ""}
                    </p>
                    <p className="text-xs text-neutral-500 mt-0.5">
                      <Eye size={11} className="inline align-middle" /> {l.viewCount.toLocaleString("en-US")} · <MousePointer size={11} className="inline align-middle" /> {l.clickCount.toLocaleString("en-US")} · <Heart size={11} className="inline align-middle" />{" "}
                      {l.favoritesCount} · <Bell size={11} className="inline align-middle" /> {l.stockNotificationCount}
                      {l.revenuePerActiveDayCents > 0 && (
                        <>
                          {" "}
                          ·{" "}
                          <span className="text-neutral-500">
                            {fmtExact(l.revenuePerActiveDayCents)}/day
                          </span>
                        </>
                      )}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-semibold">{fmt(l.totalRevenueCents)}</p>
                    <p className="text-xs text-neutral-500">gross sales</p>
                  </div>
                </li>
              ))}
            </ul>
          )
        ) : null}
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
                  value: pct(floorMetric(data.guildMetrics.onTimeShippingRate * 100)),
                  className: colorRate(data.guildMetrics.onTimeShippingRate, 0.95, 0.8),
                },
                {
                  label: "Response Rate",
                  value: pct(floorMetric(data.guildMetrics.responseRate * 100)),
                  className: colorRate(data.guildMetrics.responseRate, 0.9, 0.7),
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
                  label: "Completed Sales",
                  value: fmtExact(data.guildMetrics.totalSalesCents),
                  className: "",
                },
              ].map((row) => (
                <div key={row.label} className="flex items-center justify-between px-5 py-3">
                  <span className="text-sm text-neutral-600">{row.label}</span>
                  <span className={`font-semibold ${row.className}`}>{row.value}</span>
                </div>
              ))}
            </div>
            {data.guildMetrics.lastCalculatedAt && (
              <p className="text-xs text-neutral-500 mt-1">
                Last updated: {new Date(data.guildMetrics.lastCalculatedAt).toLocaleString("en-US")}
              </p>
            )}

            <div className="mt-3">
              {data.guildMasterMet ? (
                <div className="border border-amber-300 bg-amber-50 px-5 py-3 flex items-center justify-between">
                  <p className="text-sm text-amber-900 font-medium">You qualify for Guild Master.</p>
                  <Link
                    href="/dashboard/verification"
                    className="group inline-flex items-center gap-1 btn btn-secondary btn-sm"
                  >
                    Apply
                    <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                  </Link>
                </div>
              ) : data.guildMasterFailures.length > 0 ? (
                <div className="card-section px-5 py-3">
                  <p className="text-sm font-medium text-neutral-700 mb-2">
                    Guild Master criteria not yet met:
                  </p>
                  <ul className="space-y-1">
                    {data.guildMasterFailures.map((f) => (
                      <li key={f} className="text-xs text-neutral-600 flex gap-2">
                        <span className="text-red-500">✗</span>
                        {f}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </section>

      {/* ── Section F: Rating Over Time ── */}
      {!loading && data && data.ratingOverTime.length > 0 && (
        <section>
          <h2 className="font-display text-xl font-semibold mb-4">Rating Over Time</h2>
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
      {!setupRequired && <RecentSales />}
    </main>
  );
}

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
function RecentSales() {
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
        <div className="card-section p-6 text-sm text-neutral-500">
          No completed sales yet.
        </div>
      ) : (
        <div className="card-section overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Recent completed sales</caption>
            <thead className="bg-stone-50 border-b border-neutral-100">
              <tr>
                <th scope="col" className="text-left px-4 py-2 font-medium text-neutral-600">Date</th>
                <th scope="col" className="text-left px-4 py-2 font-medium text-neutral-600">Item</th>
                <th scope="col" className="text-left px-4 py-2 font-medium text-neutral-600 hidden sm:table-cell">
                  Buyer
                </th>
                <th scope="col" className="text-right px-4 py-2 font-medium text-neutral-600">Amount</th>
                <th scope="col" className="text-left px-4 py-2 font-medium text-neutral-600 hidden md:table-cell">
                  Status
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {sales.map((order) => {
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
                      <LocalDate date={order.createdAt} dateOnly />
                    </td>
                    <td className="px-4 py-2 max-w-[180px] truncate">
                      <Link
                        href={`/dashboard/sales/${order.id}`}
                        className="hover:underline"
                      >
                        {title}
                      </Link>
                    </td>
                    <td className="px-4 py-2 text-neutral-600 hidden sm:table-cell">
                      {buyerFirstName}
                    </td>
                    <td className="px-4 py-2 text-right font-medium whitespace-nowrap">
                      {fmtExact(total, order.currency)}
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
