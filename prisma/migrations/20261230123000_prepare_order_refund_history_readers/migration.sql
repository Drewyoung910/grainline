-- Add refund history readers without replacing older callers.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF NOT (
WITH owner_role AS (
  SELECT r.oid
  FROM pg_catalog.pg_roles r
  WHERE session_user = current_user AND current_user = r.rolname AND r.rolcanlogin
    AND ((r.rolname = 'ci' AND current_database() = 'grainline_ci' AND r.rolsuper)
         OR (r.rolname = 'neondb_owner' AND NOT r.rolsuper AND r.rolbypassrls))
), protected(rel) AS (
  VALUES ('Order'), ('OrderItem'), ('OrderPaymentEvent'), ('StripeWebhookEvent'), ('SellerProfile'), ('User')
), matching AS (
  SELECT c.oid FROM protected t JOIN pg_catalog.pg_class c
    ON c.relname = t.rel AND c.relnamespace = 'public'::regnamespace
    JOIN owner_role o ON o.oid=c.relowner
   WHERE c.relrowsecurity AND c.relforcerowsecurity
     AND NOT EXISTS (SELECT FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid)
     AND NOT EXISTS (SELECT FROM pg_catalog.pg_roles r
       WHERE r.rolname IN ('grainline_app_runtime','grainline_staff_read_runtime')
       AND pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
)
SELECT (SELECT count(*) FROM matching)=6 AND
 (SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname IN ('grainline_app_runtime','grainline_staff_read_runtime')
   AND rolcanlogin AND NOT (rolinherit OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolsuper))=2
  ) THEN RAISE EXCEPTION 'Refund reader owner or table access differs'; END IF;
END
$preflight$;

CREATE FUNCTION public.grainline_order_refund_evidence_v2(p_order_id text)
RETURNS TABLE(verdict text, charge_cents integer, receipt_cents bigint, saved_cents integer)
LANGUAGE sql STABLE PARALLEL SAFE SECURITY DEFINER SET search_path = pg_catalog
AS $evidence$
WITH target AS (
  SELECT o.*, o."itemsSubtotalCents"::bigint + o."shippingAmountCents" +
    COALESCE(o."giftWrappingPriceCents",0) + o."taxAmountCents" AS computed
  FROM public."Order" o WHERE o.id=p_order_id
), journal AS (
  SELECT e.* FROM public."OrderPaymentEvent" e
  WHERE e."orderId"=p_order_id AND e."eventType"='REFUND'
), corroborated_local AS (
  -- A local receipt is corroboration, never an extra successful refund.
  SELECT e.id, e."stripeObjectId" AS receipt, e."amountCents" AS cents,
    e.metadata->>'localAction' AS action
  FROM journal e CROSS JOIN target o
  WHERE e."stripeObjectType"='refund' AND e."stripeObjectId"=o."sellerRefundId"
    AND e."stripeEventId"='local:'||pg_catalog.lower(e.metadata->>'localAction')||':'||e."stripeObjectId"
    AND e.status='succeeded' AND e.currency=pg_catalog.lower(o.currency)
    AND e."amountCents"=o."sellerRefundAmountCents"
    AND e.reason=CASE e.metadata->>'localAction'
      WHEN 'SELLER_REFUND_RECORDED' THEN 'seller_refund'
      WHEN 'CASE_REFUND_RECORDED' THEN 'case_resolution_refund'
      WHEN 'BLOCKED_CHECKOUT_REFUND_RECORDED' THEN 'blocked_checkout'
    END
    AND e.metadata->'refundIds'=pg_catalog.jsonb_build_array(e."stripeObjectId")
    AND EXISTS (SELECT FROM public."SystemAuditLog" a
      WHERE a."targetType"='ORDER' AND a."targetId"=o.id AND a.action=e.metadata->>'localAction'
      AND a.metadata @> pg_catalog.jsonb_build_object('orderPaymentEventId',e.id,
        'stripeRefundId',e."stripeObjectId",'amountCents',e."amountCents",'currency',e.currency))
), observed AS (
  SELECT e."stripeEventCreatedSeconds" AS observed_at,
    e."stripeObjectId" AS receipt, e."amountCents" AS cents, e.status,
    CASE WHEN pg_catalog.jsonb_typeof(e.metadata->'totalRefundedCents')='number'
      AND e.metadata->>'totalRefundedCents' ~ '^[1-9][0-9]{0,9}$'
    THEN (e.metadata->>'totalRefundedCents')::bigint END AS cumulative,
    e.metadata @> '{"localRefundEvidenceId":null,"localRefundEvidenceAction":null}'::jsonb AS independent,
    (e."stripeObjectType"='refund' AND e."stripeEventCreatedSeconds">0
     AND e."stripeEventId" ~ '^evt_[a-zA-Z0-9]+$' AND e.currency=pg_catalog.lower(o.currency)
     AND NOT (e.metadata ? 'localAction')
     AND EXISTS (SELECT FROM public."StripeWebhookEvent" w
       WHERE w.id=e."stripeEventId" AND w.type='charge.refunded'
         AND w."sourceObjectId"=o."stripeChargeId" AND w."processedAt" IS NOT NULL AND w."lastError" IS NULL)
     AND EXISTS (SELECT FROM public."SystemAuditLog" a
       WHERE a.action='STRIPE_REFUND_RECORDED' AND a."actorId"=e."stripeEventId"
         AND a."targetType"='ORDER' AND a."targetId"=o.id
         AND a.metadata @> pg_catalog.jsonb_build_object('orderPaymentEventId',e.id,
           'stripeChargeId',o."stripeChargeId",'stripeRefundId',e."stripeObjectId",
           'amountCents',e."amountCents",'currency',e.currency,'status',e.status))
     AND (e.metadata @> '{"localRefundEvidenceId":null,"localRefundEvidenceAction":null}'::jsonb
       OR EXISTS (SELECT FROM corroborated_local l
          WHERE l.id=e.metadata->>'localRefundEvidenceId' AND l.action=e.metadata->>'localRefundEvidenceAction'
            AND l.receipt=e."stripeObjectId" AND l.cents=e."amountCents" AND e.status='succeeded'))
     AND e."amountCents">0 AND e.metadata @> pg_catalog.jsonb_build_object(
       'stripeEventType','charge.refunded','chargeId',o."stripeChargeId",
       'orderTotalCents',o."chargedTotalCents",'pendingLocalRefundLock',false)
     AND ((e."stripeObjectId" ~ '^re_[a-zA-Z0-9]+$'
       AND e.metadata @> pg_catalog.jsonb_build_object(
         'latestRefundId',e."stripeObjectId",'latestRefundAmountCents',e."amountCents"))
       OR (e."stripeObjectId"='external:'||e."stripeEventId" AND e.status='refunded'
         AND e.metadata @> pg_catalog.jsonb_build_object(
           'latestRefundId',NULL,'latestRefundAmountCents',NULL,'totalRefundedCents',e."amountCents")))
    ) IS TRUE AS matched
  FROM target o CROSS JOIN journal e
  WHERE NOT EXISTS (SELECT FROM corroborated_local l WHERE l.id=e.id)
), timeline AS (
  SELECT *, pg_catalog.lag(cumulative) OVER (ORDER BY observed_at,cumulative) AS previous,
    pg_catalog.min(cumulative) OVER (PARTITION BY observed_at) AS same_time
  FROM observed
), facts AS (
  SELECT pg_catalog.count(*) AS events,
    pg_catalog.bool_and(matched AND cumulative IS NOT NULL AND cents<=cumulative
      AND same_time=cumulative AND (previous IS NULL OR previous<=cumulative)) AS coherent,
    pg_catalog.bool_and((status IN ('succeeded','refunded') AND
      (status='refunded')=(receipt LIKE 'external:%')) IS TRUE) AS confirmed,
    pg_catalog.bool_or(status='pending') AS pending,
    pg_catalog.bool_and((status IN ('pending','succeeded','refunded')) IS TRUE) AS recognized,
    (pg_catalog.array_agg(cumulative ORDER BY observed_at DESC))[1] AS latest
  FROM timeline
), receipts AS (
  SELECT receipt,pg_catalog.min(cents) AS amount,pg_catalog.min(cents)=pg_catalog.max(cents) AS consistent
  FROM observed WHERE matched AND independent AND status='succeeded' AND receipt ~ '^re_'
  GROUP BY receipt
), paid AS (
  SELECT pg_catalog.sum(amount) AS total, pg_catalog.bool_and(consistent) AS consistent FROM receipts
)
SELECT CASE
  WHEN o."refundClaimId" IS NOT NULL OR o."caseResolutionClaimId" IS NOT NULL
    OR o."sellerRefundLockedAt" IS NOT NULL
    OR (o."blockedCheckoutRefundRequiredAt" IS NOT NULL AND o."blockedCheckoutRefundRecordedAt" IS NULL)
    THEN 'REVIEW'
  WHEN f.events=0 AND o."sellerRefundId" IS NULL AND o."sellerRefundAmountCents" IS NULL THEN 'NONE'
  WHEN (f.coherent AND o."paidAt" IS NOT NULL AND o."chargedTotalCents"=o.computed
    AND o.computed>0 AND o."stripeChargeId" ~ '^ch_[a-zA-Z0-9]+$'
    AND f.latest<=o.computed) IS NOT TRUE THEN 'REVIEW'
  WHEN EXISTS (SELECT FROM corroborated_local l WHERE NOT EXISTS (
      SELECT FROM receipts r WHERE r.receipt=l.receipt AND r.amount=l.cents AND r.consistent
    )) THEN 'REVIEW'
  WHEN f.pending AND f.recognized THEN 'PENDING'
  WHEN (f.confirmed AND p.consistent AND p.total=f.latest
    AND o."sellerRefundAmountCents"=p.total
    AND EXISTS (SELECT FROM receipts WHERE receipt=o."sellerRefundId")) IS NOT TRUE THEN 'REVIEW'
  WHEN p.total=o.computed THEN 'FULL'
  ELSE 'PARTIAL'
END, CASE WHEN f.coherent AND f.latest<=o.computed AND o."stripeChargeId" ~ '^ch_[a-zA-Z0-9]+$'
          AND o."chargedTotalCents"=o.computed THEN f.latest::integer END,
     CASE WHEN p.consistent THEN p.total END, o."sellerRefundAmountCents"
FROM target o CROSS JOIN facts f CROSS JOIN paid p;
$evidence$;

CREATE FUNCTION public.grainline_order_seller_list_group_v2(p_order_id text)
RETURNS text LANGUAGE sql STABLE PARALLEL SAFE SECURITY DEFINER SET search_path = pg_catalog
AS $group$
  SELECT CASE
    WHEN o."fulfillmentStatus" IN ('DELIVERED','PICKED_UP') OR r.verdict='FULL' THEN 'DONE'
    WHEN o."fulfillmentStatus" IN ('PENDING','READY_FOR_PICKUP') AND r.verdict IN ('REVIEW','PENDING') THEN 'ON_HOLD'
    WHEN o."fulfillmentStatus"='PENDING' THEN 'TO_SHIP'
    WHEN o."fulfillmentStatus" IN ('SHIPPED','READY_FOR_PICKUP') THEN 'SENT'
    ELSE 'DONE'
  END
  FROM public."Order" o CROSS JOIN LATERAL public.grainline_order_refund_evidence_v2(o.id) r
  WHERE o.id=p_order_id;
$group$;


CREATE FUNCTION public.grainline_order_seller_group_counts_v2(
  p_actor_user_id text
)
RETURNS TABLE(
  all_count bigint,
  to_ship_count bigint,
  sent_count bigint,
  done_count bigint,
  hold_count bigint
)
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_seller_group_counts_v2$
BEGIN
  IF p_actor_user_id IS NULL
     OR pg_catalog.char_length(pg_catalog.btrim(p_actor_user_id)) NOT BETWEEN 1 AND 191 THEN
    RAISE EXCEPTION 'Seller Order group-count actor is invalid'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN QUERY
  -- Classify each owned order once. The four counts share the same result.
  WITH owned AS MATERIALIZED (
    SELECT source_order.id
    FROM public."Order" AS source_order
    JOIN public."SellerProfile" AS seller
      ON seller.id = source_order."sellerProfileId"
     AND seller."userId" = p_actor_user_id
  ), grouped AS MATERIALIZED (
    SELECT public.grainline_order_seller_list_group_v2(owned.id) AS list_group
    FROM owned
  )
  SELECT
    pg_catalog.count(*)::bigint,
    pg_catalog.count(*) FILTER (WHERE grouped.list_group = 'TO_SHIP')::bigint,
    pg_catalog.count(*) FILTER (WHERE grouped.list_group = 'SENT')::bigint,
    pg_catalog.count(*) FILTER (WHERE grouped.list_group = 'DONE')::bigint,
    pg_catalog.count(*) FILTER (WHERE grouped.list_group = 'ON_HOLD')::bigint
    FROM grouped;
END
$grainline_order_seller_group_counts_v2$;

CREATE FUNCTION public.grainline_order_seller_group_page_v3(
  p_actor_user_id text,
  p_list_group text,
  p_limit integer,
  p_cursor_created_at_epoch_millis bigint,
  p_cursor_order_id text,
  p_newer boolean
)
RETURNS TABLE(
  order_id text,
  created_at_epoch_millis bigint,
  paid_at_epoch_millis bigint,
  currency text,
  items_subtotal_cents integer,
  shipping_title text,
  shipping_amount_cents integer,
  tax_amount_cents integer,
  gift_wrapping_price_cents integer,
  seller_refund_amount_cents integer,
  fulfillment_status text,
  seller_notes_present boolean,
  buyer_name text,
  buyer_data_purged_at_epoch_millis bigint,
  buyer_deleted_at_epoch_millis bigint,
  item_count integer,
  items jsonb,
  processing_deadline_epoch_millis bigint,
  list_group text
)
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_seller_group_page_v3$
DECLARE
  cursor_created_at timestamp(3) without time zone;
BEGIN
  IF p_actor_user_id IS NULL
     OR pg_catalog.char_length(pg_catalog.btrim(p_actor_user_id)) NOT BETWEEN 1 AND 191
     OR p_list_group IS NULL
     OR p_list_group NOT IN ('ALL', 'TO_SHIP', 'SENT', 'DONE', 'ON_HOLD')
     OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
     OR p_newer IS NULL
     OR (p_cursor_created_at_epoch_millis IS NULL) <> (p_cursor_order_id IS NULL)
     OR (p_newer AND p_cursor_order_id IS NULL)
     OR (
       p_cursor_created_at_epoch_millis IS NOT NULL
       AND p_cursor_created_at_epoch_millis NOT BETWEEN 0 AND 253402300799999
     )
     OR (
       p_cursor_order_id IS NOT NULL
       AND pg_catalog.char_length(pg_catalog.btrim(p_cursor_order_id)) NOT BETWEEN 1 AND 191
     ) THEN
    RAISE EXCEPTION 'Seller Order group-page input is invalid'
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_cursor_created_at_epoch_millis IS NOT NULL THEN
    cursor_created_at := (
      pg_catalog.to_timestamp(p_cursor_created_at_epoch_millis::double precision / 1000.0)
      AT TIME ZONE 'UTC'
    )::timestamp(3) without time zone;
  END IF;

  RETURN QUERY
  -- Apply ownership and the keyset boundary before any refund classification.
  WITH owned AS MATERIALIZED (
    SELECT source_order.id, source_order."createdAt"
    FROM public."Order" AS source_order
    JOIN public."SellerProfile" AS seller
      ON seller.id = source_order."sellerProfileId"
     AND seller."userId" = p_actor_user_id
    WHERE (
      cursor_created_at IS NULL
      OR (
        p_newer
        AND (source_order."createdAt", source_order.id) > (cursor_created_at, p_cursor_order_id)
      )
      OR (
        NOT p_newer
        AND (source_order."createdAt", source_order.id) < (cursor_created_at, p_cursor_order_id)
      )
    )
    ORDER BY
      CASE WHEN p_newer THEN source_order."createdAt" END ASC,
      CASE WHEN p_newer THEN source_order.id END ASC,
      CASE WHEN NOT p_newer THEN source_order."createdAt" END DESC,
      CASE WHEN NOT p_newer THEN source_order.id END DESC
  ), chosen AS MATERIALIZED (
    SELECT source_order.id
    FROM owned AS source_order
    WHERE p_list_group = 'ALL'
       OR public.grainline_order_seller_list_group_v2(source_order.id) = p_list_group
    ORDER BY
      CASE WHEN p_newer THEN source_order."createdAt" END ASC,
      CASE WHEN p_newer THEN source_order.id END ASC,
      CASE WHEN NOT p_newer THEN source_order."createdAt" END DESC,
      CASE WHEN NOT p_newer THEN source_order.id END DESC
    LIMIT p_limit
  )
  SELECT page_row.*
    FROM (
      SELECT
        source_order.id AS order_id,
        pg_catalog.floor(
          EXTRACT(EPOCH FROM (source_order."createdAt" AT TIME ZONE 'UTC')) * 1000
        )::bigint AS created_at_epoch_millis,
        CASE WHEN source_order."paidAt" IS NULL THEN NULL ELSE pg_catalog.floor(
          EXTRACT(EPOCH FROM (source_order."paidAt" AT TIME ZONE 'UTC')) * 1000
        )::bigint END AS paid_at_epoch_millis,
        source_order.currency::text AS currency,
        source_order."itemsSubtotalCents" AS items_subtotal_cents,
        source_order."shippingTitle"::text AS shipping_title,
        source_order."shippingAmountCents" AS shipping_amount_cents,
        source_order."taxAmountCents" AS tax_amount_cents,
        source_order."giftWrappingPriceCents" AS gift_wrapping_price_cents,
        source_order."sellerRefundAmountCents" AS seller_refund_amount_cents,
        source_order."fulfillmentStatus"::text AS fulfillment_status,
        source_order."sellerNotes" IS NOT NULL
          AND pg_catalog.char_length(source_order."sellerNotes") > 0 AS seller_notes_present,
        CASE
          WHEN source_order."buyerDataPurgedAt" IS NOT NULL OR buyer."deletedAt" IS NOT NULL
            THEN NULL
          ELSE source_order."buyerName"::text
        END AS buyer_name,
        CASE WHEN source_order."buyerDataPurgedAt" IS NULL THEN NULL ELSE pg_catalog.floor(
          EXTRACT(EPOCH FROM (source_order."buyerDataPurgedAt" AT TIME ZONE 'UTC')) * 1000
        )::bigint END AS buyer_data_purged_at_epoch_millis,
        CASE WHEN buyer."deletedAt" IS NULL THEN NULL ELSE pg_catalog.floor(
          EXTRACT(EPOCH FROM (buyer."deletedAt" AT TIME ZONE 'UTC')) * 1000
        )::bigint END AS buyer_deleted_at_epoch_millis,
        summary_items.item_count AS item_count,
        summary_items.items AS items,
        CASE WHEN source_order."processingDeadline" IS NULL THEN NULL ELSE pg_catalog.floor(
          EXTRACT(EPOCH FROM (source_order."processingDeadline" AT TIME ZONE 'UTC')) * 1000
        )::bigint END AS processing_deadline_epoch_millis,
        CASE WHEN p_list_group = 'ALL'
          THEN public.grainline_order_seller_list_group_v2(source_order.id)
          ELSE p_list_group END AS list_group
      FROM chosen
      JOIN public."Order" AS source_order ON source_order.id = chosen.id
      LEFT JOIN public."User" AS buyer
        ON buyer.id = source_order."buyerId"
      CROSS JOIN LATERAL public.grainline_order_summary_items(source_order.id) AS summary_items
    ) AS page_row
   ORDER BY page_row.created_at_epoch_millis DESC, page_row.order_id DESC;
END
$grainline_order_seller_group_page_v3$;

CREATE FUNCTION public.grainline_order_payment_buyer_refund_outcomes_v2(
  p_actor_user_id text,
  p_order_ids text[]
)
RETURNS TABLE(
  order_id text,
  amount_cents integer,
  currency text,
  status text,
  created_at_epoch_millis bigint,
  evidence_state text,
  observed_saved_cents integer
)
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_payment_buyer_refund_outcomes_v2$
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
    COALESCE(refund.currency::text, source_order.currency::text),
    refund.status::text,
    pg_catalog.floor(
      EXTRACT(EPOCH FROM (refund."createdAt" AT TIME ZONE 'UTC')) * 1000
    )::bigint,
    evidence.verdict, evidence.saved_cents
  FROM pg_catalog.unnest(p_order_ids) WITH ORDINALITY
    AS requested(order_id, request_ordinal)
  JOIN public."Order" AS source_order
    ON source_order.id = requested.order_id
   AND source_order."buyerId" = p_actor_user_id
  CROSS JOIN LATERAL public.grainline_order_refund_evidence_v2(source_order.id) evidence
  LEFT JOIN LATERAL (
    SELECT
      payment."amountCents",
      payment.currency,
      payment.status,
      payment."createdAt"
    FROM public."OrderPaymentEvent" AS payment
    WHERE payment."orderId" = source_order.id
      AND payment."eventType" = 'REFUND'
    ORDER BY (evidence.verdict IN ('FULL','PARTIAL') AND payment.status='succeeded'
      AND payment.metadata @> '{"localRefundEvidenceId":null,"localRefundEvidenceAction":null}'::jsonb) DESC NULLS LAST,
      payment."stripeEventCreatedSeconds" DESC NULLS LAST,
      (payment."stripeObjectId" LIKE 'external:%'), payment."createdAt" DESC, payment.id DESC
    LIMIT 1
  ) AS refund ON true
  WHERE evidence.verdict <> 'NONE'
  ORDER BY requested.request_ordinal;
END
$grainline_order_payment_buyer_refund_outcomes_v2$;

CREATE FUNCTION public.grainline_order_payment_seller_refund_outcomes_v2(
  p_actor_user_id text,
  p_order_ids text[]
)
RETURNS TABLE(
  order_id text,
  amount_cents integer,
  currency text,
  status text,
  created_at_epoch_millis bigint,
  evidence_state text,
  observed_saved_cents integer
)
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_payment_seller_refund_outcomes_v2$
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
    COALESCE(refund.currency::text, source_order.currency::text),
    refund.status::text,
    pg_catalog.floor(
      EXTRACT(EPOCH FROM (refund."createdAt" AT TIME ZONE 'UTC')) * 1000
    )::bigint,
    evidence.verdict, evidence.saved_cents
  FROM pg_catalog.unnest(p_order_ids) WITH ORDINALITY
    AS requested(order_id, request_ordinal)
  JOIN public."Order" AS source_order
    ON source_order.id = requested.order_id
  JOIN public."SellerProfile" AS seller
    ON seller.id = source_order."sellerProfileId"
   AND seller."userId" = p_actor_user_id
  CROSS JOIN LATERAL public.grainline_order_refund_evidence_v2(source_order.id) evidence
  LEFT JOIN LATERAL (
    SELECT
      payment."amountCents",
      payment.currency,
      payment.status,
      payment."createdAt"
    FROM public."OrderPaymentEvent" AS payment
    WHERE payment."orderId" = source_order.id
      AND payment."eventType" = 'REFUND'
    ORDER BY (evidence.verdict IN ('FULL','PARTIAL') AND payment.status='succeeded'
      AND payment.metadata @> '{"localRefundEvidenceId":null,"localRefundEvidenceAction":null}'::jsonb) DESC NULLS LAST,
      payment."stripeEventCreatedSeconds" DESC NULLS LAST,
      (payment."stripeObjectId" LIKE 'external:%'), payment."createdAt" DESC, payment.id DESC
    LIMIT 1
  ) AS refund ON true
  WHERE evidence.verdict <> 'NONE'
  ORDER BY requested.request_ordinal;
END
$grainline_order_payment_seller_refund_outcomes_v2$;

CREATE FUNCTION public.grainline_order_payment_staff_timeline_v2(
  p_actor_user_id text,
  p_order_id text,
  p_limit integer
)
RETURNS TABLE(
  payment_event_id text,
  stripe_event_id text,
  stripe_object_id text,
  stripe_object_type text,
  event_type text,
  amount_cents integer,
  currency text,
  status text,
  reason text,
  description text,
  transfer_reversal_id text,
  transfer_reversal_amount_cents text,
  platform_funded_refund_cents text,
  original_transfer_amount_cents text,
  created_at_epoch_millis bigint,
  evidence_state text,
  charge_cents integer,
  receipt_cents bigint
)
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_payment_staff_timeline_v2$
BEGIN
  IF p_actor_user_id IS NULL
     OR pg_catalog.char_length(pg_catalog.btrim(p_actor_user_id)) NOT BETWEEN 1 AND 191
     OR p_order_id IS NULL
     OR pg_catalog.char_length(pg_catalog.btrim(p_order_id)) NOT BETWEEN 1 AND 191
     OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 25 THEN
    RAISE EXCEPTION 'Staff payment timeline input is invalid'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public."User" AS actor
     WHERE actor.id = p_actor_user_id
       AND actor.role::text IN ('EMPLOYEE', 'ADMIN')
       AND actor.banned = false
       AND actor."deletedAt" IS NULL
  ) THEN
    RAISE EXCEPTION 'Staff payment timeline access denied'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    payment.id,
    payment."stripeEventId"::text,
    payment."stripeObjectId"::text,
    payment."stripeObjectType"::text,
    payment."eventType"::text,
    payment."amountCents",
    payment.currency::text,
    payment.status::text,
    payment.reason::text,
    payment.description::text,
    NULLIF(payment.metadata #>> '{refundAccounting,transferReversalId}', ''),
    NULLIF(payment.metadata #>> '{refundAccounting,transferReversalAmountCents}', ''),
    NULLIF(payment.metadata #>> '{refundAccounting,platformFundedRefundCents}', ''),
    NULLIF(payment.metadata #>> '{refundAccounting,originalTransferAmountCents}', ''),
    pg_catalog.floor(
      EXTRACT(EPOCH FROM (payment."createdAt" AT TIME ZONE 'UTC')) * 1000
    )::bigint,
    evidence.verdict, evidence.charge_cents, evidence.receipt_cents
  FROM public."OrderPaymentEvent" AS payment
  CROSS JOIN public.grainline_order_refund_evidence_v2(p_order_id) evidence
  WHERE payment."orderId" = p_order_id
  ORDER BY payment."createdAt" DESC, payment.id DESC
  LIMIT p_limit;
END
$grainline_order_payment_staff_timeline_v2$;

REVOKE ALL ON FUNCTION public.grainline_order_refund_evidence_v2(text) FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

REVOKE ALL ON FUNCTION public.grainline_order_seller_list_group_v2(text) FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

REVOKE ALL ON FUNCTION public.grainline_order_seller_group_counts_v2(text) FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

GRANT EXECUTE ON FUNCTION public.grainline_order_seller_group_counts_v2(text) TO grainline_app_runtime;

REVOKE ALL ON FUNCTION public.grainline_order_seller_group_page_v3(text,text,integer,bigint,text,boolean) FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

GRANT EXECUTE ON FUNCTION public.grainline_order_seller_group_page_v3(text,text,integer,bigint,text,boolean) TO grainline_app_runtime;

REVOKE ALL ON FUNCTION public.grainline_order_payment_buyer_refund_outcomes_v2(text,text[]) FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

GRANT EXECUTE ON FUNCTION public.grainline_order_payment_buyer_refund_outcomes_v2(text,text[]) TO grainline_app_runtime;

REVOKE ALL ON FUNCTION public.grainline_order_payment_seller_refund_outcomes_v2(text,text[]) FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

GRANT EXECUTE ON FUNCTION public.grainline_order_payment_seller_refund_outcomes_v2(text,text[]) TO grainline_app_runtime;

REVOKE ALL ON FUNCTION public.grainline_order_payment_staff_timeline_v2(text,text,integer) FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

GRANT EXECUTE ON FUNCTION public.grainline_order_payment_staff_timeline_v2(text,text,integer) TO grainline_app_runtime;

CREATE FUNCTION public.grainline_order_staff_page_v3(
  p_actor_user_id text,
  p_scope text,
  p_requested_page integer,
  p_page_size integer
)
RETURNS TABLE(total_count bigint, safe_page integer, orders jsonb)
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_staff_page_v3$
BEGIN
  IF p_actor_user_id IS NULL
     OR pg_catalog.char_length(pg_catalog.btrim(p_actor_user_id)) NOT BETWEEN 1 AND 191
     OR p_scope IS NULL OR p_scope NOT IN ('ALL', 'REVIEW_NEEDED')
     OR p_requested_page IS NULL OR p_requested_page NOT BETWEEN 1 AND 1000
     OR p_page_size IS NULL OR p_page_size NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Staff Order page input is invalid'
      USING ERRCODE = 'check_violation';
  END IF;

  IF SESSION_USER <> 'grainline_staff_read_runtime'
     OR NOT EXISTS (
       SELECT 1
         FROM public."User" AS actor
        WHERE actor.id = p_actor_user_id
          AND actor.banned = false
          AND actor."deletedAt" IS NULL
          AND actor.role::text IN ('EMPLOYEE', 'ADMIN')
     ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH filtered_rows AS NOT MATERIALIZED (
    SELECT source_order.*, evidence.verdict='REVIEW' AS evidence_review
      FROM public."Order" AS source_order
      CROSS JOIN LATERAL public.grainline_order_refund_evidence_v2(source_order.id) evidence
     WHERE p_scope = 'ALL' OR source_order."reviewNeeded" = true OR evidence.verdict='REVIEW'
  ),
  pagination AS (
    SELECT
      pg_catalog.count(*)::bigint AS row_count,
      LEAST(
        p_requested_page,
        GREATEST(
          1,
          pg_catalog.ceil(
            pg_catalog.count(*)::numeric / p_page_size::numeric
          )::integer
        )
      ) AS page_number
      FROM filtered_rows
  ),
  page_rows AS (
    SELECT filtered_row.*
      FROM filtered_rows AS filtered_row
     ORDER BY filtered_row."createdAt" DESC, filtered_row.id DESC
     OFFSET ((SELECT page_number FROM pagination) - 1) * p_page_size
     LIMIT p_page_size
  ),
  projected_rows AS (
    SELECT
      page_row.id,
      page_row."createdAt",
      page_row.currency::text AS currency,
      page_row."itemsSubtotalCents",
      page_row."shippingAmountCents",
      page_row."taxAmountCents",
      page_row."giftWrappingPriceCents",
      page_row."quotedShippingAmountCents",
      page_row."fulfillmentStatus"::text AS fulfillment_status,
      page_row."chargedTotalCents",
      page_row."reviewNeeded" OR page_row.evidence_review AS "reviewNeeded",
      page_row."reviewNote"::text AS review_note,
      CASE
        WHEN page_row."buyerDataPurgedAt" IS NOT NULL THEN 'Buyer data purged'
        ELSE COALESCE(
          NULLIF(page_row."buyerName"::text, ''),
          NULLIF(page_row."buyerEmail"::text, ''),
          NULLIF(buyer.name::text, ''),
          NULLIF(buyer.email::text, ''),
          'Deleted user'
        )
      END AS buyer_label,
      CASE
        WHEN page_row."buyerDataPurgedAt" IS NOT NULL OR buyer."deletedAt" IS NOT NULL
          THEN NULL
        ELSE COALESCE(page_row."buyerEmail"::text, buyer.email::text)
      END AS buyer_email,
      page_row."sellerProfileId",
      COALESCE(
        NULLIF(first_item.seller_name, ''),
        NULLIF(seller."displayName"::text, ''),
        'Unnamed seller'
      ) AS seller_label,
      item_summary.item_count,
      item_summary.items
      FROM page_rows AS page_row
      LEFT JOIN public."User" AS buyer ON buyer.id = page_row."buyerId"
      LEFT JOIN public."SellerProfile" AS seller
        ON seller.id = page_row."sellerProfileId"
      LEFT JOIN LATERAL (
        SELECT source_item."listingSnapshot"->>'sellerName' AS seller_name
          FROM public."OrderItem" AS source_item
         WHERE source_item."orderId" = page_row.id
         ORDER BY source_item."createdAt", source_item.id
         LIMIT 1
      ) AS first_item ON true
      CROSS JOIN LATERAL (
        SELECT
          (SELECT pg_catalog.count(*)::integer
             FROM public."OrderItem" AS counted_item
            WHERE counted_item."orderId" = page_row.id) AS item_count,
          COALESCE(
            pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'title', COALESCE(
                  NULLIF(summary_item."listingSnapshot"->>'title', ''),
                  'Unavailable listing'
                ),
                'quantity', summary_item.quantity
              ) ORDER BY summary_item."createdAt", summary_item.id
            ) FILTER (WHERE summary_item.id IS NOT NULL),
            '[]'::jsonb
          ) AS items
          FROM (
            SELECT source_item.id, source_item.quantity,
                   source_item."listingSnapshot", source_item."createdAt"
              FROM public."OrderItem" AS source_item
             WHERE source_item."orderId" = page_row.id
             ORDER BY source_item."createdAt", source_item.id
             LIMIT 3
          ) AS summary_item
      ) AS item_summary
  )
  SELECT
    pagination.row_count,
    pagination.page_number,
    COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', projected_row.id,
          'createdAtEpochMillis', pg_catalog.floor(
            EXTRACT(EPOCH FROM (projected_row."createdAt" AT TIME ZONE 'UTC')) * 1000
          )::bigint,
          'currency', projected_row.currency,
          'chargedTotalCents', projected_row."chargedTotalCents",
          'itemsSubtotalCents', projected_row."itemsSubtotalCents",
          'shippingAmountCents', projected_row."shippingAmountCents",
          'taxAmountCents', projected_row."taxAmountCents",
          'giftWrappingPriceCents', projected_row."giftWrappingPriceCents",
          'quotedShippingAmountCents', projected_row."quotedShippingAmountCents",
          'fulfillmentStatus', projected_row.fulfillment_status,
          'reviewNeeded', projected_row."reviewNeeded",
          'reviewNote', projected_row.review_note,
          'buyerLabel', projected_row.buyer_label,
          'buyerEmail', projected_row.buyer_email,
          'sellerProfileId', projected_row."sellerProfileId",
          'sellerLabel', projected_row.seller_label,
          'itemCount', projected_row.item_count,
          'items', projected_row.items
        ) ORDER BY projected_row."createdAt" DESC, projected_row.id DESC
      ) FILTER (WHERE projected_row.id IS NOT NULL),
      '[]'::jsonb
    )
    FROM pagination
    LEFT JOIN projected_rows AS projected_row ON true
   GROUP BY pagination.row_count, pagination.page_number;
END
$grainline_order_staff_page_v3$;
REVOKE ALL ON FUNCTION public.grainline_order_staff_page_v3(text,text,integer,integer)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_staff_page_v3(text,text,integer,integer)
  TO grainline_staff_read_runtime;

DO $postflight$
DECLARE
  spec record;
  routine pg_catalog.pg_proc%ROWTYPE;
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    ('public.grainline_order_refund_evidence_v2(text)'::regprocedure,'b6386cdb275725569a66068c0970293b31aa27c0bc65077c700ddd8a4a6ea6e1','internal'),
    ('public.grainline_order_seller_list_group_v2(text)'::regprocedure,'8b24ed220a919d994465ec0792abd4c1b437e310d27e2160a9f989e502601e3b','internal'),
    ('public.grainline_order_seller_group_counts_v2(text)'::regprocedure,'ec06693b1aa508d9ea456e0b4425619a94ab45ff0fc2772300b2f7334b13908b','app'),
    ('public.grainline_order_seller_group_page_v3(text,text,integer,bigint,text,boolean)'::regprocedure,'ee1bf308d9e35f3a21de165d8a7a14544fcc0e578c6547947385e53b9f436a63','app'),
    ('public.grainline_order_payment_buyer_refund_outcomes_v2(text,text[])'::regprocedure,'202e0ce4570d3d985368d66b3dab12818862784a93eaf3ea28b8625fd92b1e41','app'),
    ('public.grainline_order_payment_seller_refund_outcomes_v2(text,text[])'::regprocedure,'ca10b1be0a6d9800f80c1bca78d99ae5b3e89d2ee5a48745c8c0b5601d320574','app'),
    ('public.grainline_order_payment_staff_timeline_v2(text,text,integer)'::regprocedure,'3460a41c69a194f0d68afcbeeeedfd2673747a68c2f03a6b752174adb1a5b70f','app'),
    ('public.grainline_order_staff_page_v3(text,text,integer,integer)'::regprocedure,'055cac53ad8eb29070ee15751c8c466c219135e35dc114bdbf4b987d29aabe82','staff')
  ) AS expected(identity_oid, body_sha, audience) LOOP
    SELECT * INTO STRICT routine FROM pg_catalog.pg_proc WHERE oid = spec.identity_oid;
    IF routine.proowner <> CURRENT_USER::regrole OR routine.prokind <> 'f'
       OR NOT routine.prosecdef OR routine.proleakproof
       OR routine.provolatile <> 's' OR routine.proparallel <> 's'
       OR routine.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
       OR encode(sha256(convert_to(routine.prosrc, 'UTF8')), 'hex') <> spec.body_sha
       OR has_function_privilege('grainline_app_runtime', routine.oid, 'EXECUTE') <> (spec.audience='app')
       OR has_function_privilege('grainline_staff_read_runtime', routine.oid, 'EXECUTE') <> (spec.audience='staff')
       OR EXISTS (
         SELECT FROM pg_catalog.pg_proc p WHERE p.pronamespace=routine.pronamespace
           AND p.proname=routine.proname AND p.oid<>routine.oid
       ) OR EXISTS (
         SELECT FROM aclexplode(coalesce(routine.proacl, acldefault('f',routine.proowner))) acl
         WHERE acl.grantee<>routine.proowner AND (
           acl.is_grantable OR acl.grantor<>routine.proowner OR
           acl.grantee <> CASE spec.audience
             WHEN 'app' THEN 'grainline_app_runtime'::regrole::oid
             WHEN 'staff' THEN 'grainline_staff_read_runtime'::regrole::oid
             ELSE routine.proowner END
         )
       ) THEN RAISE EXCEPTION 'Unexpected refund reader or authority for %', spec.identity_oid;
    END IF;
  END LOOP;
END
$postflight$;
COMMIT;
