-- Audit #648 historical refund inventory summary.
-- READ ONLY. The result contains aggregate counts and cents only; it does not
-- emit Order, user, seller, claim, reconciliation, or Stripe object ids.

BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';
SET LOCAL idle_in_transaction_session_timeout = '60s';

-- @query claim-summary
WITH claim AS (
  SELECT
    orders.id AS order_id,
    orders."refundClaimId" AS claim_id,
    CASE WHEN orders."refundClaimSource" IN ('SELLER','BLOCKED_CHECKOUT')
      THEN orders."refundClaimSource" ELSE 'UNEXPECTED' END AS claim_source,
    orders."refundClaimIdempotencyScope" AS scope,
    orders."itemsSubtotalCents" AS subtotal,
    orders."chargedTotalCents" AS charged,
    orders.currency,
    orders."stripeChargeId" AS charge_id,
    orders."refundClaimSourceId" AS claim_source_id,
    orders."refundClaimSourceGeneration" AS claim_source_generation,
    orders."refundClaimProviderAuthorizedAt" AS provider_authorized_at,
    orders."sellerRefundId" AS refund_sentinel,
    orders."itemsSubtotalCents"::bigint + orders."shippingAmountCents"
      + COALESCE(orders."giftWrappingPriceCents", 0)
      + orders."taxAmountCents" AS claim_amount_cents
  FROM public."Order" AS orders
  WHERE orders."refundClaimId" IS NOT NULL
), facts AS (
  SELECT
    claim.*,
    COALESCE(provider_ledger.rows, 0) AS provider_refund_ledger_rows,
    COALESCE(provider_ledger.total_refunded_cents, 0)
      AS provider_total_refunded_cents,
    provider_ledger.individual_success,
    COALESCE(local_record.rows, 0) AS local_record_rows,
    source_event.id IS NOT NULL AS source_event_found,
    source_event."claimGeneration" AS source_event_generation,
    COALESCE(
      source_event."processingStartedAt" IS NOT NULL
        AND source_event."processedAt" IS NULL,
      false
    ) AS source_event_in_progress,
    COALESCE(source_event."processedAt" IS NOT NULL, false)
      AS source_event_processed,
    COALESCE(
      source_event."lastError" ILIKE '%payment evidence is immutable%',
      false
    ) AS source_event_failed_with_648
  FROM claim
  LEFT JOIN LATERAL (
    SELECT
      pg_catalog.count(*)::integer AS rows,
      -- Even an exact successful individual event does not identify the
      -- initiating claim. Only a separate provider lookup can do that.
      bool_or(payment_event.status = 'succeeded'
        AND payment_event."stripeObjectType" = 'refund'
        AND payment_event."stripeObjectId" ~ '^re_[A-Za-z0-9]+$'
        AND payment_event."amountCents" = claim.claim_amount_cents
        AND lower(payment_event.currency) = lower(claim.currency)
        AND payment_event.metadata->>'chargeId' = claim.charge_id
        AND payment_event.metadata->>'stripeEventType' = 'charge.refunded'
        AND jsonb_typeof(payment_event.metadata->'latestRefundAmountCents') = 'number'
        AND jsonb_typeof(payment_event.metadata->'totalRefundedCents') = 'number'
        AND payment_event.metadata->>'latestRefundId' = payment_event."stripeObjectId"
        AND payment_event.metadata->>'latestRefundAmountCents' = claim.claim_amount_cents::text
        AND payment_event.metadata->>'totalRefundedCents' = claim.claim_amount_cents::text
      ) AS individual_success,
      pg_catalog.max(
        GREATEST(
          COALESCE(payment_event."amountCents", 0)::bigint,
          CASE
            WHEN pg_catalog.jsonb_typeof(
                   payment_event.metadata->'totalRefundedCents'
                 ) = 'number'
              AND payment_event.metadata->>'totalRefundedCents' ~ '^[0-9]{1,10}$'
              THEN (payment_event.metadata->>'totalRefundedCents')::bigint
            ELSE 0::bigint
          END
        )
      ) AS total_refunded_cents
    FROM public."OrderPaymentEvent" AS payment_event
    WHERE payment_event."orderId" = claim.order_id
      AND payment_event."eventType" = 'REFUND'
      AND payment_event."stripeEventId" ~ '^evt_'
      AND pg_catalog.lower(COALESCE(payment_event.status, ''))
            NOT IN ('failed', 'canceled', 'cancelled')
      AND payment_event."createdAt"
            >= claim.provider_authorized_at - INTERVAL '5 minutes'
  ) AS provider_ledger ON true
  LEFT JOIN LATERAL (
    SELECT pg_catalog.count(*)::integer AS rows
    FROM public."OrderPaymentEvent" AS payment_event
    WHERE payment_event."orderId" = claim.order_id
      AND payment_event.metadata->>'refundClaimId' = claim.claim_id
  ) AS local_record ON true
  LEFT JOIN public."StripeWebhookEvent" AS source_event
    ON claim.claim_source = 'BLOCKED_CHECKOUT'
   AND source_event.id = claim.claim_source_id
), classified AS (
  SELECT
    facts.*,
    CASE facts.refund_sentinel
      WHEN 'pending' THEN 'PENDING'
      WHEN 'ambiguous_refund_pending_reconciliation' THEN 'AMBIGUOUS'
      ELSE 'UNEXPECTED'
    END AS claim_state,
    CASE
      WHEN facts.provider_authorized_at IS NULL THEN 'NO_PROVIDER_CLOCK'
      WHEN facts.provider_authorized_at
             > (pg_catalog.transaction_timestamp() AT TIME ZONE 'UTC')
        THEN 'FUTURE_PROVIDER_CLOCK'
      WHEN (pg_catalog.transaction_timestamp() AT TIME ZONE 'UTC')
             - facts.provider_authorized_at < INTERVAL '23 hours'
        THEN 'LT_23H'
      WHEN (pg_catalog.transaction_timestamp() AT TIME ZONE 'UTC')
             - facts.provider_authorized_at < INTERVAL '25 hours'
        THEN '23H_TO_25H'
      ELSE 'GE_25H'
    END AS provider_window,
    COALESCE(
      facts.provider_authorized_at >= TIMESTAMP '2026-08-29 00:00:00',
      false
    ) AS inside_648_window,
    CASE
      WHEN facts.local_record_rows > 0
        THEN 'C_STOP_LOCAL_RECORD_ALREADY_PRESENT'
      WHEN facts.refund_sentinel IS NULL OR facts.refund_sentinel NOT IN (
        'pending',
        'ambiguous_refund_pending_reconciliation'
      )
        THEN 'C_STOP_UNEXPECTED_SENTINEL'
      WHEN facts.claim_source NOT IN ('SELLER', 'BLOCKED_CHECKOUT')
        THEN 'C_STOP_UNEXPECTED_SOURCE'
      WHEN facts.claim_source = 'BLOCKED_CHECKOUT'
           AND NOT facts.source_event_found
        THEN 'C_STOP_SOURCE_EVENT_MISSING'
      WHEN facts.claim_source = 'BLOCKED_CHECKOUT'
           AND facts.source_event_in_progress
        THEN 'C_WAIT_SOURCE_EVENT_IN_PROGRESS'
      WHEN facts.claim_source = 'BLOCKED_CHECKOUT'
           AND facts.source_event_generation
                 IS DISTINCT FROM facts.claim_source_generation
        THEN 'C_ENGINEERING_SOURCE_EVENT_GENERATION_MISMATCH'
      WHEN facts.claim_source = 'BLOCKED_CHECKOUT'
           AND facts.source_event_processed
        THEN 'C_ENGINEERING_SOURCE_EVENT_PROCESSED'
      WHEN facts.subtotal <= 0 OR (facts.charged IS DISTINCT FROM facts.claim_amount_cents
           AND facts.charged IS NOT NULL)
           OR facts.scope IS DISTINCT FROM
             (CASE facts.claim_source WHEN 'SELLER' THEN 'seller-refund:'
              ELSE 'blocked-checkout-refund:' END) || facts.claim_id || ':FULL:' || facts.claim_amount_cents::text
        THEN 'REVIEW_AMOUNT_CONFLICT'
      WHEN facts.charged IS NULL THEN 'REVIEW_MISSING_CHARGE'
      WHEN facts.provider_total_refunded_cents > facts.claim_amount_cents THEN 'REVIEW_EXCESS'
      WHEN facts.individual_success THEN 'REVIEW_INDIVIDUAL_SUCCESS'
      WHEN facts.provider_total_refunded_cents = facts.claim_amount_cents THEN 'REVIEW_CUMULATIVE_ONLY'
      ELSE 'B_NOT_PROVEN_648_STRIPE_INSPECTION_DECIDES'
    END AS repair_class
  FROM facts
)
SELECT
  classified.repair_class,
  classified.claim_source,
  classified.claim_state,
  classified.provider_window,
  classified.inside_648_window,
  classified.source_event_failed_with_648,
  pg_catalog.count(*)::integer AS orders,
  COALESCE(pg_catalog.sum(classified.claim_amount_cents), 0)::bigint
    AS component_cents,
  COALESCE(
    pg_catalog.sum(classified.provider_total_refunded_cents),
    0
  )::bigint AS provider_peak_cents,
  COALESCE(
    pg_catalog.sum(classified.provider_refund_ledger_rows),
    0
  )::bigint AS provider_ledger_rows
FROM classified
GROUP BY
  classified.repair_class,
  classified.claim_source,
  classified.claim_state,
  classified.provider_window,
  classified.inside_648_window,
  classified.source_event_failed_with_648
ORDER BY 1, 2, 3, 4, 5, 6;

-- @query lost-claim-summary
-- Match each observation before grouping. One local receipt cannot clear
-- another refund or an unidentified charge snapshot on the same order.
WITH missing AS (
  SELECT e."orderId" AS order_id,
    max(greatest(coalesce(e."amountCents", 0)::bigint,
      CASE WHEN jsonb_typeof(e.metadata->'totalRefundedCents') = 'number'
             AND e.metadata->>'totalRefundedCents' ~ '^[0-9]{1,10}$'
        THEN (e.metadata->>'totalRefundedCents')::bigint ELSE 0 END)) AS peak
  FROM public."OrderPaymentEvent" e
  WHERE e."eventType" = 'REFUND' AND e."stripeEventId" ~ '^evt_'
    AND e.metadata->>'pendingLocalRefundLock' = 'true'
    AND lower(coalesce(e.status,'')) NOT IN ('failed','canceled','cancelled')
    AND NOT EXISTS (
      SELECT 1 FROM public."OrderPaymentEvent" r
      WHERE r."orderId" = e."orderId" AND r."eventType" = 'REFUND'
        AND e."stripeObjectType" = 'refund' AND r."stripeObjectType" = 'refund'
        AND e."stripeObjectId" ~ '^re_[A-Za-z0-9]+$'
        AND r."stripeObjectId" = e."stripeObjectId"
        AND r."amountCents" = e."amountCents" AND e."amountCents" > 0
        AND lower(r.currency) = lower(e.currency)
        AND r.metadata->>'localAction' IN (
          'SELLER_REFUND_RECORDED','BLOCKED_CHECKOUT_REFUND_RECORDED','CASE_REFUND_RECORDED')
        AND r."stripeEventId" = 'local:' || lower(r.metadata->>'localAction') || ':' || r."stripeObjectId"
    )
  GROUP BY e."orderId"
)
SELECT o."sellerRefundId" IS NULL AS refund_sentinel_cleared,
  o."caseResolutionClaimId" IS NOT NULL AS staff_case_refund_claim_in_flight,
  count(*)::integer AS orders, sum(m.peak)::bigint AS provider_peak_cents
FROM missing m JOIN public."Order" o ON o.id = m.order_id
WHERE o."refundClaimId" IS NULL
GROUP BY 1, 2 ORDER BY 1, 2;

-- @query amount-summary
-- The first four coverage buckets partition paid orders. All other flags
-- overlap. Count orders once even with multiple receipts and retries.
WITH unmatched AS (
  SELECT DISTINCT e."orderId"
  FROM public."OrderPaymentEvent" e
  WHERE e."eventType" = 'REFUND' AND e."stripeEventId" ~ '^evt_'
    AND e.status = 'succeeded' AND e."stripeObjectType" = 'refund'
    AND e."stripeObjectId" ~ '^re_[A-Za-z0-9]+$' AND e."amountCents" > 0
    AND NOT EXISTS (
      SELECT 1 FROM public."OrderPaymentEvent" r
      WHERE r."orderId" = e."orderId" AND r."eventType" = 'REFUND'
        AND e."stripeObjectType" = 'refund' AND r."stripeObjectType" = 'refund'
        AND e."stripeObjectId" ~ '^re_[A-Za-z0-9]+$'
        AND r."stripeObjectId" = e."stripeObjectId"
        AND r."amountCents" = e."amountCents" AND e."amountCents" > 0
        AND lower(r.currency) = lower(e.currency)
        AND r.metadata->>'localAction' IN (
          'SELLER_REFUND_RECORDED','BLOCKED_CHECKOUT_REFUND_RECORDED','CASE_REFUND_RECORDED')
        AND r."stripeEventId" = 'local:' || lower(r.metadata->>'localAction') || ':' || r."stripeObjectId"
    )
), paid AS (
  SELECT CASE
      WHEN o."itemsSubtotalCents" <= 0 THEN 'missing_subtotal'
      WHEN o."chargedTotalCents" IS NULL THEN 'missing_total'
      WHEN o."chargedTotalCents" <> components.total THEN 'conflict'
      ELSE 'match' END AS coverage,
    o."refundClaimId" IS NOT NULL AS active,
    o."refundClaimSource" AS source, c.status AS case_status,
    (o."refundClaimId" IS NOT NULL AND (o."refundClaimSource" IS NULL
       OR o."refundClaimSource" NOT IN ('SELLER','BLOCKED_CHECKOUT')
       OR o."refundClaimIdempotencyScope" IS DISTINCT FROM
         (CASE o."refundClaimSource" WHEN 'SELLER' THEN 'seller-refund:'
          ELSE 'blocked-checkout-refund:' END) || o."refundClaimId" || ':FULL:' || components.total::text))
      OR (c.id IS NOT NULL AND (
          coalesce(c."refundAmountCents", 0) NOT BETWEEN 1 AND components.total
          OR (c.resolution = 'REFUND_FULL' AND c."refundAmountCents" <> components.total)
      )) AS inconsistent_claim,
    o."blockedCheckoutRefundRequiredAt" IS NOT NULL
      AND o."blockedCheckoutRefundRecordedAt" IS NULL AS outstanding,
    o."reviewNeeded" AND strpos(coalesce(o."reviewNote", ''), 'Order was held for staff review.') > 0 AS marked,
    u."orderId" IS NOT NULL AS unmatched_success,
    o."refundClaimId" IS NOT NULL AND EXISTS (
      SELECT 1 FROM public."OrderRefundReconciliation" r
      WHERE r."orderId" = o.id AND r."claimId" = o."refundClaimId"
        AND r."claimGeneration" = o."refundClaimGeneration"
        AND r."idempotencyScope" = o."refundClaimIdempotencyScope"
        AND r.action = 'CONFIRMED_PROVIDER_EFFECT'
    ) AS confirmed_effect
  FROM public."Order" o
  CROSS JOIN LATERAL (SELECT o."itemsSubtotalCents"::bigint + o."shippingAmountCents"
    + coalesce(o."giftWrappingPriceCents", 0) + o."taxAmountCents" AS total) components
  LEFT JOIN unmatched u ON u."orderId" = o.id
  LEFT JOIN public."CaseResolutionClaim" c
    ON c.id = o."caseResolutionClaimId" AND c."orderId" = o.id
   AND c.resolution IN ('REFUND_FULL','REFUND_PARTIAL')
   AND c.status IN ('PROVIDER_PENDING','PROVIDER_RECORDED','RECONCILIATION_REQUIRED')
  WHERE o."paidAt" IS NOT NULL
)
SELECT count(*) AS paid_orders,
  count(*) FILTER (WHERE coverage = 'missing_subtotal') AS missing_subtotal,
  count(*) FILTER (WHERE coverage = 'missing_total') AS missing_total,
  count(*) FILTER (WHERE coverage = 'conflict') AS amount_conflicts,
  count(*) FILTER (WHERE coverage = 'match') AS matching_totals,
  count(*) FILTER (WHERE active AND source = 'SELLER') AS active_seller_claims,
  count(*) FILTER (WHERE active AND source = 'BLOCKED_CHECKOUT') AS active_blocked_claims,
  count(case_status) AS active_case_claims,
  count(*) FILTER (WHERE case_status = 'PROVIDER_RECORDED') AS case_recorded_unfinished,
  count(*) FILTER (WHERE coverage = 'conflict' AND (active OR case_status IS NOT NULL)) AS conflict_active_claims,
  count(*) FILTER (WHERE coverage = 'missing_subtotal' AND (active OR case_status IS NOT NULL)) AS active_missing_subtotal,
  count(*) FILTER (WHERE coverage = 'missing_total' AND (active OR case_status IS NOT NULL)) AS active_missing_total,
  count(*) FILTER (WHERE coverage <> 'missing_subtotal' AND inconsistent_claim) AS claim_amount_conflicts,
  count(*) FILTER (WHERE confirmed_effect) AS confirmed_active_claims,
  count(*) FILTER (WHERE outstanding) AS outstanding_blocked,
  count(*) FILTER (WHERE outstanding AND NOT marked) AS missing_review_marker,
  count(*) FILTER (WHERE unmatched_success) AS unmatched_success_orders
FROM paid;

ROLLBACK;
