-- Replace only the owner-only grouping helper. Both page and counts call it.
-- Keep the same return vocabulary for already deployed app versions.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
     WHERE p.oid = 'public.grainline_order_seller_list_group(text)'::regprocedure
       AND p.proowner = CURRENT_USER::regrole
       AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog']
       AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc,'UTF8')),'hex')
           = '15c1a50bca7796283c4852f72279fb6450fd6f446056fb5ca01a7f5b1b930394'
       AND NOT EXISTS (
         SELECT FROM pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
          WHERE a.grantee <> p.proowner AND a.privilege_type = 'EXECUTE'
       )
  ) THEN
    RAISE EXCEPTION 'Unexpected seller queue predecessor or privileges';
  END IF;
END
$check$;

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
    -- Match the seller summary and its bounded payment lookup. The Order
    -- total is authoritative when present. For older/reconciled rows without
    -- that total, add each distinct provider refund once rather than treating
    -- only the latest partial refund as the total.
    WHEN total.cents > 0
      AND COALESCE(o."sellerRefundAmountCents", refund."amountCents", 0) >= total.cents
      AND (refund.event_count = 0 OR refund.all_succeeded)
      THEN 'DONE'
    WHEN o."fulfillmentStatus" = 'PENDING' THEN 'TO_SHIP'
    WHEN o."fulfillmentStatus" IN ('SHIPPED', 'READY_FOR_PICKUP') THEN 'SENT'
    ELSE 'DONE'
  END
  FROM public."Order" o
  CROSS JOIN LATERAL (
    SELECT o."itemsSubtotalCents"::bigint + o."shippingAmountCents"::bigint
      + COALESCE(o."giftWrappingPriceCents", 0)::bigint + o."taxAmountCents"::bigint AS cents
  ) total
  LEFT JOIN LATERAL (
    SELECT
      pg_catalog.count(*)::bigint AS event_count,
      COALESCE(pg_catalog.sum(latest."amountCents"), 0)::bigint AS "amountCents",
      COALESCE(pg_catalog.bool_and(
        COALESCE(pg_catalog.lower(latest.status) = 'succeeded', false)
      ), false) AS all_succeeded
    FROM (
      SELECT DISTINCT ON (COALESCE(payment."stripeObjectId", payment.id))
        payment.id,
        payment.status,
        payment."amountCents",
        payment."createdAt"
      FROM public."OrderPaymentEvent" AS payment
      WHERE payment."orderId" = o.id
        AND payment."eventType" = 'REFUND'
        AND payment."amountCents" IS NOT NULL
        AND payment."amountCents" > 0
        AND (
          payment.status IS NULL
          OR pg_catalog.lower(payment.status) NOT IN ('failed','canceled','cancelled')
        )
      ORDER BY
        COALESCE(payment."stripeObjectId", payment.id),
        payment."createdAt" DESC,
        payment.id DESC
    ) AS latest
  ) refund ON true
  WHERE o.id = p_order_id;
$grainline_order_seller_list_group$;

-- CREATE OR REPLACE retains the existing ACL. Fail closed on inherited access.
DO $check$
BEGIN
  IF EXISTS (
    SELECT FROM pg_catalog.pg_proc p
    CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
    WHERE p.oid = 'public.grainline_order_seller_list_group(text)'::regprocedure
      AND a.grantee <> p.proowner AND a.privilege_type = 'EXECUTE'
  ) OR pg_catalog.has_function_privilege('grainline_app_runtime',
      'public.grainline_order_seller_list_group(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Seller queue helper must remain owner only';
  END IF;
END
$check$;
COMMIT;
