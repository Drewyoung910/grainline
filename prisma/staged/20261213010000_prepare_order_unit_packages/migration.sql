BEGIN;
-- One parcel per physical unit. Prepare before enabling unit quotes.
-- Keep installed for paid orders even when new quotes are paused.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;
SELECT pg_advisory_xact_lock(hashtextextended('grainline.order.unit-packages',0));

DO $preflight$
BEGIN
  IF session_user <> current_user
     OR current_user IN ('grainline_app_runtime','grainline_staff_read_runtime')
     OR NOT EXISTS (
    SELECT FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
  ) OR (SELECT count(*) FROM pg_class WHERE oid IN
    ('public."Order"'::regclass, 'public."OrderItem"'::regclass)
    AND relowner=current_user::regrole AND relrowsecurity AND relforcerowsecurity) <> 2
    OR to_regclass('public."OrderPackage"') IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected order package predecessor or owner';
  END IF;
  -- The older Case function would strand a buyer after a partial shipment.
  IF NOT EXISTS (
    SELECT FROM public."_prisma_migrations"
    WHERE migration_name='20261130010000_correct_pending_order_case_eligibility'
      AND checksum='237c2dfc2aeaaf9cb50e243e47cd0eef6628bca27f974ba0f4eba275ce1662ee'
      AND finished_at IS NOT NULL AND rolled_back_at IS NULL AND applied_steps_count=1
  ) THEN
    RAISE EXCEPTION 'Pending-order Case eligibility required';
  END IF;
END $preflight$;

-- Serialize external tracking with provider purchases.

DO $guard_label_claims$
DECLARE
  spec record;
  prior pg_proc%ROWTYPE;
  updated pg_proc%ROWTYPE;
  definition text;
BEGIN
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

-- Preserve the purchase time across retries.

DO $label_clawback_clock_before$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc AS proc
     WHERE proc.oid = pg_catalog.to_regprocedure('public.grainline_order_label_clawback_claim_batch(integer)')
       AND CURRENT_USER <> 'grainline_app_runtime'
       AND proc.proowner = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = CURRENT_USER)
       AND proc.prokind = 'f' AND proc.prosecdef AND NOT proc.proleakproof
       AND proc.provolatile = 'v' AND proc.proparallel = 'u'
       AND proc.proconfig = ARRAY['search_path=pg_catalog']::text[]
       AND pg_catalog.md5(proc.prosrc) = 'a04a965b5b5e7128e3445e7cde9e52ce'
       AND pg_catalog.has_function_privilege('grainline_app_runtime', proc.oid, 'EXECUTE')
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.aclexplode(COALESCE(proc.proacl,
           pg_catalog.acldefault('f', proc.proowner))) AS acl
          WHERE acl.grantee NOT IN (proc.proowner,
            (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'grainline_app_runtime'))
             OR (acl.grantee <> proc.proowner AND (acl.is_grantable OR acl.grantor <> proc.proowner))
       )
  ) THEN
    RAISE EXCEPTION 'Label clawback clock before authority drifted';
  END IF;
END
$label_clawback_clock_before$;

CREATE OR REPLACE FUNCTION public.grainline_order_label_clawback_claim_batch(
  p_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_label_clawback_claim_batch$
DECLARE
  claimed jsonb;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Order label clawback batch limit is invalid' USING ERRCODE = '22023';
  END IF;

  WITH candidates AS (
    SELECT source_order.id
      FROM public."Order" AS source_order
     WHERE source_order."labelStatus"::text = 'PURCHASED'
       AND source_order."labelClaimStatus" = 'PROVIDER_RECORDED'
       AND source_order."labelCostCents" > 0
       AND source_order."stripeTransferId" IS NOT NULL
       AND (
         (source_order."labelClawbackStatus" = 'RETRY_PENDING'
           AND source_order."labelClawbackNextAttemptAt" <=
             (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC'))
         OR
         (source_order."labelClawbackStatus" = 'RETRYING'
           AND source_order."labelClawbackLastAttemptAt" <=
             (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC') - interval '30 minutes')
       )
     ORDER BY source_order."labelClawbackNextAttemptAt" NULLS FIRST,
              source_order."labelPurchasedAt", source_order."createdAt", source_order.id
     FOR UPDATE OF source_order SKIP LOCKED
     LIMIT p_limit
  ), updated AS (
    UPDATE public."Order" AS target_order
       SET "labelClawbackStatus" = 'RETRYING',
           "labelClawbackGeneration" = target_order."labelClawbackGeneration" + 1,
           "labelClawbackRetryCount" = target_order."labelClawbackRetryCount" + 1,
           "labelClawbackLastAttemptAt" = pg_catalog.clock_timestamp() AT TIME ZONE 'UTC',
           "labelClawbackNextAttemptAt" = NULL
      FROM candidates
     WHERE target_order.id = candidates.id
    RETURNING target_order.*
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'orderId', updated.id,
    'claimId', updated."labelClaimId",
    'claimGeneration', updated."labelClaimGeneration",
    'clawbackGeneration', updated."labelClawbackGeneration",
    'stripeTransferId', updated."stripeTransferId",
    'transactionId', updated."shippoTransactionId",
    'rateObjectId', updated."labelClaimRateObjectId",
    'amountCents', updated."labelCostCents",
    'currency', updated."labelClaimCurrency",
    'attemptCount', updated."labelClawbackRetryCount",
    'labelPurchasedAt', updated."labelPurchasedAt" AT TIME ZONE 'UTC'
  ) ORDER BY updated."labelPurchasedAt", updated."createdAt", updated.id), '[]'::jsonb)
    INTO claimed
    FROM updated;

  RETURN claimed;
END
$grainline_order_label_clawback_claim_batch$;

DO $label_clawback_clock_after$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc AS proc
     WHERE proc.oid = pg_catalog.to_regprocedure('public.grainline_order_label_clawback_claim_batch(integer)')
       AND CURRENT_USER <> 'grainline_app_runtime'
       AND proc.proowner = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = CURRENT_USER)
       AND proc.prokind = 'f' AND proc.prosecdef AND NOT proc.proleakproof
       AND proc.provolatile = 'v' AND proc.proparallel = 'u'
       AND proc.proconfig = ARRAY['search_path=pg_catalog']::text[]
       AND pg_catalog.md5(proc.prosrc) = '8e2af62677078c79c4e42f67d9346c1b'
       AND pg_catalog.has_function_privilege('grainline_app_runtime', proc.oid, 'EXECUTE')
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.aclexplode(COALESCE(proc.proacl,
           pg_catalog.acldefault('f', proc.proowner))) AS acl
          WHERE acl.grantee NOT IN (proc.proowner,
            (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'grainline_app_runtime'))
             OR (acl.grantee <> proc.proowner AND (acl.is_grantable OR acl.grantor <> proc.proowner))
       )
  ) THEN
    RAISE EXCEPTION 'Label clawback clock after authority drifted';
  END IF;
END
$label_clawback_clock_after$;

DO $$
BEGIN
  -- The retry worker needs the original purchase time to safely replay a
  -- lost deduction. Without it, the next package cannot be released.
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid =
      'public.grainline_order_label_clawback_claim_batch(integer)'::regprocedure
      AND p.proowner=current_user::regrole AND p.prosecdef
      AND p.proconfig=ARRAY['search_path=pg_catalog']
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') =
          'eda0e89ee69103400c1e3b376513d38b834aec1cadb3dcfea4dedbf2d910c0c3'
      AND has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Label retry purchase clock missing or changed';
  END IF;
END $$;

CREATE TABLE public."OrderPackage" (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "orderId" text NOT NULL REFERENCES public."Order"(id) ON DELETE CASCADE,
  "itemId" text NOT NULL REFERENCES public."OrderItem"(id) ON DELETE CASCADE,
  unit int NOT NULL CHECK (unit BETWEEN 1 AND 99),
  "claimId" text UNIQUE,
  "transactionId" text UNIQUE,
  "rateId" text UNIQUE,
  cents integer CHECK (cents BETWEEN 0 AND 500000),
  carrier varchar(100),
  tracking varchar(100),
  "completedAt" timestamptz,
  "voidedAt" timestamptz CHECK ("voidedAt" IS NULL OR "transactionId" IS NOT NULL),
  "replacementCarrier" varchar(100),
  "replacementTracking" varchar(100),
  CHECK (("replacementTracking" IS NULL) = ("replacementCarrier" IS NULL)),
  CHECK ("replacementTracking" IS NULL OR "voidedAt" IS NOT NULL),
  "reversalId" text UNIQUE,
  UNIQUE ("orderId","itemId",unit),
  CHECK (num_nonnulls("claimId","transactionId","rateId",cents) IN (0,4)),
  CHECK (("completedAt" IS NULL) = (carrier IS NULL)),
  CHECK ("claimId" IS NULL OR "completedAt" IS NOT NULL)
);
CREATE UNIQUE INDEX "OrderPackage_tracking_per_order" ON public."OrderPackage"
  ("orderId",upper(replace(tracking,' ',''))) WHERE tracking IS NOT NULL;
ALTER TABLE public."OrderPackage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."OrderPackage" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public."OrderPackage" FROM PUBLIC, grainline_app_runtime;

-- The paid writer inserts each item after the order. No retrospective
-- splitting of earlier orders, and no dependency on the current Listing.
CREATE FUNCTION public.grainline_package_seed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT FROM public."Order" o WHERE o.id=NEW."orderId"
    AND o."sellerProfileId"=NEW."sellerProfileId" AND o."fulfillmentMethod"='SHIPPING'
    AND o."shippoRateObjectId" ~ '^quote-only:unit-v1:([A-Za-z0-9_-]{32}|seller-flat|seller-free)$') THEN
    INSERT INTO public."OrderPackage" ("orderId","itemId",unit)
      SELECT NEW."orderId",NEW.id,n FROM generate_series(1,NEW.quantity) n;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.grainline_package_seed() FROM PUBLIC, grainline_app_runtime;
CREATE TRIGGER grainline_package_seed AFTER INSERT ON public."OrderItem"
  FOR EACH ROW EXECUTE FUNCTION public.grainline_package_seed();

-- Match existing order retention and persist the reversal on the correct
-- package before the order-level claim can advance to another purchase.
CREATE FUNCTION public.grainline_package_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW."labelStatus"='VOIDED' AND OLD."labelStatus" IS DISTINCT FROM NEW."labelStatus"
     AND EXISTS (SELECT FROM public."OrderPackage" WHERE "orderId"=NEW.id
       AND "transactionId" IS NOT NULL AND "voidedAt" IS NULL) THEN
    RAISE EXCEPTION 'Reconcile each package label first' USING ERRCODE='23514';
  END IF;
  IF OLD."shippoRateObjectId" IS NOT NULL AND NEW."shippoRateObjectId" IS NULL THEN
    DELETE FROM public."OrderPackage" WHERE "orderId"=NEW.id;
  ELSIF NEW."labelClawbackReversalId" IS NOT NULL
    AND NEW."labelClawbackReversalId" IS DISTINCT FROM OLD."labelClawbackReversalId" THEN
    UPDATE public."OrderPackage" SET "reversalId"=NEW."labelClawbackReversalId"
      WHERE "orderId"=NEW.id AND "claimId"=NEW."labelClaimId";
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.grainline_package_sync() FROM PUBLIC, grainline_app_runtime;
CREATE TRIGGER grainline_package_sync AFTER UPDATE OF "shippoRateObjectId","labelClawbackReversalId","labelStatus"
  ON public."Order" FOR EACH ROW EXECUTE FUNCTION public.grainline_package_sync();

-- Both download readers check ownership first. Recheck the current order
-- hold even for a label issued before the hold or a bookmarked legacy URL.
-- Never gate a paid sibling on an unrelated package purchase failure.
CREATE FUNCTION public.grainline_label_download_allowed(target text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT o."paidAt" IS NOT NULL AND o."buyerDataPurgedAt" IS NULL
    AND o."sellerDeauthorizedAt" IS NULL AND NOT o."paymentOpenDisputeBlocked"
    AND NOT EXISTS (
      SELECT FROM public."Case" c WHERE c."orderId"=o.id
        AND c.status::text IN ('OPEN','IN_DISCUSSION','PENDING_CLOSE','UNDER_REVIEW')
    )
    AND NOT public.grainline_order_refund_blocks_fulfillment(
      o.id,o."sellerRefundId",o."sellerRefundLockedAt",o."paymentRefundBlocked",
      o."sellerRefundAmountCents",coalesce(o."chargedTotalCents",
        coalesce(o."itemsSubtotalCents",0) + coalesce(o."shippingAmountCents",0)
        + coalesce(o."giftWrappingPriceCents",0) + coalesce(o."taxAmountCents",0)))
  FROM public."Order" o WHERE o.id=target;
$$;
REVOKE ALL ON FUNCTION public.grainline_label_download_allowed(text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

CREATE FUNCTION public.grainline_order_packages(actor text, target text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object(
    'held',CASE WHEN s."userId"=actor THEN COALESCE(
      o."labelClaimStatus" IN ('PROVIDER_PENDING','PROVIDER_AMBIGUOUS','PROVIDER_RECORDED')
      OR o."labelClawbackStatus"='MANUAL_REVIEW',false) ELSE false END,
    'packages',COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id',p.id,'itemId',p."itemId",'unit',p.unit,'carrier',coalesce(p."replacementCarrier",p.carrier),
        'tracking',coalesce(p."replacementTracking",p.tracking),'replacement',p."replacementTracking" IS NOT NULL,
        'voided',p."voidedAt" IS NOT NULL,'cents',CASE WHEN s."userId"=actor THEN p.cents END
      ) ORDER BY p."itemId",p.unit)
      FROM public."OrderPackage" p WHERE p."orderId"=o.id
    ),'[]'::jsonb))
    || CASE WHEN s."userId"=actor AND o."labelStatus"='PURCHASED'
      THEN jsonb_build_object('downloadAllowed',public.grainline_label_download_allowed(o.id))
      ELSE '{}'::jsonb END
  FROM public."Order" o
    JOIN public."User" u ON u.id=actor AND NOT u.banned AND u."deletedAt" IS NULL
    LEFT JOIN public."SellerProfile" s ON s.id=o."sellerProfileId"
  WHERE o.id=target AND (s."userId"=actor OR o."buyerId"=actor);
$$;
CREATE FUNCTION public.grainline_order_package_download(actor text, target text, parcel uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT CASE WHEN public.grainline_label_download_allowed(o.id) IS NOT TRUE
    THEN jsonb_build_object('outcome','conflict','reason','label_unavailable')
    ELSE jsonb_build_object('orderId',o.id,'outcome','ready','transactionId',p."transactionId",
      'rateObjectId',p."rateId",'amountCents',p.cents,'currency',lower(o.currency)) END
  FROM public."OrderPackage" p JOIN public."Order" o ON o.id=p."orderId"
    JOIN public."SellerProfile" s ON s.id=o."sellerProfileId" AND s."userId"=actor
    JOIN public."User" u ON u.id=actor AND NOT u.banned AND u."deletedAt" IS NULL
  WHERE o.id=target AND p.id=parcel AND p."voidedAt" IS NULL AND p."transactionId" IS NOT NULL AND o."labelStatus"='PURCHASED';
$$;
REVOKE ALL ON FUNCTION public.grainline_order_packages(text,text),
  public.grainline_order_package_download(text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.grainline_order_packages(text,text),
  public.grainline_order_package_download(text,text,uuid) TO grainline_app_runtime;

-- Reuse the staff detail authorization including the real session login.
-- No postage, purchase credentials or printable label identifiers.
CREATE FUNCTION public.grainline_order_staff_packages(actor text, target text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT jsonb_agg(jsonb_build_object('itemId',p."itemId",'unit',p.unit,
      'carrier',coalesce(p."replacementCarrier",p.carrier),
      'tracking',coalesce(p."replacementTracking",p.tracking),'replacement',p."replacementTracking" IS NOT NULL,'voided',p."voidedAt" IS NOT NULL,
      'labelPackageId',CASE WHEN p."transactionId" IS NOT NULL AND p."voidedAt" IS NULL THEN p.id END) ORDER BY p."itemId",p.unit)
    FROM public.grainline_order_staff_detail_v2(actor,target) d
    JOIN public."OrderPackage" p ON p."orderId"=d.order_id
    WHERE SESSION_USER='grainline_staff_read_runtime'
      AND d.buyer_data_purged_at_epoch_millis IS NULL;
$$;
REVOKE ALL ON FUNCTION public.grainline_order_staff_packages(text,text) FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_staff_packages(text,text) TO grainline_staff_read_runtime;

CREATE FUNCTION public.grainline_order_staff_package_void(actor text, target text, parcel uuid, evidence text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  locked public."Order"%ROWTYPE;
  result text;
BEGIN
  IF SESSION_USER <> 'grainline_staff_read_runtime' THEN
    RAISE insufficient_privilege;
  END IF;
  PERFORM 1 FROM public."User" WHERE id=actor AND role::text IN ('ADMIN','EMPLOYEE')
    AND NOT banned AND "deletedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  IF evidence IS NULL OR length(btrim(evidence)) NOT BETWEEN 10 AND 1000 THEN
    RAISE check_violation;
  END IF;
  SELECT * INTO locked FROM public."Order" WHERE id=target FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  IF locked."labelStatus" IS DISTINCT FROM 'PURCHASED' OR locked."buyerDataPurgedAt" IS NOT NULL
    OR NOT EXISTS (SELECT FROM public."OrderPackage" WHERE "orderId"=target
      AND id=parcel AND "transactionId" IS NOT NULL AND "voidedAt" IS NULL)
  THEN RETURN 'not_purchased'; END IF;
  IF (locked."labelClaimStatus" IS NOT NULL AND locked."labelClaimStatus"<>'FINALIZED')
    OR coalesce(locked."labelClawbackStatus",'') NOT IN ('REVERSED','NOT_REQUIRED')
  THEN RETURN 'active_clawback'; END IF;

  -- Reuse the isolated staff audit and note length checks. Roll back both
  -- writes if the final order transition cannot fit its own review note.
  BEGIN
    result := public.grainline_order_staff_append_note(actor,target,
      'Package label void/reconciliation '||parcel::text||': '||btrim(evidence));
    IF result<>'updated' THEN RETURN result; END IF;
    DELETE FROM public."OrderShippingRateQuote" WHERE "orderId"=target;
    UPDATE public."OrderPackage" SET "voidedAt"=clock_timestamp() WHERE id=parcel AND "orderId"=target;
    IF EXISTS (SELECT FROM public."OrderPackage" WHERE "orderId"=target
      AND "transactionId" IS NOT NULL AND "voidedAt" IS NULL) THEN
      UPDATE public."Order" SET "reviewNeeded"=true WHERE id=target;
      RETURN 'updated';
    END IF;
    result := public.grainline_order_staff_record_label_voided(actor,target);
    IF result IS DISTINCT FROM 'updated' THEN RAISE SQLSTATE 'GL001'; END IF;
  EXCEPTION WHEN SQLSTATE 'GL001' THEN RETURN result;
  END;
  RETURN 'updated';
END $$;
REVOKE ALL ON FUNCTION public.grainline_order_staff_package_void(text,text,uuid,text) FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_staff_package_void(text,text,uuid,text) TO grainline_staff_read_runtime;

-- Owner-only lookup. Every writer already serializes on Order FOR UPDATE.
CREATE FUNCTION public.grainline_next_package(target text) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT id FROM public."OrderPackage" WHERE "orderId"=target AND "completedAt" IS NULL
  ORDER BY "itemId",unit LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.grainline_next_package(text) FROM PUBLIC, grainline_app_runtime;

-- A stale or generic download link must never choose a box for the maker.
DO $download$
DECLARE
  prior pg_proc%ROWTYPE;
  marker text := 'WHEN source_order."labelStatus"';
BEGIN
  SELECT * INTO STRICT prior FROM pg_proc WHERE oid =
    'public.grainline_order_seller_label_download(text,text)'::regprocedure;
  IF encode(sha256(convert_to(prior.prosrc,'UTF8')),'hex') <>
     'a140db4465074d863e132c53988d6ec4431b3311c123e711c0f86bd7d0b472b6'
     OR prior.proowner<>current_user::regrole OR NOT prior.prosecdef
     OR prior.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
     OR prior.proparallel<>'s' OR NOT has_function_privilege('grainline_app_runtime',prior.oid,'EXECUTE')
     OR EXISTS (
       SELECT FROM aclexplode(coalesce(prior.proacl,acldefault('f',prior.proowner))) a
       WHERE a.grantee<>prior.proowner AND
         (a.grantee<>'grainline_app_runtime'::regrole OR a.is_grantable OR a.grantor<>prior.proowner)
     )
     OR strpos(prior.prosrc,marker)=0 THEN
    RAISE EXCEPTION 'Label download predecessor drift';
  END IF;
  EXECUTE replace(pg_get_functiondef(prior.oid), marker,
    'WHEN EXISTS (SELECT FROM public."OrderPackage" p WHERE p."orderId"=source_order.id)
      OR public.grainline_label_download_allowed(source_order.id) IS NOT TRUE
      OR source_order."labelStatus"');
  -- The refund review predicate can consult parallel-unsafe routines.
  ALTER FUNCTION public.grainline_order_seller_label_download(text,text) PARALLEL UNSAFE;
END $download$;

-- Retain the exact reviewed refund, account, address, dispute, case,
-- rate, notification, audit and retry checks from the pinned predecessors.
DO $patch$
DECLARE
  spec record; def text; prior pg_proc%ROWTYPE; original text; updated text;
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    ('label_preflight','f23af14bd1e9f6e0c95caa72fd06267dd349c9bee6827f225b489fd33166132d'),
    ('label_quote_replace','c6a8596807b65d751832c7696eab45c106d918d035ae593b0a59143180e73b89'),
    ('label_claim','43df78faad19f8f72df87f3e1dbf0ba23a35755ede3ce57af15b4e1ac4bc91a6'),
    ('label_provider_record','a5238ad04c45267f70ac02547b5cea3812009ced1deb8f10c5714ca9970a5bf1'),
    ('fulfillment_transition','6c8c727e659a6d9becc93c0556d0de0b5a024c542c6436c7956ea407921bce11')
  ) AS specs(suffix,digest) LOOP
    SELECT * INTO STRICT prior FROM pg_proc WHERE pronamespace='public'::regnamespace
      AND proname='grainline_order_seller_'||spec.suffix;
    IF encode(sha256(convert_to(prior.prosrc,'UTF8')),'hex') <> spec.digest
       OR prior.proowner<>current_user::regrole OR NOT prior.prosecdef
       OR prior.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog'] THEN
      RAISE EXCEPTION 'Label predecessor drift %',spec.suffix;
    END IF;
    def := pg_get_functiondef(prior.oid);
    def := replace(def, E'DECLARE\n', E'DECLARE\n  parcel uuid;\n  partial boolean := false;\n');
    IF spec.suffix='label_preflight' THEN
      def := replace(def, 'IF source_order."labelStatus"::text = ''PURCHASED'' THEN',
        $src$IF source_order."buyerDataPurgedAt" IS NOT NULL THEN
    RETURN jsonb_build_object('outcome','conflict','reason','state_changed');
  END IF;
  parcel := public.grainline_next_package(source_order.id);
  IF parcel IS NOT NULL AND EXISTS (SELECT FROM public."OrderPackage"
      WHERE "orderId"=source_order.id AND "voidedAt" IS NOT NULL AND "replacementTracking" IS NULL) THEN
    RETURN jsonb_build_object('outcome','conflict','reason','state_changed');
  END IF;
  IF source_order."labelStatus"::text = 'PURCHASED' AND
    (parcel IS NULL OR coalesce(source_order."labelClawbackStatus",'') NOT IN ('NOT_REQUIRED','REVERSED')) THEN$src$);
      def := replace(def, 'IF snapshot_items = total_items THEN',
        $src$IF parcel IS NOT NULL THEN
    SELECT (i."listingSnapshot"->>'shippingWeightGrams')::numeric,
           (i."listingSnapshot"->>'shippingLengthCm')::numeric,
           (i."listingSnapshot"->>'shippingWidthCm')::numeric,
           (i."listingSnapshot"->>'shippingHeightCm')::numeric
      INTO package_weight,package_length,package_width,package_height
      FROM public."OrderPackage" p JOIN public."OrderItem" i ON i.id=p."itemId"
      WHERE p.id=parcel AND i."orderId"=source_order.id AND i."listingSnapshot"->>'shippingPackageComplete'='true';
    package_source := 'CHECKOUT_SNAPSHOT';
  ELSIF snapshot_items = total_items THEN$src$);
      def := replace(def,'''packageSource'', package_source', '''packageId'',parcel,''packageSource'', package_source');
    ELSE
      def := replace(def, 'IF locked_order."paidAt" IS NULL', $src$parcel := public.grainline_next_package(locked_order.id);
  IF locked_order."paidAt" IS NULL$src$);
      def := replace(def, 'locked_order."labelStatus"::text = ''PURCHASED''',
        $src$(locked_order."labelStatus"::text = 'PURCHASED' AND (parcel IS NULL OR
       COALESCE(locked_order."labelClawbackStatus",'') NOT IN ('NOT_REQUIRED','REVERSED')))$src$);
    END IF;

    IF spec.suffix IN ('label_quote_replace','label_claim') THEN
      def := replace(def, 'parcel := public.grainline_next_package(locked_order.id);',
        $src$-- Retention may have committed while this request waited for
  -- the order lock. Never claim a new label against a removed destination.
  IF locked_order."buyerDataPurgedAt" IS NOT NULL
     OR NULLIF(pg_catalog.btrim(locked_order."shipToLine1"), '') IS NULL THEN
    RETURN jsonb_build_object('outcome','conflict','reason','state_changed');
  END IF;
  parcel := public.grainline_next_package(locked_order.id);
  IF parcel IS NOT NULL AND EXISTS (SELECT FROM public."OrderPackage"
      WHERE "orderId"=locked_order.id AND "voidedAt" IS NOT NULL AND "replacementTracking" IS NULL) THEN
    RETURN jsonb_build_object('outcome','conflict','reason','state_changed');
  END IF;$src$);
    END IF;
    IF spec.suffix='label_quote_replace' THEN
      def := replace(def,'IF pg_catalog.jsonb_typeof(rate) <> ''object''',
        $src$IF rate->>'packageId' IS DISTINCT FROM parcel::text OR rate->>'objectId' LIKE 'quote-only:%'
       OR EXISTS (SELECT FROM public."OrderPackage" p WHERE p."rateId"=rate->>'objectId') THEN
      RETURN jsonb_build_object('outcome','conflict','reason','state_changed');
    END IF;
    IF pg_catalog.jsonb_typeof(rate) <> 'object'$src$);
    ELSIF spec.suffix='label_claim' THEN
      def := replace(def, 'selected_rate_id := p_rate_object_id;', $src$IF selected_rate->>'packageId' IS DISTINCT FROM parcel::text
       OR EXISTS (SELECT FROM public."OrderPackage" WHERE "rateId"=p_rate_object_id) THEN
      RETURN jsonb_build_object('outcome','conflict','reason','state_changed');
    END IF;
    selected_rate_id := p_rate_object_id;$src$);
      def := replace(def,'claim_generation := locked_order.', $src$IF parcel IS NOT NULL THEN
    DELETE FROM public."OrderShippingRateQuote" WHERE "orderId"=locked_order.id;
  END IF;
  claim_generation := locked_order.$src$);
    ELSIF spec.suffix='label_provider_record' THEN
      def := replace(def, 'IF refund_blocks_fulfillment THEN', $src$parcel := public.grainline_next_package(locked_order.id);
    IF parcel IS NOT NULL THEN
      UPDATE public."OrderPackage" SET "claimId"=p_claim_id,"transactionId"=p_transaction_id,
        "rateId"=p_provider_rate_object_id,cents=p_amount_cents,carrier=p_carrier,
        tracking=p_tracking_number,"completedAt"=clock_timestamp() WHERE id=parcel;
      partial := public.grainline_next_package(locked_order.id) IS NOT NULL;
    END IF;
    IF refund_blocks_fulfillment THEN$src$);
      -- Keep the actual refund predicate intact in staff notes and settlement.
      FOREACH original IN ARRAY ARRAY['"fulfillmentStatus"','"shippedAt"','"trackingCarrier"','"trackingNumber"'] LOOP
        def := replace(def,original||' = CASE WHEN refund_blocks_fulfillment',
          original||' = CASE WHEN partial OR refund_blocks_fulfillment');
      END LOOP;
      def := replace(def,'''newStatus'', CASE WHEN refund_blocks_fulfillment',
        '''newStatus'', CASE WHEN partial OR refund_blocks_fulfillment');
      def := replace(def, 'CASE WHEN refund_blocks_fulfillment THEN ''ORDER_LABEL_REFUND_RACE_RECORDED''',
        $src$CASE WHEN refund_blocks_fulfillment THEN 'ORDER_LABEL_REFUND_RACE_RECORDED'
        WHEN partial THEN 'ORDER_PACKAGE_LABEL_RECORDED'$src$);
      def := replace(def, 'CASE WHEN refund_blocks_fulfillment THEN ''label_refund_race''',
        $src$CASE WHEN refund_blocks_fulfillment THEN 'label_refund_race' WHEN partial THEN 'package_label'$src$);
      def := replace(def,'''trackingNumber'', locked_order."labelTrackingNumber",',
        $src$'trackingNumber', locked_order."labelTrackingNumber",
    'multiplePackages', EXISTS (SELECT FROM public."OrderPackage" WHERE "orderId"=locked_order.id),$src$);
      def := replace(def,'''Shipped via '' || p_carrier,',
        $src$CASE WHEN EXISTS (SELECT FROM public."OrderPackage" WHERE "orderId"=locked_order.id)
        THEN 'View your order to track each package.' ELSE 'Shipped via ' || p_carrier END,$src$);
      def := replace(def,'IF NOT refund_blocks_fulfillment', $src$IF NOT refund_blocks_fulfillment AND NOT partial
     AND NOT EXISTS (SELECT FROM public."OrderPackage" WHERE "orderId"=locked_order.id AND "completedAt" IS NULL)$src$);
    ELSIF spec.suffix='fulfillment_transition' THEN
      -- Never invent a pickup agreement or dispatch an ambiguous old order.
      -- Preserve legacy shipping when a street still exists. The package
      -- variant inherits the same checks on the locked row.
      def := replace(def, $src$IF locked_order."fulfillmentMethod"::text <> 'PICKUP' THEN$src$,
        $src$IF locked_order."fulfillmentMethod"::text IS DISTINCT FROM 'PICKUP' THEN$src$);
      def := replace(def, $src$IF COALESCE(locked_order."fulfillmentMethod"::text, 'SHIPPING') <> 'SHIPPING' THEN$src$,
        $src$IF locked_order."buyerDataPurgedAt" IS NOT NULL
       OR (locked_order."fulfillmentMethod" IS NULL AND NULLIF(pg_catalog.btrim(locked_order."shipToLine1"), '') IS NULL)
       OR COALESCE(locked_order."fulfillmentMethod"::text, 'SHIPPING') <> 'SHIPPING' THEN$src$);
      -- Only an explicit current package can accept manual tracking.
      original := def;
      def := replace(def, 'next_status := ''SHIPPED'';', $src$IF parcel IS NOT NULL THEN
      RETURN jsonb_build_object('outcome','conflict','reason','state_changed');
    END IF;
    next_status := 'SHIPPED';$src$);
      updated := replace(original,'grainline_order_seller_fulfillment_transition(',
        'grainline_order_package_ship(p_package_id uuid, ');
      updated := replace(updated, 'next_status := ''SHIPPED'';', $src$IF parcel IS NULL OR EXISTS (
      SELECT FROM public."OrderPackage" WHERE "orderId"=locked_order.id
        AND upper(replace(normalized_tracking,' ','')) IN (
          upper(replace(tracking,' ','')), upper(replace("replacementTracking",' ','')))) THEN
      RETURN jsonb_build_object('outcome','conflict','reason','state_changed');
    END IF;
    -- A voided purchase is immutable. Bind new outside tracking to that
    -- exact box before advancing, retaining the original transaction.
    IF EXISTS (SELECT FROM public."OrderPackage" WHERE "orderId"=locked_order.id
        AND "voidedAt" IS NOT NULL AND "replacementTracking" IS NULL) THEN
      UPDATE public."OrderPackage"
        SET "replacementCarrier"=normalized_carrier,"replacementTracking"=normalized_tracking
        WHERE replacing AND id=p_package_id AND "orderId"=locked_order.id
          AND "voidedAt" IS NOT NULL AND "replacementTracking" IS NULL;
      IF NOT FOUND THEN
        RETURN jsonb_build_object('outcome','conflict','reason','state_changed');
      END IF;
      INSERT INTO public."SystemAuditLog" (id,"actorType","actorId",action,"targetType","targetId",metadata,"createdAt")
      VALUES ('order-fulfillment-audit:'||gen_random_uuid()::text,'user',locked_actor.id,
        'ORDER_PACKAGE_TRACKING_REPLACED','ORDER',locked_order.id,jsonb_build_object('packageId',p_package_id),
        clock_timestamp() AT TIME ZONE 'UTC');
      RETURN jsonb_build_object('outcome','package_recorded','orderId',locked_order.id,'packageId',p_package_id);
    END IF;
    IF replacing OR p_package_id IS DISTINCT FROM parcel THEN
      RETURN jsonb_build_object('outcome','conflict','reason','state_changed');
    END IF;
    UPDATE public."OrderPackage" SET carrier=normalized_carrier,tracking=normalized_tracking,
      "completedAt"=clock_timestamp() WHERE id=parcel;
    DELETE FROM public."OrderShippingRateQuote" WHERE "orderId"=locked_order.id;
    IF public.grainline_next_package(locked_order.id) IS NOT NULL THEN
      INSERT INTO public."SystemAuditLog" (id,"actorType","actorId",action,"targetType","targetId",metadata,"createdAt")
      VALUES ('order-fulfillment-audit:'||gen_random_uuid()::text,'user',locked_actor.id,
        'ORDER_PACKAGE_TRACKING_RECORDED','ORDER',locked_order.id,jsonb_build_object('packageId',parcel),
        clock_timestamp() AT TIME ZONE 'UTC');
      RETURN jsonb_build_object('outcome','package_recorded','orderId',locked_order.id,'packageId',parcel);
    END IF;
    next_status := 'SHIPPED';$src$);
      -- Normalize only after capturing the explicit replacement intent so both
      -- paths inherit every original tracking and order eligibility check.
      updated := replace(updated, E'DECLARE\n', E'DECLARE\n  replacing boolean := p_action = ''replace_tracking'';\n');
      updated := replace(updated, E'BEGIN\n', E'BEGIN\n  IF replacing THEN p_action := ''shipped''; END IF;\n');
      updated := replace(updated, 'OR p_action IS NULL', 'OR p_action IS DISTINCT FROM ''shipped''');
      -- Replacing a reconciled label never transitions the order a second
      -- time. Keep the order lock and the original case and payment guards.
      updated := replace(updated, 'IF locked_order."fulfillmentStatus"::text <> ''PENDING'' THEN',
        $src$IF (locked_order."fulfillmentStatus"::text IS DISTINCT FROM 'PENDING'
      AND NOT (replacing AND locked_order."fulfillmentStatus" IS NOT DISTINCT FROM 'SHIPPED'))
    OR (replacing AND (locked_order."buyerDataPurgedAt" IS NOT NULL
      OR locked_order."deliveredAt" IS NOT NULL OR locked_order."shippedAt" IS NULL
        AND locked_order."fulfillmentStatus"::text='SHIPPED')) THEN$src$);
      updated := replace(updated, 'parcel := public.grainline_next_package(locked_order.id);',
        'parcel := CASE WHEN replacing THEN p_package_id ELSE public.grainline_next_package(locked_order.id) END;');
      -- Keep the last carrier in the audit without attributing every package to it.
      updated := replace(updated, '''trackingCarrier'', CASE WHEN p_action', '''lastPackageCarrier'', CASE WHEN p_action');
      EXECUTE updated;
      REVOKE ALL ON FUNCTION public.grainline_order_package_ship(uuid,text,text,text,text,text) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION public.grainline_order_package_ship(uuid,text,text,text,text,text) TO grainline_app_runtime;
    END IF;
    EXECUTE def;
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=prior.oid AND proacl IS NOT DISTINCT FROM prior.proacl
      AND prosecdef AND proconfig=prior.proconfig AND proowner=prior.proowner
      AND prosrc LIKE '%grainline_next_package%') THEN
      RAISE EXCEPTION 'Package guard drift %',spec.suffix;
    END IF;
  END LOOP;
END $patch$;

-- A later purchase reuses the order claim slot but retains the most recent
-- successful transaction. Only the operator can release an ambiguous claim.
DO $release$
DECLARE
  prior pg_proc%ROWTYPE;
  def text;
  guard text;
  -- Both owner operations use the same clock and eligibility rule. A lost
  -- worker can leave a claim pending without ever recording ambiguity.
  eligible text := $src$(o."labelClaimStatus" = 'PROVIDER_AMBIGUOUS' OR
        (o."labelClaimStatus" = 'PROVIDER_PENDING'
         AND o."labelClaimStartedAt" <= (statement_timestamp() AT TIME ZONE 'UTC') - interval '30 minutes'))$src$;
BEGIN
  SELECT * INTO STRICT prior FROM pg_proc
    WHERE oid='public.grainline_order_label_ambiguous_claim_read(text,text,text,bigint)'::regprocedure;
  IF encode(sha256(convert_to(prior.prosrc,'UTF8')),'hex') <> '341e6ece9b56c9eb99e9c0e45edb11062ca5f45563e35880a539f250018430a8'
     OR prior.proowner<>current_user::regrole OR NOT prior.prosecdef
     OR prior.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
     OR EXISTS (SELECT FROM aclexplode(coalesce(prior.proacl,acldefault('f',prior.proowner)))
                WHERE grantee<>prior.proowner) THEN
    RAISE EXCEPTION 'Unexpected label recovery read predecessor';
  END IF;
  guard := replace(eligible,'o."','source_order."');
  def := replace(pg_get_functiondef(prior.oid), $src$source_order."labelClaimStatus" = 'PROVIDER_AMBIGUOUS'$src$, guard);
  IF strpos(def,guard)=0 THEN RAISE EXCEPTION 'Missing label recovery read guard'; END IF;
  EXECUTE def;

  SELECT * INTO STRICT prior FROM pg_proc
    WHERE oid='public.grainline_order_label_ambiguous_release(text,text,text,bigint,text,text)'::regprocedure;
  IF encode(sha256(convert_to(prior.prosrc,'UTF8')),'hex') <> '66b83a08cd46e5e185123734a5831998657679d219c223fdcf1b544100d0138e'
     OR prior.proowner<>current_user::regrole OR NOT prior.prosecdef
     OR prior.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
     OR EXISTS (SELECT FROM aclexplode(coalesce(prior.proacl,acldefault('f',prior.proowner)))
                WHERE grantee<>prior.proowner) THEN
    RAISE EXCEPTION 'Unexpected label recovery predecessor';
  END IF;
  guard := $src$OR ((locked_order."shippoTransactionId" IS NOT NULL OR locked_order."labelStatus"::text = 'PURCHASED')
         AND NOT EXISTS (
           SELECT FROM public."OrderPackage" paid
           WHERE paid."orderId"=locked_order.id AND paid."transactionId"=locked_order."shippoTransactionId"
             AND paid."claimId"<>p_claim_id AND paid."rateId"<>locked_order."labelClaimRateObjectId"
             AND locked_order."labelStatus"::text='PURCHASED'
             AND locked_order."labelClawbackStatus" IN ('REVERSED','NOT_REQUIRED')
             AND public.grainline_next_package(locked_order.id) IS NOT NULL)) THEN$src$;
  def := replace(pg_get_functiondef(prior.oid), $src$OR locked_order."shippoTransactionId" IS NOT NULL
     OR locked_order."labelStatus"::text = 'PURCHASED' THEN$src$, guard);
  IF strpos(def,guard)=0 THEN RAISE EXCEPTION 'Missing prior label guard'; END IF;
  def := replace(def, 'p_resolution <>', 'p_resolution IS DISTINCT FROM');
  guard := replace(eligible,'o."','locked_order."') || ' IS NOT TRUE';
  def := replace(def, $src$locked_order."labelClaimStatus" <> 'PROVIDER_AMBIGUOUS'$src$, guard);
  IF strpos(def,guard)=0 THEN RAISE EXCEPTION 'Missing locked label recovery guard'; END IF;
  EXECUTE def;

  -- Extend the existing hourly count of orders needing manual label review.
  -- The partial claim index excludes orders that never requested postage.
  SELECT * INTO STRICT prior FROM pg_proc
    WHERE oid='public.grainline_order_ops_health_summary()'::regprocedure;
  IF encode(sha256(convert_to(prior.prosrc,'UTF8')),'hex') <> '35529b05c04015c3c6caab0fe6ef59043a92c57a6d6fe16f65b39b1a0a234cac'
     OR prior.proowner<>current_user::regrole OR NOT prior.prosecdef
     OR prior.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
     OR NOT has_function_privilege('grainline_app_runtime',prior.oid,'EXECUTE')
     OR EXISTS (SELECT FROM aclexplode(coalesce(prior.proacl,acldefault('f',prior.proowner)))
                WHERE grantee NOT IN (prior.proowner,'grainline_app_runtime'::regrole)) THEN
    RAISE EXCEPTION 'Unexpected label review summary predecessor';
  END IF;
  guard := $src$source_order."labelClawbackStatus" = 'MANUAL_REVIEW'
            OR (source_order."labelClaimId" IS NOT NULL AND $src$
    || replace(eligible,'o."','source_order."') || ')';
  def := replace(pg_get_functiondef(prior.oid), $src$source_order."labelClawbackStatus" = 'MANUAL_REVIEW'$src$, guard);
  IF strpos(def,guard)=0 THEN RAISE EXCEPTION 'Missing label review count'; END IF;
  EXECUTE def;

  -- Reuse the alert predicate before pagination. Only the existing staff wrapper
  -- can reach this projection. Do not expose claims or provider IDs in the queue.
  SELECT * INTO STRICT prior FROM pg_proc
    WHERE oid='public.grainline_order_staff_page(text,text,integer,integer)'::regprocedure;
  IF encode(sha256(convert_to(prior.prosrc,'UTF8')),'hex') <> '88c8e155f49eaca3c1c6c40d0e2824281b0e59fb2bca4823eb3d7d0ed168bc4b'
     OR prior.proowner<>current_user::regrole OR NOT prior.prosecdef
     OR prior.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
     OR EXISTS (SELECT FROM aclexplode(coalesce(prior.proacl,acldefault('f',prior.proowner)))
                WHERE grantee<>prior.proowner) THEN
    RAISE EXCEPTION 'Unexpected staff order page predecessor';
  END IF;
  def := replace(pg_get_functiondef(prior.oid),
    $src$p_scope NOT IN ('ALL', 'REVIEW_NEEDED')$src$,
    $src$p_scope NOT IN ('ALL', 'REVIEW_NEEDED', 'LABEL_REVIEW')$src$);
  def := replace(def, $src$p_scope = 'ALL' OR source_order."reviewNeeded" = true$src$,
    $src$p_scope = 'ALL' OR (p_scope = 'REVIEW_NEEDED' AND source_order."reviewNeeded" = true)
        OR (p_scope = 'LABEL_REVIEW' AND ($src$ || guard || '))');
  def := replace(def, $src$page_row."reviewNeeded",$src$,
    $src$page_row."reviewNeeded",
      CASE WHEN p_scope = 'LABEL_REVIEW' THEN
        CASE WHEN page_row."labelClawbackStatus" = 'MANUAL_REVIEW' THEN 'cost' ELSE 'purchase' END
      END AS label_review,$src$);
  def := replace(def, $src$'id', projected_row.id,$src$,
    $src$'id', projected_row.id,
          'labelReview', projected_row.label_review,$src$);
  IF strpos(def,guard)=0 OR strpos(def,'projected_row.label_review')=0 THEN
    RAISE EXCEPTION 'Missing staff label review scope';
  END IF;
  EXECUTE def;
END $release$;

-- A paid first label is normal while the second box is still pending.
-- Preserve the existing hold on unresolved purchases, including legacy orders.
DO $cases$
DECLARE spec record; prior pg_proc%ROWTYPE; def text; predicate text;
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    ('grainline_case_open','929928090f5b50b718cd4e09f2d8f0ffab72343ba5b5d0c971e9a7110be063d2',
      'locked_order."labelStatus" = ''PURCHASED''::public."LabelStatus"', 'locked_order.id'),
    ('grainline_order_buyer_detail_v4','e5d15680f411f9e0de3233b4d2c48b5e0f00fe682337f8652d3a5ed95ecffc9e',
      'source_order."labelStatus"::text IS NOT DISTINCT FROM ''PURCHASED''','source_order.id')
  ) AS specs(fn,digest,marker,target) LOOP
    SELECT * INTO STRICT prior FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=spec.fn;
    IF encode(sha256(convert_to(prior.prosrc,'UTF8')),'hex') <> spec.digest
       OR prior.proowner<>current_user::regrole OR NOT prior.prosecdef
       OR prior.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog'] THEN
      RAISE EXCEPTION 'Unexpected case predecessor %',spec.fn;
    END IF;
    predicate := spec.marker || ' AND NOT EXISTS (
      SELECT FROM public."Order" settled JOIN public."OrderPackage" shipped
        ON shipped."orderId"=settled.id AND shipped."transactionId"=settled."shippoTransactionId"
      WHERE settled.id='||spec.target||'
        AND (settled."labelClaimStatus" IS NULL OR
          (settled."labelClaimStatus"=''FINALIZED'' AND shipped."claimId"=settled."labelClaimId"))
        AND settled."labelClawbackStatus" IN (''REVERSED'',''NOT_REQUIRED'')
        AND EXISTS (SELECT FROM public."OrderPackage" remaining
          WHERE remaining."orderId"=settled.id AND remaining."completedAt" IS NULL))';
    def := replace(pg_get_functiondef(prior.oid),spec.marker,predicate);
    IF strpos(def,predicate)=0 THEN RAISE EXCEPTION 'Missing case condition'; END IF;
    EXECUTE def;
  END LOOP;
END $cases$;

-- Verify the actual generated definitions, including the legacy order operations.
DO $postflight$
DECLARE
  definitions text;
BEGIN
  SELECT encode(sha256(convert_to(string_agg(pg_get_functiondef(oid), E'\n' ORDER BY proname COLLATE "C"), 'UTF8')), 'hex')
  INTO definitions
  FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN
    ('grainline_order_staff_page','grainline_order_ops_health_summary','grainline_order_label_ambiguous_claim_read','grainline_order_label_ambiguous_release','grainline_order_label_clawback_claim_batch','grainline_order_seller_label_download',
     'grainline_order_seller_label_preflight','grainline_order_seller_label_quote_replace',
     'grainline_order_seller_label_claim','grainline_order_seller_label_provider_record',
     'grainline_order_seller_fulfillment_transition','grainline_case_open','grainline_order_buyer_detail_v4',
     'grainline_package_seed','grainline_package_sync','grainline_next_package','grainline_label_download_allowed','grainline_order_packages',
     'grainline_order_package_download','grainline_order_staff_packages','grainline_order_staff_package_void','grainline_order_package_ship');
  IF definitions IS DISTINCT FROM 'b08ba353a03ef54ae5f869949c2f8b610871748404f03cebdb596b8f3ec014ea' THEN
    RAISE EXCEPTION 'Package routine definitions changed %', definitions;
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_class c WHERE c.oid='public."OrderPackage"'::regclass
      AND relowner=current_user::regrole AND relrowsecurity AND relforcerowsecurity
      AND NOT EXISTS (SELECT FROM pg_policy WHERE polrelid=c.oid)
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(relacl,acldefault('r',relowner))) a
        WHERE a.grantee<>relowner)
  ) THEN
    RAISE EXCEPTION 'Package table must remain owner only';
  END IF;
  -- No extra grants, including inherited defaults on newly created routines.
  IF EXISTS (
    SELECT FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    WHERE p.pronamespace='public'::regnamespace AND p.proname IN
      ('grainline_package_seed','grainline_package_sync','grainline_next_package','grainline_label_download_allowed',
       'grainline_order_staff_packages','grainline_order_staff_package_void','grainline_order_packages',
       'grainline_order_package_download','grainline_order_package_ship')
      AND (p.proowner<>current_user::regrole OR (a.grantee<>p.proowner AND
        (a.is_grantable OR a.grantee IS DISTINCT FROM CASE
          WHEN p.proname IN ('grainline_order_staff_packages','grainline_order_staff_package_void') THEN 'grainline_staff_read_runtime'::regrole::oid
          WHEN p.proname IN ('grainline_order_packages','grainline_order_package_download',
            'grainline_order_package_ship') THEN 'grainline_app_runtime'::regrole::oid
        END)))
  ) THEN
    RAISE EXCEPTION 'Unexpected package execution grant';
  END IF;
END $postflight$;
COMMIT;
