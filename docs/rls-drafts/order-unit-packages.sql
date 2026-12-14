-- Historical isolated fixture. Use prisma/staged/20261213010000_prepare_order_unit_packages/migration.sql for release review.
-- Rehearsal only. Requires order-manual-tracking-label-claims.sql and order-label-clawback-clock.sql.
-- Preserve the existing single in-flight provider claim and money retry
-- protocol per order. Each completed parcel has its own permanent identity.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;
DO $$
BEGIN
  IF current_setting('grainline.disposable_lab',true) IS DISTINCT FROM 'label_claims'
     OR current_user <> 'ci' OR current_database() <> 'grainline_ci' THEN
    RAISE EXCEPTION 'Disposable label lab required';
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
CREATE TRIGGER grainline_package_sync AFTER UPDATE OF "shippoRateObjectId","labelClawbackReversalId"
  ON public."Order" FOR EACH ROW EXECUTE FUNCTION public.grainline_package_sync();

CREATE FUNCTION public.grainline_order_packages(actor text, target text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT jsonb_agg(jsonb_build_object(
      'id',p.id,'itemId',p."itemId",'unit',p.unit,'carrier',p.carrier,'tracking',p.tracking,
      'cents',CASE WHEN s."userId"=actor THEN p.cents END,
      'held',CASE WHEN s."userId"=actor THEN COALESCE(
        o."labelClaimStatus" IN ('PROVIDER_PENDING','PROVIDER_AMBIGUOUS','PROVIDER_RECORDED')
        OR o."labelClawbackStatus"='MANUAL_REVIEW',false) ELSE false END
    ) ORDER BY p."itemId",p.unit)
  FROM public."OrderPackage" p JOIN public."Order" o ON o.id=p."orderId"
    JOIN public."User" u ON u.id=actor AND NOT u.banned AND u."deletedAt" IS NULL
    LEFT JOIN public."SellerProfile" s ON s.id=o."sellerProfileId"
  WHERE o.id=target AND (s."userId"=actor OR o."buyerId"=actor);
$$;
CREATE FUNCTION public.grainline_order_package_download(actor text, target text, parcel uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('orderId',o.id,'outcome','ready','transactionId',p."transactionId",
    'rateObjectId',p."rateId",'amountCents',p.cents,'currency',lower(o.currency))
  FROM public."OrderPackage" p JOIN public."Order" o ON o.id=p."orderId"
    JOIN public."SellerProfile" s ON s.id=o."sellerProfileId" AND s."userId"=actor
    JOIN public."User" u ON u.id=actor AND NOT u.banned AND u."deletedAt" IS NULL
  WHERE o.id=target AND p.id=parcel AND p."transactionId" IS NOT NULL AND o."labelStatus"='PURCHASED';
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
      'carrier',p.carrier,'tracking',p.tracking) ORDER BY p."itemId",p.unit)
    FROM public.grainline_order_staff_detail_v2(actor,target) d
    JOIN public."OrderPackage" p ON p."orderId"=d.order_id
    WHERE SESSION_USER='grainline_staff_read_runtime'
      AND d.buyer_data_purged_at_epoch_millis IS NULL;
$$;
REVOKE ALL ON FUNCTION public.grainline_order_staff_packages(text,text) FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_staff_packages(text,text) TO grainline_staff_read_runtime;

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
     OR strpos(prior.prosrc,marker)=0 THEN
    RAISE EXCEPTION 'Label download predecessor drift';
  END IF;
  EXECUTE replace(pg_get_functiondef(prior.oid), marker,
    'WHEN EXISTS (SELECT FROM public."OrderPackage" p WHERE p."orderId"=source_order.id)
      OR source_order."labelStatus"');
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
        $src$parcel := public.grainline_next_package(source_order.id);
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
      -- Only an explicit current package can accept manual tracking.
      original := def;
      def := replace(def, 'next_status := ''SHIPPED'';', $src$IF parcel IS NOT NULL THEN
      RETURN jsonb_build_object('outcome','conflict','reason','state_changed');
    END IF;
    next_status := 'SHIPPED';$src$);
      updated := replace(original,'grainline_order_seller_fulfillment_transition(',
        'grainline_order_package_ship(p_package_id uuid, ');
      updated := replace(updated, 'next_status := ''SHIPPED'';', $src$IF parcel IS NULL OR p_package_id IS DISTINCT FROM parcel
       OR EXISTS (SELECT FROM public."OrderPackage" WHERE "orderId"=locked_order.id
         AND upper(replace(tracking,' ',''))=upper(replace(normalized_tracking,' ',''))) THEN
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
      updated := replace(updated, 'OR p_action IS NULL', 'OR p_action IS DISTINCT FROM ''shipped''');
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
        ON shipped."orderId"=settled.id AND shipped."claimId"=settled."labelClaimId"
      WHERE settled.id='||spec.target||'
        AND settled."labelClaimStatus"=''FINALIZED''
        AND settled."labelClawbackStatus" IN (''REVERSED'',''NOT_REQUIRED'')
        AND EXISTS (SELECT FROM public."OrderPackage" remaining
          WHERE remaining."orderId"=settled.id AND remaining."completedAt" IS NULL))';
    def := replace(pg_get_functiondef(prior.oid),spec.marker,predicate);
    IF strpos(def,predicate)=0 THEN RAISE EXCEPTION 'Missing case condition'; END IF;
    EXECUTE def;
  END LOOP;
END $cases$;
COMMIT;
