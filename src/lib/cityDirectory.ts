import "server-only";
import { unstable_cache } from "next/cache";
import { prisma } from "@/lib/db";
import { publicListingWhere } from "@/lib/listingVisibility";

type CityLink = {
  id: string;
  name: string;
  state: string;
  slug: string;
  parentMetroId: string | null;
};

// Only the public directory is shared. The city route still applies viewer
// blocks and never caches a visitor's results, favorites or location here.
async function readCitiesWithPieces(): Promise<CityLink[]> {
  const tagged = await prisma.metro.findMany({
    where: {
      isActive: true,
      OR: [
        { parentMetroId: null, listings: { some: publicListingWhere() } },
        { parentMetroId: { not: null }, listingCityMetros: { some: publicListingWhere() } },
      ],
    },
    select: { id: true, slug: true, name: true, state: true, parentMetroId: true },
  });
  // A shop may predate its metro. Only check cities that have shops but
  // no tagged pieces. For these, a radius result alone makes a link useful.
  // The time bound applies to the entire batch, not each candidate.
  const extra = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_catalog.set_config('statement_timeout', '2000', true)`;
    return tx.$queryRaw<CityLink[]>`
      WITH candidates AS MATERIALIZED (
        SELECT m.id, m.slug, m.name, m.state, m."parentMetroId", m.latitude, m.longitude, m."radiusMiles"
        FROM public.grainline_seller_public_metro_static_slugs() AS s
        JOIN public."Metro" AS m ON m.slug = s.slug
        WHERE m."isActive" AND NOT (m.slug = ANY(${tagged.map(city => city.slug)}::text[]))
          AND NULLIF(pg_catalog.current_setting('app.user_id', true), '') IS NULL
          AND m.latitude BETWEEN -90 AND 90 AND m.longitude BETWEEN -180 AND 180
      )
      SELECT c.id, c.slug, c.name, c.state, c."parentMetroId" FROM candidates c
      WHERE EXISTS (
        SELECT 1 FROM public.grainline_listing_public_catalog_page(
          pg_catalog.jsonb_build_object('locationLat', c.latitude, 'locationLng', c.longitude,
            'locationRadiusMiles', c."radiusMiles"), 0, 0
        ) AS catalog WHERE catalog."totalCount" > 0
      )
    `;
  }, { maxWait: 1000, timeout: 3000 }).catch(() => []);
  return [...tagged, ...extra].sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
}

export const citiesWithPieces = unstable_cache(readCitiesWithPieces, ["cities-with-pieces-v2"], {
  revalidate: 300,
  tags: ["footer-metros"],
});
