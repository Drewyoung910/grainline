-- Isolate internal provider-deletion tasks from both customer download paths.
-- Retain this reader across application rollback. No writer or existing row changes.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';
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
  ) THEN RAISE EXCEPTION 'Support export predecessor owner or access differs'; END IF;
END
$preflight$;

LOCK TABLE public._prisma_migrations IN SHARE MODE;

DO $before$
DECLARE
  successes integer;
  successes_sha text;
  reversals_sha text;
  clean_ci boolean;
  own_name CONSTANT text := '20261231115100_enable_review_reply_notice';
  attempt public._prisma_migrations%ROWTYPE;
  candidate_name CONSTANT text := '20261231115200_isolate_internal_support_exports';
  candidate public._prisma_migrations%ROWTYPE;
BEGIN
  -- Both runners insert one unfinished attempt before executing the file.
  -- Compare its checksum to the whole submitted query without embedding the
  -- file's own checksum. Reject split, decorated or normalized statements.
  IF (SELECT count(*) FROM public._prisma_migrations WHERE migration_name=candidate_name) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one support export attempt';
  END IF;
  SELECT * INTO STRICT candidate FROM public._prisma_migrations WHERE migration_name=candidate_name;
  IF candidate.finished_at IS NOT NULL OR candidate.rolled_back_at IS NOT NULL
     OR candidate.logs IS NOT NULL OR candidate.applied_steps_count IS DISTINCT FROM 0
     OR candidate.id !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
     OR candidate.checksum IS DISTINCT FROM encode(sha256(convert_to(current_query(),'UTF8')),'hex')
     OR candidate.started_at IS NULL OR candidate.started_at>clock_timestamp()
     OR EXISTS (SELECT FROM public._prisma_migrations p WHERE p.id<>candidate.id
               AND coalesce(p.finished_at,p.rolled_back_at)>=candidate.started_at) THEN
    RAISE EXCEPTION 'Expected the current unmodified support export attempt';
  END IF;

  IF (SELECT count(*) FROM public._prisma_migrations WHERE migration_name=own_name) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one review sender attempt';
  END IF;
  SELECT * INTO STRICT attempt FROM public._prisma_migrations WHERE migration_name=own_name;
  IF attempt.finished_at IS NULL OR attempt.finished_at NOT BETWEEN attempt.started_at AND clock_timestamp() OR attempt.rolled_back_at IS NOT NULL
     OR attempt.logs IS NOT NULL OR attempt.applied_steps_count IS DISTINCT FROM 1
     OR attempt.id !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
     OR attempt.checksum IS DISTINCT FROM 'd66d601bd17c814436a1c9a4fe84e2a1fa039ab89370a55d1b1af053efa2afc2'
     OR attempt.started_at IS NULL OR attempt.started_at>clock_timestamp()
     OR EXISTS (SELECT FROM public._prisma_migrations p WHERE p.id NOT IN (attempt.id, candidate.id)
               AND coalesce(p.finished_at,p.rolled_back_at)>=attempt.started_at) THEN
    RAISE EXCEPTION 'Expected the committed 1151 sender update';
  END IF;

  -- The protected order has three recovered attempts and excludes all three
  -- held steps. Full-chain CI has the three held steps and no recoveries.
  -- Hash ledger bytes in C order, independent of source inventory order.
  SELECT count(*) FILTER (WHERE finished_at IS NOT NULL),
         encode(sha256(convert_to(string_agg(migration_name || ' ' || checksum || E'\n',
           '' ORDER BY migration_name COLLATE "C") FILTER (WHERE finished_at IS NOT NULL),'UTF8')),'hex'),
         encode(sha256(convert_to(string_agg(migration_name || ' ' || checksum || E'\n',
           '' ORDER BY migration_name COLLATE "C") FILTER (WHERE rolled_back_at IS NOT NULL),'UTF8')),'hex')
    INTO successes,successes_sha,reversals_sha FROM public._prisma_migrations WHERE id NOT IN (attempt.id, candidate.id);

  clean_ci := session_user='ci' AND current_database()='grainline_ci' AND successes=481;
  IF (SELECT count(*) FROM public._prisma_migrations WHERE id NOT IN (attempt.id, candidate.id)) <> 481 OR EXISTS (
    SELECT FROM public._prisma_migrations WHERE id NOT IN (attempt.id, candidate.id) AND (
      (rolled_back_at IS NULL)=(finished_at IS NULL)
      OR started_at>coalesce(finished_at,rolled_back_at)
      OR (rolled_back_at IS NOT NULL AND applied_steps_count<>0)
      OR (finished_at IS NOT NULL AND NOT (applied_steps_count=1 OR
        (NOT clean_ci AND applied_steps_count=0 AND migration_name IN (
        '20261023010000_prepare_support_request_authorities',
        '20261023040000_repair_resend_failed_event_suppressions',
        '20261023050000_correct_support_request_email_reuse_privacy',
        '20261025010000_prepare_email_delivery_ledger',
        '20261025020000_fence_email_provider_and_account_deletion',
        '20261025030000_fence_email_provider_and_eligibility_changes',
        '20261026010000_prepare_stock_notification_authorities',
        '20261027010000_restore_resend_webhook_receipts',
        '20261027020000_correct_email_outbox_contracts',
        '20261027030000_correct_email_eligibility_lock_order',
        '20261027040000_activate_stock_notification_rls',
        '20261028010000_prepare_favorite_authorities',
        '20261028020000_prepare_follow_authorities',
        '20261028030000_prepare_review_vote_authorities',
        '20261028040000_prepare_maker_verification_authorities',
        '20261028050000_activate_favorite_rls',
        '20261028060000_activate_follow_rls',
        '20261028070000_activate_review_vote_rls',
        '20261028080000_activate_maker_verification_rls',
        '20261030010000_prepare_block_authorities',
        '20261030020000_prepare_user_report_authorities',
        '20261030030000_prepare_seller_faq_authorities',
        '20261030040000_activate_block_rls',
        '20261030050000_activate_user_report_rls',
        '20261030060000_activate_seller_faq_rls',
        '20261101020000_narrow_service_reference_runtime_privileges',
        '20261101080000_prepare_email_service_least_privilege',
        '20261102050000_prepare_listing_domain_authorities',
        '20261102060000_activate_listing_domain_rls',
        '20261113010000_prepare_commission_domain_authorities',
        '20261113020000_activate_commission_domain_rls',
        '20261102010000_prepare_admin_audit_log_authorities',
        '20261102020000_activate_admin_audit_log_rls',
        '20261101090000_activate_email_service_least_privilege'
      )))))
  ) THEN RAISE EXCEPTION 'Expected only reviewed settled attempts'; END IF;

  IF ((clean_ci AND successes_sha='7888a11236333fa4b9b9e6f11d7f001457ffcf8fb2cb44b1c31bacecfcdef908' AND reversals_sha IS NULL)
      OR (successes=478 AND successes_sha='902e5eaa55c62c3a7eb37759280d2f08db632d7adffd155cb628ddc0545f2e91'
          AND reversals_sha='1f6be2546bfb220358147cc8d3990c9fa9c90736e12b06ce3598a6772a9d5d4b')) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected the reviewed predecessor receipts';
  END IF;
END
$before$;

DO $check_sender$
DECLARE
  expected record;
  routine pg_catalog.pg_proc%ROWTYPE;
BEGIN
  IF (SELECT t.typowner=current_user::regrole AND t.typtype='e'
      FROM pg_catalog.pg_type t WHERE t.oid='public."NotificationType"'::regtype) IS NOT TRUE
     OR ARRAY(SELECT enumlabel::text FROM pg_catalog.pg_enum
              WHERE enumtypid='public."NotificationType"'::regtype
              ORDER BY enumlabel::text COLLATE "C")
        IS DISTINCT FROM ARRAY['ACCOUNT_WARNING','BACK_IN_STOCK','BLOG_COMMENT_REPLY','CASE_MESSAGE','CASE_OPENED','CASE_RESOLVED','COMMISSION_INTEREST','CUSTOM_ORDER_LINK','CUSTOM_ORDER_REQUEST','FOLLOWED_MAKER_NEW_BLOG','FOLLOWED_MAKER_NEW_LISTING','LISTING_APPROVED','LISTING_FLAGGED_BY_USER','LISTING_REJECTED','LOW_STOCK','NEW_BLOG_COMMENT','NEW_FAVORITE','NEW_FOLLOWER','NEW_MESSAGE','NEW_ORDER','NEW_REVIEW','ORDER_DELIVERED','ORDER_SHIPPED','PAYMENT_DISPUTE','PAYOUT_FAILED','REFUND_ISSUED','REVIEW_REPLY','SELLER_BROADCAST','VERIFICATION_APPROVED','VERIFICATION_REJECTED']::text[] THEN
    RAISE EXCEPTION 'Unexpected notification type';
  END IF;

  FOR expected IN
    SELECT * FROM (VALUES
      ('public.grainline_notification_preferences_valid(jsonb)', 1, '5824b1c2f200ef968bbd0fffc739362b539a2b30878195545d5511b59336c2f9'),
      ('public.grainline_user_owner_notification_preference_update(text, text, boolean)', 2, '51e8cfc87b3db2e84bf088f0eb7739120390165cefe90a9178e44644b2c4f873'),
      ('public.grainline_notification_create_social_event(text, text, public."NotificationType", text, text, text)', 3, '049eafda86793350f31b89ff9af1259f0ca0b3e3b4c6de187c4838013dd89a21'),
      ('public.grainline_notification_create_core(text, text, public."NotificationType", text, text, text)', 4, 'dd491449529ead63191dc3a84cf41c4d5fdce8956d5140fa263e557af3a2e40e')
    ) AS required(signature, ordinal, body_hash)
  LOOP
    SELECT p.* INTO STRICT routine FROM pg_catalog.pg_proc p
     WHERE p.oid=pg_catalog.to_regprocedure(expected.signature);
    IF routine.proowner<>current_user::regrole OR routine.prokind<>'f'
       OR routine.prolang<>(SELECT oid FROM pg_language WHERE lanname='plpgsql')
       OR routine.prosecdef<>(expected.ordinal<>1) OR routine.proleakproof OR routine.proisstrict
       OR routine.proretset OR routine.prorettype<>(CASE WHEN expected.ordinal<=2 THEN 'bool' ELSE 'text' END)::regtype
       OR routine.provolatile<>(CASE WHEN (expected.ordinal<>1) THEN 'v' ELSE 'i' END)::"char"
       OR routine.proparallel<>'u' OR routine.pronargdefaults<>0 OR routine.provariadic<>0
       OR routine.proconfig IS DISTINCT FROM
         (CASE WHEN (expected.ordinal<>1) THEN ARRAY['search_path=pg_catalog']::text[] END)
       OR encode(sha256(convert_to(routine.prosrc,'UTF8')),'hex') IS DISTINCT FROM expected.body_hash
       OR has_function_privilege('grainline_app_runtime',routine.oid,'EXECUTE')<>(expected.ordinal<>4)
       OR has_function_privilege('grainline_staff_read_runtime',routine.oid,'EXECUTE')<>(expected.ordinal=1)
       OR has_function_privilege('grainline_account_deletion_runtime',routine.oid,'EXECUTE')<>(expected.ordinal=1)
       OR -- The immutable JSON validator alone is public. Pin its original direct
       -- grants too. No notification read or write is public.
       ARRAY(SELECT a.grantee FROM aclexplode(coalesce(routine.proacl,acldefault('f',routine.proowner))) a
               ORDER BY a.grantee) IS DISTINCT FROM
         ARRAY(SELECT role_id FROM (VALUES (routine.proowner),
                (CASE WHEN (expected.ordinal=1) THEN 0::oid END),
                (CASE WHEN (expected.ordinal<>4) THEN 'grainline_app_runtime'::regrole::oid END)
              ) AS required(role_id) WHERE role_id IS NOT NULL ORDER BY role_id)
       OR EXISTS (SELECT FROM aclexplode(coalesce(routine.proacl,acldefault('f',routine.proowner))) a
         WHERE a.is_grantable OR a.grantor<>routine.proowner OR a.privilege_type<>'EXECUTE'
         ) THEN
      RAISE EXCEPTION 'Unexpected review notification authority %', expected.signature;
    END IF;
  END LOOP;
END
$check_sender$;

LOCK TABLE public."SupportRequest" IN SHARE MODE NOWAIT;
DO $reader_check$
DECLARE
  snapshot record;
  original text;
BEGIN
  FOR phase IN 0..1 LOOP
    SELECT * INTO STRICT snapshot FROM (
WITH expected(signature, lang, volatility, prior, installed) AS (
 VALUES
   ('public.grainline_support_request_submit(text, text, text, text, text, text, text)','plpgsql','v','3709c5f6c3b1a4f9ea25287d3302d625ce8427564568acca2e9577889d1be509','3709c5f6c3b1a4f9ea25287d3302d625ce8427564568acca2e9577889d1be509'),
   ('public.grainline_support_request_delivery_record(text, uuid, boolean, text)','plpgsql','v','fd63b5cf1edf8b01fe46fcc6f16c0c02f77c5df6089918e6c2abc3138f6a6e39','fd63b5cf1edf8b01fe46fcc6f16c0c02f77c5df6089918e6c2abc3138f6a6e39'),
   ('public.grainline_support_request_owner_export()','plpgsql','s','8cd11f0d82e1787a4108875d3c16fe654585d17f8ca756c6a28ac82017396e1a','02eb3d5841eee8aa0907b3d3b75dd36c29b34929e2d5841ca28912e584edf859'),
   ('public.grainline_support_request_staff_state(integer, integer, integer)','plpgsql','s','750d847281ad87e45f57ce1d71bd1c18a29693bb65a8f894b539f75051025c21','750d847281ad87e45f57ce1d71bd1c18a29693bb65a8f894b539f75051025c21'),
   ('public.grainline_support_request_staff_transition(text, text, text)','plpgsql','v','1939ad2160ab916f39523a4d9ce20be13450dc0570b469316e341ab6e7b62d7a','1939ad2160ab916f39523a4d9ce20be13450dc0570b469316e341ab6e7b62d7a'),
   ('public.grainline_support_request_account_deletion_redact_batch(text[], text[])','plpgsql','v','f7ea6c676e7eadc5fa3711bc01d1d3137523fc89fdb8eb2872923de1b72819b3','f7ea6c676e7eadc5fa3711bc01d1d3137523fc89fdb8eb2872923de1b72819b3'),
   ('public.grainline_support_request_provider_deletion_upsert(text)','plpgsql','v','a86a07ebc617e406e5cd4288f1c283e7ed3a267ca23e294a7e42a5056e07d782','a86a07ebc617e406e5cd4288f1c283e7ed3a267ca23e294a7e42a5056e07d782'),
   ('public.grainline_support_request_overdue_count()','sql','s','ad6b15d81b1583251bc8f7d0e3177a6b40da0c6499473ddbfc5157f5a23b8fa6','ad6b15d81b1583251bc8f7d0e3177a6b40da0c6499473ddbfc5157f5a23b8fa6'),
   ('public.grainline_support_request_retention_delete_batch(integer)','plpgsql','v','785b0b42cfc7c2a5e7699a20871c4e14ff7827859ccfa687070cb184cacf0ae3','785b0b42cfc7c2a5e7699a20871c4e14ff7827859ccfa687070cb184cacf0ae3'),
   ('public.grainline_user_email_fallback_addresses()','plpgsql','s','38b84e35d65d77c7c1688c6423694ee09f706b7391a74c89b47542e360fc43cf','38b84e35d65d77c7c1688c6423694ee09f706b7391a74c89b47542e360fc43cf')
), related AS (
 SELECT p.*, l.lanname, e.lang, e.volatility, e.prior, e.installed,
        encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS body
 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
 LEFT JOIN expected e ON p.oid=to_regprocedure(e.signature)
 WHERE p.pronamespace='public'::regnamespace
   AND (p.proname::text LIKE 'grainline!_support!_request!_%' ESCAPE '!'
     OR p.proname='grainline_user_email_fallback_addresses')
), affected AS (
 SELECT t.oid,t.relowner,t.relacl,t.relrowsecurity,t.relforcerowsecurity,
   (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.attnum) FROM pg_attribute a
      WHERE a.attrelid=t.oid AND a.attnum>0) AS cols,
   (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.oid) FROM pg_policy p WHERE p.polrelid=t.oid) AS policies
 FROM pg_class t WHERE t.relnamespace='public'::regnamespace AND t.relkind='r'
   AND t.relname IN ('SupportRequest','User','UserEmailAddress')
), runtimes AS (
 SELECT oid,rolname,rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolreplication,rolbypassrls,
        shobj_description(oid,'pg_authid') AS marker
 FROM pg_roles WHERE rolname IN ('grainline_app_runtime','grainline_staff_read_runtime','grainline_account_deletion_runtime')
)
SELECT
 current_user=session_user AND current_setting('search_path')='pg_catalog'
   AND (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user) AS owner_ok,
 (SELECT count(*)=3 AND bool_and(relowner=current_user::regrole AND relrowsecurity AND relforcerowsecurity
      AND policies IS NULL AND NOT row_security_active(oid)) FROM affected) AS protected,
 (SELECT count(*)=3 AND bool_and(rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR
     rolinherit OR rolreplication OR rolbypassrls)
   AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
   AND NOT EXISTS (SELECT FROM affected a WHERE
     has_table_privilege(r.oid,a.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR CASE WHEN current_setting('server_version_num')::int>=170000
             THEN has_table_privilege(r.oid,a.oid,'MAINTAIN') ELSE false END
     OR has_any_column_privilege(r.oid,a.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) FROM runtimes r) AS roles_ok,
 (SELECT count(*)=10 AND count(prior)=10 AND bool_and((
    proowner=current_user::regrole AND prokind='f' AND lanname::text=lang
    AND prosecdef AND NOT proleakproof AND NOT proisstrict AND provolatile::text=volatility
    AND proparallel='u' AND proconfig=ARRAY['search_path=pg_catalog']
    AND has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')
    AND NOT has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
    AND NOT has_function_privilege('grainline_account_deletion_runtime',p.oid,'EXECUTE')
    AND ARRAY(SELECT a.grantee FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
             ORDER BY a.grantee) = ARRAY(SELECT role_id FROM (VALUES (p.proowner),
             ('grainline_app_runtime'::regrole::oid)) grants(role_id) ORDER BY role_id)
    AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE a.is_grantable OR a.grantor<>p.proowner OR a.privilege_type<>'EXECUTE'
        OR a.grantee NOT IN (p.proowner,'grainline_app_runtime'::regrole::oid))) IS TRUE)
  FROM related p) AS inventory_ok,
 (SELECT bool_and(body=prior) FROM related) AS prior_ok,
 (SELECT bool_and(body=installed) FROM related) AS installed_ok,
 NOT EXISTS (SELECT FROM public."SupportRequest" WHERE topic='provider-deletion') AS unreserved,
 encode(sha256(convert_to(jsonb_build_array(
   (SELECT string_agg(encode(sha256(convert_to((CASE WHEN p.oid='public.grainline_support_request_owner_export()'::regprocedure
     THEN to_jsonb(p)-'prosrc' ELSE to_jsonb(p) END)::text,'UTF8')),'hex'),'' ORDER BY p.oid)
      FROM pg_proc p WHERE p.pronamespace='public'::regnamespace),
   (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.oid) FROM affected a),
   (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.oid) FROM runtimes r)
 )::text,'UTF8')),'hex') AS preserved
    ) AS observation;
    IF (snapshot.owner_ok AND snapshot.protected AND snapshot.roles_ok
        AND snapshot.inventory_ok AND snapshot.unreserved
        AND snapshot.preserved IS NOT NULL
        AND CASE WHEN phase=0 THEN snapshot.prior_ok
                 ELSE snapshot.installed_ok AND snapshot.preserved=original END) IS NOT TRUE THEN
      RAISE EXCEPTION 'Support export posture or reserved topic is not compatible' USING ERRCODE='55000';
    END IF;
    IF phase=0 THEN
      original := snapshot.preserved;
      EXECUTE $reader$
CREATE OR REPLACE FUNCTION public.grainline_support_request_owner_export()
RETURNS TABLE (
  id text,
  kind text,
  status text,
  name text,
  email text,
  topic text,
  "orderId" text,
  "listingId" text,
  message text,
  "slaDueAt" timestamp without time zone,
  "emailSentAt" timestamp without time zone,
  "emailLastError" text,
  "closedAt" timestamp without time zone,
  "closureEvidence" text,
  "closureEvidenceAt" timestamp without time zone,
  "createdAt" timestamp without time zone,
  "updatedAt" timestamp without time zone
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_support_request_owner_export$
DECLARE
  actor_id text := NULLIF(
    pg_catalog.btrim(pg_catalog.current_setting('app.user_id', true)),
    ''
  );
BEGIN
  IF actor_id IS NULL
     OR actor_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR NOT EXISTS (SELECT 1 FROM public."User" AS actor WHERE actor.id = actor_id) THEN
    RAISE EXCEPTION 'Support request owner context is invalid' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT request.id,
         request.kind::text,
         request.status::text,
         request.name::text,
         request.email::text,
         request.topic::text,
         request."orderId"::text,
         request."listingId"::text,
         request.message::text,
         request."slaDueAt",
         request."emailSentAt",
         request."emailLastError"::text,
         request."closedAt",
         request."closureEvidence"::text,
         request."closureEvidenceAt",
         request."createdAt",
         request."updatedAt"
    FROM public."SupportRequest" AS request
   WHERE request.topic <> 'provider-deletion'
     AND (
       request."userId" = actor_id
       OR (
         request."userId" IS NULL
         AND request.email IN (
           SELECT fallback.email
             FROM public.grainline_user_email_fallback_addresses() AS fallback
         )
       )
     )
   ORDER BY request."createdAt" DESC, request.id DESC;
END
$grainline_support_request_owner_export$;
$reader$;
    END IF;
  END LOOP;
END;
$reader_check$;
COMMIT;
