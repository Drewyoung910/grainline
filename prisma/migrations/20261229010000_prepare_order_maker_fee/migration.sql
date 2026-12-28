-- #248. Makers pay 5% plus the exact Stripe card and tax cost of each order.
-- Compatible preparation. The live app ignores these rows, and orders whose
-- checkout predates the fee terms finish as NOT_APPLICABLE without a charge.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
     WHERE p.oid = 'public.grainline_seller_refund_record(text,text,bigint,text,text,text,integer)'::regprocedure
       AND p.proowner = CURRENT_USER::regrole
       AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog']
       AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc,'UTF8')),'hex')
           = '2f1f84d731b8bdc7dfad52944d8fe13591560ea6fb2d7b788fc837a9aaed67d4'
  ) THEN
    RAISE EXCEPTION 'Unexpected seller refund record predecessor';
  END IF;
END
$check$;

CREATE TABLE public."OrderMakerFee" (
  "orderId" text PRIMARY KEY REFERENCES public."Order"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  status varchar(16) NOT NULL DEFAULT 'PENDING',
  generation bigint NOT NULL DEFAULT 0,
  attempts integer NOT NULL DEFAULT 0,
  currency varchar(3) NOT NULL,
  "cardFeeCents" integer,
  "taxFeeCents" integer,
  -- Set just before the first Stripe request, so its age bounds every retry.
  "quotedAt" timestamp(3),
  "reversalId" varchar(255),
  "lastError" varchar(500),
  "claimedAt" timestamp(3),
  "nextAttemptAt" timestamp(3),
  "resolvedAt" timestamp(3),
  "createdAt" timestamp(3) NOT NULL DEFAULT (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC'),
  CONSTRAINT "OrderMakerFee_status_chk" CHECK (status IN
    ('PENDING','PROCESSING','TAKEN','SKIPPED','NOT_APPLICABLE','MANUAL_REVIEW')),
  CONSTRAINT "OrderMakerFee_money_chk" CHECK (
    ("cardFeeCents" IS NULL) = ("taxFeeCents" IS NULL)
    AND ("cardFeeCents" IS NULL) = ("quotedAt" IS NULL)
    AND ("cardFeeCents" IS NULL OR ("cardFeeCents" > 0 AND "taxFeeCents" >= 0))),
  CONSTRAINT "OrderMakerFee_taken_chk" CHECK (
    (status = 'TAKEN') = ("reversalId" IS NOT NULL)
    AND (status <> 'TAKEN' OR "cardFeeCents" IS NOT NULL)),
  CONSTRAINT "OrderMakerFee_state_chk" CHECK (
    generation >= 0 AND attempts >= 0
    AND (status = 'PROCESSING') = ("claimedAt" IS NOT NULL)
    AND (status = 'PENDING') = ("nextAttemptAt" IS NOT NULL)
    AND (status IN ('PENDING','PROCESSING')) = ("resolvedAt" IS NULL))
);
CREATE UNIQUE INDEX "OrderMakerFee_reversalId_key" ON public."OrderMakerFee" ("reversalId");
CREATE INDEX "OrderMakerFee_status_nextAttemptAt_idx" ON public."OrderMakerFee" (status, "nextAttemptAt");
ALTER TABLE public."OrderMakerFee" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."OrderMakerFee" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."OrderMakerFee" FROM PUBLIC, grainline_app_runtime;

-- Every paid order with a maker transfer is queued with the order itself.
CREATE FUNCTION public.grainline_order_maker_fee_queue()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $grainline_order_maker_fee_queue$
BEGIN
  IF NEW."stripeSessionId" IS NOT NULL AND NEW."stripeTransferId" IS NOT NULL
     AND NEW."stripeChargeId" IS NOT NULL AND NEW."paidAt" IS NOT NULL THEN
    INSERT INTO public."OrderMakerFee" ("orderId", currency, "nextAttemptAt")
    VALUES (NEW.id, pg_catalog.lower(NEW.currency),
      pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')
    ON CONFLICT ("orderId") DO NOTHING;
  END IF;
  RETURN NULL;
END
$grainline_order_maker_fee_queue$;
CREATE TRIGGER "Order_maker_fee_queue"
AFTER INSERT ON public."Order"
FOR EACH ROW EXECUTE FUNCTION public.grainline_order_maker_fee_queue();

-- A refund must know the maker's exact remaining transfer. It cannot start
-- while a fee is being taken, or while a lost Stripe reply leaves that
-- unknown. Amounts are saved before any Stripe request. Both sides hold the Order row lock.
CREATE FUNCTION public.grainline_order_maker_fee_refund_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $grainline_order_maker_fee_refund_guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public."OrderMakerFee" AS fee
              WHERE fee."orderId" = NEW.id AND (fee.status = 'PROCESSING'
                OR (fee.status = 'PENDING' AND fee."cardFeeCents" IS NOT NULL))) THEN
    RAISE EXCEPTION 'Order fees are being recorded; try the refund again shortly'
      USING ERRCODE = 'lock_not_available';
  END IF;
  RETURN NEW;
END
$grainline_order_maker_fee_refund_guard$;
CREATE TRIGGER "Order_maker_fee_refund_guard"
BEFORE UPDATE OF "sellerRefundId", "caseResolutionClaimId" ON public."Order"
FOR EACH ROW WHEN (
  (NEW."sellerRefundId" = 'pending' AND OLD."sellerRefundId" IS DISTINCT FROM 'pending')
  OR (NEW."caseResolutionClaimId" IS NOT NULL AND OLD."caseResolutionClaimId" IS NULL))
EXECUTE FUNCTION public.grainline_order_maker_fee_refund_guard();

CREATE FUNCTION public.grainline_order_maker_fee_taken_cents(p_order_id text)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $grainline_order_maker_fee_taken_cents$
  SELECT COALESCE((SELECT fee."cardFeeCents" + fee."taxFeeCents"
    FROM public."OrderMakerFee" AS fee
   WHERE fee."orderId" = p_order_id AND fee.status = 'TAKEN'), 0)
$grainline_order_maker_fee_taken_cents$;

-- Claim one order. An abandoned claim is taken over after ten minutes. The
-- worker then looks for the earlier Stripe reversal before making another.
CREATE FUNCTION public.grainline_order_maker_fee_claim()
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $grainline_order_maker_fee_claim$
DECLARE
  now_utc timestamp(3) := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';
  source_order public."Order"%ROWTYPE;
  fee public."OrderMakerFee"%ROWTYPE;
  candidate record;
BEGIN
  FOR candidate IN
    SELECT queued."orderId" AS id FROM public."OrderMakerFee" AS queued
     WHERE (queued.status = 'PENDING' AND queued."nextAttemptAt" <= now_utc)
        OR (queued.status = 'PROCESSING' AND queued."claimedAt" <= now_utc - interval '10 minutes')
     ORDER BY COALESCE(queued."nextAttemptAt", queued."claimedAt"), queued."orderId"
     LIMIT 20
  LOOP
    SELECT orders.* INTO source_order FROM public."Order" AS orders
     WHERE orders.id = candidate.id FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    SELECT queued.* INTO fee FROM public."OrderMakerFee" AS queued
     WHERE queued."orderId" = candidate.id FOR UPDATE;
    CONTINUE WHEN NOT (
      (fee.status = 'PENDING' AND fee."nextAttemptAt" <= now_utc)
      OR (fee.status = 'PROCESSING' AND fee."claimedAt" <= now_utc - interval '10 minutes'));

    -- A refund returns the whole transfer, so nothing remains to charge.
    -- Saved amounts mean Stripe may have been asked, so never skip those.
    IF fee."cardFeeCents" IS NULL AND (
         source_order."sellerRefundId" IS NOT NULL
         OR source_order."refundClaimId" IS NOT NULL
         OR source_order."caseResolutionClaimId" IS NOT NULL
         OR source_order."blockedCheckoutRefundRequiredAt" IS NOT NULL
         OR source_order."paymentRefundBlocked") THEN
      UPDATE public."OrderMakerFee" SET status = 'SKIPPED', "nextAttemptAt" = NULL,
        "claimedAt" = NULL, "resolvedAt" = now_utc WHERE "orderId" = fee."orderId";
      CONTINUE;
    END IF;
    UPDATE public."OrderMakerFee" SET status = 'PROCESSING', "claimedAt" = now_utc,
      "nextAttemptAt" = NULL, generation = generation + 1, attempts = attempts + 1
     WHERE "orderId" = fee."orderId" RETURNING * INTO fee;
    RETURN pg_catalog.jsonb_build_object(
      'orderId', source_order.id, 'generation', fee.generation, 'attempts', fee.attempts,
      'sessionId', source_order."stripeSessionId", 'chargeId', source_order."stripeChargeId",
      'transferId', source_order."stripeTransferId", 'currency', fee.currency,
      'chargedTotalCents', source_order."chargedTotalCents",
      'cardFeeCents', fee."cardFeeCents", 'taxFeeCents', fee."taxFeeCents",
      'quoteAgeMs', pg_catalog.floor(EXTRACT(EPOCH FROM
        (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC') - fee."quotedAt") * 1000)::bigint);
  END LOOP;
  RETURN NULL;
END
$grainline_order_maker_fee_claim$;

-- Save the amounts before asking Stripe to move money. Retries reuse them.
CREATE FUNCTION public.grainline_order_maker_fee_quote(
  p_order_id text, p_generation bigint, p_card_fee_cents integer, p_tax_fee_cents integer)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $grainline_order_maker_fee_quote$
DECLARE
  source_order public."Order"%ROWTYPE;
  fee public."OrderMakerFee"%ROWTYPE;
  total bigint;
BEGIN
  IF p_order_id IS NULL OR p_generation IS NULL
     OR p_card_fee_cents IS NULL OR p_card_fee_cents < 1
     OR p_tax_fee_cents IS NULL OR p_tax_fee_cents < 0 THEN
    RAISE EXCEPTION 'Maker fee amounts are invalid' USING ERRCODE = '22023';
  END IF;
  SELECT orders.* INTO source_order FROM public."Order" AS orders
   WHERE orders.id = p_order_id FOR UPDATE;
  SELECT queued.* INTO fee FROM public."OrderMakerFee" AS queued
   WHERE queued."orderId" = p_order_id FOR UPDATE;
  IF fee.status IS DISTINCT FROM 'PROCESSING' OR fee.generation <> p_generation THEN
    RETURN false;
  END IF;
  IF fee."cardFeeCents" IS NOT NULL THEN
    RETURN fee."cardFeeCents" = p_card_fee_cents AND fee."taxFeeCents" = p_tax_fee_cents;
  END IF;
  total := source_order."itemsSubtotalCents"::bigint + source_order."shippingAmountCents"
    + COALESCE(source_order."giftWrappingPriceCents", 0) + source_order."taxAmountCents";
  -- Stripe's dearest card rate stays far below this. Refuse a misread amount.
  IF p_card_fee_cents::bigint + p_tax_fee_cents > total * 12 / 100 + 100 THEN
    RAISE EXCEPTION 'Maker fee exceeds the expected Stripe cost' USING ERRCODE = '22023';
  END IF;
  UPDATE public."OrderMakerFee" SET "cardFeeCents" = p_card_fee_cents,
    "taxFeeCents" = p_tax_fee_cents,
    "quotedAt" = pg_catalog.clock_timestamp() AT TIME ZONE 'UTC' WHERE "orderId" = p_order_id;
  RETURN true;
END
$grainline_order_maker_fee_quote$;

CREATE FUNCTION public.grainline_order_maker_fee_finish(
  p_order_id text, p_generation bigint, p_outcome text, p_reversal_id text, p_error text)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $grainline_order_maker_fee_finish$
DECLARE
  now_utc timestamp(3) := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';
  fee public."OrderMakerFee"%ROWTYPE;
BEGIN
  IF p_order_id IS NULL OR p_generation IS NULL OR p_outcome IS NULL
     OR p_outcome NOT IN ('TAKEN','RETRY','NOT_APPLICABLE','SKIPPED','MANUAL_REVIEW')
     OR (p_outcome = 'TAKEN') <> (p_reversal_id IS NOT NULL)
     OR (p_reversal_id IS NOT NULL AND p_reversal_id !~ '^trr_[A-Za-z0-9]{1,200}$')
     OR pg_catalog.char_length(p_error) > 500 THEN
    RAISE EXCEPTION 'Maker fee result is invalid' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public."Order" AS orders WHERE orders.id = p_order_id FOR UPDATE;
  SELECT queued.* INTO fee FROM public."OrderMakerFee" AS queued
   WHERE queued."orderId" = p_order_id FOR UPDATE;
  IF fee.status = 'TAKEN' AND fee."reversalId" = p_reversal_id THEN RETURN 'TAKEN'; END IF;
  IF fee.status IS DISTINCT FROM 'PROCESSING' OR fee.generation <> p_generation THEN
    RETURN 'STALE';
  END IF;
  UPDATE public."OrderMakerFee" SET
    status = CASE p_outcome WHEN 'RETRY' THEN 'PENDING' ELSE p_outcome END,
    "claimedAt" = NULL, "reversalId" = p_reversal_id, "lastError" = p_error,
    "nextAttemptAt" = CASE WHEN p_outcome = 'RETRY' THEN now_utc + CASE
      WHEN attempts <= 3 OR ("cardFeeCents" IS NOT NULL AND attempts <= 6) THEN interval '10 minutes'
      WHEN "cardFeeCents" IS NOT NULL THEN interval '1 hour'
      WHEN attempts <= 6 THEN interval '2 hours' ELSE interval '24 hours' END END,
    "resolvedAt" = CASE WHEN p_outcome <> 'RETRY' THEN now_utc END
   WHERE "orderId" = p_order_id;
  IF p_outcome = 'MANUAL_REVIEW' THEN
    UPDATE public."Order" SET "reviewNote" = pg_catalog.left(
        COALESCE(NULLIF("reviewNote", '') || E'\n\n', '')
        || 'Stripe fees were not taken from this maker''s payment. No matching reversal was found in Stripe.', 10000)
     WHERE id = p_order_id;
  END IF;
  RETURN p_outcome;
END
$grainline_order_maker_fee_finish$;

-- The maker's own order only.
CREATE FUNCTION public.grainline_order_maker_fee_seller_read(p_actor_user_id text, p_order_id text)
RETURNS TABLE (status text, "platformFeeCents" integer, "cardFeeCents" integer, "taxFeeCents" integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $grainline_order_maker_fee_seller_read$
  SELECT fee.status::text,
         pg_catalog.round(orders."itemsSubtotalCents"::numeric * 0.05)::integer,
         fee."cardFeeCents", fee."taxFeeCents"
    FROM public."OrderMakerFee" AS fee
    JOIN public."Order" AS orders ON orders.id = fee."orderId"
    JOIN public."SellerProfile" AS seller ON seller.id = orders."sellerProfileId"
    JOIN public."User" AS actor ON actor.id = seller."userId"
   WHERE orders.id = p_order_id AND actor.id = p_actor_user_id
     AND NOT actor.banned AND actor."deletedAt" IS NULL
$grainline_order_maker_fee_seller_read$;

-- Same body as 20261015020000, except the expected reversal is the transfer
-- left after any Stripe fee already taken.
CREATE OR REPLACE FUNCTION public.grainline_seller_refund_record(
  p_actor_user_id text,
  p_claim_id text,
  p_claim_generation bigint,
  p_refund_id text,
  p_refund_status text,
  p_transfer_reversal_id text,
  p_transfer_reversal_amount_cents integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_seller_refund_record$
DECLARE
  locked_actor public."User"%ROWTYPE;
  locked_seller public."SellerProfile"%ROWTYPE;
  locked_order public."Order"%ROWTYPE;
  existing_event public."OrderPaymentEvent"%ROWTYPE;
  case_result record;
  stock_restore record;
  transition_at timestamp(3) without time zone;
  event_key text;
  payment_event_id text;
  audit_id text;
  refund_amount integer;
  seller_portion integer;
  original_transfer_amount integer;
  maker_fee_taken integer;
  expected_transfer_reversal boolean;
  requires_manual_transfer_reconciliation boolean;
  requires_manual_follow_up boolean;
  platform_funded_refund_cents integer;
  refund_accounting jsonb;
  event_metadata jsonb;
  review_note text;
  restored_active_listing_count integer := 0;
  reactivated_count integer := 0;
  case_action text := 'no_case';
BEGIN
  IF p_actor_user_id IS NULL
     OR pg_catalog.char_length(pg_catalog.btrim(p_actor_user_id)) NOT BETWEEN 1 AND 191
     OR p_claim_id IS NULL
     OR pg_catalog.char_length(pg_catalog.btrim(p_claim_id)) NOT BETWEEN 1 AND 255
     OR p_claim_generation IS NULL OR p_claim_generation < 1
     OR p_refund_id IS NULL
     OR p_refund_id !~ '^re_[A-Za-z0-9]+$'
     OR pg_catalog.char_length(p_refund_id) > 220
     OR (
       p_refund_status IS NOT NULL
       AND p_refund_status NOT IN ('pending', 'requires_action', 'succeeded')
     )
     OR (
       p_transfer_reversal_id IS NOT NULL
       AND (
         p_transfer_reversal_id !~ '^trr_[A-Za-z0-9]+$'
         OR pg_catalog.char_length(p_transfer_reversal_id) > 220
       )
     )
     OR (
       p_transfer_reversal_amount_cents IS NOT NULL
       AND (
         p_transfer_reversal_amount_cents < 0
         OR p_transfer_reversal_id IS NULL
       )
     ) THEN
    RAISE EXCEPTION 'Seller refund provider evidence is invalid'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Serialize exact retries before checking the local Stripe evidence key.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    824021,
    pg_catalog.hashtext(p_claim_id)
  );
  event_key := 'local:seller_refund_recorded:' || p_refund_id;

  SELECT payment_event.*
    INTO existing_event
    FROM public."OrderPaymentEvent" AS payment_event
   WHERE payment_event."stripeEventId" = event_key
   FOR SHARE;
  IF FOUND THEN
    SELECT orders.*
      INTO locked_order
      FROM public."Order" AS orders
     WHERE orders.id = existing_event."orderId"
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Seller refund replay Order is missing'
        USING ERRCODE = 'foreign_key_violation';
    END IF;

    refund_amount :=
        locked_order."itemsSubtotalCents"
      + locked_order."shippingAmountCents"
      + COALESCE(locked_order."giftWrappingPriceCents", 0)
      + locked_order."taxAmountCents";
    seller_portion :=
        locked_order."itemsSubtotalCents"
      + locked_order."shippingAmountCents"
      + COALESCE(locked_order."giftWrappingPriceCents", 0);
    original_transfer_amount := seller_portion
      - pg_catalog.round(
          locked_order."itemsSubtotalCents"::numeric * 0.05::numeric
        )::integer;
    expected_transfer_reversal :=
      locked_order."stripeTransferId" IS NOT NULL AND seller_portion > 0;
    maker_fee_taken := public.grainline_order_maker_fee_taken_cents(locked_order.id);
    requires_manual_transfer_reconciliation :=
      locked_order."stripeTransferId" IS NULL;
    requires_manual_follow_up :=
      pg_catalog.lower(COALESCE(p_refund_status, ''))
        IN ('pending', 'requires_action');
    platform_funded_refund_cents := CASE
      WHEN p_transfer_reversal_amount_cents IS NOT NULL
        THEN GREATEST(
          0,
          refund_amount - p_transfer_reversal_amount_cents
        )
      WHEN expected_transfer_reversal THEN NULL
      ELSE refund_amount
    END;
    refund_accounting := pg_catalog.jsonb_build_object(
      'buyerRefundAmountCents', refund_amount,
      'chargeAmountCents', refund_amount,
      'originalTransferAmountCents', original_transfer_amount,
      'expectedTransferReversal', expected_transfer_reversal,
      'transferReversalId', p_transfer_reversal_id,
      'transferReversalAmountCents', p_transfer_reversal_amount_cents,
      'platformFundedRefundCents', platform_funded_refund_cents
    );
    event_metadata := pg_catalog.jsonb_build_object(
      'localAction', 'SELLER_REFUND_RECORDED',
      'refundType', 'FULL',
      'refundIds', pg_catalog.jsonb_build_array(p_refund_id),
      'refundStatuses', pg_catalog.jsonb_build_array(p_refund_status),
      'notificationBody',
        'Your maker issued a refund of '
        || pg_catalog.to_char(
          refund_amount::numeric / 100::numeric,
          'FM999999990.00'
        )
        || ' '
        || pg_catalog.upper(locked_order.currency)
        || ' for your order.',
      'refundAccounting', refund_accounting,
      'requiresManualTransferReconciliation',
        requires_manual_transfer_reconciliation,
      'requiresManualFollowUp', requires_manual_follow_up,
      'refundClaimId', p_claim_id,
      'refundClaimGeneration', p_claim_generation::text,
      'refundClaimSource', 'SELLER',
      'refundClaimSourceId', p_actor_user_id,
      'refundClaimSourceGeneration', NULL
    );

    IF NOT EXISTS (
         SELECT 1
           FROM public."SellerProfile" AS replay_seller
          WHERE replay_seller.id = locked_order."sellerProfileId"
            AND replay_seller."userId" = p_actor_user_id
       )
       OR locked_order."sellerRefundId" IS DISTINCT FROM p_refund_id
       OR locked_order."sellerRefundAmountCents" IS DISTINCT FROM refund_amount
       OR locked_order."sellerRefundLockedAt" IS NOT NULL
       OR existing_event."stripeObjectId" IS DISTINCT FROM p_refund_id
       OR existing_event."stripeObjectType" IS DISTINCT FROM 'refund'
       OR existing_event."eventType" IS DISTINCT FROM 'REFUND'
       OR existing_event."amountCents" IS DISTINCT FROM refund_amount
       OR existing_event.currency IS DISTINCT FROM pg_catalog.lower(locked_order.currency)
       OR existing_event.status IS DISTINCT FROM p_refund_status
       OR existing_event.reason IS DISTINCT FROM 'seller_refund'
       OR existing_event.metadata - 'restoredActiveListingCount'
            IS DISTINCT FROM event_metadata
       OR pg_catalog.jsonb_typeof(
            existing_event.metadata->'restoredActiveListingCount'
          ) IS DISTINCT FROM 'number'
       OR (existing_event.metadata->>'restoredActiveListingCount')::integer < 0
       OR (
         expected_transfer_reversal
         AND (
           p_transfer_reversal_id IS NULL
           OR p_transfer_reversal_amount_cents
                IS DISTINCT FROM original_transfer_amount - maker_fee_taken
         )
       )
       OR (
         NOT expected_transfer_reversal
         AND (
           p_transfer_reversal_id IS NOT NULL
           OR p_transfer_reversal_amount_cents IS NOT NULL
         )
       ) THEN
      RAISE EXCEPTION 'Seller refund replay evidence drifted'
        USING ERRCODE = 'unique_violation';
    END IF;

    SELECT application.action
      INTO case_action
      FROM public."CaseSellerRefundApplication" AS application
     WHERE application."paymentEventId" = existing_event.id;
    RETURN pg_catalog.jsonb_build_object(
      'orderId', locked_order.id,
      'buyerUserId', locked_order."buyerId",
      'paymentEventId', existing_event.id,
      'refundId', p_refund_id,
      'refundAmountCents', refund_amount,
      'caseAction', COALESCE(case_action, 'no_case'),
      'restoredActiveListingCount',
        (existing_event.metadata->>'restoredActiveListingCount')::integer,
      'action', 'replay'
    );
  END IF;

  -- Mutable actor posture is required only while creating new evidence. An
  -- exact replay remains available after account-state changes because the
  -- committed event already binds the actor, Order and provider evidence.
  SELECT actor.*
    INTO locked_actor
    FROM public."User" AS actor
   WHERE actor.id = p_actor_user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Seller refund record actor does not exist'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT seller.*
    INTO locked_seller
    FROM public."SellerProfile" AS seller
   WHERE seller."userId" = locked_actor.id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Seller refund record actor has no seller profile'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT orders.*
    INTO locked_order
    FROM public."Order" AS orders
   WHERE orders."refundClaimId" = p_claim_id
     AND orders."refundClaimGeneration" = p_claim_generation
   FOR UPDATE;
  IF NOT FOUND
     OR locked_order."sellerProfileId" IS DISTINCT FROM locked_seller.id
     OR locked_order."sellerRefundId" IS DISTINCT FROM 'pending'
     OR locked_order."refundClaimSource" IS DISTINCT FROM 'SELLER'
     OR locked_order."refundClaimSourceId" IS DISTINCT FROM locked_actor.id
     OR locked_order."refundClaimSourceGeneration" IS NOT NULL
     OR locked_order."refundClaimProviderAuthorizedAt" IS NULL THEN
    RAISE EXCEPTION 'Seller refund record claim is no longer active'
      USING ERRCODE = 'serialization_failure';
  END IF;

  -- Do not weaken ordinary seller finalization. A banned or soft-deleted
  -- seller reaches the first local record only after a current ADMIN has
  -- committed one exact immutable reconciliation for this claim generation.
  IF locked_actor.banned OR locked_actor."deletedAt" IS NOT NULL THEN
    PERFORM 1
      FROM public."OrderRefundReconciliation" AS reconciliation
      JOIN public."User" AS administrator
        ON administrator.id = reconciliation."actorUserId"
     WHERE reconciliation."orderId" = locked_order.id
       AND reconciliation."claimId" = p_claim_id
       AND reconciliation."claimGeneration" = p_claim_generation
       AND reconciliation."claimSource" = 'SELLER'
       AND reconciliation."claimSourceId" = locked_actor.id
       AND reconciliation."claimSourceGeneration" IS NULL
       AND reconciliation."idempotencyScope"
             = locked_order."refundClaimIdempotencyScope"
       AND reconciliation.action IN (
         'RETRY_EXISTING_SCOPE',
         'CONFIRMED_PROVIDER_EFFECT'
       )
       AND administrator.role = 'ADMIN'::public."Role"
       AND NOT administrator.banned
       AND administrator."deletedAt" IS NULL
     FOR SHARE OF reconciliation, administrator;
    IF NOT FOUND THEN
      RAISE EXCEPTION
        'Inactive seller refund lacks exact ADMIN reconciliation'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  refund_amount :=
      locked_order."itemsSubtotalCents"
    + locked_order."shippingAmountCents"
    + COALESCE(locked_order."giftWrappingPriceCents", 0)
    + locked_order."taxAmountCents";
  seller_portion :=
      locked_order."itemsSubtotalCents"
    + locked_order."shippingAmountCents"
    + COALESCE(locked_order."giftWrappingPriceCents", 0);
  IF refund_amount <= 0
     OR p_transfer_reversal_amount_cents > refund_amount THEN
    RAISE EXCEPTION 'Seller refund accounting evidence is invalid'
      USING ERRCODE = 'check_violation';
  END IF;
  original_transfer_amount := seller_portion
    - pg_catalog.round(
        locked_order."itemsSubtotalCents"::numeric * 0.05::numeric
      )::integer;
  expected_transfer_reversal :=
    locked_order."stripeTransferId" IS NOT NULL AND seller_portion > 0;
  maker_fee_taken := public.grainline_order_maker_fee_taken_cents(locked_order.id);
  IF expected_transfer_reversal
     AND (
       p_transfer_reversal_id IS NULL
       OR p_transfer_reversal_amount_cents
            IS DISTINCT FROM original_transfer_amount - maker_fee_taken
     ) THEN
    RAISE EXCEPTION 'Seller refund reversal evidence is missing or mismatched'
      USING ERRCODE = 'check_violation';
  ELSIF NOT expected_transfer_reversal
     AND (
       p_transfer_reversal_id IS NOT NULL
       OR p_transfer_reversal_amount_cents IS NOT NULL
     ) THEN
    RAISE EXCEPTION 'Seller refund has unexpected transfer-reversal evidence'
      USING ERRCODE = 'check_violation';
  END IF;
  requires_manual_transfer_reconciliation :=
    locked_order."stripeTransferId" IS NULL;
  requires_manual_follow_up :=
    pg_catalog.lower(COALESCE(p_refund_status, ''))
      IN ('pending', 'requires_action');
  platform_funded_refund_cents := CASE
    WHEN p_transfer_reversal_amount_cents IS NOT NULL
      THEN GREATEST(
        0,
        refund_amount - p_transfer_reversal_amount_cents
      )
    WHEN expected_transfer_reversal THEN NULL
    ELSE refund_amount
  END;
  refund_accounting := pg_catalog.jsonb_build_object(
    'buyerRefundAmountCents', refund_amount,
    'chargeAmountCents', refund_amount,
    'originalTransferAmountCents', original_transfer_amount,
    'expectedTransferReversal', expected_transfer_reversal,
    'transferReversalId', p_transfer_reversal_id,
    'transferReversalAmountCents', p_transfer_reversal_amount_cents,
    'platformFundedRefundCents', platform_funded_refund_cents
  );
  event_metadata := pg_catalog.jsonb_build_object(
    'localAction', 'SELLER_REFUND_RECORDED',
    'refundType', 'FULL',
    'refundIds', pg_catalog.jsonb_build_array(p_refund_id),
    'refundStatuses', pg_catalog.jsonb_build_array(p_refund_status),
    'notificationBody',
      'Your maker issued a refund of '
      || pg_catalog.to_char(
        refund_amount::numeric / 100::numeric,
        'FM999999990.00'
      )
      || ' '
      || pg_catalog.upper(locked_order.currency)
      || ' for your order.',
    'refundAccounting', refund_accounting,
    'requiresManualTransferReconciliation',
      requires_manual_transfer_reconciliation,
    'requiresManualFollowUp', requires_manual_follow_up,
    'refundClaimId', p_claim_id,
    'refundClaimGeneration', p_claim_generation::text,
    'refundClaimSource', 'SELLER',
    'refundClaimSourceId', p_actor_user_id,
    'refundClaimSourceGeneration', NULL
  );
  transition_at := (
    pg_catalog.clock_timestamp() AT TIME ZONE 'UTC'
  )::timestamp(3);
  review_note := pg_catalog.format(
    'Seller-initiated full refund of %s cents via Stripe refund %s.%s%s',
    refund_amount,
    p_refund_id,
    CASE
      WHEN requires_manual_transfer_reconciliation
        THEN ' Seller transfer reversal requires manual reconciliation.'
      ELSE ''
    END,
    CASE
      WHEN requires_manual_follow_up
        THEN ' Stripe refund status requires manual follow-up.'
      ELSE ''
    END
  );

  IF locked_order."fulfillmentStatus"::text
       NOT IN ('SHIPPED', 'DELIVERED', 'PICKED_UP') THEN
    PERFORM item.id
      FROM public."OrderItem" AS item
     WHERE item."orderId" = locked_order.id
     ORDER BY item.id
     FOR SHARE;
    PERFORM listing.id
      FROM public."Listing" AS listing
     WHERE listing.id IN (
       SELECT item."listingId"
         FROM public."OrderItem" AS item
        WHERE item."orderId" = locked_order.id
     )
     ORDER BY listing.id
     FOR UPDATE;

    FOR stock_restore IN
      SELECT item."listingId" AS listing_id,
             pg_catalog.sum(item.quantity)::integer AS quantity
        FROM public."OrderItem" AS item
        JOIN public."Listing" AS listing
          ON listing.id = item."listingId"
       WHERE item."orderId" = locked_order.id
         AND listing."listingType"::text = 'IN_STOCK'
       GROUP BY item."listingId"
       ORDER BY item."listingId"
    LOOP
      UPDATE public."Listing" AS listing
         SET "stockQuantity" = COALESCE(listing."stockQuantity", 0)
               + stock_restore.quantity,
             "updatedAt" = transition_at
       WHERE listing.id = stock_restore.listing_id
         AND listing."listingType"::text = 'IN_STOCK';

      UPDATE public."Listing" AS listing
         SET status = 'ACTIVE'::public."ListingStatus",
             "updatedAt" = transition_at
       WHERE listing.id = stock_restore.listing_id
         AND listing."listingType"::text = 'IN_STOCK'
         AND listing.status::text = 'SOLD_OUT'
         AND listing."stockQuantity" > 0
         AND NOT listing."isPrivate";
      GET DIAGNOSTICS reactivated_count = ROW_COUNT;
      restored_active_listing_count :=
        restored_active_listing_count + reactivated_count;
    END LOOP;
  END IF;

  event_metadata := event_metadata || pg_catalog.jsonb_build_object(
    'restoredActiveListingCount', restored_active_listing_count
  );

  payment_event_id :=
    'seller-refund-payment:' || pg_catalog.gen_random_uuid()::text;
  INSERT INTO public."OrderPaymentEvent" (
    id,
    "orderId",
    "stripeEventId",
    "stripeObjectId",
    "stripeObjectType",
    "eventType",
    "amountCents",
    currency,
    status,
    reason,
    description,
    metadata,
    "createdAt",
    "updatedAt"
  )
  VALUES (
    payment_event_id,
    locked_order.id,
    event_key,
    p_refund_id,
    'refund',
    'REFUND',
    refund_amount,
    pg_catalog.lower(locked_order.currency),
    p_refund_status,
    'seller_refund',
    review_note,
    event_metadata,
    transition_at,
    transition_at
  );

  UPDATE public."Order" AS orders
     SET "sellerRefundId" = p_refund_id,
         "sellerRefundAmountCents" = refund_amount,
         "sellerRefundLockedAt" = NULL,
         "refundClaimId" = NULL,
         "refundClaimSource" = NULL,
         "refundClaimSourceId" = NULL,
         "refundClaimSourceGeneration" = NULL,
         "refundClaimIdempotencyScope" = NULL,
         "refundClaimProviderAuthorizedAt" = NULL,
         "reviewNeeded" = true,
         "reviewNote" = review_note
   WHERE orders.id = locked_order.id
     AND orders."refundClaimId" = p_claim_id
     AND orders."refundClaimGeneration" = p_claim_generation
     AND orders."sellerRefundId" = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Seller refund record lost its active generation'
      USING ERRCODE = 'serialization_failure';
  END IF;

  SELECT applied.*
    INTO case_result
    FROM public.grainline_case_seller_refund_apply(
      locked_actor.id,
      payment_event_id
    ) AS applied;
  IF NOT FOUND
     OR case_result.action NOT IN ('resolve', 'terminal', 'no_case', 'replay')
     OR case_result."orderId" IS DISTINCT FROM locked_order.id
     OR case_result."paymentEventId" IS DISTINCT FROM payment_event_id THEN
    RAISE EXCEPTION 'Seller refund Case application failed closed'
      USING ERRCODE = 'serialization_failure';
  END IF;
  case_action := case_result.action;

  IF requires_manual_transfer_reconciliation THEN
    PERFORM public.grainline_seller_profile_reconciliation_required_compat(
      locked_seller.id,
      NULL::text,
      'Seller refund used a platform-only Stripe refund; staff must reconcile the seller transfer manually.',
      transition_at
    );
  END IF;

  IF case_action = 'terminal' THEN
    UPDATE public."Order" AS orders
       SET "reviewNote" = review_note
         || ' Case auto-resolution did not update because Case state changed; staff must reconcile it manually.'
     WHERE orders.id = locked_order.id;
  END IF;


  audit_id := 'seller-refund-audit:' || pg_catalog.gen_random_uuid()::text;
  INSERT INTO public."SystemAuditLog" (
    id,
    "actorType",
    "actorId",
    action,
    "targetType",
    "targetId",
    reason,
    metadata,
    "createdAt"
  )
  VALUES (
    audit_id,
    'system',
    locked_actor.id,
    'SELLER_REFUND_RECORDED',
    'ORDER',
    locked_order.id,
    'seller_refund',
    pg_catalog.jsonb_build_object(
      'orderPaymentEventId', payment_event_id,
      'stripeRefundId', p_refund_id,
      'refundIds', pg_catalog.jsonb_build_array(p_refund_id),
      'amountCents', refund_amount,
      'currency', pg_catalog.lower(locked_order.currency),
      'refundAccounting', refund_accounting,
      'refundClaimId', p_claim_id,
      'refundClaimGeneration', p_claim_generation::text,
      'restoredActiveListingCount', restored_active_listing_count
    ),
    transition_at
  );

  RETURN pg_catalog.jsonb_build_object(
    'orderId', locked_order.id,
    'buyerUserId', locked_order."buyerId",
    'paymentEventId', payment_event_id,
    'refundId', p_refund_id,
    'refundAmountCents', refund_amount,
    'caseAction', case_action,
    'restoredActiveListingCount', restored_active_listing_count,
    'action', 'recorded'
  );
END
$grainline_seller_refund_record$;

-- The three helpers stay owner-only. The site gets four fixed operations.
REVOKE ALL ON FUNCTION public.grainline_order_maker_fee_queue() FROM PUBLIC, grainline_app_runtime;
REVOKE ALL ON FUNCTION public.grainline_order_maker_fee_refund_guard() FROM PUBLIC, grainline_app_runtime;
REVOKE ALL ON FUNCTION public.grainline_order_maker_fee_taken_cents(text) FROM PUBLIC, grainline_app_runtime;
REVOKE ALL ON FUNCTION public.grainline_order_maker_fee_claim() FROM PUBLIC, grainline_app_runtime;
REVOKE ALL ON FUNCTION public.grainline_order_maker_fee_quote(text,bigint,integer,integer) FROM PUBLIC, grainline_app_runtime;
REVOKE ALL ON FUNCTION public.grainline_order_maker_fee_finish(text,bigint,text,text,text) FROM PUBLIC, grainline_app_runtime;
REVOKE ALL ON FUNCTION public.grainline_order_maker_fee_seller_read(text,text) FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_maker_fee_claim() TO grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_maker_fee_quote(text,bigint,integer,integer) TO grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_maker_fee_finish(text,bigint,text,text,text) TO grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_maker_fee_seller_read(text,text) TO grainline_app_runtime;
COMMIT;
