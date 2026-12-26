import "server-only";
import { prisma } from "@/lib/db";
import { STATE_CODES, US_STATES } from "@/lib/usStates";

// Same ordered public feed as / and /map. A shop can share a pin with others.
const homeLimit = 200;
const fullLimit = 500;
const labels = JSON.stringify(Object.fromEntries(US_STATES.flatMap(({ code, name }) =>
  [[code.toLowerCase(), code], [name.toLowerCase(), code]]
)));

type Group = { code: string | null; home: number; full: number };

function summarize(rows: { groups: Group[] }[]) {
  if (rows.length !== 1 || !Array.isArray(rows[0].groups)) return null;
  const seen = new Set<string | null>();
  const totals = () => ({ shops: 0, states: 0, singleShopStates: 0, unmatched: 0 });
  const result = { home: totals(), full: totals(), moreShopsOnFullMap: 0 };
  for (const group of rows[0].groups) {
    const { code, home, full } = group;
    if (seen.has(code) || (code !== null && !STATE_CODES.has(code as typeof US_STATES[number]["code"])) ||
        !Number.isInteger(home) || !Number.isInteger(full) ||
        home < 0 || full < 1 || home > full) return null;
    seen.add(code);
    // Subtracting single-shop totals would miss a state that gained
    // a second shop when another state first appeared on the full map.
    if (code !== null && home === 1 && full > 1) result.moreShopsOnFullMap++;
    for (const key of ["home", "full"] as const) {
      const count = group[key];
      const total = result[key];
      total.shops += count;
      if (code === null) total.unmatched += count;
      else if (count > 0) {
        total.states++;
        if (count === 1) total.singleShopStates++;
      }
    }
  }
  if (result.full.shops > fullLimit || result.home.shops !== Math.min(homeLimit, result.full.shops)) return null;
  return result;
}

export async function readMapCoverage() {
  try {
    const rows = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_catalog.set_config('statement_timeout', '2000', true)`;
      // The homepage is the first 200 rows in seller ID order. Keep both
      // counts on one snapshot and leave coordinates and free text in SQL.
      return tx.$queryRaw<{ groups: Group[] }[]>`
        WITH counts AS (
          SELECT ${labels}::jsonb ->> pg_catalog.lower(pg_catalog.btrim(p.state)) AS code,
            pg_catalog.count(*) FILTER (WHERE p.ordinality <= ${homeLimit})::int AS home,
            pg_catalog.count(*)::int AS "full"
          FROM public.grainline_seller_public_map_points(${fullLimit}::int) WITH ORDINALITY AS p
          GROUP BY 1
        )
        SELECT COALESCE((SELECT pg_catalog.jsonb_agg(c) FROM counts AS c), '[]'::jsonb) AS groups
        WHERE NULLIF(pg_catalog.current_setting('app.user_id', true), '') IS NULL
      `;
    }, { maxWait: 1000, timeout: 3000 });
    return summarize(rows);
  } catch {
    return null;
  }
}
