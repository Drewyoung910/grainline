"use client";
// Maker card shown when a map pin is selected. Rendered as a React overlay
// pinned inside the map container (NOT a maplibre popup) so it can never be
// clipped by map bounds, never needs repositioning, and map pan/zoom doesn't
// dismiss or move it. Fetches /api/seller/[id]/map-card on mount with the
// per-map cache passed by the parent, so re-opening a pin is instant without
// persisting public seller snapshots longer than the current map mount.
import * as React from "react";
import { publicSellerPath } from "@/lib/publicPaths";
import { formatCityState } from "@/lib/locationDisplay";
import { X } from "@/components/icons";
import GuildBadge, { type GuildLevelValue } from "@/components/GuildBadge";
import FoundingMakerBadge from "@/components/FoundingMakerBadge";
import MediaImage from "@/components/MediaImage";

export type MakerMapCardData = {
  id: string;
  name: string;
  path: string;
  avatarUrl: string | null;
  photoUrl: string | null;
  guildLevel: string | null;
  isFoundingMaker: boolean;
  foundingMakerNumber: number | null;
  city: string | null;
  state: string | null;
  tagline: string | null;
  rating: { avg: number; count: number } | null;
};

export type MakerMapCardCache = Map<string, MakerMapCardData | "error">;

function safeHttpsUrl(url: unknown): string | null {
  return typeof url === "string" && /^https:\/\//i.test(url) ? url : null;
}

export default function MakerMapCard({
  sellerId,
  fallbackName,
  fallbackCity,
  fallbackState,
  cache,
  onClose,
}: {
  sellerId: string;
  fallbackName: string;
  fallbackCity?: string | null;
  fallbackState?: string | null;
  cache: MakerMapCardCache;
  onClose: () => void;
}) {
  const cardRef = React.useRef<HTMLDivElement>(null);
  const [data, setData] = React.useState<MakerMapCardData | "error" | null>(
    () => {
      const cached = cache.get(sellerId);
      return cached && cached !== "error" ? cached : null;
    }
  );

  React.useEffect(() => {
    const cached = cache.get(sellerId);
    // Only successful answers are reused; a failure retries the next time
    // this maker's card opens.
    if (cached && cached !== "error") {
      setData(cached);
      return;
    }
    const controller = new AbortController();
    setData(null);
    fetch(`/api/seller/${encodeURIComponent(sellerId)}/map-card`, { signal: controller.signal })
      .then(async (res) =>
        res.ok ? ((await res.json()) as MakerMapCardData) : ("error" as const)
      )
      .catch(() => "error" as const)
      .then((result) => {
        // Closing/reopening a pin can overlap reads. A retired answer must
        // not erase or replace the newer mounted card's shared cache entry.
        if (controller.signal.aborted) return;
        const value =
          result !== "error" && result && result.id === sellerId
            ? result
            : ("error" as const);
        if (value === "error") cache.delete(sellerId);
        else cache.set(sellerId, value);
        setData(value);
      });
    return () => {
      controller.abort();
    };
  }, [cache, sellerId]);

  // Remember what had focus (usually the pin) and give focus back to it when
  // the card closes, so keyboard users stay on the map.
  const returnFocusRef = React.useRef<HTMLElement | null>(null);
  React.useEffect(() => {
    if (!returnFocusRef.current && document.activeElement instanceof HTMLElement && !cardRef.current?.contains(document.activeElement)) {
      returnFocusRef.current = document.activeElement;
    }
    cardRef.current?.focus();
  }, [sellerId]);
  React.useEffect(() => {
    const card = cardRef.current;
    return () => {
      const target = returnFocusRef.current;
      const active = document.activeElement;
      const focusWasInCard = !active || active === document.body || (card?.contains(active) ?? false);
      if (target?.isConnected && focusWasInCard) target.focus({ preventScroll: true });
    };
  }, []);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A badge popup inside the card handles its own Escape first.
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const loaded = data !== null && data !== "error" ? data : null;
  const loading = data === null;
  const name = loaded?.name ?? fallbackName;
  const path = loaded?.path ?? publicSellerPath(sellerId, fallbackName);
  const location = formatCityState(
    loaded?.city ?? fallbackCity,
    loaded?.state ?? fallbackState,
  );
  const photoUrl = safeHttpsUrl(loaded?.photoUrl);
  const avatarUrl = safeHttpsUrl(loaded?.avatarUrl);
  const guildLevel = loaded?.guildLevel ?? null;
  const isGuildLevel = guildLevel === "GUILD_MEMBER" || guildLevel === "GUILD_MASTER";
  const isFoundingMaker = loaded?.isFoundingMaker === true;
  const rating = loaded?.rating ?? null;

  return (
    <div
      ref={cardRef}
      role="dialog"
      aria-label={`${name}, maker details`}
      tabIndex={-1}
      className="map-card-in pointer-events-auto min-h-[15rem] w-full overflow-hidden rounded-2xl bg-[#F7F5F0] shadow-2xl ring-1 ring-black/10 outline-none"
    >
      {/* Cover photo strip */}
      <div className="relative h-20 bg-[#EFEAE0]">
        {photoUrl ? (
          <MediaImage src={photoUrl} alt="" loading="lazy" className="h-full w-full object-cover" fallbackClassName="h-full w-full bg-[#EFEAE0]" />
        ) : loading ? (
          <div className="h-full w-full animate-pulse bg-[#E3DCCB]/60" />
        ) : null}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close maker details"
          className="absolute right-1.5 top-1.5 inline-flex h-8 w-8 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60 transition-colors"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="px-4 pb-4">
        {/* Avatar overlapping the cover */}
        <div className="relative -mt-6 h-12 w-12 overflow-hidden rounded-full border-[3px] border-[#F7F5F0] bg-[#EFEAE0]">
          {avatarUrl ? (
            <MediaImage src={avatarUrl} alt="" loading="lazy" className="h-full w-full object-cover" fallbackClassName="h-full w-full bg-[#EFEAE0]" />
          ) : null}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-[15px] font-semibold leading-tight text-neutral-900">{name}</span>
          {isGuildLevel && (
            <span className="inline-flex items-center">
              <GuildBadge level={guildLevel as GuildLevelValue} size={20} />
            </span>
          )}
          {isFoundingMaker && (
            <span className="inline-flex items-center">
              <FoundingMakerBadge number={loaded?.foundingMakerNumber ?? null} size={18} />
            </span>
          )}
        </div>

        {rating && rating.count > 0 && (
          <div className="mt-0.5 text-xs text-neutral-600">
            <span className="text-amber-500" aria-hidden="true">★ </span>
            {(Math.round(rating.avg * 10) / 10).toFixed(1)} ({rating.count})
          </div>
        )}

        {location && <div className="mt-0.5 text-xs text-neutral-500">{location}</div>}

        {loading ? (
          <div className="mt-2 space-y-1.5">
            <div className="h-3 w-full animate-pulse rounded bg-[#E3DCCB]" />
            <div className="h-3 w-2/3 animate-pulse rounded bg-[#E3DCCB]" />
          </div>
        ) : loaded?.tagline ? (
          <p className="mt-1.5 line-clamp-2 text-xs text-neutral-600">{loaded.tagline}</p>
        ) : null}

        <a
          href={path}
          className="group mt-4 flex min-h-11 items-center justify-center gap-2 rounded-full bg-[#2C1F1A] px-4 py-2.5 text-[13px] font-semibold text-white shadow-sm transition-[background-color,box-shadow] hover:bg-[#3A2A24] hover:shadow-md active:shadow-inner"
        >
          Visit Workshop
          <span aria-hidden="true" className="transition-transform duration-200 group-hover:translate-x-0.5">›</span>
        </a>
      </div>
    </div>
  );
}
