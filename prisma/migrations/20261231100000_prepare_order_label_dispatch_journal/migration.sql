-- Empty order label journal only. All prior claims and writers remain untouched.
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
  VALUES ('Order'), ('OrderItem'), ('OrderPaymentEvent'), ('StripeWebhookEvent'), ('SellerProfile'), ('User')
), matching AS (
  SELECT c.oid FROM protected t JOIN pg_catalog.pg_class c
    ON c.relname = t.rel AND c.relnamespace = 'public'::regnamespace
    JOIN owner_role o ON o.oid=c.relowner
   WHERE c.relrowsecurity AND c.relforcerowsecurity
     AND NOT EXISTS (SELECT FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid)
     AND NOT EXISTS (SELECT FROM pg_catalog.pg_roles r
       WHERE r.rolname IN ('grainline_app_runtime','grainline_staff_read_runtime')
       AND pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
)
SELECT (SELECT count(*) FROM matching)=6 AND
 (SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname IN ('grainline_app_runtime','grainline_staff_read_runtime')
   AND rolcanlogin AND NOT (rolinherit OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolsuper))=2
  ) THEN RAISE EXCEPTION 'Order label journal owner or predecessor access differs'; END IF;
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

CREATE TABLE public.db1_label_dispatch (
  claim_id text PRIMARY KEY, order_id text NOT NULL, generation bigint NOT NULL CHECK (generation>0),
  actor text NOT NULL, seller text NOT NULL, rate text NOT NULL,
  cents integer NOT NULL CHECK (cents BETWEEN 0 AND 500000), currency text NOT NULL,
  phase text NOT NULL DEFAULT 'PREPARED', attempt uuid UNIQUE, test_mode boolean,
  provider_tx text UNIQUE, cancelled_by text, changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (order_id,generation),
  CHECK (phase IN ('PREPARED','STARTED','SUCCESS','REJECTED','CANCELLED')),
  CHECK ((phase IN ('STARTED','SUCCESS','REJECTED')) = (attempt IS NOT NULL)),
  CHECK ((attempt IS NULL) = (test_mode IS NULL)),
  CHECK ((phase IN ('SUCCESS','REJECTED')) = (provider_tx IS NOT NULL)),
  CHECK ((phase='CANCELLED') = (cancelled_by IS NOT NULL))
);
ALTER TABLE public.db1_label_dispatch ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.db1_label_dispatch FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.db1_label_dispatch FROM PUBLIC,grainline_app_runtime,grainline_staff_read_runtime,grainline_account_deletion_runtime;

CREATE FUNCTION public.db1_label_frozen() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $f$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF (to_jsonb(NEW)-ARRAY['phase','attempt','test_mode','provider_tx','cancelled_by','changed_at'])
       = (to_jsonb(OLD)-ARRAY['phase','attempt','test_mode','provider_tx','cancelled_by','changed_at'])
       AND ((OLD.phase='PREPARED' AND NEW.phase IN ('STARTED','CANCELLED'))
         OR (OLD.phase='STARTED' AND NEW.phase IN ('SUCCESS','REJECTED')
             AND OLD.attempt=NEW.attempt AND OLD.test_mode=NEW.test_mode)) THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Invalid dispatch transition' USING ERRCODE='55000';
END
$f$;
CREATE TRIGGER db1_label_write BEFORE UPDATE OR DELETE ON public.db1_label_dispatch
  FOR EACH ROW EXECUTE FUNCTION public.db1_label_frozen();
CREATE TRIGGER db1_label_truncate BEFORE TRUNCATE ON public.db1_label_dispatch
  FOR EACH STATEMENT EXECUTE FUNCTION public.db1_label_frozen();
REVOKE ALL ON FUNCTION public.db1_label_frozen() FROM PUBLIC,grainline_app_runtime,grainline_staff_read_runtime,grainline_account_deletion_runtime;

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

COMMIT;
