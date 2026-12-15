import "server-only";
import { CATEGORY_LABELS, CATEGORY_VALUES } from "@/lib/categories";
import { prisma } from "@/lib/db";

type Counts = {
  totalCount: bigint;
  categoryCounts: { category: string; count: number }[];
  requests: Record<string, number>;
};

// Only compare named categories. An unassigned commission has no category
// filter and can expire between count calls, so don't infer it by subtraction.
function coverage(rows: Counts[]) {
  if (rows.length !== 1) return null;
  const { totalCount, categoryCounts, requests } = rows[0];
  if (typeof totalCount !== "bigint" || totalCount < 0n ||
      !Array.isArray(categoryCounts) || !requests ||
      Object.keys(requests).length !== CATEGORY_VALUES.length) return null;

  const listings = new Map<string, number>();
  let remaining = totalCount;
  for (const { category, count } of categoryCounts) {
    if (!CATEGORY_VALUES.includes(category) || listings.has(category) ||
        !Number.isSafeInteger(count) || count < 1) return null;
    listings.set(category, count);
    remaining -= BigInt(count);
  }
  if (remaining < 0n || CATEGORY_VALUES.some(key =>
    !Number.isSafeInteger(requests[key]) || requests[key] < 0)) return null;

  return CATEGORY_VALUES.map(key => ({
    key,
    label: CATEGORY_LABELS[key],
    listings: listings.get(key) ?? 0,
    requests: requests[key],
  }));
}

export async function readCatalogCoverage() {
  try {
    // Both existing public authorities see the same anonymous snapshot.
    // Zero page size skips product and photo payloads. No relevance cap.
    const rows = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_catalog.set_config('statement_timeout', '2000', true)`;
      return tx.$queryRaw<Counts[]>`
        SELECT catalog."totalCount", catalog."categoryCounts",
          (SELECT pg_catalog.jsonb_object_agg(
            category::text, public.grainline_commission_request_public_count(
              category::text, NULL, NULL, NULL, NULL, NULL
            ))
           FROM pg_catalog.unnest(pg_catalog.enum_range(NULL::public."Category")) AS categories(category)
          ) AS requests
        FROM public.grainline_listing_public_catalog_page(
          '{"sort":"newest","includeCategoryCounts":true}'::jsonb, 0, 0
        ) AS catalog
        WHERE NULLIF(pg_catalog.current_setting('app.user_id', true), '') IS NULL
      `;
    }, { maxWait: 1000, timeout: 3000 });
    return coverage(rows);
  } catch {
    return null;
  }
}
