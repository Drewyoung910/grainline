-- Allow a buyer to mute in-app replies before the separate sender is installed.
-- No existing preference rows, review replies, mail or grants change.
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
  ) THEN RAISE EXCEPTION 'Review reply predecessor owner or access differs'; END IF;
END
$preflight$;

LOCK TABLE public._prisma_migrations IN SHARE MODE;

DO $before$
DECLARE
  successes integer;
  successes_sha text;
  reversals_sha text;
  clean_ci boolean;
  own_name CONSTANT text := '20261231114500_correct_direct_message_email_recipient_throttle';
  attempt public._prisma_migrations%ROWTYPE;
  candidate_name CONSTANT text := '20261231115000_prepare_review_reply_preferences';
  candidate public._prisma_migrations%ROWTYPE;
BEGIN
  -- Both runners insert one unfinished attempt before executing the file.
  -- Compare its checksum to the whole submitted query without embedding the
  -- file's own checksum. Reject split, decorated or normalized statements.
  IF (SELECT count(*) FROM public._prisma_migrations WHERE migration_name=candidate_name) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one reply preference attempt';
  END IF;
  SELECT * INTO STRICT candidate FROM public._prisma_migrations WHERE migration_name=candidate_name;
  IF candidate.finished_at IS NOT NULL OR candidate.rolled_back_at IS NOT NULL
     OR candidate.logs IS NOT NULL OR candidate.applied_steps_count IS DISTINCT FROM 0
     OR candidate.id !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
     OR candidate.checksum IS DISTINCT FROM encode(sha256(convert_to(current_query(),'UTF8')),'hex')
     OR candidate.started_at IS NULL OR candidate.started_at>clock_timestamp()
     OR EXISTS (SELECT FROM public._prisma_migrations p WHERE p.id<>candidate.id
               AND coalesce(p.finished_at,p.rolled_back_at)>=candidate.started_at) THEN
    RAISE EXCEPTION 'Expected the current unmodified reply preference attempt';
  END IF;

  IF (SELECT count(*) FROM public._prisma_migrations WHERE migration_name=own_name) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one recipient attempt';
  END IF;
  SELECT * INTO STRICT attempt FROM public._prisma_migrations WHERE migration_name=own_name;
  IF attempt.finished_at IS NULL OR attempt.finished_at NOT BETWEEN attempt.started_at AND clock_timestamp() OR attempt.rolled_back_at IS NOT NULL
     OR attempt.logs IS NOT NULL OR attempt.applied_steps_count IS DISTINCT FROM 1
     OR attempt.id !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
     OR attempt.checksum IS DISTINCT FROM '3713eb53e4ef8c2cc4e97f21fa6caca0b9490b6a126c12e3088820556bb21c5e'
     OR attempt.started_at IS NULL OR attempt.started_at>clock_timestamp()
     OR EXISTS (SELECT FROM public._prisma_migrations p WHERE p.id NOT IN (attempt.id, candidate.id)
               AND coalesce(p.finished_at,p.rolled_back_at)>=attempt.started_at) THEN
    RAISE EXCEPTION 'Expected the committed 1145 recipient update';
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

  clean_ci := session_user='ci' AND current_database()='grainline_ci' AND successes=479;
  IF (SELECT count(*) FROM public._prisma_migrations WHERE id NOT IN (attempt.id, candidate.id)) <> 479 OR EXISTS (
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

  IF ((clean_ci AND successes_sha='d519a2d449b5fde40996eb8ec2553bc1d79534aa78a24c65480658a1dbc3857b' AND reversals_sha IS NULL)
      OR (successes=476 AND successes_sha='9f09eef2c4d764d4d35368c304fc3c12ff81b6ea3e87c09808899eee9a7e4575'
          AND reversals_sha='1f6be2546bfb220358147cc8d3990c9fa9c90736e12b06ce3598a6772a9d5d4b')) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected the reviewed predecessor receipts';
  END IF;
END
$before$;

DO $check_before$
DECLARE
  expected record;
  routine pg_catalog.pg_proc%ROWTYPE;
BEGIN
  IF (SELECT t.typowner=current_user::regrole AND t.typtype='e'
      FROM pg_catalog.pg_type t WHERE t.oid='public."NotificationType"'::regtype) IS NOT TRUE
     OR ARRAY(SELECT enumlabel::text FROM pg_catalog.pg_enum
              WHERE enumtypid='public."NotificationType"'::regtype
              ORDER BY enumlabel::text COLLATE "C")
        IS DISTINCT FROM ARRAY['ACCOUNT_WARNING','BACK_IN_STOCK','BLOG_COMMENT_REPLY','CASE_MESSAGE','CASE_OPENED','CASE_RESOLVED','COMMISSION_INTEREST','CUSTOM_ORDER_LINK','CUSTOM_ORDER_REQUEST','FOLLOWED_MAKER_NEW_BLOG','FOLLOWED_MAKER_NEW_LISTING','LISTING_APPROVED','LISTING_FLAGGED_BY_USER','LISTING_REJECTED','LOW_STOCK','NEW_BLOG_COMMENT','NEW_FAVORITE','NEW_FOLLOWER','NEW_MESSAGE','NEW_ORDER','NEW_REVIEW','ORDER_DELIVERED','ORDER_SHIPPED','PAYMENT_DISPUTE','PAYOUT_FAILED','REFUND_ISSUED','SELLER_BROADCAST','VERIFICATION_APPROVED','VERIFICATION_REJECTED']::text[] THEN
    RAISE EXCEPTION 'Unexpected notification type';
  END IF;

  FOR expected IN
    SELECT * FROM (VALUES
      ('public.grainline_notification_preferences_valid(jsonb)', false, '384658d606c5524a7b30fbe28556bbfe267db2d085e26a97ddae279020fa01e5'),
      ('public.grainline_user_owner_notification_preference_update(text, text, boolean)', true, '4cdd0ffd0753a6a3b8c2fc3b828408e00ba9b3401ef955023a48a0e1a34531cc')
    ) AS required(signature, writer, body_hash)
  LOOP
    SELECT p.* INTO STRICT routine FROM pg_catalog.pg_proc p
     WHERE p.oid=pg_catalog.to_regprocedure(expected.signature);
    IF routine.proowner<>current_user::regrole OR routine.prokind<>'f'
       OR routine.prolang<>(SELECT oid FROM pg_language WHERE lanname='plpgsql')
       OR routine.prosecdef<>expected.writer OR routine.proleakproof OR routine.proisstrict
       OR routine.proretset OR routine.prorettype<>'boolean'::regtype
       OR routine.provolatile<>(CASE WHEN expected.writer THEN 'v' ELSE 'i' END)::"char"
       OR routine.proparallel<>'u' OR routine.pronargdefaults<>0 OR routine.provariadic<>0
       OR routine.proconfig IS DISTINCT FROM
         (CASE WHEN expected.writer THEN ARRAY['search_path=pg_catalog']::text[] END)
       OR encode(sha256(convert_to(routine.prosrc,'UTF8')),'hex') IS DISTINCT FROM expected.body_hash
       OR NOT has_function_privilege('grainline_app_runtime',routine.oid,'EXECUTE')
       OR has_function_privilege('grainline_staff_read_runtime',routine.oid,'EXECUTE')<>(NOT expected.writer)
       OR has_function_privilege('grainline_account_deletion_runtime',routine.oid,'EXECUTE')<>(NOT expected.writer)
       OR -- The immutable JSON validator alone is public. Pin its original direct
       -- grants too. No notification read or write is public.
       ARRAY(SELECT a.grantee FROM aclexplode(coalesce(routine.proacl,acldefault('f',routine.proowner))) a
               ORDER BY a.grantee) IS DISTINCT FROM
         ARRAY(SELECT role_id FROM (VALUES (routine.proowner),
                (CASE WHEN (NOT expected.writer) THEN 0::oid END),
                ('grainline_app_runtime'::regrole::oid)
              ) AS required(role_id) WHERE role_id IS NOT NULL ORDER BY role_id)
       OR EXISTS (SELECT FROM aclexplode(coalesce(routine.proacl,acldefault('f',routine.proowner))) a
         WHERE a.is_grantable OR a.grantor<>routine.proowner OR a.privilege_type<>'EXECUTE'
         ) THEN
      RAISE EXCEPTION 'Unexpected review preference authority %', expected.signature;
    END IF;
  END LOOP;
END
$check_before$;

ALTER TYPE public."NotificationType" ADD VALUE 'REVIEW_REPLY';

CREATE OR REPLACE FUNCTION public."grainline_notification_preferences_valid"(preferences JSONB)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  IF preferences IS NULL OR jsonb_typeof(preferences) <> 'object' THEN
    RETURN false;
  END IF;

  RETURN NOT EXISTS (
    SELECT 1
    FROM jsonb_each(preferences) AS pref(key, value)
    WHERE pref.key NOT IN (
      'NEW_MESSAGE',
      'NEW_ORDER',
      'ORDER_SHIPPED',
      'ORDER_DELIVERED',
      'CASE_OPENED',
      'CASE_MESSAGE',
      'CASE_RESOLVED',
      'REFUND_ISSUED',
      'CUSTOM_ORDER_REQUEST',
      'CUSTOM_ORDER_LINK',
      'VERIFICATION_APPROVED',
      'VERIFICATION_REJECTED',
      'BACK_IN_STOCK',
      'NEW_REVIEW',
      'LOW_STOCK',
      'NEW_FAVORITE',
      'NEW_BLOG_COMMENT',
      'BLOG_COMMENT_REPLY',
      'NEW_FOLLOWER',
      'FOLLOWED_MAKER_NEW_LISTING',
      'FOLLOWED_MAKER_NEW_BLOG',
      'SELLER_BROADCAST',
      'COMMISSION_INTEREST',
      'LISTING_APPROVED',
      'LISTING_REJECTED',
      'ACCOUNT_WARNING',
      'LISTING_FLAGGED_BY_USER',
      'PAYMENT_DISPUTE',
      'PAYOUT_FAILED',
      'REVIEW_REPLY',
      'EMAIL_NEW_MESSAGE',
      'EMAIL_NEW_ORDER',
      'EMAIL_CASE_OPENED',
      'EMAIL_CASE_MESSAGE',
      'EMAIL_CASE_RESOLVED',
      'EMAIL_REFUND_ISSUED',
      'EMAIL_CUSTOM_ORDER',
      'EMAIL_VERIFICATION_APPROVED',
      'EMAIL_VERIFICATION_REJECTED',
      'EMAIL_BACK_IN_STOCK',
      'EMAIL_NEW_REVIEW',
      'EMAIL_FOLLOWED_MAKER_NEW_LISTING',
      'EMAIL_SELLER_BROADCAST'
    )
    OR jsonb_typeof(pref.value) <> 'boolean'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.grainline_user_owner_notification_preference_update(
  p_user_id text,
  p_preference_key text,
  p_enabled boolean
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_user_owner_notification_preference_update$
DECLARE
  changed_at timestamp(3);
  updated_rows integer := 0;
  email_preference boolean;
  account_email text;
  account_banned boolean;
  account_deleted_at timestamp(3);
BEGIN
  email_preference := p_preference_key = ANY (ARRAY[
    'EMAIL_NEW_MESSAGE', 'EMAIL_NEW_ORDER',
    'EMAIL_CASE_OPENED', 'EMAIL_CASE_MESSAGE', 'EMAIL_CASE_RESOLVED',
    'EMAIL_REFUND_ISSUED', 'EMAIL_CUSTOM_ORDER',
    'EMAIL_VERIFICATION_APPROVED', 'EMAIL_VERIFICATION_REJECTED',
    'EMAIL_BACK_IN_STOCK', 'EMAIL_NEW_REVIEW',
    'EMAIL_FOLLOWED_MAKER_NEW_LISTING', 'EMAIL_SELLER_BROADCAST'
  ]::text[]);

  IF p_user_id IS NULL
     OR p_user_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_enabled IS NULL
     OR p_preference_key IS NULL
     OR p_preference_key <> ALL (ARRAY[
       'NEW_MESSAGE', 'NEW_ORDER', 'ORDER_SHIPPED', 'ORDER_DELIVERED',
       'CASE_OPENED', 'CASE_MESSAGE', 'CASE_RESOLVED', 'REFUND_ISSUED',
       'CUSTOM_ORDER_REQUEST', 'CUSTOM_ORDER_LINK',
       'VERIFICATION_APPROVED', 'VERIFICATION_REJECTED',
       'BACK_IN_STOCK', 'NEW_REVIEW', 'LOW_STOCK', 'NEW_FAVORITE',
       'NEW_BLOG_COMMENT', 'BLOG_COMMENT_REPLY', 'NEW_FOLLOWER',
       'FOLLOWED_MAKER_NEW_LISTING', 'FOLLOWED_MAKER_NEW_BLOG',
       'SELLER_BROADCAST', 'COMMISSION_INTEREST', 'LISTING_APPROVED',
       'LISTING_REJECTED', 'ACCOUNT_WARNING', 'LISTING_FLAGGED_BY_USER',
       'PAYMENT_DISPUTE', 'PAYOUT_FAILED', 'REVIEW_REPLY',
       'EMAIL_NEW_MESSAGE', 'EMAIL_NEW_ORDER', 'EMAIL_CASE_OPENED',
       'EMAIL_CASE_MESSAGE', 'EMAIL_CASE_RESOLVED', 'EMAIL_REFUND_ISSUED',
       'EMAIL_CUSTOM_ORDER', 'EMAIL_VERIFICATION_APPROVED',
       'EMAIL_VERIFICATION_REJECTED', 'EMAIL_BACK_IN_STOCK',
       'EMAIL_NEW_REVIEW', 'EMAIL_FOLLOWED_MAKER_NEW_LISTING',
       'EMAIL_SELLER_BROADCAST'
     ]::text[]) THEN
    RAISE EXCEPTION 'Owner notification preference input is invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT account_user.email, account_user.banned, account_user."deletedAt"
    INTO account_email, account_banned, account_deleted_at
    FROM public."User" AS account_user
   WHERE account_user.id = p_user_id
   FOR UPDATE;
  IF NOT FOUND OR account_banned OR account_deleted_at IS NOT NULL THEN
    RETURN false;
  END IF;

  IF email_preference THEN
    PERFORM public.grainline_email_outbox_lock_keys(
      ARRAY[p_user_id],
      ARRAY[]::text[]
    );
    PERFORM public.grainline_email_outbox_lock_keys(
      ARRAY[]::text[],
      ARRAY[account_email]
    );
  END IF;

  changed_at := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';
  UPDATE public."User" AS account_user
     SET "notificationPreferences" = pg_catalog.jsonb_set(
           COALESCE(account_user."notificationPreferences", '{}'::jsonb),
           ARRAY[p_preference_key]::text[],
           pg_catalog.to_jsonb(p_enabled),
           true
         ),
         "emailPreferenceOptInAt" = CASE
           WHEN p_enabled AND email_preference THEN changed_at
           ELSE account_user."emailPreferenceOptInAt"
         END,
         "updatedAt" = changed_at
   WHERE account_user.id = p_user_id;

  GET DIAGNOSTICS updated_rows = ROW_COUNT;
  RETURN updated_rows = 1;
END
$grainline_user_owner_notification_preference_update$;

DO $check_preferences$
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
      ('public.grainline_notification_preferences_valid(jsonb)', false, '5824b1c2f200ef968bbd0fffc739362b539a2b30878195545d5511b59336c2f9'),
      ('public.grainline_user_owner_notification_preference_update(text, text, boolean)', true, '51e8cfc87b3db2e84bf088f0eb7739120390165cefe90a9178e44644b2c4f873')
    ) AS required(signature, writer, body_hash)
  LOOP
    SELECT p.* INTO STRICT routine FROM pg_catalog.pg_proc p
     WHERE p.oid=pg_catalog.to_regprocedure(expected.signature);
    IF routine.proowner<>current_user::regrole OR routine.prokind<>'f'
       OR routine.prolang<>(SELECT oid FROM pg_language WHERE lanname='plpgsql')
       OR routine.prosecdef<>expected.writer OR routine.proleakproof OR routine.proisstrict
       OR routine.proretset OR routine.prorettype<>'boolean'::regtype
       OR routine.provolatile<>(CASE WHEN expected.writer THEN 'v' ELSE 'i' END)::"char"
       OR routine.proparallel<>'u' OR routine.pronargdefaults<>0 OR routine.provariadic<>0
       OR routine.proconfig IS DISTINCT FROM
         (CASE WHEN expected.writer THEN ARRAY['search_path=pg_catalog']::text[] END)
       OR encode(sha256(convert_to(routine.prosrc,'UTF8')),'hex') IS DISTINCT FROM expected.body_hash
       OR NOT has_function_privilege('grainline_app_runtime',routine.oid,'EXECUTE')
       OR has_function_privilege('grainline_staff_read_runtime',routine.oid,'EXECUTE')<>(NOT expected.writer)
       OR has_function_privilege('grainline_account_deletion_runtime',routine.oid,'EXECUTE')<>(NOT expected.writer)
       OR -- The immutable JSON validator alone is public. Pin its original direct
       -- grants too. No notification read or write is public.
       ARRAY(SELECT a.grantee FROM aclexplode(coalesce(routine.proacl,acldefault('f',routine.proowner))) a
               ORDER BY a.grantee) IS DISTINCT FROM
         ARRAY(SELECT role_id FROM (VALUES (routine.proowner),
                (CASE WHEN (NOT expected.writer) THEN 0::oid END),
                ('grainline_app_runtime'::regrole::oid)
              ) AS required(role_id) WHERE role_id IS NOT NULL ORDER BY role_id)
       OR EXISTS (SELECT FROM aclexplode(coalesce(routine.proacl,acldefault('f',routine.proowner))) a
         WHERE a.is_grantable OR a.grantor<>routine.proowner OR a.privilege_type<>'EXECUTE'
         ) THEN
      RAISE EXCEPTION 'Unexpected review preference authority %', expected.signature;
    END IF;
  END LOOP;
END
$check_preferences$;

COMMIT;
