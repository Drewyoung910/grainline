-- Record future sender changes. No historical quote, payment or claim is adopted.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  -- Keep production on PostgreSQL 17. The CI role and owner checks below apply to both jobs.
  IF NOT (current_setting('server_version_num')::int/10000 = 17
          OR (current_setting('server_version_num')::int/10000 = 16
              AND session_user = 'ci' AND current_database() = 'grainline_ci')) OR NOT (
WITH owner_role AS (
  SELECT r.oid
  FROM pg_catalog.pg_roles r
  WHERE session_user = current_user AND current_user = r.rolname AND r.rolcanlogin
    AND ((r.rolname = 'ci' AND current_database() = 'grainline_ci' AND r.rolsuper)
         OR (r.rolname = 'neondb_owner' AND current_database()='neondb' AND NOT r.rolsuper AND r.rolbypassrls))
), protected(rel) AS (
  VALUES ('Order'), ('OrderItem'), ('OrderPaymentEvent'), ('StripeWebhookEvent'), ('SellerProfile'), ('SellerProfilePrivate'), ('OrderShippingRateQuote'), ('Listing'), ('User')
), matching AS (
  SELECT c.oid FROM protected t JOIN pg_catalog.pg_class c
    ON c.relname = t.rel AND c.relnamespace = 'public'::regnamespace
    JOIN owner_role o ON o.oid=c.relowner
   WHERE c.relrowsecurity AND c.relforcerowsecurity
     AND CASE WHEN c.relname='Listing' THEN
       (SELECT count(*)=1 AND bool_and(p.polname='listing_public_select' AND p.polcmd='r' AND p.polpermissive
         AND p.polroles=ARRAY['grainline_app_runtime'::regrole::oid] AND p.polwithcheck IS NULL)
        FROM pg_policy p WHERE p.polrelid=c.oid)
     ELSE NOT EXISTS (SELECT FROM pg_policy p WHERE p.polrelid=c.oid) END
     AND NOT EXISTS (SELECT FROM pg_catalog.pg_roles r
       WHERE r.rolname IN ('grainline_app_runtime','grainline_staff_read_runtime')
       AND pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
)
SELECT (SELECT count(*) FROM matching)=9 AND
 (SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname IN ('grainline_app_runtime','grainline_staff_read_runtime')
   AND rolcanlogin AND NOT (rolinherit OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolsuper))=2
  ) THEN RAISE EXCEPTION 'Order quote binding owner or predecessor access differs'; END IF;
END
$preflight$;

DO $journal_stage$
BEGIN
  IF EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN
    ('grainline_order_seller_label_claim_v2','grainline_order_seller_label_claim_v3',
     'grainline_order_seller_label_dispatch_begin','grainline_order_seller_label_dispatch_begin_v3',
     'grainline_order_seller_label_dispatch_finish','db1_label_cancel'))
     OR to_regprocedure('public.grainline_order_refund_evidence_v2(text)') IS NULL THEN
    RAISE EXCEPTION 'Expected the refund readers and no dispatch writers';
  END IF;
END
$journal_stage$;

-- Pin every predecessor before changing any object.
DO $pair_check$
DECLARE
  s record;
  p pg_catalog.pg_proc%ROWTYPE;
BEGIN
  FOR s IN SELECT * FROM (VALUES
    ('public.grainline_order_seller_label_preflight(text,text)'::regprocedure,'f23af14bd1e9f6e0c95caa72fd06267dd349c9bee6827f225b489fd33166132d','plpgsql','s','s',true),
    ('public.grainline_order_seller_label_quote_replace(text,text,text,jsonb)'::regprocedure,'c6a8596807b65d751832c7696eab45c106d918d035ae593b0a59143180e73b89','plpgsql','v','u',true),
    ('public.grainline_order_seller_fulfillment_transition(text,text,text,text,text)'::regprocedure,'3213aa75616a530add0979ae80fb1aeb3a25f742bdb36920e8e1544be67a675a','plpgsql','v','u',true),
    ('public.grainline_order_seller_label_provider_record(text,text,text,bigint,text,text,text,text,integer,text,text,text,text)'::regprocedure,'a5238ad04c45267f70ac02547b5cea3812009ced1deb8f10c5714ca9970a5bf1','plpgsql','v','u',true),
    ('public.grainline_order_seller_label_claim(text,text,text)'::regprocedure,'a4a7bfa723d227bb5d819222cdc6b13465bd6e3a81e6a21f4505a784af8cbfd3','plpgsql','v','u',true),
    ('public.grainline_order_label_ambiguous_release(text,text,text,bigint,text,text)'::regprocedure,'66b83a08cd46e5e185123734a5831998657679d219c223fdcf1b544100d0138e','plpgsql','v','u',false),
    ('public.grainline_order_seller_label_download(text,text)'::regprocedure,'a140db4465074d863e132c53988d6ec4431b3311c123e711c0f86bd7d0b472b6','sql','s','s',true),
    ('public.grainline_order_buyer_summary_page(text,integer,bigint,text)'::regprocedure,'332833c261fd3c0a1c4624af9fddca147560128d1afacfdbf570275f493ef97a','plpgsql','s','s',true),
    ('public.grainline_order_buyer_summary_after_page(text,integer,bigint,text)'::regprocedure,'353eb0347a1994221dca05e05b8076301cdc8f0b7f772fa92c425f054c69037f','plpgsql','s','s',true)
  ) AS expected(identity_oid,body_sha,lang,vol,parallel,app_allowed) LOOP
    SELECT * INTO STRICT p FROM pg_catalog.pg_proc WHERE oid=s.identity_oid;
    IF p.proowner<>current_user::regrole OR p.prokind<>'f' OR NOT p.prosecdef OR p.proleakproof
       OR p.provolatile::text<>s.vol OR p.proparallel::text<>s.parallel
       OR p.prolang IS DISTINCT FROM (SELECT oid FROM pg_catalog.pg_language WHERE lanname=s.lang)
       OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
       OR encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') IS DISTINCT FROM s.body_sha
       OR has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE') IS DISTINCT FROM s.app_allowed
       OR has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
       OR EXISTS (
         SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
          WHERE a.grantee<>p.proowner AND
           (NOT s.app_allowed OR a.grantee<>'grainline_app_runtime'::regrole
            OR a.grantor<>p.proowner OR a.is_grantable)
       ) THEN RAISE EXCEPTION 'Unexpected label predecessor, result or access for %',s.identity_oid;
    END IF;
  END LOOP;
END
$pair_check$;

DO $journal$
DECLARE
  j constant oid := 'public.db1_label_dispatch'::regclass;
  f constant oid := 'public.db1_label_frozen()'::regprocedure;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_class c
    WHERE c.oid=j AND c.relowner=current_user::regrole AND c.relkind='r'
      AND c.relpersistence='p' AND c.relrowsecurity AND c.relforcerowsecurity
      AND NOT EXISTS (SELECT FROM pg_policy WHERE polrelid=j)
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee<>c.relowner))
    OR EXISTS (SELECT FROM pg_attribute WHERE attrelid=j AND attnum>0 AND (attisdropped OR attacl IS NOT NULL))
    OR (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute WHERE attrelid=j AND attnum>0)
        IS DISTINCT FROM ARRAY['claim_id','order_id','generation','actor','seller','rate','cents','currency','phase',
          'attempt','test_mode','provider_tx','cancelled_by','changed_at']
    OR EXISTS (SELECT FROM pg_roles WHERE rolname IN ('grainline_app_runtime','grainline_staff_read_runtime',
      'grainline_account_deletion_runtime') AND (has_table_privilege(oid,j,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         OR has_any_column_privilege(oid,j,'SELECT,INSERT,UPDATE,REFERENCES') OR has_function_privilege(oid,f,'EXECUTE')))
    OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=f AND p.proowner=current_user::regrole
      AND p.prokind='f' AND NOT p.prosecdef AND NOT p.proleakproof AND p.prorettype='trigger'::regtype
      AND p.proconfig=ARRAY['search_path=pg_catalog']
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='fe3bb76587443a9e61d5dcb6234813d130bf4c42d6725247e62a0d83c671d285'
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner))
    OR (SELECT count(*) FROM pg_trigger WHERE tgrelid=j)<>2
    OR (SELECT count(*) FROM pg_trigger WHERE tgrelid=j AND tgfoid=f AND tgenabled='O' AND NOT tgisinternal
      AND tgqual IS NULL AND tgnargs=0 AND ((tgname='db1_label_write' AND tgtype=27)
        OR (tgname='db1_label_truncate' AND tgtype=34)))<>2
    OR EXISTS (SELECT FROM public.db1_label_dispatch) THEN
    RAISE EXCEPTION 'Expected an empty, owner-only journal with both write guards';
  END IF;
END
$journal$;

DO $no_cutover$
BEGIN
 IF EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN
    ('grainline_order_seller_label_preflight_v3','grainline_order_seller_label_quote_replace_v3',
     'grainline_stripe_checkout_order_create_v2','grainline_seller_origin_revision_on_change'))
   OR to_regnamespace('postage966') IS NOT NULL THEN
   RAISE EXCEPTION 'Unexpected shipping cutover';
 END IF;
END
$no_cutover$;
LOCK TABLE public.db1_label_dispatch IN SHARE MODE;
LOCK TABLE public."SellerProfile" IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public."SellerProfilePrivate" IN ACCESS EXCLUSIVE MODE;
DO $recheck$ BEGIN
 IF EXISTS(SELECT FROM public.db1_label_dispatch) THEN RAISE EXCEPTION 'Journal already used'; END IF;
END $recheck$;
CREATE SCHEMA postage965;
REVOKE ALL ON SCHEMA postage965 FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime, grainline_account_deletion_runtime;
ALTER TABLE public."SellerProfilePrivate"
  ADD COLUMN "shipFromRevision" bigint NOT NULL DEFAULT 0;

CREATE FUNCTION postage965.seller_origin_revision_on_change()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = pg_catalog
AS $origin_revision$
DECLARE
  fallback_name text;
BEGIN
  IF TG_RELID = 'public."SellerProfile"'::regclass AND TG_WHEN = 'AFTER' THEN
    -- A public rename matters only when this name supplies address_from.name.
    UPDATE public."SellerProfilePrivate"
       SET "shipFromRevision" = "shipFromRevision" + 1
     WHERE "sellerProfileId" = NEW.id
       AND NULLIF(pg_catalog.btrim("shipFromName"), '') IS NULL;
    RETURN NULL;
  END IF;
  IF TG_RELID <> 'public."SellerProfilePrivate"'::regclass OR TG_WHEN <> 'BEFORE' THEN
    RAISE EXCEPTION 'Unexpected origin revision trigger';
  END IF;
  -- Supported writers already lock the seller before the private update.
  -- A direct maintenance writer must also serialize with label selections.
  SELECT pg_catalog.btrim(seller."displayName") INTO fallback_name
    FROM public."SellerProfile" AS seller
   WHERE seller.id = NEW."sellerProfileId"
   FOR NO KEY UPDATE OF seller SKIP LOCKED;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Concurrent seller change' USING ERRCODE = '40001';
  END IF;

  -- Compare exactly the field values produced by seller label preflight.
  IF ROW(COALESCE(NULLIF(pg_catalog.btrim(OLD."shipFromName"), ''), fallback_name),
         pg_catalog.btrim(OLD."shipFromLine1"), OLD."shipFromLine2",
         pg_catalog.btrim(OLD."shipFromCity"), pg_catalog.btrim(OLD."shipFromState"),
         pg_catalog.btrim(OLD."shipFromPostal"), COALESCE(OLD."shipFromCountry", 'US'),
         pg_catalog.btrim(OLD."shipFromPhone"))
     IS DISTINCT FROM
     ROW(COALESCE(NULLIF(pg_catalog.btrim(NEW."shipFromName"), ''), fallback_name),
         pg_catalog.btrim(NEW."shipFromLine1"), NEW."shipFromLine2",
         pg_catalog.btrim(NEW."shipFromCity"), pg_catalog.btrim(NEW."shipFromState"),
         pg_catalog.btrim(NEW."shipFromPostal"), COALESCE(NEW."shipFromCountry", 'US'),
         pg_catalog.btrim(NEW."shipFromPhone")) THEN
    NEW."shipFromRevision" := OLD."shipFromRevision" + 1;
  END IF;
  RETURN NEW;
END
$origin_revision$;

REVOKE ALL ON FUNCTION postage965.seller_origin_revision_on_change()
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime, grainline_account_deletion_runtime;

CREATE TRIGGER "SellerProfilePrivate_origin_revision"
BEFORE UPDATE OF "shipFromName", "shipFromLine1", "shipFromLine2", "shipFromCity",
  "shipFromState", "shipFromPostal", "shipFromCountry", "shipFromPhone"
ON public."SellerProfilePrivate"
FOR EACH ROW EXECUTE FUNCTION postage965.seller_origin_revision_on_change();

CREATE TRIGGER "SellerProfile_fallback_origin_revision"
AFTER UPDATE OF "displayName" ON public."SellerProfile"
FOR EACH ROW
WHEN (pg_catalog.btrim(OLD."displayName") IS DISTINCT FROM pg_catalog.btrim(NEW."displayName"))
EXECUTE FUNCTION postage965.seller_origin_revision_on_change();

-- A successful older quote or claim cannot furnish this binding.
CREATE TABLE postage965.picker (
  order_id text PRIMARY KEY, quote_id text UNIQUE NOT NULL, live boolean NOT NULL,
  legacy boolean NOT NULL, input_key bytea NOT NULL
);
REVOKE ALL ON TABLE postage965.picker FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime, grainline_account_deletion_runtime;
ALTER TABLE postage965.picker ENABLE ROW LEVEL SECURITY;
ALTER TABLE postage965.picker FORCE ROW LEVEL SECURITY;

-- The caller holds the order lock. Lock every contributing row, including
-- live listing dimensions only for a legacy parcel. Never skip a busy item.
-- Keep one digest in the private picker, never a second copy of an address.
CREATE FUNCTION postage965.picker_key(q public."Order",legacy boolean,shipment text,rates jsonb)
RETURNS bytea LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $f$
DECLARE sender jsonb; parcels jsonb;
BEGIN
  SELECT jsonb_build_array(p."shipFromRevision",s.id,
      CASE WHEN legacy THEN jsonb_build_array(p."defaultPkgWeightGrams",p."defaultPkgLengthCm",
        p."defaultPkgWidthCm",p."defaultPkgHeightCm") END)
    INTO sender FROM public."SellerProfile" s JOIN public."SellerProfilePrivate" p ON p."sellerProfileId"=s.id
   WHERE s.id=q."sellerProfileId" FOR SHARE OF s,p NOWAIT;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM i.id FROM public."OrderItem" i WHERE i."orderId"=q.id FOR SHARE OF i NOWAIT;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF legacy THEN
    PERFORM l.id FROM public."Listing" l JOIN public."OrderItem" i ON i."listingId"=l.id
     WHERE i."orderId"=q.id FOR SHARE OF l NOWAIT;
  END IF;
  SELECT jsonb_agg(jsonb_build_array(i.id,i.quantity,
      i."listingSnapshot"->'shippingPackageComplete', i."listingSnapshot"->'shippingWeightGrams',
      i."listingSnapshot"->'shippingLengthCm', i."listingSnapshot"->'shippingWidthCm',
      i."listingSnapshot"->'shippingHeightCm',
      CASE WHEN legacy THEN jsonb_build_array(l.id,l."packagedWeightGrams",l."packagedLengthCm",
        l."packagedWidthCm",l."packagedHeightCm") END) ORDER BY i.id)
    INTO parcels FROM public."OrderItem" i
    LEFT JOIN public."Listing" l ON legacy AND l.id=i."listingId"
   WHERE i."orderId"=q.id;
  RETURN sha256(convert_to(jsonb_build_array(q.id,sender,parcels,shipment,rates,
    coalesce(q."buyerName",q."quotedToName"),q."shipToLine1",q."shipToLine2",
    q."shipToCity",q."shipToState",q."shipToPostalCode",q."shipToCountry")::text,'UTF8'));
EXCEPTION WHEN lock_not_available THEN RETURN NULL;
END
$f$;
REVOKE ALL ON FUNCTION postage965.picker_key(public."Order",boolean,text,jsonb) FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime, grainline_account_deletion_runtime;

DO $snapshot$
DECLARE
 n constant oid := 'postage965'::regnamespace;
 s constant oid := 'public."SellerProfilePrivate"'::regclass;
 t constant oid := 'postage965.picker'::regclass;
 f constant oid := 'postage965.seller_origin_revision_on_change()'::regprocedure;
 k constant oid := 'postage965.picker_key(public."Order",boolean,text,jsonb)'::regprocedure;
BEGIN
 IF NOT EXISTS (SELECT FROM pg_namespace ns WHERE ns.oid=n AND ns.nspowner=current_user::regrole
       AND NOT EXISTS (SELECT FROM aclexplode(coalesce(ns.nspacl,acldefault('n',ns.nspowner))) a WHERE a.grantee<>ns.nspowner))
   OR NOT EXISTS (SELECT FROM pg_class c WHERE c.oid=t AND c.relowner=current_user::regrole AND c.relkind='r'
     AND c.relpersistence='p' AND c.relrowsecurity AND c.relforcerowsecurity
     AND NOT EXISTS (SELECT FROM pg_policy WHERE polrelid=t)
     AND NOT EXISTS (SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee<>c.relowner))
   OR (SELECT count(*) FROM pg_class WHERE relnamespace=n AND relkind<>'i')<>1
   OR (SELECT count(*) FROM pg_proc WHERE pronamespace=n)<>2
   OR (SELECT count(*) FROM pg_proc p WHERE p.oid IN (f,k) AND p.proowner=current_user::regrole
       AND p.prokind='f' AND NOT p.prosecdef AND NOT p.proleakproof AND NOT p.proisstrict
       AND p.provolatile='v' AND p.proparallel='u' AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
       AND p.proconfig=ARRAY['search_path=pg_catalog']
       AND p.prorettype=CASE p.oid WHEN f THEN 'trigger'::regtype ELSE 'bytea'::regtype END
       AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=CASE p.oid
          WHEN f THEN '43940a93919c5dfda5fee4c7cbbb393bb3c8f609ea66489438c38c0b77566eeb' ELSE '72e38051b844069e3a0ac1f63b554f0c7acdc61a561be4900ed2e8576faae3ba' END
       AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner))<>2
   OR EXISTS (SELECT FROM pg_roles WHERE rolname IN ('grainline_app_runtime','grainline_staff_read_runtime',
        'grainline_account_deletion_runtime') AND (has_schema_privilege(oid,n,'USAGE,CREATE')
        OR has_table_privilege(oid,t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(oid,t,'SELECT,INSERT,UPDATE,REFERENCES')
        OR has_column_privilege(oid,s,'shipFromRevision','SELECT,INSERT,UPDATE,REFERENCES')
        OR has_function_privilege(oid,f,'EXECUTE') OR has_function_privilege(oid,k,'EXECUTE')))
   OR NOT EXISTS (SELECT FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid=s AND d.adnum=a.attnum
        WHERE a.attrelid=s AND a.attname='shipFromRevision' AND a.atttypid='bigint'::regtype
         AND a.attnotnull AND NOT a.attisdropped AND a.attacl IS NULL
         AND pg_get_expr(d.adbin,d.adrelid) IN ('0','0::bigint','(0)::bigint','''0''::bigint'))
   OR EXISTS (SELECT FROM pg_attribute WHERE attrelid=t AND attnum>0 AND (attisdropped OR NOT attnotnull OR attacl IS NOT NULL))
   OR (SELECT array_agg(attname||':'||atttypid::regtype::text ORDER BY attnum) FROM pg_attribute WHERE attrelid=t AND attnum>0)
       IS DISTINCT FROM ARRAY['order_id:text','quote_id:text','live:boolean','legacy:boolean','input_key:bytea']
   OR (SELECT count(*) FROM pg_constraint WHERE conrelid=t AND convalidated AND NOT condeferrable
       AND ((contype='p' AND conkey=ARRAY[1]::smallint[]) OR (contype='u' AND conkey=ARRAY[2]::smallint[])))<>2
   OR EXISTS (SELECT FROM pg_trigger WHERE tgrelid=t)
   OR (SELECT count(*) FROM pg_trigger WHERE tgfoid=f)<>2
   OR (SELECT count(*) FROM pg_trigger g WHERE g.tgfoid=f AND g.tgenabled='O' AND NOT g.tgisinternal AND tgnargs=0
        AND ((tgrelid=s AND tgname='SellerProfilePrivate_origin_revision' AND tgtype=19 AND tgqual IS NULL)
         OR (tgrelid='public."SellerProfile"'::regclass AND tgname='SellerProfile_fallback_origin_revision'
              AND tgtype=17 AND tgqual IS NOT NULL))
        AND (SELECT array_agg(a.attname::text ORDER BY i.pos) FROM unnest(g.tgattr) WITH ORDINALITY i(num,pos)
             JOIN pg_attribute a ON a.attrelid=g.tgrelid AND a.attnum=i.num)
             =CASE WHEN tgrelid=s THEN ARRAY['shipFromName','shipFromLine1','shipFromLine2','shipFromCity',
                  'shipFromState','shipFromPostal','shipFromCountry','shipFromPhone'] ELSE ARRAY['displayName'] END)<>2
   OR EXISTS (SELECT FROM postage965.picker) THEN
   RAISE EXCEPTION 'Expected the owner-only snapshot with exact triggers and no bound quotes';
 END IF;
END
$snapshot$;

COMMIT;
