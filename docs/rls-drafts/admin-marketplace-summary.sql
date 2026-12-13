-- Design rehearsal only. Not part of migrate deploy or role provisioning.
-- Apply only to a disposable, fully migrated database. Dates are UTC without time zone.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

CREATE FUNCTION public.grainline_staff_marketplace_summary(p_actor_id text)
RETURNS TABLE (week_start text, shops_started integer, paid_in_30_days integer, mature boolean, setup_now jsonb)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER
SET search_path = pg_catalog
-- The cost of compilation can dominate the fixed, occasional staff read.
SET jit = off
-- A reused generic plan slowed later reads in the synthetic cohort test.
-- Keep both settings local to this function, including on pooled connections.
SET plan_cache_mode = force_custom_plan
AS $summary$
DECLARE
  cutoff timestamp := pg_catalog.statement_timestamp() AT TIME ZONE 'UTC';
  this_monday timestamp := pg_catalog.date_trunc('week', cutoff);
BEGIN
  IF SESSION_USER <> 'grainline_staff_read_runtime'
     OR p_actor_id IS NULL OR p_actor_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR NOT EXISTS (
       SELECT 1 FROM public."User" AS actor
        WHERE actor.id = p_actor_id AND actor.role::text = 'ADMIN'
          AND actor.banned = false AND actor."deletedAt" IS NULL
     ) THEN
    RAISE EXCEPTION 'Marketplace summary requires staff authorization' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH weeks AS (
    SELECT this_monday - n * interval '7 days' AS start_at
      FROM pg_catalog.generate_series(1, 12) AS n
  ), recent AS (
    -- One row per stored profile. Keep actor and configuration values inside SQL.
    SELECT pg_catalog.date_trunc('week', shop."createdAt") AS started,
           shop."createdAt" AS created, shop.id AS shop_id,
           CASE
             WHEN NOT shop."ownerAccountActive" OR shop."vacationMode" OR NOT shop."acceptingNewOrders"
               OR account.banned OR account."deletedAt" IS NOT NULL THEN 'inactive'
             WHEN NOT shop."chargesEnabled" OR NOT shop."stripeAccountSupported"
               OR COALESCE(private."stripeAccountId", '') !~ '[^[:space:]]' THEN 'payment'
             WHEN NOT EXISTS (
               SELECT 1 FROM public."Listing" AS listing
                WHERE listing."sellerId" = shop.id AND listing.status = 'ACTIVE'
                  AND NOT listing."isPrivate" AND listing."archivedAt" IS NULL
             ) THEN 'listing'
             ELSE COALESCE((
               -- Match delivery and stock on the same piece. Stop at the best
               -- configured path, even if another listing lacks a package.
               SELECT CASE pg_catalog.max(
                 CASE
                   WHEN shop."shippingFlatRateCents" BETWEEN 0 AND 500000 THEN 3
                   WHEN COALESCE(private."shipFromLine1",'') ~ '[^[:space:]]'
                    AND COALESCE(private."shipFromCity",'') ~ '[^[:space:]]'
                    AND COALESCE(private."shipFromState",'') ~ '[^[:space:]]'
                    AND COALESCE(private."shipFromPostal",'') ~ '[^[:space:]]'
                    AND COALESCE(private."shipFromCountry",'US') ~ '[^[:space:]]'
                    AND COALESCE(l."packagedWeightGrams",private."defaultPkgWeightGrams",0) > 0
                    AND dims.len > 0 AND dims.len < 'Infinity'::float8
                    AND dims.wid > 0 AND dims.wid < 'Infinity'::float8
                    AND dims.hgt > 0 AND dims.hgt < 'Infinity'::float8 THEN 3
                   WHEN shop."allowLocalPickup" THEN 2
                   ELSE 1
                 END
               ) WHEN 3 THEN 'shipping' WHEN 2 THEN 'pickup' WHEN 1 THEN 'delivery' END
               FROM public."Listing" AS l
               CROSS JOIN LATERAL (VALUES (
                 COALESCE(l."packagedLengthCm",private."defaultPkgLengthCm",0),
                 COALESCE(l."packagedWidthCm",private."defaultPkgWidthCm",0),
                 COALESCE(l."packagedHeightCm",private."defaultPkgHeightCm",0)
               )) AS dims(len,wid,hgt)
               -- Normal listing writes validate every price combination.
               -- Test the highest in-stock one, never a Cartesian product.
               CROSS JOIN LATERAL (
                 SELECT l."priceCents" + COALESCE(pg_catalog.sum(choices.adjustment),0) AS cents
                 FROM (
                   SELECT (SELECT pg_catalog.max(opt."priceAdjustCents")
                             FROM public."ListingVariantOption" opt
                            WHERE opt."groupId" = grp.id AND opt."inStock") AS adjustment
                     FROM public."ListingVariantGroup" grp
                    WHERE grp."listingId" = l.id
                 ) choices
                 HAVING pg_catalog.count(*) <= 3
                    AND pg_catalog.count(*) = pg_catalog.count(choices.adjustment)
               ) price
               WHERE l."sellerId" = shop.id AND l.status = 'ACTIVE'
                 AND NOT l."isPrivate" AND l."archivedAt" IS NULL
                 AND l."sellerPubliclyOrderable"
                 AND (l."listingType" = 'MADE_TO_ORDER' OR l."stockQuantity" > 0)
                 AND pg_catalog.lower(l.currency) = 'usd'
                 AND price.cents BETWEEN 1 AND 10000000
                 -- One unit without relying on postage, wrap or a larger basket.
                 AND price.cents - pg_catalog.round(price.cents * 0.05) >= 100
             ), 'inventory')
           END AS setup
      FROM public."SellerProfile" shop
      JOIN public."User" account ON account.id = shop."userId"
      LEFT JOIN public."SellerProfilePrivate" private ON private."sellerProfileId" = shop.id
     WHERE shop."createdAt" >= this_monday - interval '84 days'
       AND shop."createdAt" < this_monday
  ), paid_shops AS (
    -- Bound the order read once for all cohorts. One shop with several
    -- qualifying orders must contribute just one start and one outcome.
    SELECT DISTINCT r.shop_id
    FROM recent r
    JOIN public."Order" sale ON sale."sellerProfileId" = r.shop_id
    WHERE r.started + interval '37 days' <= cutoff
      AND sale."paidAt" >= this_monday - interval '84 days' AND sale."paidAt" < cutoff
      AND sale."paidAt" >= r.created AND sale."paidAt" < r.created + interval '30 days'
      AND (sale."stripeSessionId" IS NOT NULL OR sale."stripePaymentIntentId" IS NOT NULL
           OR sale."stripeChargeId" IS NOT NULL)
  ), groups AS (
    SELECT r.started, r.setup, pg_catalog.count(*) AS n, pg_catalog.count(p.shop_id) AS paid
    FROM recent r LEFT JOIN paid_shops p ON p.shop_id = r.shop_id
    GROUP BY r.started, r.setup
  ), ranked AS (
    SELECT *, pg_catalog.sum(n) FILTER (WHERE n < 10) OVER (PARTITION BY started) AS withheld,
           pg_catalog.row_number() OVER (PARTITION BY started ORDER BY (n < 10), n, (setup <> 'inactive'), setup) AS rank
      FROM groups
  ), cohorts AS (
    SELECT started, pg_catalog.sum(n) AS starts, pg_catalog.sum(paid) AS paid,
           -- Never expose a small residual by subtracting the visible cells
           -- from the weekly total. Also hide a single homogeneous group.
           pg_catalog.jsonb_object_agg(setup, n) FILTER (
             WHERE n >= 10 AND (rank > 1 OR withheld >= 10)
           ) AS breakdown
    FROM ranked GROUP BY started
  )
  SELECT pg_catalog.to_char(w.start_at, 'YYYY-MM-DD'),
         CASE WHEN c.starts >= 10 THEN c.starts::integer END,
         CASE WHEN w.start_at + interval '37 days' <= cutoff
                   AND c.paid >= 10 AND c.starts - c.paid >= 10 THEN c.paid::integer END,
         w.start_at + interval '37 days' <= cutoff,
         c.breakdown
    FROM weeks AS w LEFT JOIN cohorts AS c ON c.started = w.start_at
   ORDER BY w.start_at DESC;
END;
$summary$;

REVOKE ALL ON FUNCTION public.grainline_staff_marketplace_summary(text)
  FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_staff_marketplace_summary(text)
  TO grainline_staff_read_runtime;
COMMIT;
