-- Isolated review draft only. Not a deployable migration.
-- Reuse the existing actor-bound RPCs and owner-only write gates. No new
-- runtime privileges. Do not infer settlement from arrival order or total.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

CREATE FUNCTION public.grainline_order_refund_evidence(p_order_id text)
RETURNS TABLE ("amountCents" integer, currency text, status text, "createdAt" timestamp without time zone)
LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER
SET search_path = pg_catalog
AS $evidence$
  -- A failed attempt on another refund ID cannot reverse a successful refund.
  -- A failure on the same ID wins even if an earlier success arrives later.
  WITH candidate AS (
    SELECT e."stripeObjectId", e."amountCents", e.currency, e.status, e."createdAt",
           o."sellerRefundId", o."sellerRefundAmountCents", o.currency AS order_currency
      FROM public."Order" o
      JOIN public."OrderPaymentEvent" e ON e."orderId" = o.id
     WHERE o.id = p_order_id AND e."eventType" = 'REFUND'
       AND (e."stripeObjectId" = o."sellerRefundId"
            OR (o."sellerRefundAmountCents" IS NOT NULL AND o."sellerRefundId" IS NULL)
            OR COALESCE(pg_catalog.lower(e.status), '') NOT IN ('failed','canceled','cancelled'))
     ORDER BY e."createdAt" DESC, e.id DESC
     LIMIT 1
  )
  SELECT c."amountCents", c.currency::text,
         CASE WHEN c."stripeObjectId" IS NULL
                OR pg_catalog.lower(c.status) IN ('failed','canceled','cancelled')
                OR c.currency IS DISTINCT FROM c.order_currency
                OR COALESCE(c."amountCents", 0) <= 0
                OR (c."sellerRefundId" IS NOT NULL AND c."sellerRefundId" <> c."stripeObjectId")
                OR (c."sellerRefundAmountCents" IS NOT NULL AND c."sellerRefundAmountCents" <> c."amountCents")
                OR EXISTS (
                  SELECT 1 FROM public."OrderPaymentEvent" other
                   WHERE other."orderId" = p_order_id AND other."eventType" = 'REFUND'
                     AND (
                       (other."stripeObjectId" = c."stripeObjectId" AND (
                         pg_catalog.lower(other.status) IN ('failed','canceled','cancelled')
                         OR other.currency IS DISTINCT FROM c.currency
                         OR other."amountCents" IS DISTINCT FROM c."amountCents"
                       ))
                       OR (other."stripeObjectId" IS DISTINCT FROM c."stripeObjectId"
                           AND COALESCE(pg_catalog.lower(other.status), '') NOT IN ('failed','canceled','cancelled'))
                     )
                )
              THEN 'needs_review' ELSE c.status::text END,
         c."createdAt"
    FROM candidate c
$evidence$;

REVOKE ALL ON FUNCTION public.grainline_order_refund_evidence(text) FROM PUBLIC, grainline_app_runtime;

CREATE OR REPLACE FUNCTION public.grainline_order_payment_buyer_refund_outcomes(
  p_actor_user_id text,
  p_order_ids text[]
)
RETURNS TABLE(
  order_id text,
  amount_cents integer,
  currency text,
  status text,
  created_at_epoch_millis bigint
)
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_payment_buyer_refund_outcomes$
BEGIN
  IF p_actor_user_id IS NULL
     OR pg_catalog.char_length(pg_catalog.btrim(p_actor_user_id)) NOT BETWEEN 1 AND 191
     OR pg_catalog.array_ndims(p_order_ids) IS DISTINCT FROM 1
     OR pg_catalog.cardinality(p_order_ids) NOT BETWEEN 1 AND 100
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.unnest(p_order_ids) AS requested(value)
        WHERE requested.value IS NULL
           OR pg_catalog.char_length(pg_catalog.btrim(requested.value)) NOT BETWEEN 1 AND 191
     )
     OR (
       SELECT pg_catalog.count(DISTINCT requested.value)
         FROM pg_catalog.unnest(p_order_ids) AS requested(value)
     ) IS DISTINCT FROM pg_catalog.cardinality(p_order_ids)::bigint THEN
    RAISE EXCEPTION 'Buyer payment outcome input is invalid'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN QUERY
  SELECT
    source_order.id,
    refund."amountCents",
    refund.currency::text,
    refund.status::text,
    pg_catalog.floor(
      EXTRACT(EPOCH FROM (refund."createdAt" AT TIME ZONE 'UTC')) * 1000
    )::bigint
  FROM pg_catalog.unnest(p_order_ids) WITH ORDINALITY
    AS requested(order_id, request_ordinal)
  JOIN public."Order" AS source_order
    ON source_order.id = requested.order_id
   AND source_order."buyerId" = p_actor_user_id
  JOIN LATERAL public.grainline_order_refund_evidence(source_order.id) AS refund ON true
  ORDER BY requested.request_ordinal;
END
$grainline_order_payment_buyer_refund_outcomes$;

CREATE OR REPLACE FUNCTION public.grainline_order_payment_seller_refund_outcomes(
  p_actor_user_id text,
  p_order_ids text[]
)
RETURNS TABLE(
  order_id text,
  amount_cents integer,
  currency text,
  status text,
  created_at_epoch_millis bigint
)
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_payment_seller_refund_outcomes$
BEGIN
  IF p_actor_user_id IS NULL
     OR pg_catalog.char_length(pg_catalog.btrim(p_actor_user_id)) NOT BETWEEN 1 AND 191
     OR pg_catalog.array_ndims(p_order_ids) IS DISTINCT FROM 1
     OR pg_catalog.cardinality(p_order_ids) NOT BETWEEN 1 AND 100
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.unnest(p_order_ids) AS requested(value)
        WHERE requested.value IS NULL
           OR pg_catalog.char_length(pg_catalog.btrim(requested.value)) NOT BETWEEN 1 AND 191
     )
     OR (
       SELECT pg_catalog.count(DISTINCT requested.value)
         FROM pg_catalog.unnest(p_order_ids) AS requested(value)
     ) IS DISTINCT FROM pg_catalog.cardinality(p_order_ids)::bigint THEN
    RAISE EXCEPTION 'Seller payment outcome input is invalid'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN QUERY
  SELECT
    source_order.id,
    refund."amountCents",
    refund.currency::text,
    refund.status::text,
    pg_catalog.floor(
      EXTRACT(EPOCH FROM (refund."createdAt" AT TIME ZONE 'UTC')) * 1000
    )::bigint
  FROM pg_catalog.unnest(p_order_ids) WITH ORDINALITY
    AS requested(order_id, request_ordinal)
  JOIN public."Order" AS source_order
    ON source_order.id = requested.order_id
  JOIN public."SellerProfile" AS seller
    ON seller.id = source_order."sellerProfileId"
   AND seller."userId" = p_actor_user_id
  JOIN LATERAL public.grainline_order_refund_evidence(source_order.id) AS refund ON true
  ORDER BY requested.request_ordinal;
END
$grainline_order_payment_seller_refund_outcomes$;

CREATE OR REPLACE FUNCTION public.grainline_order_refund_blocks_fulfillment(
  p_order_id text,
  p_seller_refund_id text,
  p_seller_refund_locked_at timestamp without time zone,
  p_payment_refund_blocked boolean,
  p_seller_refund_amount_cents integer,
  p_order_total_cents integer
)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $grainline_order_refund_blocks_fulfillment$
  SELECT CASE
    WHEN EXISTS (
      SELECT 1
        FROM public."Order" AS blocked_order
       WHERE blocked_order.id = p_order_id
         AND blocked_order."blockedCheckoutRefundRequiredAt" IS NOT NULL
         AND blocked_order."blockedCheckoutRefundRecordedAt" IS NULL
    ) THEN true
    WHEN EXISTS (
      SELECT 1
        FROM public."CaseResolutionClaim" AS resolution_claim
       WHERE resolution_claim."orderId" = p_order_id
         AND resolution_claim.status::text = 'FINALIZED'
         AND pg_catalog.jsonb_array_length(
               resolution_claim."stockRestorePlan"
             ) > 0
    ) THEN true
    WHEN EXISTS (
      SELECT 1 FROM public.grainline_order_refund_evidence(p_order_id) r
       WHERE r."amountCents" IS DISTINCT FROM p_seller_refund_amount_cents
          OR r.status = 'needs_review'
    ) THEN true
    WHEN p_seller_refund_id IS NULL
         AND p_seller_refund_locked_at IS NULL
         AND NOT COALESCE(p_payment_refund_blocked, false)
         AND p_seller_refund_amount_cents IS NULL THEN false
    WHEN p_seller_refund_locked_at IS NOT NULL THEN true
    WHEN NULLIF(pg_catalog.btrim(p_seller_refund_id), '') IS NULL THEN true
    WHEN p_seller_refund_id IN (
      'pending',
      'ambiguous_refund_pending_reconciliation'
    ) THEN true
    WHEN p_seller_refund_amount_cents IS NULL
         OR p_seller_refund_amount_cents <= 0 THEN true
    WHEN p_order_total_cents IS NULL OR p_order_total_cents <= 0 THEN true
    ELSE p_seller_refund_amount_cents >= p_order_total_cents
  END
$grainline_order_refund_blocks_fulfillment$;

CREATE OR REPLACE FUNCTION public.grainline_order_seller_list_group(p_order_id text)
RETURNS text
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_seller_list_group$
  SELECT CASE
    WHEN o."fulfillmentStatus" IN ('DELIVERED', 'PICKED_UP') THEN 'DONE'
    -- Match the seller summary and its bounded payment lookup. A local
    -- amount alone is conclusive only in the absence of a provider row.
    WHEN total.cents > 0
      AND COALESCE(o."sellerRefundAmountCents", refund."amountCents", 0) = total.cents
      AND (refund."createdAt" IS NULL OR pg_catalog.lower(refund.status) = 'succeeded')
      THEN 'DONE'
    WHEN o."fulfillmentStatus" = 'PENDING' THEN 'TO_SHIP'
    WHEN o."fulfillmentStatus" IN ('SHIPPED', 'READY_FOR_PICKUP') THEN 'SENT'
    ELSE 'DONE'
  END
  FROM public."Order" o
  CROSS JOIN LATERAL (
    SELECT COALESCE(o."chargedTotalCents"::bigint,
      o."itemsSubtotalCents"::bigint + o."shippingAmountCents"::bigint
      + COALESCE(o."giftWrappingPriceCents", 0)::bigint + o."taxAmountCents"::bigint) AS cents
  ) total
  LEFT JOIN LATERAL public.grainline_order_refund_evidence(o.id) AS refund ON true
  WHERE o.id = p_order_id;
$grainline_order_seller_list_group$;

COMMIT;
