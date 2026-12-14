-- Disposable draft only. No migration, new grant, policy or workflow.
-- Ship the explicit picker and the label_claim_active conflict handler first.
-- Both routines already take FOR UPDATE on the same order before these checks.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;

DO $guard_label_claims$
DECLARE
  spec record;
  prior pg_proc%ROWTYPE;
  updated pg_proc%ROWTYPE;
  definition text;
BEGIN
  IF current_setting('grainline.disposable_lab', true) IS DISTINCT FROM 'label_claims' THEN
    RAISE EXCEPTION 'Use the isolated label claim rehearsal database';
  END IF;

  FOR spec IN SELECT * FROM (VALUES
    ('public.grainline_order_seller_fulfillment_transition(text,text,text,text,text)'::regprocedure,
     '3213aa75616a530add0979ae80fb1aeb3a25f742bdb36920e8e1544be67a675a','6c8c727e659a6d9becc93c0556d0de0b5a024c542c6436c7956ea407921bce11',
     $before$    next_status := 'SHIPPED';$before$,
     $after$    IF locked_order."labelClaimStatus" IN (
      'PROVIDER_PENDING', 'PROVIDER_AMBIGUOUS', 'PROVIDER_RECORDED'
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'conflict', 'reason', 'label_claim_active');
    END IF;
    next_status := 'SHIPPED';$after$),
    ('public.grainline_order_seller_label_claim(text,text,text)'::regprocedure,
     'a4a7bfa723d227bb5d819222cdc6b13465bd6e3a81e6a21f4505a784af8cbfd3','43df78faad19f8f72df87f3e1dbf0ba23a35755ede3ce57af15b4e1ac4bc91a6',
     $before$    IF locked_order."shippoRateObjectId" IS NULL
       OR locked_order."shippoRateObjectId" IN ('fallback', 'pickup')
       OR locked_order."shippoRateObjectId" LIKE 'quote-only:%'
       OR locked_order."quotedShippingAmountCents" IS NULL
       OR locked_order."quotedShippingAmountCents" NOT BETWEEN 0 AND 500000
       OR locked_order."createdAt" <=
         (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC') - interval '5 days' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'conflict', 'reason', 'rate_required');
    END IF;
    selected_rate_id := locked_order."shippoRateObjectId";
    selected_amount := locked_order."quotedShippingAmountCents";
    selected_currency := pg_catalog.lower(locked_order.currency);
$before$,
     $after$    RETURN pg_catalog.jsonb_build_object('outcome', 'conflict', 'reason', 'rate_required');
$after$)
  ) AS specs(routine, predecessor, successor, original, replacement)
  LOOP
    SELECT * INTO STRICT prior FROM pg_proc WHERE oid = spec.routine;
    IF current_user = 'grainline_app_runtime' OR prior.proowner <> current_user::regrole
       OR prior.prokind <> 'f' OR NOT prior.prosecdef OR prior.proleakproof OR prior.proisstrict
       OR prior.provolatile <> 'v' OR prior.proparallel <> 'u' OR prior.prorettype <> 'jsonb'::regtype
       OR prior.prolang <> (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
       OR prior.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
       OR encode(sha256(convert_to(prior.prosrc, 'UTF8')), 'hex') <> spec.predecessor
       OR NOT has_function_privilege('grainline_app_runtime', prior.oid, 'EXECUTE')
       OR EXISTS (
         SELECT FROM aclexplode(coalesce(prior.proacl, acldefault('f',prior.proowner))) a
          WHERE a.grantee NOT IN (prior.proowner, 'grainline_app_runtime'::regrole)
             OR (a.grantee <> prior.proowner AND (a.is_grantable OR a.grantor <> prior.proowner))
       ) THEN
      RAISE EXCEPTION 'Unexpected label guard predecessor or permissions for %', spec.routine;
    END IF;

    definition := pg_get_functiondef(prior.oid);
    EXECUTE replace(definition, spec.original, spec.replacement);
    SELECT * INTO STRICT updated FROM pg_proc WHERE oid = prior.oid;
    IF encode(sha256(convert_to(updated.prosrc, 'UTF8')), 'hex') <> spec.successor
       OR updated.proowner <> prior.proowner OR updated.proacl IS DISTINCT FROM prior.proacl
       OR updated.proconfig IS DISTINCT FROM prior.proconfig OR NOT updated.prosecdef
       OR pg_get_functiondef(updated.oid) <> replace(definition, spec.original, spec.replacement) THEN
      RAISE EXCEPTION 'Unexpected label guard result for %', spec.routine;
    END IF;
  END LOOP;
END
$guard_label_claims$;
COMMIT;
