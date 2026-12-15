import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { isLikelyBotUserAgent } from "@/lib/botUserAgent";
import { incrementCounter, readCounters } from "@/lib/weeklyCounters";

// Resolve headers during render. Only a fixed field crosses into after().
// React can repeat a render, so deduplicate the same outcome within a request.
export const countSearchResults = cache(async (total: number, filtered: boolean) => {
  if (process.env.SEARCH_COVERAGE_ENABLED !== "true" || process.env.VERCEL_ENV !== "production" ||
      !Number.isSafeInteger(total) || total < 0 || typeof filtered !== "boolean") return;
  try {
    const h = await headers();
    // Next hides router-internal prefetch headers from Server Components.
    // Skip visible speculation signals. This still counts requests, never visits.
    if (h.has("sec-gpc") || h.has("x-middleware-prefetch") || h.has("next-action") ||
        /prefetch|prerender/i.test(h.get("purpose") ?? "") ||
        /prefetch|prerender/i.test(h.get("sec-purpose") ?? "") ||
        isLikelyBotUserAgent(h.get("user-agent"))) return;
    incrementCounter("search-coverage", filtered
      ? total === 0 ? "filteredEmpty" : total <= 3 ? "filteredFew" : "filteredMany"
      : total === 0 ? "empty" : total <= 3 ? "few" : "many");
  } catch {
    // Measurement is optional. Never interrupt Browse or log the search.
  }
});

type Bands = { empty: number; few: number; many: number };
export type SearchWeek =
  | { state: "disabled" | "unavailable" | "incomplete" | "withheld" }
  | { state: "available"; start: number; total: number; overall: Bands;
      split: { plain: Bands; filtered: Bands } | null };

function sparse(bands: Bands) {
  return Object.values(bands).some(n => n > 0 && n < 10);
}

// Only after ADMIN and PIN. Avoid publishing small cells by subtraction.
export async function readSearchWeek(): Promise<SearchWeek> {
  const week = await readCounters("search-coverage");
  if (week.state !== "available") return week;
  const { start, total, counts } = week;
  const { empty, few, many, filteredEmpty, filteredFew, filteredMany } = counts;
  const overall = { empty: empty + filteredEmpty, few: few + filteredFew, many: many + filteredMany };
  if (total < 100 || sparse(overall)) return { state: "withheld" };
  const plain = { empty, few, many };
  const filtered = { empty: filteredEmpty, few: filteredFew, many: filteredMany };
  const split = sparse(plain) || sparse(filtered) ? null : { plain, filtered };
  return { state: "available", start, total, overall, split };
}
