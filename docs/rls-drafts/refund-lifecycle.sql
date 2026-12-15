-- Disposable PG17 rehearsal only, after refund-observation-order.sql.
-- Preserve the immutable charge ledger and all existing fulfillment guards.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SET LOCAL search_path = pg_catalog;
DO $pre$
BEGIN
  IF current_database() <> 'grainline_ci' OR current_user <> 'ci'
     OR current_setting('grainline.disposable_lab',true) IS DISTINCT FROM 'refund_ordering' THEN
    RAISE EXCEPTION 'Disposable refund rehearsal required';
  END IF;
END
$pre$;

-- No names, order notes, reasons, card data, customer metadata or raw payloads.
-- A receipt can expire independently. Retain the event identity across redelivery.
CREATE TABLE public."RefundObservation" (
  "eventId" text PRIMARY KEY,
  "orderId" text NOT NULL REFERENCES public."Order"(id) ON DELETE RESTRICT,
  "refundId" text NOT NULL,
  "eventType" text NOT NULL CHECK ("eventType" IN ('refund.failed','refund.updated')),
  "eventSeconds" bigint NOT NULL,
  "amountCents" integer NOT NULL CHECK ("amountCents" > 0),
  currency text NOT NULL CHECK (currency ~ '^[a-z]{3}$'),
  status text NOT NULL CHECK (status IN ('failed','canceled','requires_action','pending','succeeded')),
  "recordedAt" timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ON public."RefundObservation" ("orderId","refundId");
CREATE INDEX ON public."RefundObservation" ("refundId");
REVOKE ALL ON public."RefundObservation" FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;
ALTER TABLE public."RefundObservation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."RefundObservation" FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.grainline_order_refund_observe(
  p_event text, p_generation bigint, p_type text, p_seconds bigint, p_refund text,
  p_charge text, p_intent text, p_cents integer, p_currency text, p_status text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $observe$
DECLARE
  lease public."StripeWebhookEvent"%ROWTYPE;
  purchase record;
  previous public."RefundObservation"%ROWTYPE;
  epoch_now bigint := extract(epoch FROM clock_timestamp())::bigint;
  note text;
BEGIN
  IF session_user <> 'grainline_app_runtime'
     OR p_event IS NULL OR p_event !~ '^evt_[A-Za-z0-9]{1,251}$'
     OR p_generation IS NULL OR p_generation < 1
     OR p_type IS NULL OR p_type NOT IN ('refund.failed','refund.updated')
     OR p_seconds IS NULL OR p_seconds NOT BETWEEN epoch_now - 2678400 AND epoch_now + 600
     OR p_refund IS NULL OR p_refund !~ '^re_[A-Za-z0-9]{1,217}$'
     OR p_charge IS NULL OR p_charge !~ '^ch_[A-Za-z0-9]{1,252}$'
     OR p_intent IS NULL OR p_intent !~ '^pi_[A-Za-z0-9]{1,252}$'
     OR p_cents IS NULL OR p_cents < 1 OR p_currency IS NULL OR p_currency !~ '^[a-z]{3}$'
     OR p_status IS NULL OR p_status NOT IN ('failed','canceled','requires_action','pending','succeeded')
     OR (p_type = 'refund.failed' AND p_status <> 'failed') THEN
    RAISE EXCEPTION 'Invalid refund observation' USING ERRCODE='23514';
  END IF;
  SELECT * INTO lease FROM public."StripeWebhookEvent" WHERE id=p_event FOR UPDATE;
  IF NOT FOUND OR lease.type IS DISTINCT FROM p_type OR lease."sourceObjectId" IS DISTINCT FROM p_refund
     OR lease."claimGeneration" <> p_generation OR lease."processedAt" IS NOT NULL
     OR lease."processingStartedAt" IS NULL THEN
    RAISE EXCEPTION 'Refund receipt no longer current' USING ERRCODE='23514';
  END IF;
  PERFORM pg_advisory_xact_lock(913337, hashtext(p_charge));
  PERFORM pg_advisory_xact_lock(913338, hashtext(p_refund));
  SELECT id, "chargedTotalCents"
    INTO purchase FROM public."Order" WHERE "stripeChargeId"=p_charge
      AND "stripePaymentIntentId"=p_intent AND lower(currency)=p_currency AND "paidAt" IS NOT NULL
    FOR UPDATE;
  IF NOT FOUND OR purchase."chargedTotalCents" IS NULL OR p_cents > purchase."chargedTotalCents" THEN
    RAISE EXCEPTION 'Refund payment mismatch' USING ERRCODE='23514';
  END IF;
  SELECT * INTO previous FROM public."RefundObservation" WHERE "eventId"=p_event;
  IF FOUND THEN
    IF (previous."orderId",previous."refundId",previous."eventType",previous."eventSeconds",
        previous."amountCents",previous.currency,previous.status)
       IS DISTINCT FROM (purchase.id,p_refund,p_type,p_seconds,p_cents,p_currency,p_status) THEN
      RAISE EXCEPTION 'Conflicting refund replay' USING ERRCODE='23514';
    END IF;
    RETURN 'replay';
  END IF;
  IF EXISTS (SELECT FROM public."RefundObservation" r WHERE r."refundId"=p_refund
               AND (r."orderId" <> purchase.id OR r."amountCents" <> p_cents))
    OR EXISTS (SELECT FROM public."OrderPaymentEvent" e WHERE e."stripeObjectId"=p_refund
               AND e."eventType"='REFUND' AND (e."orderId" <> purchase.id
                 OR e."amountCents" IS DISTINCT FROM p_cents OR e.currency <> p_currency)) THEN
    RAISE EXCEPTION 'Conflicting refund identity' USING ERRCODE='23514';
  END IF;
  INSERT INTO public."RefundObservation" ("eventId","orderId","refundId","eventType",
    "eventSeconds","amountCents",currency,status)
    VALUES (p_event,purchase.id,p_refund,p_type,p_seconds,p_cents,p_currency,p_status);
  -- A provider update never establishes settlement or authorizes a retry.
  -- Preserve contradictory evidence even if it precedes the first charge notice.
  IF p_status IN ('failed','canceled','requires_action') OR NOT EXISTS (
    SELECT FROM public."OrderPaymentEvent" e WHERE e."orderId"=purchase.id
      AND e."stripeObjectId"=p_refund AND e."eventType"='REFUND'
      AND e.status IS NOT DISTINCT FROM p_status
  ) THEN
    note := 'Stripe refund update (' || p_status || ', ' || p_refund ||
            '). Verify the current refund and any transfer reversals before taking action.';
    UPDATE public."Order" SET "reviewNeeded"=true,
      "reviewNote"=public.grainline_refund_warning("reviewNote",note)
      WHERE id=purchase.id;
  END IF;
  RETURN 'recorded';
END
$observe$;
REVOKE ALL ON FUNCTION public.grainline_order_refund_observe(text,bigint,text,bigint,text,text,text,integer,text,text)
  FROM PUBLIC, grainline_staff_read_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_refund_observe(text,bigint,text,bigint,text,text,text,integer,text,text)
  TO grainline_app_runtime;

-- Commit a stop before any network read. An abandoned check never expires
-- into permission. Only its worker can finish it within the evidence window.
CREATE TABLE public."RefundInspection" (
  "orderId" text NOT NULL REFERENCES public."Order"(id) ON DELETE RESTRICT,
  "claimId" text NOT NULL,
  "recordedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  token uuid DEFAULT gen_random_uuid(),
  -- Lab-only manual acknowledgment retires the original lookup. A late
  -- conflict from that worker must still be able to reopen the review.
  "retiredToken" uuid CHECK ("retiredToken" IS NULL OR token IS NULL),
  -- Each recheck of a known ID gets a fresh key. A crash cannot leave
  -- the first receipt looking like confirmation of this separate read.
  "holdKey" uuid NOT NULL DEFAULT gen_random_uuid(),
  "scopeDigest" bytea NOT NULL,
  -- A second discovery must neither unbind the first ID nor be cleared by its receipt.
  conflicted boolean NOT NULL DEFAULT false CHECK (NOT conflicted OR token IS NULL),
  "refundDigest" text CHECK ("refundDigest" IS NULL OR token IS NULL),
  "recheckStartedAt" timestamptz CHECK ("recheckStartedAt" IS NULL OR "refundDigest" IS NOT NULL),
  PRIMARY KEY ("orderId","claimId"),
  -- Look up a delayed report by claim after the order retires its pointer.
  UNIQUE ("claimId")
);
REVOKE ALL ON public."RefundInspection" FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;
ALTER TABLE public."RefundInspection" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."RefundInspection" FORCE ROW LEVEL SECURITY;

-- A null token is permanent. Reinspection can still find and record an
-- existing refund, but cannot clear a previous worker's hold.
CREATE FUNCTION public.grainline_refund_inspection_begin(p_claim text,p_scope text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $begin$
DECLARE
  target text;
  started uuid;
  previous text;
  escalation uuid;
BEGIN
  IF session_user <> 'grainline_app_runtime' OR p_claim IS NULL OR p_scope IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT o.id INTO STRICT target FROM public."Order" o
  WHERE o."sellerRefundId" IN ('pending','ambiguous_refund_pending_reconciliation')
    AND ((o."refundClaimId"=p_claim AND o."refundClaimIdempotencyScope"=p_scope)
      OR (o."caseResolutionClaimId"=p_claim AND EXISTS (
        SELECT FROM public."CaseResolutionClaim" c
        WHERE c.id=p_claim AND c."orderId"=o.id AND c."idempotencyScope"=p_scope
          AND c.status IN ('PROVIDER_PENDING','RECONCILIATION_REQUIRED','PROVIDER_RECORDED')
      )))
  FOR UPDATE OF o;
  INSERT INTO public."RefundInspection" ("orderId","claimId","scopeDigest")
    VALUES (target,p_claim,sha256(convert_to(p_scope,'UTF8')))
    ON CONFLICT ("orderId","claimId") DO NOTHING RETURNING token INTO started;
  IF NOT FOUND THEN
    -- A second worker may only inspect after the first has lost the ability
    -- to clear this stop. It never gets the first worker's token.
    IF EXISTS (SELECT FROM public."RefundInspection" WHERE "orderId"=target
        AND "claimId"=p_claim AND (
          (token IS NOT NULL AND "recordedAt" > clock_timestamp() - interval '10 minutes')
          OR "recheckStartedAt" > clock_timestamp() - interval '10 minutes'
        )) THEN
      RETURN 'busy';
    END IF;
    -- Only the worker that starts this read can complete it. A later
    -- observer may report conflicts or recover an existing payment, never
    -- clear an interrupted read by presenting the first receipt again.
    UPDATE public."RefundInspection" SET "recheckStartedAt"=clock_timestamp(), "holdKey"=gen_random_uuid()
      WHERE "orderId"=target AND "claimId"=p_claim AND "scopeDigest"=sha256(convert_to(p_scope,'UTF8'))
        AND "refundDigest" IS NOT NULL AND NOT conflicted AND "recheckStartedAt" IS NULL
      RETURNING "refundDigest","holdKey" INTO previous, escalation;
    IF FOUND THEN
      UPDATE public."Order" SET "reviewNeeded"=true WHERE id=target AND NOT "reviewNeeded";
      RETURN 'recheck:' || previous || ':' || escalation::text;
    END IF;
    SELECT "refundDigest", "holdKey" INTO STRICT previous, escalation FROM public."RefundInspection"
      WHERE "orderId"=target AND "claimId"=p_claim AND "scopeDigest"=sha256(convert_to(p_scope,'UTF8'));
    RETURN coalesce('locked:' || previous,'held') || ':' || escalation::text;
  END IF;
  -- Ensure a process death leaves a visible queue entry. Never clear an
  -- unrelated review or change the order's claim clock or staff notes.
  UPDATE public."Order" SET "reviewNeeded"=true WHERE id=target AND NOT "reviewNeeded";
  RETURN started::text;
EXCEPTION WHEN no_data_found THEN
  RETURN NULL;
END
$begin$;

CREATE FUNCTION public.grainline_refund_inspection_finish(p_claim text,p_scope text,p_token uuid,p_conflict boolean,p_discovered text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $finish$
DECLARE
  target text;
BEGIN
  IF session_user <> 'grainline_app_runtime' OR p_conflict IS NULL OR p_token IS NULL THEN
    RETURN false;
  END IF;
  IF p_conflict AND p_discovered IS NOT NULL THEN RETURN false; END IF;
  IF p_conflict OR p_discovered IS NOT NULL THEN
    -- A receipt may have committed and retired the claim during the read.
    -- Serialize receipt, review and completion on the same order. Only
    -- the original digest can end a repeat check after claim retirement.
    SELECT o.id INTO STRICT target FROM public."RefundInspection" i
      JOIN public."Order" o ON o.id=i."orderId"
      WHERE i."claimId"=p_claim AND i."scopeDigest"=sha256(convert_to(p_scope,'UTF8'))
        AND (i.token=p_token OR i."holdKey"=p_token OR (p_conflict AND i."retiredToken"=p_token))
      FOR UPDATE OF o;
    IF p_discovered IS NOT NULL THEN
      IF p_discovered !~ '^re_[a-zA-Z0-9]{1,217}$' THEN RETURN false; END IF;
      UPDATE public."RefundInspection" SET "recheckStartedAt"=NULL
        WHERE "orderId"=target AND "claimId"=p_claim AND "holdKey"=p_token AND NOT conflicted
          AND "recheckStartedAt" > clock_timestamp() - interval '10 minutes'
          AND "refundDigest"=encode(sha256(convert_to(p_claim || ':' || p_discovered,'UTF8')),'hex');
      IF FOUND THEN RETURN true; END IF;
    END IF;
  END IF;
  IF NOT p_conflict THEN
    SELECT o.id INTO STRICT target FROM public."Order" o
    WHERE o."sellerRefundId" IN ('pending','ambiguous_refund_pending_reconciliation')
      AND ((o."refundClaimId"=p_claim AND o."refundClaimIdempotencyScope"=p_scope)
        OR (o."caseResolutionClaimId"=p_claim AND EXISTS (
          SELECT FROM public."CaseResolutionClaim" c
          WHERE c.id=p_claim AND c."orderId"=o.id AND c."idempotencyScope"=p_scope
            AND c.status IN ('PROVIDER_PENDING','RECONCILIATION_REQUIRED','PROVIDER_RECORDED')
        )))
    FOR UPDATE OF o;
  END IF;
  IF p_discovered IS NOT NULL THEN
    UPDATE public."RefundInspection" SET token=NULL,
      "refundDigest"=encode(sha256(convert_to(p_claim || ':' || p_discovered, 'UTF8')), 'hex')
      WHERE "orderId"=target AND "claimId"=p_claim AND token=p_token
        AND "recordedAt" > clock_timestamp() - interval '10 minutes';
    RETURN FOUND;
  END IF;
  IF NOT p_conflict THEN
    DELETE FROM public."RefundInspection"
      WHERE "orderId"=target AND "claimId"=p_claim AND token=p_token
        AND "recordedAt" > clock_timestamp() - interval '10 minutes';
    RETURN FOUND;
  END IF;
  -- Keep the committing key for an idempotent retry after a lost reply.
  -- As a hold key alone it cannot complete or clear the inspection.
  UPDATE public."RefundInspection" SET token=NULL, conflicted=true, "recheckStartedAt"=NULL, "holdKey"=p_token
    WHERE "orderId"=target AND "claimId"=p_claim AND NOT conflicted
      AND (token=p_token OR "retiredToken"=p_token OR ("holdKey"=p_token AND
        (token IS NULL OR "recordedAt" <= clock_timestamp() - interval '10 minutes')));
  IF FOUND THEN
    UPDATE public."Order" SET "reviewNeeded"=true,
      "reviewNote"=public.grainline_refund_warning("reviewNote",
        'Conflicting refund history. Verify the original payment before taking action.')
    WHERE id=target;
    RETURN true;
  END IF;
  -- An acknowledgment may have been lost after committing the hold.
  RETURN EXISTS (SELECT FROM public."RefundInspection"
    WHERE "orderId"=target AND "claimId"=p_claim AND token IS NULL AND conflicted);
EXCEPTION WHEN no_data_found THEN
  RETURN false;
END
$finish$;
REVOKE ALL ON FUNCTION public.grainline_refund_inspection_begin(text,text),
  public.grainline_refund_inspection_finish(text,text,uuid,boolean,text)
  FROM PUBLIC, grainline_staff_read_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_refund_inspection_begin(text,text),
  public.grainline_refund_inspection_finish(text,text,uuid,boolean,text)
  TO grainline_app_runtime;

-- Owner-only. A contradictory success snapshot or one for another refund
-- cannot cancel an exception. Do not promote any payment based on arrival order.
CREATE FUNCTION public.grainline_refund_needs_review(p_order text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $check$
  SELECT EXISTS (SELECT FROM public."RefundInspection" i WHERE i."orderId"=p_order
    AND (i.conflicted OR i."recheckStartedAt" IS NOT NULL OR i."refundDigest" IS NULL OR NOT EXISTS (
      SELECT FROM public."OrderPaymentEvent" e WHERE e."orderId"=p_order
        AND e."eventType"='REFUND'
        AND encode(sha256(convert_to(i."claimId" || ':' || e."stripeObjectId", 'UTF8')), 'hex')=i."refundDigest"
        AND (e.metadata->>'refundClaimId'=i."claimId" OR e.metadata->>'resolutionClaimId'=i."claimId")
    )))
    OR EXISTS (SELECT FROM public."RefundObservation" r
    WHERE r."orderId"=p_order AND (r.status IN ('failed','canceled','requires_action')
      OR NOT EXISTS (SELECT FROM public."OrderPaymentEvent" e
        WHERE e."orderId"=p_order AND e."eventType"='REFUND'
          AND e."stripeObjectId"=r."refundId" AND e."amountCents"=r."amountCents"
          AND e.status=r.status)));
$check$;
REVOKE ALL ON FUNCTION public.grainline_refund_needs_review(text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

-- The same owner-only predicate protects new labels, recording a label
-- already bought, manual shipping, pickup and buyer receipt. It also runs
-- for payouts on completed orders. Preserve those existing decisions.
DO $handoff$
DECLARE
  routine oid := 'public.grainline_order_refund_blocks_fulfillment(text,text,timestamp without time zone,boolean,integer,integer)'::regprocedure;
  prior pg_proc%ROWTYPE;
  definition text;
BEGIN
  SELECT * INTO STRICT prior FROM pg_proc WHERE oid=routine;
  definition := pg_get_functiondef(routine);
  IF prior.proowner <> current_user::regrole OR prior.prosecdef
     OR encode(sha256(convert_to(definition,'UTF8')),'hex') IS DISTINCT FROM
        'bd254ff655776fb54889e3bd3bfdee5a8b7a9db0e83ec25fd9b3984af77ea9bc'
     OR EXISTS (SELECT FROM aclexplode(coalesce(prior.proacl,acldefault('f',prior.proowner))) a
                 WHERE a.grantee <> prior.proowner) THEN
    RAISE EXCEPTION 'Unexpected refund handoff predicate or grants';
  END IF;
  -- The review reader is parallel unsafe. Keep this caller conservative.
  definition := replace(definition, ' PARALLEL SAFE','');
  definition := replace(definition,
    $old$AND blocked_order."blockedCheckoutRefundRequiredAt" IS NOT NULL
         AND blocked_order."blockedCheckoutRefundRecordedAt" IS NULL$old$,
    $new$AND ((blocked_order."blockedCheckoutRefundRequiredAt" IS NOT NULL
               AND blocked_order."blockedCheckoutRefundRecordedAt" IS NULL)
              OR (blocked_order."fulfillmentStatus"::text IN ('PENDING','READY_FOR_PICKUP','SHIPPED')
                  AND public.grainline_refund_needs_review(blocked_order.id)))$new$);
  IF strpos(definition,'public.grainline_refund_needs_review(blocked_order.id)')=0 THEN
    RAISE EXCEPTION 'Missing refund handoff guard';
  END IF;
  EXECUTE definition;
  IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=routine AND proowner=prior.proowner
    AND proacl IS NOT DISTINCT FROM prior.proacl AND proconfig=prior.proconfig
    AND NOT prosecdef AND proparallel='u' AND pg_get_functiondef(routine)=definition) THEN
    RAISE EXCEPTION 'Unexpected refund handoff predicate after update';
  END IF;
END
$handoff$;

DO $readers$
DECLARE
  spec record;
  routine oid;
  before_row pg_proc%ROWTYPE;
  definition text;
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    ('public.grainline_order_payment_buyer_refund_outcomes(text,text[])',
     'f728fe05390a916ae9d03b047f2dc02a58bac98806b92b500bdfaf22229e29bb','buyer'),
    ('public.grainline_order_payment_seller_refund_outcomes(text,text[])',
     'c75141f5f18d9d3d4a70113e8796770c9868cffb24970097d3c054f46c09ac38','seller'),
    ('public.grainline_seller_refund_preflight(text,text)',
     '172be9fbf061568667e5a45e1da8f890a99e70c4608c3878d26f0c63e5cb5206','preflight'),
    ('public.grainline_seller_refund_claim(text,text)',
     '8c82285285d39d7634c95ca77c5f4ed2deaadc16c7217723b34939ba4d49a747','claim'),
    ('public.grainline_order_staff_mark_reviewed(text,text)',
     'c6177aab5cdb875a9cd8d1caea6dd0d172ae2c714fe9c03ec7b555a4f180caf0','staff'),
    ('public.grainline_notification_create_core(text,text,public."NotificationType",text,text,text)',
     'aab9c19101c3d4a258a82a6f0182155f5b03bc1782fd6faf63e86c2866b99bbe','notice'),
    ('public.grainline_order_seller_list_group(text)',
     '73495ea252a0336f924d12eec4a811544118bd8c4b9feb82f01c428be9e57c56','group')
  ) AS sources(signature, fingerprint, kind)
  LOOP
    routine := spec.signature::regprocedure;
    SELECT * INTO STRICT before_row FROM pg_proc WHERE oid=routine;
    definition := pg_get_functiondef(routine);
    IF before_row.proowner <> current_user::regrole OR NOT before_row.prosecdef
       OR before_row.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
       OR encode(sha256(convert_to(definition,'UTF8')),'hex') IS DISTINCT FROM spec.fingerprint THEN
      RAISE EXCEPTION 'Unexpected refund reader %', spec.signature;
    END IF;
    IF spec.kind='staff' THEN
      IF NOT has_function_privilege('grainline_staff_read_runtime', routine, 'EXECUTE')
         OR EXISTS (SELECT FROM aclexplode(coalesce(before_row.proacl,acldefault('f',before_row.proowner))) a
           WHERE a.grantee <> before_row.proowner
             AND (a.grantee <> 'grainline_staff_read_runtime'::regrole OR a.is_grantable)) THEN
        RAISE EXCEPTION 'Unexpected staff review grants';
      END IF;
      CONTINUE;
    ELSIF spec.kind='notice' THEN
      -- The core derives persistent copy itself. Neither the caller's text
      -- nor the immutable payment metadata is the current refund outcome.
      IF EXISTS (SELECT FROM aclexplode(coalesce(before_row.proacl,acldefault('f',before_row.proowner))) a
          WHERE a.grantee <> before_row.proowner) THEN
        RAISE EXCEPTION 'Unexpected notification core grants';
      END IF;
      definition := replace(definition, 'Full refund issued', 'Full refund approved');
      definition := replace(definition, 'Partial refund issued', 'Partial refund approved');
      definition := replace(definition, 'A full refund has been issued to your original payment method.',
        'Grainline approved a full refund. Check your order for the payment status.');
      definition := replace(definition, 'A partial refund has been issued to your original payment method.',
        'Grainline approved a partial refund. Check your order for the payment status.');
      definition := replace(definition, 'A partial refund of ', 'Grainline approved a partial refund of ');
      definition := replace(definition, ' has been issued to your original payment method.',
        '. Check your order for the payment status.');
      definition := replace(definition, $title$THEN 'Refund from maker'$title$,
        $title$THEN CASE WHEN source_payment.status = 'succeeded' THEN 'Refund from maker' ELSE 'Refund submitted' END$title$);
      definition := replace(definition, $title$THEN 'Payment refunded'$title$,
        $title$THEN CASE WHEN source_payment.status = 'succeeded' THEN 'Payment refunded' ELSE 'Refund submitted' END$title$);
      definition := replace(definition, $body$THEN pg_catalog.left(source_payment.metadata ->> 'notificationBody', 1000)$body$,
        $body$THEN CASE WHEN source_payment.status = 'succeeded'
            THEN pg_catalog.left(source_payment.metadata ->> 'notificationBody', 1000)
            ELSE 'Your refund is awaiting confirmation. Check your order for updates.' END$body$);
      definition := replace(definition, $body$THEN 'This payment was refunded because the checkout was no longer eligible to complete.'$body$,
        $body$THEN CASE WHEN source_payment.status = 'succeeded'
            THEN 'This payment was refunded because the checkout was no longer eligible to complete.'
            ELSE 'We could not complete this order. Your full refund is awaiting confirmation.' END$body$);
    ELSIF spec.kind='preflight' THEN
      -- After ownership and the row lock, before any legacy lock cleanup.
      definition := replace(definition,'  -- This is the exact predecessor cleanup',
        $guard$  IF public.grainline_refund_needs_review(locked_order.id) THEN
    RETURN 'AMBIGUOUS';
  END IF;

  -- This is the exact predecessor cleanup$guard$);
      -- Check postage after stale legacy lock cleanup. Preserve the existing
      -- dispute and recorded-refund decisions and the pending discovery path.
      definition := replace(definition,$old$  ELSIF locked_order."labelStatus"::text = 'PURCHASED'$old$,
        $guard$  ELSIF (locked_order."stripeTransferId" IS NOT NULL
        AND (locked_order."labelClawbackGeneration">0 OR locked_order."labelClawbackReversalId" IS NOT NULL))
        OR locked_order."labelStatus"::text = 'PURCHASED'$guard$);
      IF regexp_count(definition,'labelClawbackGeneration') <> 1 THEN
        RAISE EXCEPTION 'Refund postage check missed';
      END IF;
    ELSIF spec.kind='claim' THEN
      -- Repeat at claim time in case a notice raced the preflight.
      definition := replace(definition,$old$  IF locked_order."sellerRefundId" = 'pending'$old$,
        $guard$  IF public.grainline_refund_needs_review(locked_order.id) THEN
    RETURN NULL;
  END IF;

  IF locked_order."sellerRefundId" IS NULL AND locked_order."stripeTransferId" IS NOT NULL
     AND (locked_order."labelClawbackGeneration">0 OR locked_order."labelClawbackReversalId" IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  IF locked_order."sellerRefundId" = 'pending'$guard$);
    ELSIF spec.kind='group' THEN
      definition := replace(definition, 'WHEN total.cents > 0',
        'WHEN total.cents > 0 AND NOT public.grainline_refund_needs_review(o.id)');
    ELSE
      -- Preserve the participant join. Only when no ledger row qualifies
      -- may a notice supply a timestamp and currency. No amount is inferred.
      definition := replace(definition, '  JOIN LATERAL (', '  LEFT JOIN LATERAL (');
      definition := replace(definition,'  ) AS refund ON true',
        $fallback$  ) AS refund ON true
  LEFT JOIN LATERAL (
    SELECT r.currency,r."recordedAt"
    FROM public."RefundObservation" r
    WHERE r."orderId"=source_order.id AND refund."createdAt" IS NULL
    ORDER BY r."recordedAt" DESC,r."eventId" DESC LIMIT 1
  ) AS notice ON true
  WHERE refund."createdAt" IS NOT NULL OR
    (notice."recordedAt" IS NOT NULL AND public.grainline_refund_needs_review(source_order.id))$fallback$);
      definition := replace(definition,'refund.currency::text,','coalesce(refund.currency::text,notice.currency),');
      definition := replace(definition,'(refund."createdAt" AT TIME ZONE ''UTC'')',
        'coalesce(refund."createdAt" AT TIME ZONE ''UTC'',notice."recordedAt")');
      definition := replace(definition,'refund.status::text,',
        'CASE WHEN public.grainline_refund_needs_review(source_order.id)
          THEN ''needs_review'' ELSE refund.status::text END,');
    END IF;
    IF spec.kind IN ('preflight','claim') THEN
      -- The participant view can reconstruct missing subtotals from items.
      -- The claim cannot, so never issue an extras-only refund as a full one.
      definition := replace(definition, 'IF public.grainline_refund_needs_review(locked_order.id) THEN',
        $guard$IF public.grainline_refund_needs_review(locked_order.id)
     OR coalesce(locked_order."itemsSubtotalCents",0) <= 0
     OR (locked_order."chargedTotalCents" IS NOT NULL AND locked_order."chargedTotalCents" IS DISTINCT FROM
       locked_order."itemsSubtotalCents"::bigint + coalesce(locked_order."shippingAmountCents",0)
         + coalesce(locked_order."giftWrappingPriceCents",0) + coalesce(locked_order."taxAmountCents",0)) THEN$guard$);
      IF strpos(definition,'locked_order."chargedTotalCents" IS DISTINCT FROM')=0 THEN
        RAISE EXCEPTION 'Seller amount guard missed %', spec.signature;
      END IF;
    END IF;
    IF definition = pg_get_functiondef(routine) THEN RAISE EXCEPTION 'Reader update missed'; END IF;
    EXECUTE definition;
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=routine AND proowner=before_row.proowner
      AND proacl IS NOT DISTINCT FROM before_row.proacl AND proconfig=before_row.proconfig
      AND prosecdef AND pg_get_functiondef(routine)=definition) THEN
      RAISE EXCEPTION 'Unexpected changed reader %', spec.signature;
    END IF;
  END LOOP;
END
$readers$;
-- Pair this boolean with the exact actor/source/generation clock in one
-- statement. Keep historical inspection available even when creation stops.
CREATE FUNCTION public.grainline_refund_create_allowed(p_claim text,p_scope text,p_decision text DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $allow$
  SELECT session_user='grainline_app_runtime' AND EXISTS (
    SELECT FROM public."Order" o
    CROSS JOIN LATERAL (SELECT o."itemsSubtotalCents"::bigint + coalesce(o."shippingAmountCents",0)
      + coalesce(o."giftWrappingPriceCents",0) + coalesce(o."taxAmountCents",0) AS total) amount
    WHERE (o."refundClaimId"=p_claim OR o."caseResolutionClaimId"=p_claim)
      -- Stop new provider writes, including retries. Keep discovery available.
      AND (o."stripeTransferId" IS NULL OR
        (o."labelClawbackGeneration"=0 AND o."labelClawbackReversalId" IS NULL))
      -- Also protect claims made before the preparation guards.
      AND o."itemsSubtotalCents" > 0
      AND (o."chargedTotalCents" IS NULL OR o."chargedTotalCents" = amount.total)
      AND o."sellerRefundId"='pending' AND o."sellerRefundLockedAt" IS NOT NULL
      AND NOT o."paymentRefundBlocked" AND NOT o."paymentOpenDisputeBlocked"
      AND NOT public.grainline_refund_needs_review(o.id)
      AND (
        (o."refundClaimId"=p_claim AND o."refundClaimIdempotencyScope"=p_scope
          AND p_scope = (CASE o."refundClaimSource" WHEN 'SELLER' THEN 'seller-refund:'
            WHEN 'BLOCKED_CHECKOUT' THEN 'blocked-checkout-refund:' END) || p_claim || ':FULL:' || amount.total::text
          AND o."refundClaimProviderAuthorizedAt" > (statement_timestamp() AT TIME ZONE 'UTC') - interval '23 hours'
          -- A staff decision takes ownership of retries for this generation.
          -- Neither a delayed initial worker nor an expired decision may borrow
          -- the current lock. Discovery still wins, even in the same millisecond.
          AND NOT EXISTS (SELECT FROM public."OrderRefundReconciliation" r
            WHERE r."claimId"=p_claim AND r."claimGeneration"=o."refundClaimGeneration"
              AND (p_decision IS NULL OR r.action <> 'RETRY_EXISTING_SCOPE'))
          AND (p_decision IS NULL OR EXISTS (
            SELECT FROM public."OrderRefundReconciliation" r
            JOIN public."User" actor ON actor.id=r."actorUserId"
            WHERE actor.role='ADMIN' AND NOT actor.banned AND actor."deletedAt" IS NULL
              AND r.id=p_decision AND r."orderId"=o.id AND r."claimId"=p_claim
              AND r."claimGeneration"=o."refundClaimGeneration" AND r."idempotencyScope"=p_scope
              AND r."claimSource"=o."refundClaimSource" AND r."claimSourceId"=o."refundClaimSourceId"
              AND r."claimSourceGeneration" IS NOT DISTINCT FROM o."refundClaimSourceGeneration"
              AND (r."claimSource"='SELLER' OR EXISTS (
                SELECT FROM public."StripeWebhookEvent" e
                WHERE e.id=r."claimSourceId" AND e."claimGeneration"=r."claimSourceGeneration"
                  AND e.type IN ('checkout.session.completed','checkout.session.async_payment_succeeded')
                  AND e."sourceObjectId"=o."stripeSessionId"
                  AND e."processingStartedAt" IS NULL AND e."processedAt" IS NULL
              ))
              AND r.action='RETRY_EXISTING_SCOPE' AND r."createdAt"=o."sellerRefundLockedAt"
              AND r."createdAt" > (statement_timestamp() AT TIME ZONE 'UTC') - interval '15 minutes'
          )))
        OR EXISTS (SELECT FROM public."CaseResolutionClaim" c
          WHERE p_decision IS NULL AND c.id=p_claim AND o."caseResolutionClaimId"=c.id AND c."orderId"=o.id
            AND c."idempotencyScope"=p_scope AND c.status='PROVIDER_PENDING'
            AND c."refundAmountCents" BETWEEN 1 AND amount.total
            AND (c.resolution='REFUND_PARTIAL'
              OR (c.resolution='REFUND_FULL' AND c."refundAmountCents" = amount.total))
            AND c."providerRecoveryAction" IS DISTINCT FROM 'RECORD_DISCOVERED_EFFECT'
            AND c."orderPaymentEventId" IS NULL AND c."providerRecordedAt" IS NULL
            AND c."createdAt" > (statement_timestamp() AT TIME ZONE 'UTC') - interval '23 hours')
      )
  )
$allow$;
REVOKE ALL ON FUNCTION public.grainline_refund_create_allowed(text,text,text)
  FROM PUBLIC, grainline_staff_read_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_refund_create_allowed(text,text,text)
  TO grainline_app_runtime;

-- Keep the existing claim identities, owner and ACLs. Only change the locked
-- preparation and retry/release checks and assignments to a payment review note.
DO $recovery$
DECLARE
  spec record;
  before_row pg_proc%ROWTYPE;
  definition text;
  expression text;
  owner_only boolean;
  n integer;
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    ('grainline_order_refund_reconcile',2,'9db19c253da62da5ded4523df22d192a2fb4c16b3c2bea28b32a5f73f4a435ae'),
    ('grainline_order_refund_claim_mark_ambiguous',1,'a1b96152272410fd793137cfeba3c99a8e8f92f47cae722cc6056001ff420529'),
    ('grainline_seller_refund_record',2,'b0c3ecdd9b06f6b32a34fd8abb8cca1196ff6485f1ef9f146f3c52247eb34645'),
    ('grainline_stripe_checkout_refund_review',1,'6e70c70d653846198ca514e31b5b4b1b67c3bc2c96672019edded91141b13f41'),
    ('grainline_blocked_checkout_refund_claim',0,'487196308c1fec3e473e58ee3a7a47b90adc22e371ff398c89b2dc0499648cc8'),
    ('grainline_blocked_checkout_refund_record_core',1,'9d560d8631fea27825a69991070773b5ae09c064ff1781b505835c0d2be68b03'),
    ('grainline_case_staff_resolution_prepare',1,'6e08abcc291356055e9ddd8c00e0353758c43da70c6c52b22b278a3ea205474d'),
    ('grainline_case_staff_resolution_provider_recover',2,'24a7cfa46a7c761d22152e40b65dac54e85ead55782e5b374ad27922553478c2'),
    ('grainline_case_staff_resolution_finalize',1,'0554f0983d9c873298dc6884e38d87edfce1b3e35bc4438c1547ffb1d5d1d636'),
    ('grainline_case_staff_resolution_recovery_finalize',1,'0ed1673bf9ae01f9b60ccc0d015324f09ad2add8794a7c95f950711642540e45'),
    ('grainline_case_staff_resolution_provider_record',2,'28c5407fdfbf1bf1c7099aaf1769233e7df9223941506248805722f046c3b68f'),
    ('grainline_case_staff_resolution_provider_recovery_record',2,'0f4f8062e7ed9287020ce8f8d2750456f242e38d4fd961556186b11a2773d7e0'),
    ('grainline_case_staff_resolution_provider_recovery_load',1,'764b4e40e9827676e1b2b57f02d88844883199e00ed03d3993cfc55d16c9989a')
  ) AS sources(name, notes, fingerprint)
  LOOP
    owner_only := spec.name IN ('grainline_blocked_checkout_refund_claim','grainline_blocked_checkout_refund_record_core');
    SELECT * INTO STRICT before_row FROM pg_proc
      WHERE pronamespace='public'::regnamespace AND proname=spec.name;
    definition := pg_get_functiondef(before_row.oid);
    IF before_row.proowner <> current_user::regrole OR NOT before_row.prosecdef
       OR before_row.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
       OR encode(sha256(convert_to(definition,'UTF8')),'hex') IS DISTINCT FROM spec.fingerprint
       OR has_function_privilege('grainline_app_runtime', before_row.oid, 'EXECUTE')
          IS DISTINCT FROM (NOT owner_only)
       OR EXISTS (SELECT FROM aclexplode(coalesce(before_row.proacl,acldefault('f',before_row.proowner))) a
         WHERE a.grantee <> before_row.proowner
           AND (owner_only OR a.grantee <> 'grainline_app_runtime'::regrole OR a.is_grantable)) THEN
      RAISE EXCEPTION 'Unexpected recovery routine %', spec.name;
    END IF;
    IF spec.name='grainline_stripe_checkout_refund_review' THEN
      -- Retain the signed event and held-order checks. Append only the new
      -- explanation, never the derived prefix or a clipped prior warning.
      definition := replace(definition, '  UPDATE public."Order" AS target',
        $guard$  IF outcome='state_changed' AND (
    coalesce(source_order."itemsSubtotalCents",0) <= 0 OR
    (source_order."chargedTotalCents" IS NOT NULL AND source_order."chargedTotalCents" IS DISTINCT FROM
      source_order."itemsSubtotalCents"::bigint + coalesce(source_order."shippingAmountCents",0)
        + coalesce(source_order."giftWrappingPriceCents",0) + coalesce(source_order."taxAmountCents",0))
  ) THEN
    source_note := 'Automatic refund paused. The order amounts need review against the original payment.';
  ELSE
    source_note := pg_catalog.btrim(pg_catalog.substr(source_note,pg_catalog.length(source_review_prefix)+1));
  END IF;

  UPDATE public."Order" AS target$guard$);
      definition := replace(definition,'pg_catalog.left(source_note, 10000)',
        'public.grainline_refund_warning(target."reviewNote", source_note)');
      IF strpos(definition,'The order amounts need review')=0 THEN
        RAISE EXCEPTION 'Checkout review explanation missing';
      END IF;
    ELSIF spec.name='grainline_blocked_checkout_refund_claim' THEN
      -- Keep the signed checkout amount check and refuse a conflicting stored charge.
      definition := replace(definition,'  transition_at := (',
        $guard$  IF coalesce(locked_order."itemsSubtotalCents",0) <= 0 OR
     (locked_order."chargedTotalCents" IS NOT NULL AND locked_order."chargedTotalCents" IS DISTINCT FROM claim_amount) THEN
    RETURN NULL;
  END IF;
  transition_at := ($guard$);
      IF strpos(definition,'locked_order."chargedTotalCents" IS DISTINCT FROM claim_amount')=0 THEN
        RAISE EXCEPTION 'Blocked checkout amount guard missed';
      END IF;
    ELSIF spec.name IN ('grainline_seller_refund_record','grainline_blocked_checkout_refund_record_core') THEN
      -- These writers record the full refund and restore stock together.
      -- Leave an exact prior receipt replay alone. Never book a different
      -- amount under the same claim after the provider returns.
      definition := replace(definition, '  IF refund_amount <= 0',
        $guard$  IF coalesce(locked_order."itemsSubtotalCents",0) <= 0
     OR (locked_order."chargedTotalCents" IS NOT NULL AND locked_order."chargedTotalCents" IS DISTINCT FROM refund_amount)
     OR locked_order."refundClaimIdempotencyScope" IS DISTINCT FROM
        (CASE locked_order."refundClaimSource" WHEN 'SELLER' THEN 'seller-refund:'
         WHEN 'BLOCKED_CHECKOUT' THEN 'blocked-checkout-refund:' END) || p_claim_id || ':FULL:' || refund_amount::text THEN
    RAISE EXCEPTION 'Refund amount requires review' USING ERRCODE='G1301';
  END IF;
  IF refund_amount <= 0$guard$);
      IF regexp_count(definition,'Refund amount requires review')<>1 THEN
        RAISE EXCEPTION 'Refund receipt guard missed %',spec.name;
      END IF;
    ELSIF spec.name='grainline_order_refund_reconcile' THEN
      definition := replace(definition,'  retry_deadline :=',
        $guard$  source_now := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';
  IF provider_inspected_at < source_now - INTERVAL '10 minutes' THEN
    RAISE EXCEPTION 'Order refund reconciliation provider evidence expired' USING ERRCODE='23514';
  END IF;
  IF p_action IS DISTINCT FROM 'CONFIRMED_PROVIDER_EFFECT' AND (
       public.grainline_refund_needs_review(locked_order.id)
       OR coalesce(locked_order."itemsSubtotalCents",0) <= 0
       OR (locked_order."chargedTotalCents" IS NOT NULL AND locked_order."chargedTotalCents" IS DISTINCT FROM claim_amount)
       OR locked_order."paymentRefundBlocked" OR locked_order."paymentOpenDisputeBlocked"
       OR EXISTS (SELECT FROM public."OrderRefundReconciliation" r WHERE r."claimId"=p_claim_id
         AND r."claimGeneration"=p_claim_generation AND r.action='CONFIRMED_PROVIDER_EFFECT')
  ) THEN
    RAISE EXCEPTION 'Existing payment evidence requires review' USING ERRCODE='G1301';
  END IF;
  -- Under the order lock, recheck recent authorizations across actors and
  -- inspection digests. Allow an actual discovery to supersede an empty scan.
  -- Wait out the existing 15-minute refund lock before taking over a retry.
  IF (p_action='RETRY_EXISTING_SCOPE' AND locked_order."sellerRefundId"='pending'
      AND locked_order."sellerRefundLockedAt" >= source_now - INTERVAL '15 minutes')
     OR EXISTS (
       SELECT FROM public."OrderRefundReconciliation" r
       WHERE r."claimId"=p_claim_id AND r."claimGeneration"=p_claim_generation
         AND r."createdAt" >= source_now - INTERVAL '15 minutes'
         AND (p_action <> 'CONFIRMED_PROVIDER_EFFECT' OR r.action='CONFIRMED_PROVIDER_EFFECT')
     ) THEN
    RAISE EXCEPTION 'Recent refund operation requires fresh inspection' USING ERRCODE='G1302';
  END IF;
  retry_deadline :=$guard$);
    ELSIF spec.name='grainline_order_refund_claim_mark_ambiguous' THEN
      -- Legacy callers only know the claim, not which staff decision won.
      -- Staff already set reviewNeeded and the recovery note under this lock.
      definition := replace(definition,'  review_note := CASE p_reason_code',
        $guard$  IF locked_order."sellerRefundId"='pending' AND EXISTS (
    SELECT FROM public."OrderRefundReconciliation" r
    WHERE r."claimId"=p_claim_id AND r."claimGeneration"=p_claim_generation
  ) THEN
    RAISE EXCEPTION 'Staff review already owns this claim' USING ERRCODE='G1302';
  END IF;
  review_note := CASE p_reason_code$guard$);
      IF strpos(definition,'G1302')=0 THEN RAISE EXCEPTION 'Missing staff decision guard'; END IF;
    ELSIF spec.name IN ('grainline_case_staff_resolution_finalize','grainline_case_staff_resolution_recovery_finalize') THEN
      -- The provider receipt is already durable. Hold the Case open before
      -- any stock, message or resolution writes if the amounts disagree.
      definition := replace(definition,'    orders."fulfillmentStatus"',
        $guard$    orders."fulfillmentStatus", orders."chargedTotalCents", orders."itemsSubtotalCents",
    orders."itemsSubtotalCents"::bigint + coalesce(orders."shippingAmountCents",0)
      + coalesce(orders."giftWrappingPriceCents",0) + coalesce(orders."taxAmountCents",0) AS component_total$guard$);
      definition := replace(definition,'  IF locked_claim."orderPaymentEventId" IS NOT NULL THEN',
        $guard$  IF locked_claim.resolution IN ('REFUND_FULL','REFUND_PARTIAL') AND (
    coalesce(locked_order."itemsSubtotalCents",0) <= 0
    OR (locked_order."chargedTotalCents" IS NOT NULL
      AND locked_order."chargedTotalCents" <> locked_order.component_total)
    OR coalesce(locked_claim."refundAmountCents",0) NOT BETWEEN 1 AND locked_order.component_total
    OR (locked_claim.resolution='REFUND_FULL' AND locked_claim."refundAmountCents" <> locked_order.component_total)
  ) THEN
    RAISE EXCEPTION 'Recorded case refund total requires review' USING ERRCODE='G1303';
  END IF;
  IF locked_claim."orderPaymentEventId" IS NOT NULL THEN$guard$);
      IF regexp_count(definition,'G1303') <> 1 OR regexp_count(definition,'AS component_total') <> 1 THEN
        RAISE EXCEPTION 'Unexpected case finalization shape %',spec.name;
      END IF;
      -- This message goes to both participants. Approval alone cannot prove settlement.
      definition := replace(definition, 'Grainline resolved this case with a full refund to the buyer.',
        'Grainline approved a full refund for the buyer. Check the order for payment status.');
      definition := replace(definition, 'Grainline resolved this case with a partial refund to the buyer.',
        'Grainline approved a partial refund for the buyer. Check the order for payment status.');
      IF regexp_count(definition,'Check the order for payment status') <> 2 THEN
        RAISE EXCEPTION 'Unexpected resolution text %',spec.name;
      END IF;
    ELSIF spec.name='grainline_case_staff_resolution_prepare' THEN
      -- Leave existing claims available for discovery and finalization. Only
      -- check new refunds while the order is already locked, before any write.
      definition := replace(definition,'    orders.currency,',
        '    orders.currency, orders."chargedTotalCents",');
      definition := replace(definition,'    IF locked_order."stripePaymentIntentId" IS NULL',
        $guard$    IF coalesce(locked_order."itemsSubtotalCents",0) <= 0
       OR (locked_order."chargedTotalCents" IS NOT NULL
           AND locked_order."chargedTotalCents" <> order_total_cents) THEN
      RAISE EXCEPTION 'Case refund total requires review' USING ERRCODE='G1303';
    END IF;
    IF EXISTS (SELECT FROM public."Order" o WHERE o.id=locked_order.id
        AND o."stripeTransferId" IS NOT NULL
        AND (o."labelClawbackGeneration">0 OR o."labelClawbackReversalId" IS NOT NULL)) THEN
      RAISE EXCEPTION 'Review prior shipping deductions before refund' USING ERRCODE='G1304';
    END IF;
    IF locked_order."stripePaymentIntentId" IS NULL$guard$);
      IF regexp_count(definition,'G1303') <> 1
         OR strpos(definition,'orders."chargedTotalCents"')=0 THEN
        RAISE EXCEPTION 'Unexpected case amount guard shape';
      END IF;
    ELSIF spec.name='grainline_case_staff_resolution_provider_recover' THEN
      definition := replace(definition,'  IF locked_claim."providerRecoveryActorId" IS NOT NULL THEN',
        $guard$  IF p_recovery_action='RETRY_EXISTING_SCOPE' AND (
    public.grainline_refund_needs_review(locked_order.id) OR EXISTS (
      SELECT FROM public."Order" o WHERE o.id=locked_order.id AND o."paymentRefundBlocked"
    )
  ) THEN
    RAISE EXCEPTION 'Existing payment evidence requires review' USING ERRCODE='G1301';
  END IF;
  IF locked_claim."providerRecoveryActorId" IS NOT NULL THEN$guard$);
    END IF;
    IF spec.name IN ('grainline_order_refund_reconcile','grainline_case_staff_resolution_provider_recover')
       AND strpos(definition,'G1301')=0 THEN RAISE EXCEPTION 'Missing guard %',spec.name; END IF;
    -- Current availability alone cannot establish that checkout took stock.
    -- A missing purchase type is unknown. Finish the refund without adding units.
    IF spec.name IN ('grainline_seller_refund_record','grainline_blocked_checkout_refund_record_core') THEN
      definition := replace(definition, 'ON listing.id = item."listingId"',
        $new$ON listing.id = item."listingId"
         AND item."listingSnapshot"->>'listingType' = 'IN_STOCK'$new$);
      IF regexp_count(definition, 'item\."listingSnapshot"->>''listingType''') <> 1 THEN
        RAISE EXCEPTION 'Unexpected refund inventory aggregate %',spec.name;
      END IF;
    ELSIF spec.name='grainline_case_staff_resolution_prepare' THEN
      -- Full refunds carry no stock input. Replay the immutable saved plan,
      -- even if the listing or purchase evidence changed since preparation.
      definition := replace(definition, 'AND item.quantity > 0',
        $new$AND item.quantity > 0
          AND ((p_resolution = 'REFUND_PARTIAL' AND locked_order."caseResolutionClaimId" IS NOT NULL)
               OR item."listingSnapshot"->>'listingType' = 'IN_STOCK')$new$);
      definition := replace(definition,
        $old$OR existing_claim."stockRestorePlan"
            IS DISTINCT FROM stock_restore_plan THEN$old$,
        $new$OR (p_resolution <> 'REFUND_FULL' AND existing_claim."stockRestorePlan"
            IS DISTINCT FROM stock_restore_plan) THEN$new$);
      IF strpos(definition,'IS DISTINCT FROM stock_restore_plan) THEN')=0 THEN
        RAISE EXCEPTION 'Unexpected Case inventory replay guard';
      END IF;
      IF regexp_count(definition, 'item\."listingSnapshot"->>''listingType''') <> 2 THEN
        RAISE EXCEPTION 'Unexpected Case inventory plan';
      END IF;
    ELSIF spec.name IN ('grainline_case_staff_resolution_finalize','grainline_case_staff_resolution_recovery_finalize') THEN
      definition := replace(definition,
        $old$    plan_quantity := (plan_entry->>'quantity')::integer;$old$,
        $new$    plan_quantity := (plan_entry->>'quantity')::integer;
    IF plan_quantity > (
      SELECT COALESCE(pg_catalog.sum(item.quantity), 0)
      FROM public."OrderItem" AS item
      WHERE item."orderId" = locked_order.id AND item."listingId" = plan_listing_id
        AND item."listingSnapshot"->>'listingType' = 'IN_STOCK'
    ) THEN
      skipped_stock_restore_count := skipped_stock_restore_count + 1;
      CONTINUE;
    END IF;$new$);
      IF regexp_count(definition, 'item\."listingSnapshot"->>''listingType''') <> 1 THEN
        RAISE EXCEPTION 'Unexpected Case inventory finalization %',spec.name;
      END IF;
    END IF;
    -- The checkout review uses target, all remaining assignments use orders.
    n := CASE WHEN spec.name='grainline_stripe_checkout_refund_review' THEN 1 ELSE 0 END;
    FOR expression IN SELECT m[1] FROM regexp_matches(definition,
        '"reviewNote" =(.+?)(?=\n +WHERE orders\.id = locked_order\.id)', 'g') m
    LOOP
      n := n + 1;
      definition := replace(definition,'"reviewNote" =' || expression || E'\n',
        '"reviewNote" = public.grainline_refund_warning(orders."reviewNote", ' ||
        CASE WHEN expression LIKE '%Case auto-resolution%' THEN
          substring(expression FROM position('||' IN expression)+2)
        ELSE expression END || E')\n');
    END LOOP;
    IF n<>spec.notes OR regexp_count(definition,'public\.grainline_refund_warning\(')
       <> n THEN
      RAISE EXCEPTION 'Unexpected recovery note shape %',spec.name;
    END IF;
    EXECUTE definition;
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=before_row.oid AND proowner=before_row.proowner
      AND proacl IS NOT DISTINCT FROM before_row.proacl AND proconfig=before_row.proconfig
      AND prosecdef AND pg_get_functiondef(oid)=definition) THEN
      RAISE EXCEPTION 'Changed recovery grants or body %',spec.name;
    END IF;
  END LOOP;
END
$recovery$;

-- Retire the two-argument action. Even restoring the old grant must not
-- restore a way to acknowledge a review without its version.
CREATE OR REPLACE FUNCTION public.grainline_order_staff_mark_reviewed(
  p_actor_user_id text, p_order_id text
) RETURNS text LANGUAGE sql SET search_path = pg_catalog AS $retired$
  SELECT 'unchanged'::text
$retired$;
REVOKE ALL ON FUNCTION public.grainline_order_staff_mark_reviewed(text,text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

-- Narrow exception for multiple, fully identified, successful external
-- refunds on a platform charge. Do not infer transfer or tax accounting.
-- All input rows are locked through their parent Order by the writers.
CREATE FUNCTION public.grainline_refund_match_version(p_actor text,p_order text)
RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog AS $match$
  SELECT encode(sha256(convert_to(jsonb_build_array(
    'external-refunds-v2',p_actor,o.id,o.xmin::text,o."stripeChargeId",o."stripePaymentIntentId",
    o."sellerRefundId",o."sellerRefundAmountCents",o."chargedTotalCents",o."reviewNote",
    (SELECT count(*) FROM public."RefundObservation" r WHERE r."orderId"=o.id),
    refunds.history
  )::text,'UTF8')),'hex')
  FROM public."Order" o
  CROSS JOIN LATERAL (
    -- Explain every reported total with the IDs observed by that amount.
    -- Count each ID only at its lowest total, even on repeated delivery.
    WITH events AS (
      SELECT e.*, CASE WHEN e.metadata->>'totalRefundedCents' ~ '^[1-9][0-9]{0,9}$'
        THEN (e.metadata->>'totalRefundedCents')::bigint END AS cumulative
      FROM public."OrderPaymentEvent" e
      WHERE e."orderId"=o.id AND e."eventType"='REFUND' LIMIT 101
    ), grouped AS (
      SELECT e."stripeObjectId" AS ref, min(e.cumulative) AS first_total,
             min(e."amountCents") AS lowest, max(e."amountCents") AS amount,
             jsonb_agg(jsonb_build_array(e.id,e.cumulative) ORDER BY e.id) AS ids,
             bool_and((
               e."stripeObjectId" ~ '^re_[A-Za-z0-9]{1,217}$' AND e."stripeObjectType"='refund'
               AND e.status='succeeded' AND e."amountCents">0 AND lower(e.currency)='usd'
               AND e.metadata->>'stripeEventType'='charge.refunded'
               AND e.metadata->>'chargeId'=o."stripeChargeId"
               AND e.metadata->>'latestRefundId'=e."stripeObjectId"
               AND e.metadata->>'latestRefundAmountCents'=e."amountCents"::text
               AND e.metadata->>'pendingLocalRefundLock'='false'
               AND NOT (e.metadata ?| ARRAY['supersededRefundObservation','refundAccounting',
                 'transferReversalId','transferReversalAmountCents','localAction'])
               AND e.cumulative BETWEEN e."amountCents" AND o."sellerRefundAmountCents"
             ) IS TRUE) AS valid
      FROM events e GROUP BY e."stripeObjectId"
    )
    SELECT count(*) AS n, sum(amount) AS total, bool_or(ref=o."sellerRefundId") AS includes_ref,
           bool_and(valid AND lowest=amount) AS valid,
           -- At most 101 x 101 comparisons. Include totals seen only on repeats.
           NOT EXISTS (
             SELECT FROM (SELECT DISTINCT cumulative FROM events) reported
             WHERE reported.cumulative IS DISTINCT FROM
               (SELECT sum(amount) FROM grouped WHERE first_total <= reported.cumulative)
           ) AS explained,
           jsonb_agg(jsonb_build_array(ref,amount,ids) ORDER BY ref) AS history
      FROM grouped
  ) refunds
  WHERE o.id=p_order AND o."reviewNeeded" AND o."paidAt" IS NOT NULL
    AND o."stripeChargeId" ~ '^ch_[A-Za-z0-9]+$' AND o."stripePaymentIntentId" ~ '^pi_[A-Za-z0-9]+$'
    AND o."stripeTransferId" IS NULL AND o."taxReversalId" IS NULL AND coalesce(o."taxReversalAmountCents",0)=0
    AND lower(o.currency)='usd' AND o."paymentRefundBlocked"
    AND o."sellerRefundAmountCents" BETWEEN 1 AND o."chargedTotalCents"
    AND o."sellerRefundLockedAt" IS NULL AND o."refundClaimId" IS NULL AND o."caseResolutionClaimId" IS NULL
    AND o."blockedCheckoutRefundRequiredAt" IS NULL AND o."labelClaimId" IS NULL
    AND coalesce(o."labelClawbackStatus",'') NOT IN ('RETRY_PENDING','RETRYING','MANUAL_REVIEW')
    AND NOT o."paymentOpenDisputeBlocked" AND NOT o."paymentConversionDisputeBlocked"
    AND NOT EXISTS (SELECT FROM public."OrderPaymentEvent" WHERE "orderId"=o.id AND "eventType"='DISPUTE')
    AND NOT public.grainline_refund_needs_review(o.id)
    AND refunds.valid AND refunds.n>=2 AND refunds.includes_ref
    AND refunds.total=o."sellerRefundAmountCents" AND refunds.explained
    AND (SELECT count(*) FROM (SELECT FROM public."OrderPaymentEvent"
      WHERE "orderId"=o.id AND "eventType"='REFUND' LIMIT 101) events)
      + (SELECT count(*) FROM public."RefundObservation" WHERE "orderId"=o.id) <= 100
    AND EXISTS (SELECT FROM public."User" WHERE id=p_actor AND role='ADMIN' AND NOT banned AND "deletedAt" IS NULL)
$match$;
REVOKE ALL ON FUNCTION public.grainline_refund_match_version(text,text)
  FROM PUBLIC, grainline_staff_read_runtime, grainline_app_runtime;

-- A worker that died cannot finish the inspection. Offer a comparison only
-- after a separate discovery decision and immutable full refund record.
-- Never override a known conflict, an active claim or an unrecorded effect.
CREATE FUNCTION public.grainline_refund_interrupted_match(p_actor text,p_order text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog AS $interrupted$
  SELECT jsonb_build_object(
    'version',encode(sha256(convert_to(jsonb_build_array(
      'interrupted-v2',p_actor,o.id,o.xmin::text,o."stripeChargeId",o."stripePaymentIntentId",
      o."sellerRefundId",o."chargedTotalCents",e.id,r.id,i.token,i."claimId",
      i."holdKey",i."refundDigest",extract(epoch FROM coalesce(i."recheckStartedAt",i."recordedAt"))
    )::text,'UTF8')),'hex'),
    'claim',i."claimId",'generation',r."claimGeneration"::text,
    'source',r."claimSource",'scope',r."idempotencyScope"
  )
  FROM public."Order" o
  JOIN public."RefundInspection" i ON i."orderId"=o.id
  JOIN public."OrderPaymentEvent" e ON e."orderId"=o.id AND e."eventType"='REFUND'
  JOIN public."OrderRefundReconciliation" r ON r."orderId"=o.id AND r."claimId"=i."claimId"
    AND r."claimGeneration"=o."refundClaimGeneration" AND r.action='CONFIRMED_PROVIDER_EFFECT'
  WHERE current_database()='grainline_ci'
    AND current_setting('grainline.disposable_lab',true)='refund_ordering'
    AND o.id=p_order AND o."reviewNeeded" AND o."paidAt" IS NOT NULL
    AND i."scopeDigest"=sha256(convert_to(r."idempotencyScope",'UTF8'))
    AND NOT i.conflicted AND i."retiredToken" IS NULL
    AND ((i.token IS NOT NULL AND i."refundDigest" IS NULL AND i."recheckStartedAt" IS NULL)
      OR (i.token IS NULL AND i."recheckStartedAt" >= i."recordedAt"
        AND i."refundDigest"=encode(sha256(convert_to(i."claimId" || ':' || e."stripeObjectId",'UTF8')),'hex')))
    -- Only a discovery made after the interrupted read expired qualifies.
    -- Verify both the provider inspection time and the database decision time.
    AND coalesce(i."recheckStartedAt",i."recordedAt") <= statement_timestamp() - interval '10 minutes'
    AND r."providerDisposition"='USABLE_REFUND'
    AND least(r."providerInspectedAt", r."createdAt") >=
      (coalesce(i."recheckStartedAt",i."recordedAt") AT TIME ZONE 'UTC') + interval '10 minutes'
    AND o."refundClaimId" IS NULL AND o."caseResolutionClaimId" IS NULL AND o."sellerRefundLockedAt" IS NULL
    AND o."stripeChargeId" ~ '^ch_[A-Za-z0-9]+$' AND o."stripePaymentIntentId" ~ '^pi_[A-Za-z0-9]+$'
    AND o."stripeTransferId" IS NULL AND o."taxReversalId" IS NULL AND coalesce(o."taxReversalAmountCents",0)=0
    AND o."labelClaimId" IS NULL AND coalesce(o."labelClawbackStatus",'') NOT IN ('RETRY_PENDING','RETRYING','MANUAL_REVIEW')
    AND o."paymentRefundBlocked" AND NOT o."paymentOpenDisputeBlocked" AND NOT o."paymentConversionDisputeBlocked"
    AND o."sellerRefundId" ~ '^re_[A-Za-z0-9]{1,217}$' AND o."chargedTotalCents">0
    AND o."sellerRefundAmountCents"=o."chargedTotalCents" AND lower(o.currency)='usd'
    AND e."stripeObjectId"=o."sellerRefundId" AND e."stripeObjectType"='refund'
    AND e.status='succeeded' AND e."amountCents"=o."chargedTotalCents" AND lower(e.currency)='usd'
    AND e.metadata->>'refundClaimId'=i."claimId"
    AND e.metadata->>'refundClaimGeneration'=r."claimGeneration"::text
    AND e.metadata->>'refundClaimSource'=r."claimSource"
    AND e.metadata->>'refundClaimSourceId'=r."claimSourceId"
    AND e.metadata->>'refundClaimSourceGeneration' IS NOT DISTINCT FROM r."claimSourceGeneration"::text
    AND e.metadata->>'localAction'=r."claimSource" || '_REFUND_RECORDED'
    AND e.metadata->'refundIds'=jsonb_build_array(o."sellerRefundId")
    AND e.metadata->'refundStatuses'='["succeeded"]'::jsonb
    AND e.metadata->>'requiresManualFollowUp'='false'
    AND e.metadata#>>'{refundAccounting,expectedTransferReversal}'='false'
    AND e.metadata#>>'{refundAccounting,platformFundedRefundCents}'=e."amountCents"::text
    AND e.metadata#>>'{refundAccounting,buyerRefundAmountCents}'=e."amountCents"::text
    AND e.metadata#>>'{refundAccounting,transferReversalId}' IS NULL
    AND e.metadata#>>'{refundAccounting,transferReversalAmountCents}' IS NULL
    AND ((r."claimSource"='SELLER' AND o."blockedCheckoutRefundRequiredAt" IS NULL)
      OR (r."claimSource"='BLOCKED_CHECKOUT' AND o."blockedCheckoutRefundRecordedAt" IS NOT NULL))
    AND NOT EXISTS (SELECT FROM public."OrderPaymentEvent" WHERE "orderId"=o.id
      AND "eventType" IN ('REFUND','DISPUTE') AND id<>e.id)
    AND NOT EXISTS (SELECT FROM public."RefundObservation" WHERE "orderId"=o.id)
    AND NOT EXISTS (SELECT FROM public."RefundInspection" WHERE "orderId"=o.id AND "claimId"<>i."claimId")
    AND EXISTS (SELECT FROM public."User" WHERE id=p_actor AND role='ADMIN' AND NOT banned AND "deletedAt" IS NULL)
  ORDER BY r."createdAt" DESC,r.id DESC LIMIT 1
$interrupted$;
REVOKE ALL ON FUNCTION public.grainline_refund_interrupted_match(text,text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

-- Fixed explanations still work when there is no room left in the note.
CREATE FUNCTION public.grainline_order_staff_review_reason(p_actor text,p_order text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $reason$
BEGIN
  IF session_user <> 'grainline_staff_read_runtime' OR NOT EXISTS (
    SELECT FROM public."User" WHERE id=p_actor AND role IN ('EMPLOYEE','ADMIN')
      AND NOT banned AND "deletedAt" IS NULL
  ) THEN
    RAISE EXCEPTION 'Review reason requires active staff' USING ERRCODE='42501';
  END IF;
  RETURN (
    SELECT CASE
      WHEN o."paymentOpenDisputeBlocked" THEN 'dispute'
      WHEN public.grainline_refund_interrupted_match(p_actor,o.id) IS NOT NULL THEN 'recovered'
      WHEN EXISTS (SELECT FROM public."RefundInspection" WHERE "orderId"=o.id AND (token IS NOT NULL OR "recheckStartedAt" IS NOT NULL)) THEN 'inspection'
      WHEN EXISTS (SELECT FROM public."RefundInspection" WHERE "orderId"=o.id AND token IS NULL AND (conflicted OR "refundDigest" IS NULL)) THEN 'conflict'
      WHEN o."refundClaimId" IS NOT NULL OR o."caseResolutionClaimId" IS NOT NULL
        OR (o."blockedCheckoutRefundRequiredAt" IS NOT NULL AND o."blockedCheckoutRefundRecordedAt" IS NULL)
        THEN 'claim'
      WHEN public.grainline_refund_needs_review(o.id) THEN 'notice'
      WHEN o."labelClawbackStatus" IN ('RETRY_PENDING','RETRYING','MANUAL_REVIEW') THEN 'label'
      WHEN o."paymentRefundBlocked" OR o."sellerRefundId" IS NOT NULL
        OR EXISTS (SELECT FROM public."OrderPaymentEvent" WHERE "orderId"=o.id AND "eventType"='REFUND')
        THEN 'refund'
      ELSE NULL END
    FROM public."Order" o WHERE o.id=p_order AND o."reviewNeeded"
  );
END
$reason$;
REVOKE ALL ON FUNCTION public.grainline_order_staff_review_reason(text,text)
  FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_staff_review_reason(text,text)
  TO grainline_staff_read_runtime;

-- Same statement snapshot as staff detail. A version is an optimistic
-- concurrency check, never a credential. Evidence tables are append-only.
CREATE FUNCTION public.grainline_order_staff_review_version(p_actor text, p_order text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $version$
BEGIN
  IF session_user <> 'grainline_staff_read_runtime' OR NOT EXISTS (
    SELECT FROM public."User" WHERE id=p_actor AND role IN ('EMPLOYEE','ADMIN')
      AND NOT banned AND "deletedAt" IS NULL
  ) THEN
    RAISE EXCEPTION 'Order review requires active staff' USING ERRCODE='42501';
  END IF;
  RETURN (
    SELECT encode(sha256(convert_to(jsonb_build_array(
      p_actor, o.id, o.xmin::text, o."reviewNote", o."refundClaimGeneration", o."labelClaimGeneration",
      (SELECT count(*) FROM public."OrderPaymentEvent" e WHERE e."orderId"=o.id),
      (SELECT count(*) FROM public."RefundObservation" r WHERE r."orderId"=o.id),
      matched.id
    )::text,'UTF8')), 'hex')
    FROM public."Order" o
    LEFT JOIN LATERAL (
      SELECT a.id, a.action FROM public."AdminAuditLog" a
      WHERE a."targetType"='ORDER' AND a."targetId"=o.id
        AND a."adminId"=p_actor AND a.action IN ('MATCH_TEST_REFUNDS','MATCH_TEST_INSPECTION') AND NOT a.undone
        -- Count time spent waiting for the order lock. The audit column rounds to milliseconds.
        AND a."createdAt" BETWEEN (clock_timestamp() AT TIME ZONE 'UTC') - interval '10 minutes'
                              AND (clock_timestamp() AT TIME ZONE 'UTC') + interval '1 millisecond'
        AND a.metadata->>'matchVersion'=CASE WHEN a.action='MATCH_TEST_INSPECTION'
          THEN public.grainline_refund_interrupted_match(p_actor,o.id)->>'version'
          ELSE public.grainline_refund_match_version(p_actor,o.id) END
      ORDER BY a."createdAt" DESC,a.id DESC LIMIT 1
    ) matched ON true
    WHERE o.id=p_order AND o."reviewNeeded"
      AND o."refundClaimId" IS NULL AND o."caseResolutionClaimId" IS NULL
      AND (o."blockedCheckoutRefundRequiredAt" IS NULL OR o."blockedCheckoutRefundRecordedAt" IS NOT NULL)
      AND NOT o."paymentOpenDisputeBlocked"
      AND coalesce(o."labelClawbackStatus",'') NOT IN ('RETRY_PENDING','RETRYING','MANUAL_REVIEW')
      AND (NOT public.grainline_refund_needs_review(o.id) OR matched.action='MATCH_TEST_INSPECTION')
      -- Ordinary review can acknowledge a non-payment issue alongside
      -- consistent history. Missing, partial or conflicting evidence belongs
      -- in the separate reconciliation workflow, including pre-draft rows.
      AND ((o."sellerRefundId" IS NULL AND coalesce(o."sellerRefundAmountCents",0)=0
            AND NOT o."paymentRefundBlocked")
        OR (o."sellerRefundId" ~ '^re_[A-Za-z0-9]+$'
            AND o."sellerRefundAmountCents" BETWEEN 1 AND o."chargedTotalCents"
            AND EXISTS (SELECT FROM public."OrderPaymentEvent" e
              WHERE e."orderId"=o.id AND e."eventType"='REFUND')))
      AND (NOT EXISTS (
        SELECT FROM public."OrderPaymentEvent" e WHERE e."orderId"=o.id AND e."eventType"='REFUND'
          AND (e.status IS DISTINCT FROM 'succeeded'
            OR e."stripeObjectId" IS DISTINCT FROM o."sellerRefundId"
            OR e."amountCents" IS DISTINCT FROM o."sellerRefundAmountCents"
            OR lower(e.currency) IS DISTINCT FROM lower(o.currency)
            OR e.metadata->>'supersededRefundObservation'='true'
            OR (e.metadata->>'stripeEventType'='charge.refunded'
              AND e.metadata->>'totalRefundedCents' IS DISTINCT FROM e."amountCents"::text))
      ) OR matched.id IS NOT NULL)
  );
END
$version$;

CREATE FUNCTION public.grainline_order_staff_mark_reviewed_v2(
  p_actor text, p_order text, p_seen text
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $review$
DECLARE
  current_version text;
BEGIN
  IF session_user <> 'grainline_staff_read_runtime' THEN
    RAISE EXCEPTION 'Order review requires isolated staff' USING ERRCODE='42501';
  END IF;
  PERFORM FROM public."User" WHERE id=p_actor AND role IN ('EMPLOYEE','ADMIN')
    AND NOT banned AND "deletedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order review requires active staff' USING ERRCODE='42501';
  END IF;
  IF p_seen IS NULL OR p_seen !~ '^[0-9a-f]{64}$' THEN RETURN 'stale'; END IF;

  PERFORM FROM public."Order" WHERE id=p_order FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unchanged'; END IF;
  -- A distinct statement after the lock wait observes the committed writer.
  current_version := public.grainline_order_staff_review_version(p_actor,p_order);
  IF current_version IS NULL THEN RETURN 'unchanged'; END IF;
  IF current_version IS DISTINCT FROM p_seen THEN RETURN 'stale'; END IF;
  -- Never waive an operational hold at preview or attestation. Only the
  -- same admin's separate versioned acknowledgment can bind the expired
  -- inspection to the already recorded effect. Preserve the original row.
  IF public.grainline_refund_needs_review(p_order) THEN
    UPDATE public."RefundInspection" i SET "retiredToken"=i.token, token=NULL, "recheckStartedAt"=NULL,
      "refundDigest"=coalesce(i."refundDigest",
        encode(sha256(convert_to(i."claimId" || ':' || o."sellerRefundId",'UTF8')),'hex'))
    FROM public."Order" o WHERE o.id=p_order AND i."orderId"=o.id
      AND i."claimId"=public.grainline_refund_interrupted_match(p_actor,p_order)->>'claim';
    IF NOT FOUND OR public.grainline_refund_needs_review(p_order) THEN
      RAISE EXCEPTION 'Refund review changed' USING ERRCODE='40001';
    END IF;
  END IF;
  UPDATE public."Order" SET "reviewNeeded"=false WHERE id=p_order;
  INSERT INTO public."AdminAuditLog" (
    id, "adminId", action, "targetType", "targetId", metadata, undone, "createdAt"
  ) VALUES (
    'order-staff-reviewed:' || gen_random_uuid()::text, p_actor, 'MARK_ORDER_REVIEWED',
    'ORDER', p_order, jsonb_build_object('reviewVersion',current_version), false,
    clock_timestamp() AT TIME ZONE 'UTC'
  );
  RETURN 'updated';
END
$review$;
REVOKE ALL ON FUNCTION public.grainline_order_staff_review_version(text,text),
  public.grainline_order_staff_mark_reviewed_v2(text,text,text)
  FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_staff_review_version(text,text),
  public.grainline_order_staff_mark_reviewed_v2(text,text,text)
  TO grainline_staff_read_runtime;
-- Read-only comparison for a flagged payment after the claim has closed.
-- Never expose notes, buyer details or arbitrary provider metadata here.
CREATE FUNCTION public.grainline_order_staff_refund_snapshot(p_actor text, p_order text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $snapshot$
BEGIN
  IF session_user <> 'grainline_staff_read_runtime' OR NOT EXISTS (
    SELECT FROM public."User" WHERE id=p_actor AND role='ADMIN' AND NOT banned AND "deletedAt" IS NULL
  ) THEN
    RAISE EXCEPTION 'Refund comparison requires active admin' USING ERRCODE='42501';
  END IF;
  RETURN (
    SELECT jsonb_build_object(
      'matchVersion', public.grainline_refund_match_version(p_actor,p_order),
      'inspection', public.grainline_refund_interrupted_match(p_actor,p_order),
      'revision', o.xmin::text, 'charge', o."stripeChargeId", 'intent', o."stripePaymentIntentId",
      'transfer', o."stripeTransferId", 'currency', lower(o.currency), 'charged', o."chargedTotalCents",
      'recorded', o."sellerRefundAmountCents", 'reference', o."sellerRefundId",
      'disputed', o."paymentOpenDisputeBlocked" OR EXISTS (
        SELECT FROM public."OrderPaymentEvent" e WHERE e."orderId"=o.id AND e."eventType"='DISPUTE'),
      'history', (
        SELECT jsonb_agg(to_jsonb(entry) ORDER BY entry.kind,entry.event) FROM (
          (SELECT 'ledger' AS kind, e.id AS event, e."stripeObjectId" AS refund, e."amountCents" AS amount,
             lower(e.currency) AS currency, e.status,
             e.metadata->>'totalRefundedCents' AS total,
             coalesce(e.metadata#>>'{refundAccounting,transferReversalId}',e.metadata->>'transferReversalId') AS reversal,
             coalesce(e.metadata#>>'{refundAccounting,transferReversalAmountCents}',e.metadata->>'transferReversalAmountCents') AS reversed
           FROM public."OrderPaymentEvent" e WHERE e."orderId"=o.id AND e."eventType"='REFUND' LIMIT 101)
          UNION ALL
          (SELECT 'notice', r."eventId", r."refundId", r."amountCents", r.currency, r.status,
             NULL, NULL, NULL
           FROM public."RefundObservation" r WHERE r."orderId"=o.id LIMIT 101)
        ) entry
      )
    )
    FROM public."Order" o
    WHERE o.id=p_order AND o."paidAt" IS NOT NULL AND o."reviewNeeded"
      AND o."refundClaimId" IS NULL AND o."caseResolutionClaimId" IS NULL
      AND coalesce(o."sellerRefundId",'') NOT IN ('pending','ambiguous_refund_pending_reconciliation')
      AND (o."blockedCheckoutRefundRequiredAt" IS NULL OR o."blockedCheckoutRefundRecordedAt" IS NOT NULL)
  );
END
$snapshot$;
REVOKE ALL ON FUNCTION public.grainline_order_staff_refund_snapshot(text,text)
  FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_staff_refund_snapshot(text,text)
  TO grainline_staff_read_runtime;
-- This attestation is intentionally separate from order dismissal. The
-- caller has to recheck the provider before submitting the displayed version.
CREATE FUNCTION public.grainline_order_staff_match_test_refunds(p_actor text,p_order text,p_seen text)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $attest$
DECLARE
  current_version text;
  interrupted boolean;
BEGIN
  IF session_user <> 'grainline_staff_read_runtime' OR current_database() <> 'grainline_ci'
    OR current_setting('grainline.disposable_lab',true) IS DISTINCT FROM 'refund_ordering' THEN
    RAISE EXCEPTION 'Isolated refund rehearsal required' USING ERRCODE='42501';
  END IF;
  PERFORM FROM public."User" WHERE id=p_actor AND role='ADMIN' AND NOT banned AND "deletedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active admin required' USING ERRCODE='42501'; END IF;
  IF p_seen IS NULL OR p_seen !~ '^[0-9a-f]{64}$' THEN RETURN 'stale'; END IF;
  PERFORM FROM public."Order" WHERE id=p_order FOR UPDATE;
  IF NOT FOUND THEN RETURN 'stale'; END IF;
  current_version := public.grainline_refund_interrupted_match(p_actor,p_order)->>'version';
  interrupted := current_version IS NOT NULL;
  IF NOT interrupted THEN current_version := public.grainline_refund_match_version(p_actor,p_order); END IF;
  IF current_version IS DISTINCT FROM p_seen THEN RETURN 'stale'; END IF;
  IF public.grainline_order_staff_review_version(p_actor,p_order) IS NOT NULL THEN
    RETURN 'already_recorded';
  END IF;
  INSERT INTO public."AdminAuditLog" (
    id, "adminId", action, "targetType", "targetId", reason, metadata, undone, "createdAt"
  ) VALUES (
    'refund-match:' || gen_random_uuid()::text,p_actor,
    CASE WHEN interrupted THEN 'MATCH_TEST_INSPECTION' ELSE 'MATCH_TEST_REFUNDS' END,'ORDER',p_order,
    CASE WHEN interrupted THEN 'Admin attested to the full test refund and seller transfer review. Inspection remains held.'
      ELSE 'Admin confirmed the test refund amounts and statuses. Order review remains open.' END,
    jsonb_build_object('matchVersion',current_version),false,clock_timestamp() AT TIME ZONE 'UTC'
  );
  RETURN 'recorded';
END
$attest$;
REVOKE ALL ON FUNCTION public.grainline_order_staff_match_test_refunds(text,text,text)
  FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_staff_match_test_refunds(text,text,text)
  TO grainline_staff_read_runtime;
COMMIT;
