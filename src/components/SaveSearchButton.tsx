"use client";
import * as React from "react";
import { useSearchParams } from "next/navigation";
import { useBrowsePendingQuery } from "@/components/BrowsePendingQuery";
import { useToast } from "@/components/Toast";
import { signInPathForRedirect } from "@/lib/internalReturnUrl";
import { parseMoneyInputToCents } from "@/lib/money";
import { browsePriceRangeError } from "@/lib/browsePriceInput";
import { parseBoundedDecimalParam } from "@/lib/queryParams";
import { normalizeListingAvailability } from "@/lib/listingAvailabilityFilter";

export default function SaveSearchButton({ signedIn, describedBy }: { signedIn: boolean; describedBy?: string }) {
  const searchParams = useSearchParams();
  const searchKey = searchParams.toString();
  const { query, pendingParamsRef } = useBrowsePendingQuery();
  const [status, setState] = React.useState<"idle" | "saving" | "saved">("idle");
  const state = new URLSearchParams(query).toString() === searchKey ? status : "updating";
  const activeSearchKey = React.useRef(searchKey);
  const activeRequest = React.useRef<object | null>(null);
  const { toast } = useToast();

  React.useEffect(() => {
    activeSearchKey.current = searchKey;
    setState("idle");
    // Retire feedback, not the POST: the old search may already be saved.
    // Query text alone cannot identify a request after Back/Forward to it.
    return () => { activeRequest.current = null; };
  }, [searchKey, signedIn]);

  async function save() {
    // Filter controls publish the next selection before the URL or button updates.
    const stillSelected = () => new URLSearchParams(pendingParamsRef.current).toString() === searchKey;
    if (state !== "idle" || activeRequest.current || !stillSelected()) return;
    if (!signedIn) {
      window.location.href = signInPathForRedirect(window.location.pathname + window.location.search);
      return;
    }
    const minPrice = searchParams.get("min") ?? "";
    const maxPrice = searchParams.get("max") ?? "";
    const priceError = browsePriceRangeError(minPrice, maxPrice);
    if (priceError) {
      toast(priceError, "error");
      return;
    }
    // Linked URLs can contain values the normal controls never emit. Do not
    // silently omit a price or round a decimal into a different saved search.
    if ([minPrice, maxPrice].some(value => value !== "" && parseMoneyInputToCents(value) === null)) {
      toast("Apply valid price filters before saving this search.", "error");
      return;
    }
    for (const [key, max, label] of [["rating", 5, "rating"], ["radius", 500, "distance"]] as const) {
      const value = searchParams.get(key);
      const parsed = parseBoundedDecimalParam(value, 1, max);
      if (value && (parsed === null || !Number.isInteger(parsed))) {
        toast(`Choose a whole-number ${label} from 1 to ${max} before saving this search.`, "error");
        return;
      }
    }
    setState("saving");
    const savedSearchKey = searchKey;
    const request = {};
    activeRequest.current = request;
    const isCurrent = () => activeRequest.current === request && activeSearchKey.current === savedSearchKey;
    try {
      const q = searchParams.get("q") || undefined;
      const category = searchParams.get("category") || undefined;
      const requestedType = searchParams.get("type");
      const ships = searchParams.get("ships");
      const rating = searchParams.get("rating");
      const lat = searchParams.get("lat");
      const lng = searchParams.get("lng");
      const radius = searchParams.get("radius");
      const sort = searchParams.get("sort") || undefined;
      const min = searchParams.get("min");
      const max = searchParams.get("max");
      const tags = searchParams.getAll("tag");
      const finiteNumber = (value: string | null) => {
        if (!value) return undefined;
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
      };
      const availability = normalizeListingAvailability(
        requestedType === "IN_STOCK" || requestedType === "MADE_TO_ORDER"
          ? requestedType
          : null,
        finiteNumber(ships) ?? null,
      );
      const res = await fetch("/api/search/saved", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          q,
          category,
          type: availability.listingType ?? undefined,
          shipsWithinDays: availability.shipsWithinDays ?? undefined,
          minRating: finiteNumber(rating),
          lat: finiteNumber(lat),
          lng: finiteNumber(lng),
          radiusMiles: finiteNumber(radius),
          sort,
          minPrice: parseMoneyInputToCents(min),
          maxPrice: parseMoneyInputToCents(max),
          tags,
        }),
      });
      if (!isCurrent()) return;
      if (res.status === 401) {
        if (stillSelected()) {
          window.location.href = signInPathForRedirect(window.location.pathname + window.location.search);
        } else {
          activeRequest.current = null;
          setState("idle");
        }
        return;
      }
      // A successful HTTP status alone cannot confirm a saved row.
      const data = await res.json().catch(() => null);
      if (!isCurrent()) return;
      if (res.ok && data?.ok === true && typeof data.id === "string" && data.id.trim()) {
        setState("saved");
        return;
      }
      activeRequest.current = null;
      setState("idle");
      if (!stillSelected()) return;
      const message = typeof data?.error === "string" && data.error ? data.error : "Couldn’t save this search.";
      toast(res.ok ? "Couldn’t confirm the save. Try again." : message, "error");
    } catch {
      if (isCurrent()) {
        activeRequest.current = null;
        setState("idle");
        if (stillSelected()) toast("Network error. Please try again.", "error");
      }
    }
  }

  return (
    <button
      type="button"
      onClick={save}
      onPointerUp={(event) => event.currentTarget.blur()}
      aria-describedby={describedBy}
      aria-disabled={state !== "idle"}
      aria-busy={state === "saving" || state === "updating" || undefined}
      data-state={state}
      className={`btn btn-sm btn-secondary gap-1.5 transition-[background-color,border-color,box-shadow,scale] ${
        state === "saving" ? "opacity-60" : ""
      }`}
    >
      {/* The bookmark fills and bumps once the search is saved. */}
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className={`h-4 w-4 transform-gpu transition-[fill,scale,rotate] duration-300 ${
          state === "saving"
            ? "motion-safe:scale-90 motion-safe:-rotate-6 fill-transparent"
            : state === "saved"
              ? "badge-bump fill-current"
              : "fill-transparent"
        }`}
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinejoin="round"
      >
        <path d="M6.5 4h11a1 1 0 0 1 1 1v15l-6.5-4-6.5 4V5a1 1 0 0 1 1-1z" />
      </svg>
      {state === "updating" ? "Updating…" : state === "saving" ? "Saving…" : state === "saved" ? "Saved" : "Save search"}
    </button>
  );
}
