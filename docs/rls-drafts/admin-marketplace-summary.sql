-- Design rehearsal only. Not part of migrate deploy or role provisioning.
-- Apply only to a disposable, fully migrated database. Dates are UTC without time zone.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

CREATE FUNCTION public.grainline_staff_marketplace_summary(p_actor_id text)
RETURNS TABLE (week_start text, shops_started integer, paid_in_30_days integer, mature boolean)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER
SET search_path = pg_catalog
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
  ), cohorts AS (
    SELECT pg_catalog.date_trunc('week', shop."createdAt") AS start_at,
           pg_catalog.count(*) AS starts,
           pg_catalog.count(*) FILTER (
             WHERE pg_catalog.date_trunc('week', shop."createdAt") + interval '37 days' <= cutoff
               AND EXISTS (
                 SELECT 1 FROM public."Order" AS sale
                  WHERE sale."sellerProfileId" = shop.id
                    AND sale."paidAt" >= shop."createdAt"
                    AND sale."paidAt" < shop."createdAt" + interval '30 days'
                    AND (sale."stripeSessionId" IS NOT NULL
                      OR sale."stripePaymentIntentId" IS NOT NULL
                      OR sale."stripeChargeId" IS NOT NULL)
               )
           ) AS paid
      FROM public."SellerProfile" AS shop
     WHERE shop."createdAt" >= this_monday - interval '84 days'
       AND shop."createdAt" < this_monday
     GROUP BY 1
  )
  SELECT pg_catalog.to_char(w.start_at, 'YYYY-MM-DD'),
         CASE WHEN c.starts >= 10 THEN c.starts::integer END,
         CASE WHEN w.start_at + interval '37 days' <= cutoff
                   AND c.paid >= 10 AND c.starts - c.paid >= 10 THEN c.paid::integer END,
         w.start_at + interval '37 days' <= cutoff
    FROM weeks AS w LEFT JOIN cohorts AS c ON c.start_at = w.start_at
   ORDER BY w.start_at DESC;
END;
$summary$;

REVOKE ALL ON FUNCTION public.grainline_staff_marketplace_summary(text)
  FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_staff_marketplace_summary(text)
  TO grainline_staff_read_runtime;
COMMIT;
