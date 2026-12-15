-- Disposable rehearsal only. Operational counts, independent of the weekly cohorts.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

CREATE FUNCTION public.grainline_staff_refund_workload(p_actor_id text)
RETURNS TABLE (measured_at timestamptz, orders integer, blocked integer, cases integer,
               makers integer, other integer, outside_queue integer, recorded_cases integer)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER
SET search_path = pg_catalog
AS $work$
BEGIN
  IF SESSION_USER <> 'grainline_staff_read_runtime'
     OR p_actor_id IS NULL OR p_actor_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR NOT EXISTS (
       SELECT 1 FROM public."User" AS actor
        WHERE actor.id = p_actor_id AND actor.role = 'ADMIN'
          AND NOT actor.banned AND actor."deletedAt" IS NULL
     ) THEN
    RAISE EXCEPTION 'Refund workload requires active administrator' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  -- Use indexed candidates. UNION collapses a checkout hold, its claim and
  -- a pending marker on the same order. Never join to a many-row event stream.
  WITH candidates AS (
    SELECT id FROM public."Order"
     WHERE "blockedCheckoutRefundRequiredAt" IS NOT NULL AND "blockedCheckoutRefundRecordedAt" IS NULL
    UNION
    SELECT id FROM public."Order" WHERE "refundClaimId" IS NOT NULL
    UNION
    SELECT id FROM public."Order" WHERE "sellerRefundId" IN ('pending', 'ambiguous_refund_pending_reconciliation')
    UNION
    SELECT c."orderId" FROM public."CaseResolutionClaim" AS c
     WHERE c.resolution IN ('REFUND_FULL','REFUND_PARTIAL')
       AND c.status IN ('PROVIDER_PENDING','PROVIDER_RECORDED','RECONCILIATION_REQUIRED')
  ), work AS (
    SELECT o."reviewNeeded" AS flagged,
      CASE
        WHEN (o."blockedCheckoutRefundRequiredAt" IS NOT NULL AND o."blockedCheckoutRefundRecordedAt" IS NULL)
          OR o."refundClaimSource" = 'BLOCKED_CHECKOUT' THEN 'checkout'
        WHEN c.id IS NOT NULL THEN 'case'
        WHEN o."refundClaimSource" = 'SELLER' THEN 'maker'
        ELSE 'other'
      END AS kind,
      c.status = 'PROVIDER_RECORDED' AS recorded
    FROM candidates JOIN public."Order" AS o USING (id)
    LEFT JOIN public."CaseResolutionClaim" AS c
      ON c.id = o."caseResolutionClaimId" AND c."orderId" = o.id
     AND c.resolution IN ('REFUND_FULL','REFUND_PARTIAL')
     AND c.status IN ('PROVIDER_PENDING','PROVIDER_RECORDED','RECONCILIATION_REQUIRED')
    WHERE o."paidAt" IS NOT NULL AND (
      c.id IS NOT NULL OR o."refundClaimId" IS NOT NULL
      OR o."sellerRefundId" IN ('pending', 'ambiguous_refund_pending_reconciliation')
      OR (o."blockedCheckoutRefundRequiredAt" IS NOT NULL AND o."blockedCheckoutRefundRecordedAt" IS NULL)
    )
  )
  SELECT pg_catalog.statement_timestamp(), count(*)::integer,
    count(*) FILTER (WHERE kind = 'checkout')::integer,
    count(*) FILTER (WHERE kind = 'case')::integer,
    count(*) FILTER (WHERE kind = 'maker')::integer,
    count(*) FILTER (WHERE kind = 'other')::integer,
    count(*) FILTER (WHERE NOT flagged)::integer,
    count(*) FILTER (WHERE kind = 'case' AND recorded)::integer
  FROM work;
END;
$work$;

REVOKE ALL ON FUNCTION public.grainline_staff_refund_workload(text) FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_staff_refund_workload(text) TO grainline_staff_read_runtime;
COMMIT;
