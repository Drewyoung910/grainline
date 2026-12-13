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
     '664b864a22d2f52b90bf87e4a204bb9690d2ce04e0e5d4bb10e960183c94c42b'),
    ('public.grainline_order_payment_buyer_refund_outcomes(text,text[])','payment',
     'c258773af169fc40bcb8719cf9124bac1dd43645b5cd0dec748a2a48765de068',
     'f728fe05390a916ae9d03b047f2dc02a58bac98806b92b500bdfaf22229e29bb'),
    ('public.grainline_order_payment_seller_refund_outcomes(text,text[])','payment',
     '7fa1844be9af9f6dafc3fd1bb7fe32de4240e82375b68ded9ec51c2ff3bb95ed',
     'c75141f5f18d9d3d4a70113e8796770c9868cffb24970097d3c054f46c09ac38'),
    ('public.grainline_order_seller_list_group(text)','p',
     'd36e377825c7d40f900fabf5cacba1da570ae0c6e143199b4f0ad28a747599bb',
     '73495ea252a0336f924d12eec4a811544118bd8c4b9feb82f01c428be9e57c56')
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
      -- One successful object may be repeated while the cumulative amount
      -- increases. Only equal amounts confirm the recorded local total.
      definition := replace(definition, $old$    has_local_refund AND source_order."sellerRefundId" = refund_object_id;$old$, $new$    has_local_refund AND source_order."sellerRefundId" = refund_object_id
    AND source_order."sellerRefundAmountCents" IS NOT DISTINCT FROM p_amount_refunded_cents;$new$);
      definition := replace(definition, $old$  payment_event_id := pg_catalog.gen_random_uuid()::text;$old$, $new$  -- A charge snapshot cannot authorize releasing a larger existing
  -- refund hold. Keep all provider evidence for separate reconciliation.
  superseded := COALESCE(NOT has_active_claim
    AND source_order."sellerRefundId" NOT IN ('pending','ambiguous_refund_pending_reconciliation')
    AND source_order."sellerRefundAmountCents" > p_amount_refunded_cents, false);
  IF superseded THEN
    event_metadata := event_metadata || '{"supersededRefundObservation":true}'::jsonb;
    classification_reason := 'refund_total_decreased';
    event_description := 'Lower charge refund total retained for staff reconciliation.';
  END IF;

  payment_event_id := pg_catalog.gen_random_uuid()::text;$new$);
      definition := replace(definition, $old$  IF source_order."sellerRefundId" = refund_object_id OR has_active_claim THEN
    did_update := false;
  ELSIF is_additional_external_refund THEN$old$, $new$  IF superseded THEN
    IF NOT COALESCE(source_order."reviewNeeded", false) THEN
      UPDATE public."Order" SET "reviewNeeded" = true,
        "reviewNote" = pg_catalog.left(pg_catalog.concat_ws(E'\n', NULLIF("reviewNote",''),
          'Stripe reported a lower charge refund total. Check provider records before fulfillment.'), 10000)
      WHERE id = source_order.id;
      did_update := true;
    END IF;
  ELSIF has_active_claim OR is_known_local_refund THEN
    did_update := false;
  ELSIF source_order."sellerRefundId" = refund_object_id THEN
    -- Previously the matching-ID branch made no change. Preserve its
    -- identity, locks and review evidence while blocking a larger refund.
    UPDATE public."Order" SET "reviewNeeded" = true,
      "sellerRefundAmountCents" = p_amount_refunded_cents,
      "reviewNote" = pg_catalog.left(pg_catalog.concat_ws(E'\n', NULLIF("reviewNote",''),
        'Stripe reported a larger charge refund total for an existing refund ID. Check all refunds before fulfillment.'), 10000)
    WHERE id = source_order.id;
    did_update := true;
  ELSIF is_additional_external_refund THEN$new$);
    ELSE
      -- A single successful refund only proves its own amount. Keep the raw
      -- status on the ledger but do not mark the entire charge settled.
      IF spec.source_alias = 'payment' THEN
        definition := replace(definition, $old$      payment.status,$old$, $new$      CASE WHEN payment.metadata->>'stripeEventType' = 'charge.refunded'
                  AND (payment.metadata->>'totalRefundedCents' IS DISTINCT FROM payment."amountCents"::text
                       OR source_order."sellerRefundAmountCents" > payment."amountCents")
                  AND pg_catalog.lower(payment.status) = 'succeeded'
             THEN 'refunded' ELSE payment.status END AS status,$new$);
      ELSE
        definition := replace(definition, $old$SELECT p.id, p.status, p."amountCents"$old$, $new$SELECT p.id, CASE WHEN p.metadata->>'stripeEventType' = 'charge.refunded'
                         AND (p.metadata->>'totalRefundedCents' IS DISTINCT FROM p."amountCents"::text
                              OR o."sellerRefundAmountCents" > p."amountCents")
                         AND pg_catalog.lower(p.status) = 'succeeded'
                    THEN 'refunded' ELSE p.status END AS status, p."amountCents"$new$);
      END IF;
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
