-- Design rehearsal only. Not part of migrate deploy or role provisioning.
-- Apply only to a disposable, fully migrated database. Dates are UTC without time zone.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

CREATE FUNCTION public.grainline_staff_marketplace_summary(p_actor_id text)
RETURNS TABLE (week_start text, shops_started integer, paid_in_30_days integer, mature boolean,
               setup_now jsonb, reservation_outcomes jsonb, shipping_bands jsonb, early_buyers jsonb,
               paid_in_7_days integer, first_paid_days_30_to_60 integer, accounts_created integer,
               deadline_results jsonb, commission_interest jsonb, delivery_cases jsonb, shop_opens jsonb,
               shop_sales jsonb, buyer_purchases jsonb)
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
  -- Fixed four-week periods starting Monday UTC. Never show a moving partial period.
  sales_end timestamp := pg_catalog.date_bin(interval '28 days', cutoff, timestamp '1970-01-05');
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
                    -- Match checkoutShippingPackageSnapshot for one physical unit.
                    AND COALESCE(l."packagedWeightGrams",private."defaultPkgWeightGrams",0) BETWEEN 1 AND 500000
                    AND dims.len > 0 AND dims.len <= 1000
                    AND dims.wid > 0 AND dims.wid <= 1000
                    AND dims.hgt > 0 AND dims.hgt <= 1000 THEN 3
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
  ), opening_counts AS (
    -- Daily counters cannot distinguish the time of an open on creation day.
    -- Use the first complete UTC days, waiting for the last shop in the week.
    SELECT r.started,
           pg_catalog.count(*) FILTER (WHERE first_open.day < d.begin_at + interval '7 days') AS early,
           pg_catalog.count(first_open.day) AS reached
    FROM recent r
    CROSS JOIN LATERAL (VALUES (pg_catalog.date_trunc('day', r.created) + interval '1 day')) d(begin_at)
    LEFT JOIN LATERAL (
      SELECT v.date AS day
      FROM public."ListingViewDaily" v
      JOIN public."Listing" l ON l.id = v."listingId" AND l."sellerId" = r.shop_id
      WHERE v."sellerProfileId" = r.shop_id AND v.views > 0
        AND v.date >= d.begin_at
        AND v.date < d.begin_at + CASE WHEN r.started + interval '37 days' <= cutoff
                                       THEN interval '30 days' ELSE interval '7 days' END
      ORDER BY v.date LIMIT 1
    ) first_open ON true
    WHERE r.started + interval '14 days' <= cutoff
    GROUP BY r.started
  ), paid_shops AS (
    -- Bound the order read once for all cohorts. One shop with several
    -- qualifying orders must contribute just one start and one outcome.
    SELECT r.shop_id,
           pg_catalog.min(sale."paidAt") AS first_paid
    FROM recent r
    JOIN public."Order" sale ON sale."sellerProfileId" = r.shop_id
    WHERE r.started + interval '37 days' <= cutoff
      AND sale."paidAt" >= this_monday - interval '84 days' AND sale."paidAt" < cutoff
      AND sale."paidAt" >= r.created AND sale."paidAt" < r.created +
        CASE WHEN r.started + interval '67 days' <= cutoff THEN interval '60 days' ELSE interval '30 days' END
      AND (sale."stripeSessionId" ~ '[^[:space:]]' OR sale."stripePaymentIntentId" ~ '[^[:space:]]'
           OR sale."stripeChargeId" ~ '[^[:space:]]')
    GROUP BY r.shop_id
  ), groups AS (
    SELECT r.started, r.setup, pg_catalog.count(*) AS n,
           pg_catalog.count(*) FILTER (WHERE p.first_paid < r.created + interval '30 days') AS paid,
           pg_catalog.count(*) FILTER (WHERE p.first_paid < r.created + interval '7 days') AS early,
           pg_catalog.count(*) FILTER (WHERE p.first_paid >= r.created + interval '30 days') AS later
    FROM recent r LEFT JOIN paid_shops p ON p.shop_id = r.shop_id
    GROUP BY r.started, r.setup
  ), ranked AS (
    SELECT *, pg_catalog.sum(n) FILTER (WHERE n < 10) OVER (PARTITION BY started) AS withheld,
           pg_catalog.row_number() OVER (PARTITION BY started ORDER BY (n < 10), n, (setup <> 'inactive'), setup) AS rank
      FROM groups
  ), cohorts AS (
    SELECT started, pg_catalog.sum(n) AS starts, pg_catalog.sum(paid) AS paid, pg_catalog.sum(early) AS early,
           pg_catalog.sum(later) AS later,
           -- Never expose a small residual by subtracting the visible cells
           -- from the weekly total. Also hide a single homogeneous group.
           pg_catalog.jsonb_object_agg(setup, n) FILTER (
             WHERE n >= 10 AND (rank > 1 OR withheld >= 10)
           ) AS breakdown
    FROM ranked GROUP BY started
  ), reservations AS (
    -- Retention prunes terminal rows after 30 days. Two whole weeks remain
    -- inside that window even when the current week is nearly over.
    SELECT pg_catalog.date_trunc('week', r."createdAt") AS started,
           r."buyerId" AS buyer, r."sellerId" AS shop,
           CASE
             WHEN r.status = 'COMPLETED' AND r."stripeSessionId" ~ '[^[:space:]]'
               AND o."paidAt" < cutoff AND o."buyerDataPurgedAt" IS NULL
               AND o."buyerId" = r."buyerId" AND o."sellerProfileId" = r."sellerId"
               THEN 'recorded'
             -- One mutually exclusive bucket per release. Never return both
             -- a breakdown and a total that could reveal a suppressed cell.
             WHEN o.id IS NULL AND r.status = 'RESTORED' THEN
               CASE
                 WHEN r."stripeSessionId" IS NULL
                   AND r."restoreReason" IN ('checkout_aborted','stale_no_session')
                   THEN 'unbound'
                 WHEN r."stripeSessionId" ~ '[^[:space:]]'
                   AND r."restoreReason" = 'stripe_async_payment_failed'
                   THEN 'delayed_failure'
                 WHEN r."stripeSessionId" ~ '[^[:space:]]'
                   AND r."restoreReason" IN ('stripe_session_expired','buyer_confirmed_session_expired',
                     'seller_confirmed_session_expired','stale_stripe_session_unpaid')
                   THEN 'expired'
                 ELSE 'other_release'
               END
             WHEN o.id IS NULL AND r.status IN ('RESERVED','SESSION_CREATED') THEN 'open'
           END AS bucket
    FROM public."CheckoutStockReservation" r
    LEFT JOIN public."Order" o ON o."stripeSessionId" = r."stripeSessionId"
    WHERE r."createdAt" >= this_monday - interval '14 days' AND r."createdAt" < this_monday
  ), shipping AS MATERIALIZED (
    -- Payment week is independent of reservation week. Use integer cents
    -- and widen before multiplication, including on legacy high-value rows.
    SELECT pg_catalog.date_trunc('week', o."paidAt") AS started,
           o."buyerId" AS buyer, o."sellerProfileId" AS shop,
           CASE
             WHEN o."fulfillmentMethod" = 'PICKUP' AND o."shippingAmountCents" = 0 THEN 'pickup'
             WHEN o."fulfillmentMethod" IS DISTINCT FROM 'SHIPPING' THEN NULL
             WHEN o."shippingAmountCents" = 0 THEN 'free'
             WHEN o."shippingAmountCents"::bigint * 10 < o."itemsSubtotalCents" THEN 'low'
             WHEN o."shippingAmountCents"::bigint * 4 < o."itemsSubtotalCents" THEN 'medium'
             ELSE 'high'
           END AS bucket
    FROM public."Order" o
    WHERE o."paidAt" >= sales_end - interval '84 days' AND o."paidAt" < this_monday
      AND o."buyerDataPurgedAt" IS NULL
      AND o."stripeSessionId" ~ '[^[:space:]]' AND pg_catalog.lower(o.currency) = 'usd'
      AND o."itemsSubtotalCents" > 0 AND o."shippingAmountCents" >= 0 AND o."taxAmountCents" >= 0
      AND (NOT o."giftWrapping" OR o."giftWrappingPriceCents" IS NOT NULL)
      AND (o."giftWrapping" OR COALESCE(o."giftWrappingPriceCents",0) = 0)
      AND COALESCE(o."giftWrappingPriceCents",0) >= 0
      AND o."chargedTotalCents" = o."itemsSubtotalCents"::bigint + o."shippingAmountCents"
            + o."taxAmountCents" + COALESCE(o."giftWrappingPriceCents",0)
  ), sale_weeks AS MATERIALIZED (
    -- Reuse the validated paid checkout amounts. Keep participants inside SQL.
    SELECT DISTINCT p.started, p.shop, p.buyer
    FROM shipping p
    JOIN public."User" b ON b.id = p.buyer
    JOIN public."SellerProfile" s ON s.id = p.shop
    JOIN public."User" m ON m.id = s."userId"
    WHERE p.bucket IS NOT NULL AND p.started < sales_end
      AND p.buyer ~ '[^[:space:]]' AND p.shop ~ '[^[:space:]]'
      AND b."deletedAt" IS NULL AND m."deletedAt" IS NULL
      AND b.role = 'USER' AND m.role = 'USER' AND b.id <> m.id
  ), participation AS (
    -- Mirror each qualifying sale for the two questions. Keep the roles
    -- separate even when a buyer ID and a shop ID happen to be identical.
    SELECT side, participant, counterpart, started,
           CASE WHEN pg_catalog.bool_or(started >= sales_end - interval '56 days'
                    AND started < sales_end - interval '28 days') OVER person
                THEN 'continued' ELSE 'returned' END AS segment,
           pg_catalog.bool_or(started >= sales_end - interval '28 days') OVER person AS active,
           pg_catalog.min(started) OVER person AS first_week
    FROM sale_weeks
    CROSS JOIN LATERAL (VALUES ('shop', shop, buyer), ('buyer', buyer, shop))
      AS roles(side, participant, counterpart)
    WINDOW person AS (PARTITION BY side, participant)
  ), outcomes AS (
    SELECT side, segment, active, pg_catalog.count(DISTINCT participant) AS n
    FROM participation
    -- A latest-only participant cannot satisfy the baseline condition.
    WHERE first_week < sales_end - interval '28 days'
      AND (started >= sales_end - interval '28 days'
       OR (segment = 'continued' AND started >= sales_end - interval '56 days')
       OR (segment = 'returned' AND started < sales_end - interval '56 days'))
    GROUP BY side, segment, active
    HAVING pg_catalog.count(DISTINCT participant) >= 10
       AND pg_catalog.count(DISTINCT counterpart) FILTER (WHERE started < sales_end - interval '28 days') >= 10
       AND (NOT active OR pg_catalog.count(DISTINCT counterpart)
            FILTER (WHERE started >= sales_end - interval '28 days') >= 10)
  ), pairs AS (
    SELECT side, segment, pg_catalog.jsonb_object_agg(
      CASE WHEN NOT active THEN 'quiet' WHEN side = 'shop' THEN 'sold' ELSE 'bought' END, n) AS counts
    FROM outcomes GROUP BY side, segment HAVING pg_catalog.count(*) = 2
  ), deadlines AS (
    -- Group by deadline, not when a maker acted. A missed deadline with
    -- no action yet belongs in the denominator. A terminal status without
    -- its timestamp is unknown, not evidence that the maker missed it.
    SELECT pg_catalog.date_trunc('week', o."processingDeadline") AS started,
           o."buyerId" AS buyer, o."sellerProfileId" AS shop,
           CASE WHEN o."fulfillmentMethod" = 'SHIPPING' THEN 'shipping' ELSE 'pickup' END AS method,
           CASE
             WHEN action.marked IS NULL AND o."fulfillmentStatus" = 'PENDING' THEN 'missed'
             WHEN action.marked BETWEEN o."paidAt" AND o."processingDeadline" THEN 'met'
             WHEN action.marked > o."processingDeadline" AND action.marked <= cutoff THEN 'missed'
           END AS bucket
    FROM public."Order" o
    CROSS JOIN LATERAL (
      SELECT CASE WHEN o."fulfillmentMethod" = 'SHIPPING' THEN o."shippedAt" ELSE o."pickupReadyAt" END AS marked
    ) AS action
    WHERE o."processingDeadline" >= this_monday - interval '84 days'
      AND o."processingDeadline" < this_monday
      -- Indexable paidAt bound, including the longest supported lead time.
      AND o."paidAt" >= this_monday - interval '449 days' AND o."paidAt" < this_monday
      AND o."processingDeadline" > o."paidAt"
      AND o."processingDeadline" <= o."paidAt" + interval '365 days'
      AND o."stripeSessionId" ~ '[^[:space:]]' AND o."buyerDataPurgedAt" IS NULL
      AND o."sellerRefundId" IS NULL AND o."sellerRefundAmountCents" IS NULL
      AND o."sellerRefundLockedAt" IS NULL AND o."refundClaimId" IS NULL
      AND o."blockedCheckoutRefundRequiredAt" IS NULL AND o."sellerDeauthorizedAt" IS NULL
      AND NOT o."paymentRefundBlocked" AND NOT o."paymentOpenDisputeBlocked"
      AND NOT o."paymentConversionDisputeBlocked"
      AND ((o."fulfillmentMethod" = 'SHIPPING' AND o."fulfillmentStatus" IN ('PENDING','SHIPPED','DELIVERED')
            AND o."pickupReadyAt" IS NULL AND o."pickedUpAt" IS NULL)
        OR (o."fulfillmentMethod" = 'PICKUP' AND o."fulfillmentStatus" IN ('PENDING','READY_FOR_PICKUP','PICKED_UP')
            AND o."shippedAt" IS NULL AND o."deliveredAt" IS NULL))
      AND (o."fulfillmentStatus" <> 'PENDING' OR
           (action.marked IS NULL AND o."pickedUpAt" IS NULL AND o."deliveredAt" IS NULL))
  ), delivered AS (
    -- The order key is unique on CaseOpenApplication. A Case alone can be
    -- created by a payment event. Keep refunds and later resolutions in scope.
    SELECT pg_catalog.date_trunc('week', o."deliveredAt") AS started,
           o."buyerId" AS buyer, o."sellerProfileId" AS shop,
           CASE WHEN a."createdAt" BETWEEN o."paidAt" AND o."deliveredAt" + interval '30 days'
                THEN 'opened' ELSE 'without_opening' END AS bucket
    FROM public."Order" o
    LEFT JOIN public."CaseOpenApplication" a ON a."orderId" = o.id
    WHERE o."buyerDataPurgedAt" IS NULL AND o."fulfillmentStatus" = 'DELIVERED'
      AND o."fulfillmentMethod" = 'SHIPPING' AND o."pickedUpAt" IS NULL AND o."pickupReadyAt" IS NULL
      AND o."deliveredAt" >= this_monday - interval '84 days'
      AND o."deliveredAt" < cutoff - interval '30 days'
      AND pg_catalog.date_trunc('week', o."deliveredAt") + interval '37 days' <= cutoff
      AND o."paidAt" <= o."deliveredAt" AND o."stripeSessionId" ~ '[^[:space:]]'
      AND (a."orderId" IS NULL OR (a."buyerUserId" = o."buyerId" AND EXISTS (
        SELECT 1 FROM public."SellerProfile" seller
        WHERE seller.id = o."sellerProfileId" AND seller."userId" = a."sellerUserId"
      )))
  ), cells AS (
    -- No marginal totals. A busy shop or repeat buyer cannot satisfy
    -- either minimum alone. Skip rows detached during account cleanup.
    SELECT started, series, bucket, pg_catalog.count(*) AS n
    FROM (
      SELECT 'reservation' AS series, * FROM reservations
      UNION ALL
      SELECT 'delivery', * FROM shipping WHERE started >= this_monday - interval '84 days'
      UNION ALL
      SELECT method, started, buyer, shop, bucket FROM deadlines
      UNION ALL
      SELECT 'cases', * FROM delivered
    ) events
    -- Account deletion can leave foreign keys on retained business records.
    JOIN public."User" b ON b.id = events.buyer AND b."deletedAt" IS NULL
    JOIN public."SellerProfile" s ON s.id = events.shop
    JOIN public."User" maker ON maker.id = s."userId" AND maker."deletedAt" IS NULL
    WHERE bucket IS NOT NULL AND buyer ~ '[^[:space:]]' AND shop ~ '[^[:space:]]'
    GROUP BY started, series, bucket
    HAVING pg_catalog.count(DISTINCT buyer) >= 10 AND pg_catalog.count(DISTINCT shop) >= 10
  ), paired_outcomes AS (
    -- Only publish a rate when BOTH sides cleared the independent
    -- buyer and shop thresholds. No combined total across methods.
    SELECT started, series, pg_catalog.jsonb_object_agg(bucket, n) AS counts
    FROM cells WHERE series IN ('shipping', 'pickup', 'cases')
    GROUP BY started, series HAVING pg_catalog.count(*) = 2
  ), readiness AS (
    SELECT started, pg_catalog.jsonb_object_agg(series, counts) AS results
    FROM paired_outcomes WHERE series IN ('shipping', 'pickup') GROUP BY started
  ), checkout AS (
    SELECT started,
           pg_catalog.jsonb_object_agg(bucket, n) FILTER (WHERE series = 'reservation') AS outcomes,
           pg_catalog.jsonb_object_agg(bucket, n) FILTER (WHERE series = 'delivery') AS bands
    FROM cells GROUP BY started
  ), requests AS (
    -- Include closed requests too. Selecting only today's open board would
    -- lose quick matches. Keep the request as the unit even with many makers.
    SELECT pg_catalog.date_trunc('week', r."createdAt") AS started,
           r."buyerId" AS buyer, first_interest.shop
      FROM public."CommissionRequest" r
      JOIN public."User" buyer ON buyer.id = r."buyerId"
      LEFT JOIN LATERAL (
        SELECT i."sellerProfileId" AS shop
          FROM public."CommissionInterest" i
          JOIN public."SellerProfile" shop ON shop.id = i."sellerProfileId"
          JOIN public."User" maker ON maker.id = shop."userId"
         WHERE i."commissionRequestId" = r.id
           AND i."createdAt" >= r."createdAt"
           AND i."createdAt" < r."createdAt" + interval '48 hours'
           AND (r."expiresAt" IS NULL OR i."createdAt" < r."expiresAt")
           AND maker.id <> r."buyerId" AND maker.role = 'USER'
           AND maker."deletedAt" IS NULL AND NOT maker.banned
         ORDER BY i."createdAt", i.id
         LIMIT 1
      ) first_interest ON true
     WHERE r."createdAt" >= this_monday - interval '84 days'
       AND r."createdAt" < this_monday
       AND pg_catalog.date_trunc('week', r."createdAt") + interval '9 days' <= cutoff
       AND r."buyerAccountActive" AND buyer."deletedAt" IS NULL
       AND buyer.role = 'USER' AND NOT buyer.banned
  ), commission_weeks AS (
    SELECT started, pg_catalog.jsonb_build_object(
             'requests', pg_catalog.count(*), 'with_interest', pg_catalog.count(shop)
           ) AS counts
      FROM requests GROUP BY started
    HAVING pg_catalog.count(DISTINCT buyer) FILTER (WHERE shop IS NULL) >= 10
       AND pg_catalog.count(DISTINCT buyer) FILTER (WHERE shop IS NOT NULL) >= 10
       AND pg_catalog.count(DISTINCT shop) >= 10
  ), recent_accounts AS (
    -- Local creation time can lag identity-provider signup. Retain the same
    -- account population for the registration and repeat-payment checks.
    SELECT b.id, b."createdAt" AS joined, pg_catalog.date_trunc('week', b."createdAt") AS started
    FROM public."User" b
    WHERE b."createdAt" >= this_monday - interval '84 days'
      AND b."createdAt" < this_monday
      AND b."deletedAt" IS NULL AND b.role = 'USER'
  ), registrations AS (
    SELECT started, pg_catalog.count(*) AS n
    FROM recent_accounts GROUP BY started
    HAVING pg_catalog.count(*) >= 10
  ), early_orders AS (
    -- Bound both the registration and payment windows. A cart can produce
    -- multiple orders. Measure time between payments, never infer visits.
    SELECT b.started, b.id AS buyer, b.joined, o."paidAt" AS paid_at,
           o."buyerDataPurgedAt" IS NULL AND maker.id IS NOT NULL
             AND maker."deletedAt" IS NULL AS eligible,
           pg_catalog.first_value(o."paidAt") OVER first_order AS first_at,
           pg_catalog.first_value(o."sellerProfileId") OVER first_order AS first_shop
    FROM public."Order" o
    JOIN recent_accounts b ON b.id = o."buyerId"
    LEFT JOIN public."SellerProfile" s ON s.id = o."sellerProfileId"
    LEFT JOIN public."User" maker ON maker.id = s."userId"
    WHERE b.started + interval '37 days' <= cutoff
      AND o."paidAt" >= this_monday - interval '84 days' AND o."paidAt" < cutoff
      AND o."paidAt" >= b.joined AND o."paidAt" < b.joined +
        CASE WHEN b.started + interval '67 days' <= cutoff THEN interval '60 days' ELSE interval '30 days' END
      AND o."stripeSessionId" ~ '[^[:space:]]'
    WINDOW first_order AS (PARTITION BY b.id ORDER BY o."paidAt", o.id)
  ), buyers AS (
    SELECT started, buyer, first_shop,
           pg_catalog.bool_and(eligible) AS followup_intact,
           pg_catalog.bool_or(paid_at >= first_at + interval '24 hours') AS again
    FROM early_orders
    WHERE first_at < joined + interval '30 days' AND paid_at < first_at + interval '30 days'
    GROUP BY started, buyer, first_shop
    -- Keep the denominator fixed to the first window. Never move a scrubbed
    -- first payment forward or count an incomplete follow-up as no return.
    HAVING pg_catalog.bool_and(eligible) FILTER (WHERE paid_at < joined + interval '30 days')
  ), repeat_payments AS (
    SELECT started, pg_catalog.count(*) AS payers, pg_catalog.jsonb_build_object(
      'paid', pg_catalog.count(*),
      'again', CASE WHEN started + interval '67 days' <= cutoff
                     AND pg_catalog.bool_and(followup_intact)
                     AND pg_catalog.count(DISTINCT first_shop) FILTER (WHERE again) >= 10
                     AND pg_catalog.count(DISTINCT first_shop) FILTER (WHERE NOT again) >= 10
                    THEN pg_catalog.count(*) FILTER (WHERE again) END
    ) AS counts
    FROM buyers GROUP BY started
    -- One first shop per buyer. The signup complement is checked below.
    HAVING pg_catalog.count(DISTINCT first_shop) >= 10
  )
  SELECT pg_catalog.to_char(w.start_at, 'YYYY-MM-DD'),
         CASE WHEN c.starts >= 10 THEN c.starts::integer END,
         CASE WHEN w.start_at + interval '37 days' <= cutoff
                   AND c.paid >= 10 AND c.starts - c.paid >= 10 THEN c.paid::integer END,
         w.start_at + interval '37 days' <= cutoff,
         c.breakdown, ch.outcomes, ch.bands,
         -- The signup total makes the complement of the payer group inferable.
         CASE WHEN reg.n - rp.payers >= 10 THEN rp.counts END,
         -- The total minus the first week reveals the later group. Only show
         -- the split when all three outcomes clear the same shop threshold.
         CASE WHEN w.start_at + interval '37 days' <= cutoff
                   AND c.early >= 10 AND c.paid - c.early >= 10 AND c.starts - c.paid >= 10
              THEN c.early::integer END,
         -- Only split an already reportable 30-day complement. Withhold
         -- both the additional successes and the residual if either is small.
         CASE WHEN w.start_at + interval '67 days' <= cutoff
                   AND c.paid >= 10 AND c.later >= 10 AND c.starts - c.paid - c.later >= 10
              THEN c.later::integer END, reg.n::integer, ready.results, cw.counts, dc.counts,
         -- Preserve the first week when the difference would disclose a small group.
         CASE WHEN visible.days7 IS NOT NULL OR visible.days30 IS NOT NULL THEN
           pg_catalog.jsonb_build_object('days7', visible.days7, 'days30', visible.days30) END,
         -- Attach the snapshot to the last completed week in the sales period.
         CASE WHEN w.start_at = sales_end - interval '7 days'
              THEN (SELECT pg_catalog.jsonb_object_agg(segment, counts) FROM pairs WHERE side = 'shop') END,
         CASE WHEN w.start_at = sales_end - interval '7 days'
              THEN (SELECT pg_catalog.jsonb_object_agg(segment, counts) FROM pairs WHERE side = 'buyer') END
    FROM weeks AS w
    LEFT JOIN paired_outcomes dc ON dc.started = w.start_at AND dc.series = 'cases'
    LEFT JOIN readiness ready ON ready.started = w.start_at
    LEFT JOIN commission_weeks cw ON cw.started = w.start_at
    LEFT JOIN registrations reg ON reg.started = w.start_at
    LEFT JOIN cohorts AS c ON c.started = w.start_at
    LEFT JOIN opening_counts oc ON oc.started = w.start_at
    CROSS JOIN LATERAL (SELECT
      CASE WHEN oc.early >= 10 AND c.starts - oc.early >= 10 THEN oc.early END AS days7,
      CASE WHEN w.start_at + interval '37 days' <= cutoff
             AND oc.reached >= 10 AND c.starts - oc.reached >= 10
             AND (oc.early < 10 OR oc.reached - oc.early >= 10) THEN oc.reached END AS days30
    ) visible
    LEFT JOIN checkout AS ch ON ch.started = w.start_at
    LEFT JOIN repeat_payments rp ON rp.started = w.start_at
   ORDER BY w.start_at DESC;
END;
$summary$;

REVOKE ALL ON FUNCTION public.grainline_staff_marketplace_summary(text)
  FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_staff_marketplace_summary(text)
  TO grainline_staff_read_runtime;
COMMIT;
