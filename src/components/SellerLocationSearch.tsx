"use client";

import { useRef, useState } from "react";
import {
  normalizeSellerLocationSearchQuery,
  type SellerLocationSearchResult,
} from "@/lib/sellerLocationSearchState";

export default function SellerLocationSearch({
  onSelect,
  onRemovePin,
  publicMapOptIn,
}: {
  publicMapOptIn?: boolean;
  onRemovePin?: () => void;
  onSelect: (location: SellerLocationSearchResult) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SellerLocationSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  // Each search gets a number; editing the box or searching again makes an
  // older answer stale, so "Austin" results can't appear for "Chicago".
  const searchIdRef = useRef(0);

  async function search() {
    const searchId = ++searchIdRef.current;
    const locality = normalizeSellerLocationSearchQuery(query);
    if (!locality) {
      setMessage("Enter a US city and state, such as Austin, TX, or a ZIP code.");
      return;
    }
    setLoading(true);
    setMessage("");
    setResults([]);
    try {
      const response = await fetch(
        `/api/seller/location/search?q=${encodeURIComponent(locality)}`,
        { cache: "no-store" },
      );
      const body = (await response.json()) as {
        results?: SellerLocationSearchResult[];
        error?: string;
      };
      if (searchId !== searchIdRef.current) return;
      if (!response.ok) {
        setMessage(body.error ?? "Location search is unavailable.");
        return;
      }
      const next = Array.isArray(body.results) ? body.results : [];
      setResults(next);
      setMessage(next.length === 0
        ? "No city or ZIP match found."
        : `${next.length} ${next.length === 1 ? "match" : "matches"} found. Choose a pickup area below.`);
    } catch {
      if (searchId === searchIdRef.current) setMessage("Location search is unavailable.");
    } finally {
      if (searchId === searchIdRef.current) setLoading(false);
    }
  }

  return (
    <div className="space-y-2">
      <div role="search" className="flex gap-2">
        <label htmlFor="pickup-location-search" className="sr-only">
          Find a US city and state or ZIP code
        </label>
        <input
          ref={inputRef}
          id="pickup-location-search"
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setMessage("");
            // New text: clear results for the old text and ignore its answer.
            searchIdRef.current += 1;
            setResults([]);
            setLoading(false);
          }}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter"
              || event.nativeEvent.isComposing
              || event.nativeEvent.keyCode === 229
            ) return;
            event.preventDefault();
            if (loading || query.trim().length < 2) return;
            void search();
          }}
          placeholder="City, ST or ZIP"
          autoComplete="postal-code"
          className="min-w-0 flex-1 rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
        />
        <button
          ref={searchButtonRef}
          type="button"
          onClick={() => { if (!loading) void search(); }}
          disabled={query.trim().length < 2}
          aria-disabled={loading || undefined}
          className="rounded-md border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-800 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-wait"
        >
          {loading ? "Searching…" : "Search"}
        </button>
      </div>
      <p className="text-xs text-neutral-500">
        Enter a US city and state or ZIP code only. Leave out your street address.
      </p>
      <p role="status" className={message ? "text-sm text-neutral-600" : "sr-only"}>{message}</p>
      {onRemovePin && (
        <div className="text-sm">
          <button
            type="button"
            className="min-h-11 font-medium underline underline-offset-4"
            aria-describedby="pickup-remove-help"
            onClick={(event) => {
              searchIdRef.current += 1;
              setLoading(false);
              setResults([]);
              setQuery("");
              setMessage("");
              onRemovePin();
              if (event.detail === 0) inputRef.current?.focus();
            }}
          >
            Remove pickup pin
          </button>
          <p id="pickup-remove-help" className="text-xs text-neutral-600">
            {publicMapOptIn
              ? "Clearing City and State won’t remove your pin from the public makers map. Choose Remove pickup pin, then Save settings."
              : "Save settings to remove the pin and radius. City, state and local pickup are separate settings."}
          </p>
        </div>
      )}
      {results.length > 0 && (
        <div className="overflow-hidden rounded-md border border-neutral-200 bg-white">
          {results.map((result) => (
            <button
              key={`${result.label}:${result.lat}:${result.lng}`}
              type="button"
              className="block w-full px-3 py-2 text-left text-sm text-neutral-700 hover:bg-neutral-50"
              onClick={(event) => {
                onSelect(result);
                if (event.detail === 0) searchButtonRef.current?.focus();
                setResults([]);
                setMessage("Pickup area selected.");
              }}
            >
              {result.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
