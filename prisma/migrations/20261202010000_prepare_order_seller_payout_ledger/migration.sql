-- Delivery-gated connected-account payouts. Checkout continues to use
-- destination charges; this private ledger controls when Grainline may create
-- a payout from the seller's connected balance.

DO $grainline_order_seller_payout_preflight$
BEGIN
  IF pg_catalog.to_regclass('public."OrderSellerPayout"') IS NOT NULL
     OR pg_catalog.to_regclass('public."OrderSellerPayoutAttempt"') IS NOT NULL
     OR pg_catalog.to_regtype('public."OrderSellerPayoutStatus"') IS NOT NULL
     OR pg_catalog.to_regtype('public."OrderSellerPayoutAttemptStatus"') IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'public.grainline_order_seller_payout_eligibility_project()'
        ) IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'public.grainline_order_seller_payout_claim_batch(integer)'
        ) IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'public.grainline_order_seller_payout_finalize(text,bigint,text,text,integer,text)'
        ) IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'public.grainline_order_seller_payout_health_summary()'
        ) IS NOT NULL THEN
    RAISE EXCEPTION 'Order seller payout ledger is not at the clean predecessor';
  END IF;
END
$grainline_order_seller_payout_preflight$;

CREATE TYPE public."OrderSellerPayoutStatus" AS ENUM (
  'ELIGIBLE',
  'CREATING',
  'SUBMITTED',
  'PAID',
  'MANUAL_REVIEW'
);

CREATE TYPE public."OrderSellerPayoutAttemptStatus" AS ENUM (
  'CREATING',
  'SUBMITTED',
  'FAILED',
  'CANCELED',
  'PAID'
);

CREATE TABLE public."OrderSellerPayout" (
  "orderId" text PRIMARY KEY,
  "sellerProfileId" text,
  "stripeTransferId" varchar(255),
  currency varchar(3) NOT NULL,
  "maximumAmountCents" integer NOT NULL,
  "fulfillmentEvidence" varchar(20) NOT NULL,
  status public."OrderSellerPayoutStatus" NOT NULL,
  "claimGeneration" bigint NOT NULL DEFAULT 0,
  "attemptCount" integer NOT NULL DEFAULT 0,
  "eligibleAt" timestamp(3) NOT NULL,
  "lastAttemptAt" timestamp(3),
  "nextAttemptAt" timestamp(3),
  "paidAt" timestamp(3),
  "errorSummary" varchar(500),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderSellerPayout_orderId_fkey"
    FOREIGN KEY ("orderId") REFERENCES public."Order"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "OrderSellerPayout_sellerProfileId_fkey"
    FOREIGN KEY ("sellerProfileId") REFERENCES public."SellerProfile"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "OrderSellerPayout_transfer_check"
    CHECK (
      "stripeTransferId" IS NULL
      OR "stripeTransferId" ~ '^tr_[A-Za-z0-9]+$'
    ),
  CONSTRAINT "OrderSellerPayout_money_check"
    CHECK (
      currency ~ '^[a-z]{3}$'
      AND "maximumAmountCents" >= 0
      AND "claimGeneration" >= 0
      AND "attemptCount" >= 0
    ),
  CONSTRAINT "OrderSellerPayout_fulfillment_check"
    CHECK ("fulfillmentEvidence" IN ('DELIVERED', 'PICKED_UP')),
  CONSTRAINT "OrderSellerPayout_state_check"
    CHECK (
      (
        status IN ('ELIGIBLE', 'CREATING', 'SUBMITTED', 'PAID')
        AND "sellerProfileId" IS NOT NULL
        AND "stripeTransferId" IS NOT NULL
        AND "maximumAmountCents" >= 100
      )
      OR status = 'MANUAL_REVIEW'
    ),
  CONSTRAINT "OrderSellerPayout_paid_check"
    CHECK ((status = 'PAID') = ("paidAt" IS NOT NULL))
);

CREATE TABLE public."OrderSellerPayoutAttempt" (
  id text PRIMARY KEY,
  "orderId" text NOT NULL,
  "claimGeneration" bigint NOT NULL,
  "stripeAccountId" varchar(255) NOT NULL,
  "stripePayoutId" varchar(255),
  "amountCents" integer,
  currency varchar(3) NOT NULL,
  "idempotencyScope" varchar(191) NOT NULL,
  status public."OrderSellerPayoutAttemptStatus" NOT NULL,
  "stripeEventCreatedSeconds" bigint,
  "submittedAt" timestamp(3),
  "paidAt" timestamp(3),
  "failedAt" timestamp(3),
  "canceledAt" timestamp(3),
  "errorSummary" varchar(500),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderSellerPayoutAttempt_orderId_fkey"
    FOREIGN KEY ("orderId") REFERENCES public."OrderSellerPayout"("orderId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "OrderSellerPayoutAttempt_identity_check"
    CHECK (
      id ~ '^order-seller-payout-attempt:[0-9a-f-]{36}$'
      AND "stripeAccountId" ~ '^acct_[A-Za-z0-9]+$'
      AND (
        "stripePayoutId" IS NULL
        OR "stripePayoutId" ~ '^po_[A-Za-z0-9]+$'
      )
      AND "idempotencyScope" ~ '^order-seller-payout:[A-Za-z0-9._:-]+:[0-9]+$'
    ),
  CONSTRAINT "OrderSellerPayoutAttempt_money_check"
    CHECK (
      "claimGeneration" >= 1
      AND currency ~ '^[a-z]{3}$'
      AND ("amountCents" IS NULL OR "amountCents" > 0)
      AND (
        "stripeEventCreatedSeconds" IS NULL
        OR "stripeEventCreatedSeconds" >= 0
      )
    ),
  CONSTRAINT "OrderSellerPayoutAttempt_state_check"
    CHECK (
      (
        status = 'CREATING'
        AND "stripePayoutId" IS NULL
        AND "amountCents" IS NULL
        AND "submittedAt" IS NULL
        AND "paidAt" IS NULL
        AND "failedAt" IS NULL
        AND "canceledAt" IS NULL
      )
      OR (
        status = 'FAILED'
        AND "paidAt" IS NULL
        AND "canceledAt" IS NULL
        AND "failedAt" IS NOT NULL
      )
      OR (
        status = 'SUBMITTED'
        AND "stripePayoutId" IS NOT NULL
        AND "amountCents" IS NOT NULL
        AND "submittedAt" IS NOT NULL
        AND "paidAt" IS NULL
        AND "failedAt" IS NULL
        AND "canceledAt" IS NULL
      )
      OR (
        status = 'PAID'
        AND "stripePayoutId" IS NOT NULL
        AND "amountCents" IS NOT NULL
        AND "submittedAt" IS NOT NULL
        AND "paidAt" IS NOT NULL
        AND "failedAt" IS NULL
        AND "canceledAt" IS NULL
      )
      OR (
        status = 'CANCELED'
        AND "stripePayoutId" IS NOT NULL
        AND "amountCents" IS NOT NULL
        AND "submittedAt" IS NOT NULL
        AND "paidAt" IS NULL
        AND "canceledAt" IS NOT NULL
      )
    )
);

CREATE INDEX "OrderSellerPayout_status_nextAttemptAt_eligibleAt_orderId_idx"
  ON public."OrderSellerPayout"(status, "nextAttemptAt", "eligibleAt", "orderId");
CREATE INDEX "OrderSellerPayout_sellerProfileId_eligibleAt_orderId_idx"
  ON public."OrderSellerPayout"("sellerProfileId", "eligibleAt", "orderId");
CREATE UNIQUE INDEX "OrderSellerPayoutAttempt_orderId_claimGeneration_key"
  ON public."OrderSellerPayoutAttempt"("orderId", "claimGeneration");
CREATE UNIQUE INDEX "OrderSellerPayoutAttempt_stripePayoutId_key"
  ON public."OrderSellerPayoutAttempt"("stripePayoutId")
  WHERE "stripePayoutId" IS NOT NULL;
CREATE UNIQUE INDEX "OrderSellerPayoutAttempt_idempotencyScope_key"
  ON public."OrderSellerPayoutAttempt"("idempotencyScope");
CREATE INDEX "OrderSellerPayoutAttempt_orderId_createdAt_idx"
  ON public."OrderSellerPayoutAttempt"("orderId", "createdAt");
CREATE INDEX "OrderSellerPayoutAttempt_status_updatedAt_idx"
  ON public."OrderSellerPayoutAttempt"(status, "updatedAt");

ALTER TABLE public."OrderSellerPayout" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."OrderSellerPayout" FORCE ROW LEVEL SECURITY;
ALTER TABLE public."OrderSellerPayoutAttempt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."OrderSellerPayoutAttempt" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."OrderSellerPayout", public."OrderSellerPayoutAttempt"
  FROM PUBLIC, grainline_app_runtime;

CREATE FUNCTION public.grainline_order_seller_payout_eligibility_project()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_seller_payout_eligibility_project$
DECLARE
  evidence text;
  maximum_amount integer;
  initial_status public."OrderSellerPayoutStatus";
  initial_error text;
  now_utc timestamp(3) without time zone;
BEGIN
  IF NEW."fulfillmentStatus"::text = 'DELIVERED'
     AND OLD."fulfillmentStatus"::text = 'SHIPPED'
     AND COALESCE(NEW."fulfillmentMethod"::text, 'SHIPPING') = 'SHIPPING' THEN
    evidence := 'DELIVERED';
  ELSIF NEW."fulfillmentStatus"::text = 'PICKED_UP'
     AND OLD."fulfillmentStatus"::text = 'READY_FOR_PICKUP'
     AND NEW."fulfillmentMethod"::text = 'PICKUP' THEN
    evidence := 'PICKED_UP';
  ELSE
    RETURN NEW;
  END IF;

  maximum_amount := COALESCE(NEW."itemsSubtotalCents", 0)
    + COALESCE(NEW."shippingAmountCents", 0)
    + COALESCE(NEW."giftWrappingPriceCents", 0)
    - pg_catalog.round(
        COALESCE(NEW."itemsSubtotalCents", 0)::numeric * 0.05
      )::integer;
  now_utc := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';

  IF NEW."sellerProfileId" IS NULL THEN
    initial_status := 'MANUAL_REVIEW';
    initial_error := 'Delivery is missing its seller profile binding.';
  ELSIF NEW."stripeTransferId" IS NULL
        OR NEW."stripeTransferId" !~ '^tr_[A-Za-z0-9]+$' THEN
    initial_status := 'MANUAL_REVIEW';
    initial_error := 'Delivery is missing its Stripe transfer binding.';
  ELSIF maximum_amount < 100 THEN
    initial_status := 'MANUAL_REVIEW';
    initial_error := 'Delivery has an invalid seller payout maximum.';
  ELSE
    initial_status := 'ELIGIBLE';
    initial_error := NULL;
  END IF;

  INSERT INTO public."OrderSellerPayout" (
    "orderId", "sellerProfileId", "stripeTransferId", currency,
    "maximumAmountCents", "fulfillmentEvidence", status,
    "eligibleAt", "nextAttemptAt", "errorSummary", "createdAt", "updatedAt"
  ) VALUES (
    NEW.id, NEW."sellerProfileId", NEW."stripeTransferId", NEW.currency,
    GREATEST(maximum_amount, 0), evidence, initial_status,
    now_utc, CASE WHEN initial_status = 'ELIGIBLE' THEN now_utc ELSE NULL END,
    initial_error, now_utc, now_utc
  )
  ON CONFLICT ("orderId") DO NOTHING;

  RETURN NEW;
END
$grainline_order_seller_payout_eligibility_project$;

CREATE TRIGGER "OrderSellerPayout_eligibility_project"
AFTER UPDATE OF "fulfillmentStatus" ON public."Order"
FOR EACH ROW
EXECUTE FUNCTION public.grainline_order_seller_payout_eligibility_project();

CREATE FUNCTION public.grainline_order_seller_payout_claim_batch(
  p_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_seller_payout_claim_batch$
DECLARE
  candidate_id text;
  locked_order public."Order"%ROWTYPE;
  payout public."OrderSellerPayout"%ROWTYPE;
  attempt public."OrderSellerPayoutAttempt"%ROWTYPE;
  stripe_account_id text;
  seller_active boolean;
  hold_reason text;
  now_utc timestamp(3) without time zone;
  claimed jsonb := '[]'::jsonb;
  claimed_count integer := 0;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Order seller payout batch input is invalid'
      USING ERRCODE = '22023';
  END IF;
  now_utc := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';

  FOR candidate_id IN
    SELECT source."orderId"
      FROM public."OrderSellerPayout" AS source
     WHERE (
       (source.status = 'ELIGIBLE' AND source."nextAttemptAt" <= now_utc)
       OR
       (source.status = 'CREATING'
         AND source."lastAttemptAt" <= now_utc - interval '30 minutes')
     )
       AND NOT EXISTS (
         SELECT 1
           FROM public."OrderSellerPayout" AS older
          WHERE older."sellerProfileId" = source."sellerProfileId"
            AND older.status <> 'PAID'
            AND (older."eligibleAt", older."orderId")
              < (source."eligibleAt", source."orderId")
       )
     ORDER BY source."eligibleAt", source."orderId"
     LIMIT p_limit * 4
  LOOP
    EXIT WHEN claimed_count >= p_limit;

    SELECT source_order.* INTO locked_order
      FROM public."Order" AS source_order
     WHERE source_order.id = candidate_id
     FOR UPDATE OF source_order;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    SELECT source.* INTO payout
      FROM public."OrderSellerPayout" AS source
     WHERE source."orderId" = candidate_id
     FOR UPDATE OF source;
    IF NOT FOUND OR NOT (
      (payout.status = 'ELIGIBLE' AND payout."nextAttemptAt" <= now_utc)
      OR
      (payout.status = 'CREATING'
        AND payout."lastAttemptAt" <= now_utc - interval '30 minutes')
    ) THEN
      CONTINUE;
    END IF;

    hold_reason := NULL;
    IF locked_order."paidAt" IS NULL THEN
      hold_reason := 'unpaid';
    ELSIF locked_order."fulfillmentStatus"::text NOT IN ('DELIVERED', 'PICKED_UP') THEN
      hold_reason := 'fulfillment_changed';
    ELSIF public.grainline_order_refund_blocks_fulfillment(
      locked_order.id,
      locked_order."sellerRefundId",
      locked_order."sellerRefundLockedAt",
      locked_order."paymentRefundBlocked",
      locked_order."sellerRefundAmountCents",
      COALESCE(
        locked_order."chargedTotalCents",
        COALESCE(locked_order."itemsSubtotalCents", 0)
          + COALESCE(locked_order."shippingAmountCents", 0)
          + COALESCE(locked_order."giftWrappingPriceCents", 0)
          + COALESCE(locked_order."taxAmountCents", 0)
      )
    ) THEN
      hold_reason := 'refund';
    ELSIF locked_order."paymentOpenDisputeBlocked" THEN
      hold_reason := 'open_dispute';
    ELSIF EXISTS (
      SELECT 1 FROM public."Case" AS source_case
       WHERE source_case."orderId" = locked_order.id
         AND source_case.status::text IN (
           'OPEN', 'IN_DISCUSSION', 'PENDING_CLOSE', 'UNDER_REVIEW'
         )
    ) THEN
      hold_reason := 'active_case';
    ELSIF locked_order."labelClawbackStatus" IN ('RETRY_PENDING', 'RETRYING') THEN
      hold_reason := 'label_clawback';
    END IF;

    IF hold_reason IS NOT NULL THEN
      UPDATE public."OrderSellerPayout"
         SET status = CASE WHEN payout.status = 'CREATING'
               THEN 'MANUAL_REVIEW'::public."OrderSellerPayoutStatus"
               ELSE payout.status
             END,
             "nextAttemptAt" = CASE WHEN payout.status = 'CREATING'
               THEN NULL ELSE now_utc + interval '1 hour' END,
             "errorSummary" = CASE WHEN payout.status = 'CREATING'
               THEN 'Ambiguous in-flight payout requires review after hold: '
                 || hold_reason || '.'
               ELSE 'Payout remains held: ' || hold_reason || '.'
             END,
             "updatedAt" = now_utc
       WHERE "orderId" = payout."orderId";
      CONTINUE;
    END IF;

    SELECT seller_private."stripeAccountId",
           (
             seller_user.banned = false
             AND seller_user."deletedAt" IS NULL
           )
      INTO stripe_account_id, seller_active
      FROM public."SellerProfile" AS seller
      JOIN public."User" AS seller_user ON seller_user.id = seller."userId"
      LEFT JOIN public."SellerProfilePrivate" AS seller_private
        ON seller_private."sellerProfileId" = seller.id
       AND seller_private."manualStripeReconciliationNeeded" = false
     WHERE seller.id = payout."sellerProfileId";

    IF locked_order."reviewNeeded"
       OR locked_order."sellerDeauthorizedAt" IS NOT NULL
       OR locked_order."labelClawbackStatus" = 'MANUAL_REVIEW'
       OR NOT COALESCE(seller_active, false)
       OR stripe_account_id IS NULL
       OR stripe_account_id !~ '^acct_[A-Za-z0-9]+$'
       OR locked_order."stripeTransferId" IS DISTINCT FROM payout."stripeTransferId"
       OR locked_order."sellerProfileId" IS DISTINCT FROM payout."sellerProfileId" THEN
      UPDATE public."OrderSellerPayout"
         SET status = 'MANUAL_REVIEW',
             "nextAttemptAt" = NULL,
             "errorSummary" =
               'Payout requires review of seller, transfer, label, or order state.',
             "updatedAt" = now_utc
       WHERE "orderId" = payout."orderId";
      CONTINUE;
    END IF;

    IF payout.status = 'CREATING' THEN
      SELECT source_attempt.* INTO attempt
        FROM public."OrderSellerPayoutAttempt" AS source_attempt
       WHERE source_attempt."orderId" = payout."orderId"
         AND source_attempt."claimGeneration" = payout."claimGeneration"
         AND source_attempt.status = 'CREATING'
       FOR UPDATE OF source_attempt;
      IF NOT FOUND THEN
        UPDATE public."OrderSellerPayout"
           SET status = 'MANUAL_REVIEW',
               "nextAttemptAt" = NULL,
               "errorSummary" = 'Creating payout has no matching attempt ledger row.',
               "updatedAt" = now_utc
         WHERE "orderId" = payout."orderId";
        CONTINUE;
      END IF;
      IF attempt."stripeAccountId" IS DISTINCT FROM stripe_account_id THEN
        UPDATE public."OrderSellerPayout"
           SET status = 'MANUAL_REVIEW',
               "nextAttemptAt" = NULL,
               "errorSummary" =
                 'Ambiguous payout target changed before provider reconciliation.',
               "updatedAt" = now_utc
         WHERE "orderId" = payout."orderId";
        CONTINUE;
      END IF;
      UPDATE public."OrderSellerPayout"
         SET "attemptCount" = "attemptCount" + 1,
             "lastAttemptAt" = now_utc,
             "updatedAt" = now_utc
       WHERE "orderId" = payout."orderId"
      RETURNING * INTO payout;
    ELSE
      UPDATE public."OrderSellerPayout"
         SET status = 'CREATING',
             "claimGeneration" = "claimGeneration" + 1,
             "attemptCount" = "attemptCount" + 1,
             "lastAttemptAt" = now_utc,
             "nextAttemptAt" = NULL,
             "errorSummary" = NULL,
             "updatedAt" = now_utc
       WHERE "orderId" = payout."orderId"
      RETURNING * INTO payout;

      INSERT INTO public."OrderSellerPayoutAttempt" (
        id, "orderId", "claimGeneration", "stripeAccountId", currency,
        "idempotencyScope", status, "createdAt", "updatedAt"
      ) VALUES (
        'order-seller-payout-attempt:' || pg_catalog.gen_random_uuid()::text,
        payout."orderId", payout."claimGeneration", stripe_account_id,
        payout.currency,
        'order-seller-payout:' || payout."orderId" || ':' || payout."claimGeneration",
        'CREATING', now_utc, now_utc
      )
      RETURNING * INTO attempt;
    END IF;

    claimed := claimed || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'attemptId', attempt.id,
        'orderId', payout."orderId",
        'sellerProfileId', payout."sellerProfileId",
        'claimGeneration', payout."claimGeneration",
        'attemptCount', payout."attemptCount",
        'stripeAccountId', attempt."stripeAccountId",
        'stripeTransferId', payout."stripeTransferId",
        'maximumAmountCents', payout."maximumAmountCents",
        'currency', payout.currency,
        'idempotencyScope', attempt."idempotencyScope"
      )
    );
    claimed_count := claimed_count + 1;
  END LOOP;

  RETURN claimed;
END
$grainline_order_seller_payout_claim_batch$;

CREATE FUNCTION public.grainline_order_seller_payout_finalize(
  p_attempt_id text,
  p_claim_generation bigint,
  p_outcome text,
  p_stripe_payout_id text,
  p_amount_cents integer,
  p_error_summary text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_seller_payout_finalize$
DECLARE
  payout public."OrderSellerPayout"%ROWTYPE;
  attempt public."OrderSellerPayoutAttempt"%ROWTYPE;
  now_utc timestamp(3) without time zone;
  bounded_error text;
BEGIN
  IF p_attempt_id IS NULL
     OR p_attempt_id !~ '^order-seller-payout-attempt:[0-9a-f-]{36}$'
     OR p_claim_generation IS NULL OR p_claim_generation < 1
     OR p_outcome NOT IN ('SUBMITTED', 'FAILED')
     OR (
       p_stripe_payout_id IS NOT NULL
       AND p_stripe_payout_id !~ '^po_[A-Za-z0-9]+$'
     )
     OR (p_amount_cents IS NOT NULL AND p_amount_cents <= 0)
     OR (
       p_error_summary IS NOT NULL
       AND pg_catalog.char_length(p_error_summary) > 500
     ) THEN
    RAISE EXCEPTION 'Order seller payout result input is invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT source_payout.* INTO payout
    FROM public."OrderSellerPayout" AS source_payout
    JOIN public."OrderSellerPayoutAttempt" AS source_attempt
      ON source_attempt."orderId" = source_payout."orderId"
   WHERE source_attempt.id = p_attempt_id
   FOR UPDATE OF source_payout;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'conflict', 'reason', 'stale_claim');
  END IF;

  SELECT source.* INTO attempt
    FROM public."OrderSellerPayoutAttempt" AS source
   WHERE source.id = p_attempt_id
   FOR UPDATE OF source;
  IF NOT FOUND
     OR payout.status <> 'CREATING'
     OR attempt.status <> 'CREATING'
     OR payout."claimGeneration" <> p_claim_generation
     OR attempt."claimGeneration" <> p_claim_generation THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'conflict', 'reason', 'stale_claim');
  END IF;
  now_utc := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';

  IF p_outcome = 'FAILED' THEN
    IF p_stripe_payout_id IS NOT NULL OR p_amount_cents IS NOT NULL THEN
      RAISE EXCEPTION 'Failed payout creation cannot include provider success evidence'
        USING ERRCODE = '22023';
    END IF;
    bounded_error := pg_catalog.left(
      pg_catalog.regexp_replace(
        COALESCE(p_error_summary, 'Unknown Stripe payout creation error'),
        '[[:space:]]+', ' ', 'g'
      ),
      500
    );
    UPDATE public."OrderSellerPayoutAttempt"
       SET status = 'FAILED',
           "failedAt" = now_utc,
           "errorSummary" = bounded_error,
           "updatedAt" = now_utc
     WHERE id = attempt.id;
    UPDATE public."OrderSellerPayout"
       SET status = CASE WHEN "attemptCount" >= 5
             THEN 'MANUAL_REVIEW'::public."OrderSellerPayoutStatus"
             ELSE 'ELIGIBLE'::public."OrderSellerPayoutStatus"
           END,
           "nextAttemptAt" = CASE WHEN "attemptCount" >= 5 THEN NULL ELSE
             now_utc + CASE "attemptCount"
               WHEN 1 THEN interval '15 minutes'
               WHEN 2 THEN interval '1 hour'
               WHEN 3 THEN interval '6 hours'
               ELSE interval '24 hours'
             END
           END,
           "errorSummary" = bounded_error,
           "updatedAt" = now_utc
     WHERE "orderId" = payout."orderId"
    RETURNING * INTO payout;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'recorded_failure',
      'attemptId', attempt.id,
      'status', payout.status,
      'nextAttemptAt', payout."nextAttemptAt"
    );
  END IF;

  IF p_stripe_payout_id IS NULL
     OR p_amount_cents IS NULL
     OR p_amount_cents > payout."maximumAmountCents"
     OR p_error_summary IS NOT NULL THEN
    RAISE EXCEPTION 'Submitted payout evidence is invalid'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public."OrderSellerPayoutAttempt"
     SET status = 'SUBMITTED',
         "stripePayoutId" = p_stripe_payout_id,
         "amountCents" = p_amount_cents,
         "submittedAt" = now_utc,
         "errorSummary" = NULL,
         "updatedAt" = now_utc
   WHERE id = attempt.id;
  UPDATE public."OrderSellerPayout"
     SET status = 'SUBMITTED',
         "nextAttemptAt" = NULL,
         "errorSummary" = NULL,
         "updatedAt" = now_utc
   WHERE "orderId" = payout."orderId";

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'submitted',
    'attemptId', attempt.id,
    'orderId', payout."orderId",
    'status', 'SUBMITTED'
  );
END
$grainline_order_seller_payout_finalize$;

CREATE FUNCTION public.grainline_order_seller_payout_health_summary()
RETURNS TABLE (
  overdue_eligible_count bigint,
  stale_creating_count bigint,
  stale_submitted_count bigint,
  manual_review_count bigint
)
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_seller_payout_health_summary$
  SELECT
    pg_catalog.count(*) FILTER (
      WHERE payout.status = 'ELIGIBLE'
        AND payout."nextAttemptAt" <
          (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC') - interval '15 minutes'
    )::bigint,
    pg_catalog.count(*) FILTER (
      WHERE payout.status = 'CREATING'
        AND payout."lastAttemptAt" <
          (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC') - interval '30 minutes'
    )::bigint,
    pg_catalog.count(*) FILTER (
      WHERE payout.status = 'SUBMITTED'
        AND payout."lastAttemptAt" <
          (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC') - interval '7 days'
    )::bigint,
    pg_catalog.count(*) FILTER (WHERE payout.status = 'MANUAL_REVIEW')::bigint
  FROM public."OrderSellerPayout" AS payout;
$grainline_order_seller_payout_health_summary$;

REVOKE ALL ON FUNCTION public.grainline_order_seller_payout_eligibility_project()
  FROM PUBLIC, grainline_app_runtime;
REVOKE ALL ON FUNCTION public.grainline_order_seller_payout_claim_batch(integer)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.grainline_order_seller_payout_finalize(
  text, bigint, text, text, integer, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.grainline_order_seller_payout_health_summary()
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.grainline_order_seller_payout_claim_batch(integer)
  TO grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_seller_payout_finalize(
  text, bigint, text, text, integer, text
) TO grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_seller_payout_health_summary()
  TO grainline_app_runtime;

DO $grainline_order_seller_payout_postflight$
DECLARE
  relation_oid oid;
  expected regprocedure;
BEGIN
  FOREACH relation_oid IN ARRAY ARRAY[
    pg_catalog.to_regclass('public."OrderSellerPayout"')::oid,
    pg_catalog.to_regclass('public."OrderSellerPayoutAttempt"')::oid
  ] LOOP
    IF relation_oid IS NULL
       OR NOT (
         SELECT class.relrowsecurity FROM pg_catalog.pg_class AS class
          WHERE class.oid = relation_oid
       )
       OR NOT (
         SELECT class.relforcerowsecurity FROM pg_catalog.pg_class AS class
          WHERE class.oid = relation_oid
       )
       OR EXISTS (
         SELECT 1 FROM pg_catalog.pg_policy AS policy
          WHERE policy.polrelid = relation_oid
       )
       OR pg_catalog.has_table_privilege(
            'grainline_app_runtime', relation_oid, 'SELECT'
          )
       OR pg_catalog.has_table_privilege(
            'grainline_app_runtime', relation_oid, 'INSERT'
          )
       OR pg_catalog.has_table_privilege(
            'grainline_app_runtime', relation_oid, 'UPDATE'
          )
       OR pg_catalog.has_table_privilege(
            'grainline_app_runtime', relation_oid, 'DELETE'
          ) THEN
      RAISE EXCEPTION 'Order seller payout table posture is invalid: %', relation_oid;
    END IF;
  END LOOP;

  FOREACH expected IN ARRAY ARRAY[
    'public.grainline_order_seller_payout_eligibility_project()'::pg_catalog.regprocedure,
    'public.grainline_order_seller_payout_claim_batch(integer)'::pg_catalog.regprocedure,
    'public.grainline_order_seller_payout_finalize(text,bigint,text,text,integer,text)'::pg_catalog.regprocedure,
    'public.grainline_order_seller_payout_health_summary()'::pg_catalog.regprocedure
  ] LOOP
    IF NOT (
         SELECT routine.prosecdef FROM pg_catalog.pg_proc AS routine
          WHERE routine.oid = expected::oid
       )
       OR (
         SELECT routine.proconfig FROM pg_catalog.pg_proc AS routine
          WHERE routine.oid = expected::oid
       ) IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[]
       OR pg_catalog.has_function_privilege('public', expected::oid, 'EXECUTE')
       OR (
         expected::oid = pg_catalog.to_regprocedure(
           'public.grainline_order_seller_payout_eligibility_project()'
         )::oid
         AND pg_catalog.has_function_privilege(
           'grainline_app_runtime', expected::oid, 'EXECUTE'
         )
       )
       OR (
         expected::oid <> pg_catalog.to_regprocedure(
           'public.grainline_order_seller_payout_eligibility_project()'
         )::oid
         AND NOT pg_catalog.has_function_privilege(
           'grainline_app_runtime', expected::oid, 'EXECUTE'
         )
       ) THEN
      RAISE EXCEPTION 'Order seller payout function posture is invalid: %', expected;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_trigger AS trigger
     WHERE trigger.tgrelid = pg_catalog.to_regclass('public."Order"')
       AND trigger.tgname = 'OrderSellerPayout_eligibility_project'
       AND trigger.tgenabled = 'O'
       AND trigger.tgfoid = pg_catalog.to_regprocedure(
         'public.grainline_order_seller_payout_eligibility_project()'
       )::oid
       AND NOT trigger.tgisinternal
  ) THEN
    RAISE EXCEPTION 'Order seller payout eligibility trigger posture is invalid';
  END IF;
END
$grainline_order_seller_payout_postflight$;
