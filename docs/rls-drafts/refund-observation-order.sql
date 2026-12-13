-- Disposable PostgreSQL 17 rehearsal only. Keep out of the migration chain.
-- No base-table changes or grants. Preserve raw events in staff history and exports.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SET LOCAL search_path = pg_catalog;
DO $draft$
DECLARE
  spec record;
  routine oid;
  before_row pg_catalog.pg_proc%ROWTYPE;
  definition text;
  predicate text;
BEGIN
  IF current_database() <> 'grainline_ci' OR current_user <> 'ci'
     OR current_setting('grainline.disposable_lab', true) IS DISTINCT FROM 'refund_ordering' THEN
    RAISE EXCEPTION 'Use the isolated refund rehearsal database';
  END IF;

  FOR spec IN SELECT * FROM (VALUES
    ('public.grainline_order_payment_signed_refund_apply(text,bigint,text,bigint,integer,text,text,integer,text,bigint,text)', 'writer',
     '16eeb08159372d9d255fe7dfc7ad8bfb435df5cc196d1eabc92c70f7aaec9147',
     'ad981a3c8f012b979868d8e90315d1b9f2405243fe905451458586c7a7f977c6'),
    ('public.grainline_order_payment_buyer_refund_outcomes(text,text[])','payment',
     'c258773af169fc40bcb8719cf9124bac1dd43645b5cd0dec748a2a48765de068',
     'ba4f789b1c3d8950a017afbd0fcd2a5ab33b0c2f9a69934c07c7b4f7b2a87210'),
    ('public.grainline_order_payment_seller_refund_outcomes(text,text[])','payment',
     '7fa1844be9af9f6dafc3fd1bb7fe32de4240e82375b68ded9ec51c2ff3bb95ed',
     'e52506138e9c32e6a217d3af1dacd8ded3d39b774e9cd69dc2d6f1cf9362e4e4'),
    ('public.grainline_order_seller_list_group(text)','p',
     'd36e377825c7d40f900fabf5cacba1da570ae0c6e143199b4f0ad28a747599bb',
     'c214b5608c14f0d75b0404df5238a3dec68a15fcb1319a89395d12f78742986c')
  ) AS signatures(signature, source_alias, old_hash, new_hash)
  LOOP
    routine := spec.signature::regprocedure;
    SELECT * INTO STRICT before_row FROM pg_proc WHERE oid = routine;
    definition := pg_get_functiondef(routine);
    IF before_row.proowner <> current_user::regrole OR NOT before_row.prosecdef
       OR before_row.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
       OR encode(sha256(convert_to(definition,'UTF8')), 'hex') IS DISTINCT FROM spec.old_hash
       OR has_function_privilege('grainline_app_runtime', routine, 'EXECUTE') IS DISTINCT FROM (spec.source_alias <> 'p')
       OR EXISTS (
         SELECT 1 FROM aclexplode(COALESCE(before_row.proacl, acldefault('f',before_row.proowner))) a
         WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> before_row.proowner
           AND (a.grantee <> 'grainline_app_runtime'::regrole OR a.is_grantable)
       ) THEN
      RAISE EXCEPTION 'Unexpected refund authority or privileges on %', spec.signature;
    END IF;

    IF spec.source_alias = 'writer' THEN
      definition := replace(definition, $old$  event_metadata jsonb;$old$, $new$  event_metadata jsonb;
  superseded boolean;$new$);
      definition := replace(definition, $old$  payment_event_id := pg_catalog.gen_random_uuid()::text;$old$, $new$  -- Keep stale observations as audit evidence without making them current.
  superseded := COALESCE(source_order."sellerRefundId" LIKE 'external:%'
    AND EXISTS (
      -- The order lock is already held. Only trust the signed observation
      -- that exactly backs this order's current external placeholder.
      SELECT 1 FROM public."OrderPaymentEvent" prior
       WHERE prior."stripeEventId" = pg_catalog.substr(source_order."sellerRefundId", 10)
         AND prior."orderId" = source_order.id
         AND prior."stripeObjectId" = source_order."sellerRefundId"
         AND prior."stripeObjectType" = 'refund' AND prior."eventType" = 'REFUND'
         AND prior.currency = normalized_currency
         AND prior.metadata->>'stripeEventType' = 'charge.refunded'
         AND prior.metadata->>'chargeId' = p_charge_id
         AND prior.metadata->>'totalRefundedCents' = source_order."sellerRefundAmountCents"::text
         AND (prior."stripeEventCreatedSeconds" > p_event_created_seconds
              OR (prior."stripeEventCreatedSeconds" = p_event_created_seconds
                  AND source_order."sellerRefundAmountCents" > p_amount_refunded_cents))
    ), false);
  IF superseded THEN
    event_metadata := event_metadata || '{"supersededRefundObservation":true}'::jsonb;
  END IF;

  payment_event_id := pg_catalog.gen_random_uuid()::text;$new$);
      definition := replace(definition, $old$  IF source_order."sellerRefundId" = refund_object_id OR has_active_claim THEN$old$, $new$  IF superseded OR source_order."sellerRefundId" = refund_object_id OR has_active_claim THEN$new$);
    ELSE
      predicate := spec.source_alias || '."eventType" = ''REFUND''';
      definition := replace(definition, predicate, predicate || E'\n       AND (' ||
        spec.source_alias || $filter$.metadata->'supersededRefundObservation') IS DISTINCT FROM 'true'::jsonb$filter$);
    END IF;
    IF encode(sha256(convert_to(definition,'UTF8')), 'hex') IS DISTINCT FROM spec.new_hash THEN
      RAISE EXCEPTION 'Unexpected refund authority replacement on %', spec.signature;
    END IF;
    EXECUTE definition;
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p
      WHERE p.oid = routine AND p.proowner = before_row.proowner
        AND p.proacl IS NOT DISTINCT FROM before_row.proacl
        AND p.proconfig IS NOT DISTINCT FROM before_row.proconfig AND p.prosecdef
        AND encode(sha256(convert_to(pg_get_functiondef(routine),'UTF8')), 'hex') = spec.new_hash
    ) THEN
      RAISE EXCEPTION 'Refund ordering postflight failed on %', spec.signature;
    END IF;
  END LOOP;
END
$draft$;
COMMIT;
