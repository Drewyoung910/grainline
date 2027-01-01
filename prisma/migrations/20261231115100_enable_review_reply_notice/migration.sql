-- Permit one in-app reply alert through the existing social notification function.
-- No backfill, email, grant changes or modification of saved preferences.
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
  own_name CONSTANT text := '20261231115000_prepare_review_reply_preferences';
  attempt public._prisma_migrations%ROWTYPE;
  candidate_name CONSTANT text := '20261231115100_enable_review_reply_notice';
  candidate public._prisma_migrations%ROWTYPE;
BEGIN
  -- Both runners insert one unfinished attempt before executing the file.
  -- Compare its checksum to the whole submitted query without embedding the
  -- file's own checksum. Reject split, decorated or normalized statements.
  IF (SELECT count(*) FROM public._prisma_migrations WHERE migration_name=candidate_name) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one reply sender attempt';
  END IF;
  SELECT * INTO STRICT candidate FROM public._prisma_migrations WHERE migration_name=candidate_name;
  IF candidate.finished_at IS NOT NULL OR candidate.rolled_back_at IS NOT NULL
     OR candidate.logs IS NOT NULL OR candidate.applied_steps_count IS DISTINCT FROM 0
     OR candidate.id !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
     OR candidate.checksum IS DISTINCT FROM encode(sha256(convert_to(current_query(),'UTF8')),'hex')
     OR candidate.started_at IS NULL OR candidate.started_at>clock_timestamp()
     OR EXISTS (SELECT FROM public._prisma_migrations p WHERE p.id<>candidate.id
               AND coalesce(p.finished_at,p.rolled_back_at)>=candidate.started_at) THEN
    RAISE EXCEPTION 'Expected the current unmodified reply sender attempt';
  END IF;

  IF (SELECT count(*) FROM public._prisma_migrations WHERE migration_name=own_name) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one preference attempt';
  END IF;
  SELECT * INTO STRICT attempt FROM public._prisma_migrations WHERE migration_name=own_name;
  IF attempt.finished_at IS NULL OR attempt.finished_at NOT BETWEEN attempt.started_at AND clock_timestamp() OR attempt.rolled_back_at IS NOT NULL
     OR attempt.logs IS NOT NULL OR attempt.applied_steps_count IS DISTINCT FROM 1
     OR attempt.id !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
     OR attempt.checksum IS DISTINCT FROM '45d67981c486783fd16fd97f83d29bdf4a1d0d79b408db9cdc901d1d9e837ef0'
     OR attempt.started_at IS NULL OR attempt.started_at>clock_timestamp()
     OR EXISTS (SELECT FROM public._prisma_migrations p WHERE p.id NOT IN (attempt.id, candidate.id)
               AND coalesce(p.finished_at,p.rolled_back_at)>=attempt.started_at) THEN
    RAISE EXCEPTION 'Expected the committed 1150 preference update';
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

  clean_ci := session_user='ci' AND current_database()='grainline_ci' AND successes=480;
  IF (SELECT count(*) FROM public._prisma_migrations WHERE id NOT IN (attempt.id, candidate.id)) <> 480 OR EXISTS (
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

  IF ((clean_ci AND successes_sha='6e6c5633bc73ac104967170474f63c3564db9cc9070b16e7ae452983e6ad3142' AND reversals_sha IS NULL)
      OR (successes=477 AND successes_sha='5da2c57654cdd0e17cac9dda7d0180fdfa70c8816cc7481224c4350ef55d488f'
          AND reversals_sha='1f6be2546bfb220358147cc8d3990c9fa9c90736e12b06ce3598a6772a9d5d4b')) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected the reviewed predecessor receipts';
  END IF;
END
$before$;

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
      ('public.grainline_notification_preferences_valid(jsonb)', 1, '5824b1c2f200ef968bbd0fffc739362b539a2b30878195545d5511b59336c2f9'),
      ('public.grainline_user_owner_notification_preference_update(text, text, boolean)', 2, '51e8cfc87b3db2e84bf088f0eb7739120390165cefe90a9178e44644b2c4f873'),
      ('public.grainline_notification_create_social_event(text, text, public."NotificationType", text, text, text)', 3, '049eafda86793350f31b89ff9af1259f0ca0b3e3b4c6de187c4838013dd89a21'),
      ('public.grainline_notification_create_core(text, text, public."NotificationType", text, text, text)', 4, '271848aa27a144a0cca81616eac7398f7d2a4e342a867cb7e6f65155dd0ae5e5')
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
$check_preferences$;

CREATE OR REPLACE FUNCTION public.grainline_notification_create_core(
  p_notification_id text,
  p_user_id text,
  p_type public."NotificationType",
  p_source_type text,
  p_source_id text,
  p_related_user_id text
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_notification_create_core$
DECLARE
  recipient_preferences jsonb;
  notification_id text;
  notification_title text;
  notification_body text;
  notification_link text;
  notification_dedup_key text;
  replay_material text;
BEGIN
  -- The block/source lifecycle protocol depends on each statement observing a
  -- fresh snapshot after a conflicting row lock waits. Reject stale-snapshot
  -- isolation rather than letting a caller weaken those absence checks.
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'notification creation requires read committed isolation'
      USING ERRCODE = '25001';
  END IF;

  IF p_notification_id IS NULL
     OR p_notification_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'notification id is invalid' USING ERRCODE = '22023';
  END IF;
  IF p_user_id IS NULL OR p_user_id = '' OR pg_catalog.char_length(p_user_id) > 191 THEN
    RAISE EXCEPTION 'notification recipient is invalid' USING ERRCODE = '22023';
  END IF;
  IF (p_source_type IS NULL) <> (p_source_id IS NULL) THEN
    RAISE EXCEPTION 'notification source metadata must be paired' USING ERRCODE = '22023';
  END IF;
  IF p_source_type IS NOT NULL AND (
    p_source_type NOT IN (
      'blog_comment',
      'case',
      'case_message',
      'case_resolution_mark',
      'case_system_action',
      'commission_interest',
      'commission_request',
      'checkout_low_stock',
      'manual_low_stock',
      'guild_admin_action',
      'guild_system_action',
      'listing_admin_review',
      'listing_user_report',
      'admin_account_message',
      'banned_seller_order',
      'order_checkout',
      'order_fulfillment',
      'order_payment',
      'stripe_payout_failure',
      'favorite',
      'followed_maker_new_blog',
      'followed_maker_new_listing',
      'follow',
      'message',
      'review',
      'seller_broadcast'
    )
    OR pg_catalog.char_length(p_source_type) > 80
    OR p_source_id = ''
    OR pg_catalog.char_length(p_source_id) > 191
  ) THEN
    RAISE EXCEPTION 'notification source metadata is invalid' USING ERRCODE = '22023';
  END IF;

  -- The predecessor application mislabeled blocked-checkout refunds as
  -- NEW_ORDER. Normalize that one legacy input before recipient preferences,
  -- replay identity and storage so an old/new deployment retry cannot create
  -- two rows for one durable refund source. The order_payment source branch
  -- below still proves that only BLOCKED_CHECKOUT_REFUND_RECORDED can use it.
  IF p_source_type = 'order_payment'
     AND p_type = 'NEW_ORDER'::public."NotificationType" THEN
    p_type := 'REFUND_ISSUED'::public."NotificationType";
  END IF;

  IF p_type IS NULL OR (p_source_type = 'blog_comment'
      AND p_type NOT IN ('NEW_BLOG_COMMENT', 'BLOG_COMMENT_REPLY'))
     OR (p_source_type = 'case'
         AND p_type NOT IN ('CASE_OPENED', 'CASE_RESOLVED', 'REFUND_ISSUED'))
     OR (p_source_type = 'case_message'
         AND p_type <> 'CASE_MESSAGE')
     OR (p_source_type IN ('case_resolution_mark', 'case_system_action')
         AND p_type NOT IN ('CASE_MESSAGE', 'CASE_RESOLVED'))
     OR (p_source_type IN ('commission_interest', 'commission_request')
         AND p_type <> 'COMMISSION_INTEREST')
     OR (p_source_type = 'checkout_low_stock'
         AND p_type <> 'LOW_STOCK')
     OR (p_source_type = 'manual_low_stock'
         AND p_type <> 'LOW_STOCK')
     OR (p_source_type IN ('guild_admin_action', 'guild_system_action')
         AND p_type NOT IN ('VERIFICATION_APPROVED', 'VERIFICATION_REJECTED'))
     OR (p_source_type = 'listing_admin_review'
         AND p_type NOT IN ('LISTING_APPROVED', 'LISTING_REJECTED'))
     OR (p_source_type = 'listing_user_report'
         AND p_type <> 'LISTING_FLAGGED_BY_USER')
     OR (p_source_type IN ('admin_account_message', 'banned_seller_order')
         AND p_type <> 'ACCOUNT_WARNING')
     OR (p_source_type = 'order_checkout'
         AND p_type <> 'NEW_ORDER')
     OR (p_source_type = 'order_fulfillment'
         AND p_type NOT IN ('ORDER_SHIPPED', 'ORDER_DELIVERED'))
     OR (p_source_type = 'order_payment'
         AND p_type NOT IN ('NEW_ORDER', 'REFUND_ISSUED', 'PAYMENT_DISPUTE'))
     OR (p_source_type = 'stripe_payout_failure'
         AND p_type <> 'PAYOUT_FAILED')
     OR (p_source_type = 'favorite'
         AND p_type <> 'NEW_FAVORITE')
     OR (p_source_type = 'followed_maker_new_blog'
         AND p_type <> 'FOLLOWED_MAKER_NEW_BLOG')
     OR (p_source_type = 'followed_maker_new_listing'
         AND p_type <> 'FOLLOWED_MAKER_NEW_LISTING')
     OR (p_source_type = 'follow'
         AND p_type <> 'NEW_FOLLOWER')
     OR (p_source_type = 'message'
         AND p_type NOT IN ('NEW_MESSAGE', 'CUSTOM_ORDER_REQUEST', 'CUSTOM_ORDER_LINK'))
     OR (p_source_type = 'review'
         AND p_type NOT IN ('NEW_REVIEW', 'REVIEW_REPLY'))
     OR (p_source_type = 'seller_broadcast'
         AND p_type <> 'SELLER_BROADCAST') THEN
    RAISE EXCEPTION 'notification source does not match notification type' USING ERRCODE = '22023';
  END IF;
  IF p_related_user_id IS NOT NULL AND (
    p_related_user_id = '' OR pg_catalog.char_length(p_related_user_id) > 191
  ) THEN
    RAISE EXCEPTION 'notification related user is invalid' USING ERRCODE = '22023';
  END IF;
  IF p_source_type IS NOT NULL
     AND p_source_type NOT IN (
       'case_system_action',
       'commission_request',
       'checkout_low_stock',
       'manual_low_stock',
       'guild_admin_action',
       'guild_system_action',
       'listing_admin_review',
       'admin_account_message',
       'order_payment',
       'stripe_payout_failure'
     )
     AND (p_related_user_id IS NULL OR p_related_user_id = p_user_id) THEN
    RAISE EXCEPTION 'notification source requires a distinct related user' USING ERRCODE = '22023';
  END IF;

  -- Block and unblock writers take FOR UPDATE on this same sorted User pair.
  -- These compatible FOR SHARE locks serialize the later reciprocal Block
  -- absence checks without deadlocking reverse-direction notification work.
  -- Account deletion also takes a conflicting User lock before notification
  -- cleanup, so its existing lifecycle ordering participates in the protocol.
  PERFORM 1
    FROM public."User" AS notification_user_lock
   WHERE notification_user_lock.id = p_user_id
      OR (
        p_related_user_id IS NOT NULL
        AND p_related_user_id <> p_user_id
        AND p_source_type IS DISTINCT FROM 'banned_seller_order'
        AND notification_user_lock.id = p_related_user_id
      )
   ORDER BY notification_user_lock.id
   FOR SHARE;

  SELECT recipient."notificationPreferences"
    INTO recipient_preferences
    FROM public."User" AS recipient
   WHERE recipient.id = p_user_id
     AND recipient.banned = false
     AND recipient."deletedAt" IS NULL;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF recipient_preferences -> (p_type::text) = 'false'::jsonb THEN
    RETURN NULL;
  END IF;

  IF p_related_user_id IS NOT NULL
     AND p_related_user_id <> p_user_id
     AND p_source_type <> 'banned_seller_order' THEN
    PERFORM 1
      FROM public."User" AS related_user
     WHERE related_user.id = p_related_user_id
       AND related_user.banned = false
       AND related_user."deletedAt" IS NULL;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
  END IF;

  -- Social/content/message/commission notifications honor reciprocal blocks
  -- inside the owner operation. Case, order, payment, inventory, moderation,
  -- and account-safety notices are intentionally excluded because blocking
  -- must not hide transactional, dispute, or safety state.
  IF p_related_user_id IS NOT NULL
     AND p_related_user_id <> p_user_id
     AND p_source_type IN (
       'blog_comment',
       'commission_interest',
       'commission_request',
       'favorite',
       'follow',
       'followed_maker_new_blog',
       'followed_maker_new_listing',
       'message',
       'review',
       'seller_broadcast'
     )
     AND EXISTS (
       SELECT 1
         FROM public."Block" AS source_block
        WHERE (source_block."blockerId" = p_user_id
               AND source_block."blockedId" = p_related_user_id)
           OR (source_block."blockerId" = p_related_user_id
               AND source_block."blockedId" = p_user_id)
     ) THEN
    RETURN NULL;
  END IF;

  -- Source-tagged operations must prove the domain object, actor, recipient,
  -- and public/follower relationship in the same owner-backed operation. The
  -- row locks serialize source deletion or visibility changes with creation.
  IF p_source_type = 'blog_comment' THEN
    -- PostgreSQL cannot lock the nullable side of the LEFT JOIN below. Lock a
    -- reply and its parent explicitly first so parent deletion/SetNull cannot
    -- invalidate the recipient relationship between validation and insert.
    IF p_type = 'BLOG_COMMENT_REPLY' THEN
      PERFORM 1
        FROM public."BlogComment" AS reply_comment
        JOIN public."BlogComment" AS reply_parent
          ON reply_parent.id = reply_comment."parentId"
       WHERE reply_comment.id = p_source_id
         AND reply_comment.approved = true
         AND reply_comment."authorId" = p_related_user_id
         AND reply_parent."authorId" = p_user_id
       FOR SHARE OF reply_comment, reply_parent;
      IF NOT FOUND THEN
        RETURN NULL;
      END IF;
    END IF;

    SELECT
      '/blog/' || source_post.slug || '#comment-' || source_comment.id,
      pg_catalog.left(
        COALESCE(NULLIF(source_author.name, ''), 'Someone')
        || CASE
          WHEN p_type = 'BLOG_COMMENT_REPLY' THEN ' replied to your comment'
          ELSE ' commented on your post'
        END,
        200
      ),
      pg_catalog.left(source_comment.body, 60)
      INTO notification_link, notification_title, notification_body
      FROM public."BlogComment" AS source_comment
      JOIN public."BlogPost" AS source_post
        ON source_post.id = source_comment."postId"
      JOIN public."User" AS source_author
        ON source_author.id = source_comment."authorId"
      LEFT JOIN public."BlogComment" AS parent_comment
        ON parent_comment.id = source_comment."parentId"
     WHERE source_comment.id = p_source_id
       AND source_comment.approved = true
       AND source_comment."authorId" = p_related_user_id
       AND (
         (p_type = 'BLOG_COMMENT_REPLY'
          AND source_comment."parentId" IS NOT NULL
          AND parent_comment."authorId" = p_user_id)
         OR
         (p_type = 'NEW_BLOG_COMMENT'
          AND source_comment."parentId" IS NULL
          AND source_post."authorId" = p_user_id)
       )
     FOR SHARE OF source_comment, source_post, source_author;
  ELSIF p_source_type = 'case' THEN
    SELECT
      CASE
        WHEN p_user_id = source_case."buyerId"
          THEN '/dashboard/orders/' || source_case."orderId"
        ELSE '/dashboard/sales/' || source_case."orderId"
      END,
      CASE
        WHEN p_type = 'CASE_OPENED'
          THEN pg_catalog.left(
            COALESCE(NULLIF(source_actor.name, ''), 'A buyer') || ' opened a case',
            200
          )
        WHEN source_case.resolution = 'REFUND_FULL' THEN 'Full refund issued'
        WHEN source_case.resolution = 'REFUND_PARTIAL' THEN 'Partial refund issued'
        ELSE 'Case dismissed'
      END,
      CASE
        WHEN p_type = 'CASE_OPENED'
          THEN pg_catalog.left(source_case.description, 60)
        WHEN source_case.resolution = 'REFUND_FULL'
          THEN 'A full refund has been issued to your original payment method.'
        WHEN source_case.resolution = 'REFUND_PARTIAL'
             AND source_case."refundAmountCents" IS NOT NULL
             AND source_case."refundAmountCents" > 0
          THEN 'A partial refund of '
            || CASE
              WHEN pg_catalog.lower(source_order.currency) = 'usd' THEN '$'
              ELSE pg_catalog.upper(source_order.currency) || ' '
            END
            || pg_catalog.to_char(
              source_case."refundAmountCents"::numeric / 100,
              'FM999999999990.00'
            )
            || ' has been issued to your original payment method.'
        WHEN source_case.resolution = 'REFUND_PARTIAL'
          THEN 'A partial refund has been issued to your original payment method.'
        ELSE 'The case has been reviewed and dismissed.'
      END
      INTO notification_link, notification_title, notification_body
      FROM public."Case" AS source_case
      JOIN public."Order" AS source_order
        ON source_order.id = source_case."orderId"
      JOIN public."User" AS source_actor
        ON source_actor.id = p_related_user_id
     WHERE source_case.id = p_source_id
       AND (
         (p_type = 'CASE_OPENED'
          AND source_case."buyerId" = p_related_user_id
          AND source_case."sellerId" = p_user_id)
         OR
         (p_type IN ('CASE_RESOLVED', 'REFUND_ISSUED')
          AND source_case.status = 'RESOLVED'
          AND source_case."buyerId" = p_user_id
          AND source_case."resolvedById" = p_related_user_id
          AND source_actor.role IN ('EMPLOYEE', 'ADMIN')
          AND (
            (p_type = 'REFUND_ISSUED'
             AND source_case.resolution IN ('REFUND_FULL', 'REFUND_PARTIAL'))
            OR
            (p_type = 'CASE_RESOLVED'
             AND source_case.resolution = 'DISMISSED')
          ))
       )
     FOR SHARE OF source_case, source_order, source_actor;
  ELSIF p_source_type = 'case_message' THEN
    SELECT
      CASE
        WHEN p_user_id = source_case."buyerId"
          THEN '/dashboard/orders/' || source_case."orderId"
        ELSE '/dashboard/sales/' || source_case."orderId"
      END,
      pg_catalog.left(
        CASE
          WHEN source_author.role IN ('EMPLOYEE', 'ADMIN')
            AND source_message."authorId" <> source_case."sellerId"
            AND (source_case."buyerId" IS NULL
                 OR source_message."authorId" <> source_case."buyerId")
            THEN 'Grainline Staff sent a message in your case'
          ELSE COALESCE(
            NULLIF(source_author.name, ''),
            CASE
              WHEN source_message."authorId" = source_case."buyerId" THEN 'A buyer'
              WHEN source_message."authorId" = source_case."sellerId" THEN 'The seller'
              ELSE 'Someone'
            END
          ) || ' sent a message in your case'
        END,
        200
      ),
      pg_catalog.left(source_message.body, 60)
      INTO notification_link, notification_title, notification_body
      FROM public."CaseMessage" AS source_message
      JOIN public."Case" AS source_case
        ON source_case.id = source_message."caseId"
      JOIN public."User" AS source_author
        ON source_author.id = source_message."authorId"
     WHERE source_message.id = p_source_id
       AND source_message."authorId" = p_related_user_id
       AND (
         (source_message."authorId" = source_case."buyerId"
          AND p_user_id = source_case."sellerId")
         OR
         (source_message."authorId" = source_case."sellerId"
          AND p_user_id = source_case."buyerId")
         OR
         (source_message."authorId" <> source_case."sellerId"
          AND (source_case."buyerId" IS NULL
               OR source_message."authorId" <> source_case."buyerId")
          AND source_author.role IN ('EMPLOYEE', 'ADMIN')
          AND p_user_id IN (source_case."buyerId", source_case."sellerId"))
       )
     FOR SHARE OF source_message, source_case, source_author;
  ELSIF p_source_type = 'case_resolution_mark' THEN
    SELECT
      CASE
        WHEN p_user_id = source_case."buyerId"
          THEN '/dashboard/orders/' || source_case."orderId"
        ELSE '/dashboard/sales/' || source_case."orderId"
      END,
      CASE
        WHEN source_audit.metadata ->> 'status' = 'RESOLVED' THEN 'Case resolved'
        ELSE 'Case marked resolved'
      END,
      CASE
        WHEN source_audit.metadata ->> 'status' = 'RESOLVED'
          THEN 'The case was resolved after both parties confirmed.'
        ELSE 'The other party marked this case resolved. Confirm resolution or continue the discussion.'
      END
      INTO notification_link, notification_title, notification_body
      FROM public."AdminAuditLog" AS source_audit
      JOIN public."Case" AS source_case
        ON source_case.id = source_audit."targetId"
     WHERE source_audit.id = p_source_id
       AND source_audit.action = 'MARK_CASE_RESOLVED'
       AND source_audit."targetType" = 'CASE'
       AND source_audit."adminId" = p_related_user_id
       AND source_audit.undone = false
       AND source_audit.metadata ->> 'actorKind' = 'user'
       AND source_audit.metadata ->> 'orderId' = source_case."orderId"
       AND source_audit.metadata ->> 'status' IN ('PENDING_CLOSE', 'RESOLVED')
       AND p_type = CASE
         WHEN source_audit.metadata ->> 'status' = 'RESOLVED'
           THEN 'CASE_RESOLVED'::public."NotificationType"
         ELSE 'CASE_MESSAGE'::public."NotificationType"
       END
       AND (
         (source_audit."adminId" = source_case."buyerId"
          AND p_user_id = source_case."sellerId")
         OR
         (source_audit."adminId" = source_case."sellerId"
          AND p_user_id = source_case."buyerId")
       )
     FOR SHARE OF source_audit, source_case;
  ELSIF p_source_type = 'case_system_action' THEN
    SELECT
      CASE
        WHEN p_user_id = source_case."buyerId"
          THEN '/dashboard/orders/' || source_case."orderId"
        ELSE '/dashboard/sales/' || source_case."orderId"
      END,
      CASE
        WHEN source_audit.action = 'AUTO_CLOSE_CASE' THEN 'Case closed'
        WHEN p_user_id = source_case."buyerId" THEN 'Case under review'
        ELSE 'Case escalated'
      END,
      CASE
        WHEN source_audit.action = 'AUTO_CLOSE_CASE'
          THEN 'This case was closed automatically after the resolution window expired.'
        WHEN source_audit.metadata ->> 'previousStatus' = 'OPEN'
             AND p_user_id = source_case."buyerId"
          THEN 'The seller did not respond in time, so Grainline staff will review this case.'
        WHEN source_audit.metadata ->> 'previousStatus' = 'OPEN'
          THEN 'This case was escalated to Grainline staff because the response window expired.'
        WHEN p_user_id = source_case."buyerId"
          THEN 'This case has been inactive, so Grainline staff will review it.'
        ELSE 'This case was escalated to Grainline staff after the discussion stalled.'
      END
      INTO notification_link, notification_title, notification_body
      FROM public."SystemAuditLog" AS source_audit
      JOIN public."Case" AS source_case
        ON source_case.id = source_audit."targetId"
     WHERE source_audit.id = p_source_id
       AND source_audit."actorType" = 'cron'
       AND source_audit."actorId" = 'case-auto-close'
       AND source_audit."targetType" = 'CASE'
       AND source_audit.metadata ->> 'orderId' = source_case."orderId"
       AND p_related_user_id IS NULL
       AND p_user_id IN (source_case."buyerId", source_case."sellerId")
       AND (
         (source_audit.action = 'AUTO_CLOSE_CASE'
          AND source_audit.metadata ->> 'previousStatus' = 'PENDING_CLOSE'
          AND source_audit.metadata ->> 'newStatus' = 'RESOLVED'
          AND p_type = 'CASE_RESOLVED')
         OR
         (source_audit.action = 'AUTO_ESCALATE_CASE'
          AND source_audit.metadata ->> 'previousStatus' IN ('OPEN', 'IN_DISCUSSION')
          AND source_audit.metadata ->> 'newStatus' = 'UNDER_REVIEW'
          AND p_type = 'CASE_MESSAGE')
       )
     FOR SHARE OF source_audit, source_case;
  ELSIF p_source_type = 'commission_interest' THEN
    SELECT
      '/messages/' || source_conversation.id,
      pg_catalog.left(
        COALESCE(NULLIF(source_seller."displayName", ''), 'A maker')
        || ' is interested in your commission',
        200
      ),
      pg_catalog.left('"' || source_request.title || '" — view the conversation', 1000)
      INTO notification_link, notification_title, notification_body
      FROM public."CommissionInterest" AS source_interest
      JOIN public."CommissionRequest" AS source_request
        ON source_request.id = source_interest."commissionRequestId"
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_interest."sellerProfileId"
      JOIN public."Conversation" AS source_conversation
        ON source_conversation.id = source_interest."conversationId"
     WHERE source_interest.id = p_source_id
       AND source_request."buyerId" = p_user_id
       AND source_seller."userId" = p_related_user_id
       AND (
         (source_conversation."userAId" = p_user_id
          AND source_conversation."userBId" = p_related_user_id)
         OR
         (source_conversation."userBId" = p_user_id
          AND source_conversation."userAId" = p_related_user_id)
       )
     FOR SHARE OF source_interest, source_request, source_seller, source_conversation;
  ELSIF p_source_type = 'commission_request' THEN
    -- Seller notifications depend on an exact interest/profile relationship.
    -- Lock that evidence rather than relying on an unlocked EXISTS check that
    -- account cleanup could delete concurrently.
    IF p_related_user_id IS NOT NULL THEN
      PERFORM 1
        FROM public."CommissionRequest" AS locked_request
        JOIN public."CommissionInterest" AS locked_interest
          ON locked_interest."commissionRequestId" = locked_request.id
        JOIN public."SellerProfile" AS locked_seller
          ON locked_seller.id = locked_interest."sellerProfileId"
       WHERE locked_request.id = p_source_id
         AND locked_request."buyerId" = p_related_user_id
         AND locked_seller."userId" = p_user_id
       FOR SHARE OF locked_request, locked_interest, locked_seller;
      IF NOT FOUND THEN
        RETURN NULL;
      END IF;
    END IF;

    SELECT
      CASE
        WHEN source_request.status = 'CLOSED' THEN '/commission'
        ELSE '/commission/' || source_request.id
      END,
      CASE source_request.status
        WHEN 'FULFILLED' THEN 'Commission request fulfilled'
        WHEN 'CLOSED' THEN 'Commission request closed'
        ELSE 'Commission request expired'
      END,
      CASE
        WHEN source_request.status = 'FULFILLED'
          THEN 'The request "' || source_request.title || '" has been fulfilled. Thanks for your interest!'
        WHEN source_request.status = 'CLOSED'
          THEN 'The request "' || source_request.title || '" has been closed by the buyer.'
        WHEN p_related_user_id IS NULL
          THEN '"' || pg_catalog.left(source_request.title, 80) || '" is now closed to new maker interest.'
        ELSE '"' || pg_catalog.left(source_request.title, 80) || '" is no longer accepting interest.'
      END
      INTO notification_link, notification_title, notification_body
      FROM public."CommissionRequest" AS source_request
     WHERE source_request.id = p_source_id
       AND (
         (source_request.status = 'EXPIRED'
          AND p_user_id = source_request."buyerId"
          AND p_related_user_id IS NULL)
         OR
         (source_request.status IN ('CLOSED', 'FULFILLED', 'EXPIRED')
          AND p_related_user_id = source_request."buyerId"
          AND EXISTS (
            SELECT 1
              FROM public."CommissionInterest" AS source_interest
              JOIN public."SellerProfile" AS source_seller
                ON source_seller.id = source_interest."sellerProfileId"
             WHERE source_interest."commissionRequestId" = source_request.id
               AND source_seller."userId" = p_user_id
          ))
       )
     FOR SHARE OF source_request;
  ELSIF p_source_type = 'checkout_low_stock' THEN
    SELECT
      '/dashboard/inventory',
      pg_catalog.left(source_listing.title || ' is running low', 200),
      'Only ' || source_listing."stockQuantity"::text || ' left in stock'
      INTO notification_link, notification_title, notification_body
      FROM public."OrderItem" AS source_item
      JOIN public."Order" AS source_order
        ON source_order.id = source_item."orderId"
      JOIN public."Listing" AS source_listing
        ON source_listing.id = source_item."listingId"
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_listing."sellerId"
      JOIN public."CheckoutStockReservation" AS source_reservation
        ON source_reservation."stripeSessionId" = source_order."stripeSessionId"
     WHERE source_item.id = p_source_id
       AND p_related_user_id IS NULL
       AND source_seller."userId" = p_user_id
       AND source_listing."listingType" = 'IN_STOCK'
       AND source_listing."stockQuantity" > 0
       AND source_listing."stockQuantity" <= 2
       AND source_order."paidAt" IS NOT NULL
       AND source_reservation.status = 'COMPLETED'
       AND source_reservation."reservedItems" @> pg_catalog.jsonb_build_array(
         pg_catalog.jsonb_build_object('listingId', source_listing.id)
       )
     FOR SHARE OF source_item, source_order, source_listing, source_seller, source_reservation;
  ELSIF p_source_type = 'manual_low_stock' THEN
    SELECT
      '/dashboard/listings/' || source_listing.id || '/edit',
      pg_catalog.left(source_audit.metadata ->> 'listingTitle' || ' is running low', 200),
      'Only ' || (source_audit.metadata ->> 'newQuantity') ||
        ' left in stock — consider restocking soon'
      INTO notification_link, notification_title, notification_body
      FROM public."SystemAuditLog" AS source_audit
      JOIN public."Listing" AS source_listing
        ON source_listing.id = source_audit."targetId"
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_listing."sellerId"
     WHERE source_audit.id = p_source_id
       AND source_audit."actorType" = 'user'
       AND source_audit."actorId" = p_user_id
       AND source_audit.action = 'MANUAL_LISTING_STOCK_LOW'
       AND source_audit."targetType" = 'LISTING'
       AND source_audit.metadata ->> 'listingId' = source_listing.id
       AND source_audit.metadata ->> 'listingTitle' <> ''
       AND source_audit.metadata ->> 'newQuantity' IN ('1', '2')
       AND source_audit.metadata ->> 'mutationKind' IN ('delta', 'absolute')
       AND p_related_user_id IS NULL
       AND source_seller."userId" = p_user_id
     FOR SHARE OF source_audit, source_listing, source_seller;
  ELSIF p_source_type = 'guild_admin_action' THEN
    SELECT
      CASE
        WHEN source_audit.action IN (
          'APPROVE_GUILD_MEMBER',
          'APPROVE_GUILD_MASTER',
          'REINSTATE_GUILD_MEMBER'
        ) THEN '/seller/' || source_seller.id
        ELSE '/dashboard/verification'
      END,
      CASE source_audit.action
        WHEN 'APPROVE_GUILD_MEMBER' THEN 'You are now a Guild Member!'
        WHEN 'REJECT_GUILD_MEMBER' THEN 'Guild Member application update'
        WHEN 'REVOKE_GUILD_MEMBER' THEN 'Guild Member badge revoked'
        WHEN 'APPROVE_GUILD_MASTER' THEN 'You are now a Guild Master!'
        WHEN 'REJECT_GUILD_MASTER' THEN 'Guild Master application update'
        WHEN 'REVOKE_GUILD_MASTER' THEN 'Guild Master badge revoked'
        WHEN 'REINSTATE_GUILD_MEMBER' THEN 'Guild Member badge reinstated'
      END,
      CASE source_audit.action
        WHEN 'APPROVE_GUILD_MEMBER' THEN 'Your Guild Member badge is now live on your profile'
        WHEN 'REJECT_GUILD_MEMBER' THEN COALESCE(source_audit.reason, 'Please review your application')
        WHEN 'REVOKE_GUILD_MEMBER' THEN 'Your Guild Member badge was revoked by Grainline staff.'
        WHEN 'APPROVE_GUILD_MASTER' THEN 'Your Guild Master badge is now live on your profile'
        WHEN 'REJECT_GUILD_MASTER' THEN COALESCE(source_audit.reason, 'Please review your application')
        WHEN 'REVOKE_GUILD_MASTER' THEN 'Your Guild Master badge was revoked. Your Guild Member badge remains active.'
        WHEN 'REINSTATE_GUILD_MEMBER' THEN 'Your Guild Member badge is live again on your profile.'
      END
      INTO notification_link, notification_title, notification_body
      FROM public."AdminAuditLog" AS source_audit
      JOIN public."User" AS source_staff
        ON source_staff.id = source_audit."adminId"
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_audit."targetId"
      JOIN public."MakerVerification" AS source_verification
        ON source_verification."sellerProfileId" = source_seller.id
     WHERE source_audit.id = p_source_id
       AND source_audit."targetType" = 'SELLER_PROFILE'
       AND source_audit.undone = false
       AND source_audit.action IN (
         'APPROVE_GUILD_MEMBER',
         'REJECT_GUILD_MEMBER',
         'REVOKE_GUILD_MEMBER',
         'APPROVE_GUILD_MASTER',
         'REJECT_GUILD_MASTER',
         'REVOKE_GUILD_MASTER',
         'REINSTATE_GUILD_MEMBER'
       )
       AND source_seller."userId" = p_user_id
       AND p_related_user_id IS NULL
       AND source_staff.banned = false
       AND source_staff."deletedAt" IS NULL
       AND source_staff.role IN ('EMPLOYEE', 'ADMIN')
       AND (source_audit.action <> 'REINSTATE_GUILD_MEMBER' OR source_staff.role = 'ADMIN')
       AND source_verification."reviewedById" = source_audit."adminId"
       AND (
         (source_audit.action IN ('APPROVE_GUILD_MEMBER', 'REINSTATE_GUILD_MEMBER')
          AND source_verification.status = 'APPROVED'
          AND source_seller."guildLevel" = 'GUILD_MEMBER')
         OR
         (source_audit.action IN ('REJECT_GUILD_MEMBER', 'REVOKE_GUILD_MEMBER')
          AND source_verification.status = 'REJECTED'
          AND source_seller."guildLevel" = 'NONE')
         OR
         (source_audit.action = 'APPROVE_GUILD_MASTER'
          AND source_verification.status = 'GUILD_MASTER_APPROVED'
          AND source_seller."guildLevel" = 'GUILD_MASTER')
         OR
         (source_audit.action IN ('REJECT_GUILD_MASTER', 'REVOKE_GUILD_MASTER')
          AND source_verification.status = 'GUILD_MASTER_REJECTED'
          AND source_seller."guildLevel" = 'GUILD_MEMBER')
       )
       AND p_type = CASE
         WHEN source_audit.action IN (
           'APPROVE_GUILD_MEMBER',
           'APPROVE_GUILD_MASTER',
           'REINSTATE_GUILD_MEMBER'
         ) THEN 'VERIFICATION_APPROVED'::public."NotificationType"
         ELSE 'VERIFICATION_REJECTED'::public."NotificationType"
       END
     FOR SHARE OF source_audit, source_staff, source_seller, source_verification;
  ELSIF p_source_type = 'guild_system_action' THEN
    SELECT
      '/dashboard/verification',
      CASE source_audit.action
        WHEN 'WARN_GUILD_MASTER_METRICS' THEN 'Guild Master status at risk'
        WHEN 'AUTO_REVOKE_GUILD_MEMBER' THEN 'Guild Member badge revoked'
        WHEN 'AUTO_REVOKE_GUILD_MASTER' THEN 'Guild Master badge revoked'
      END,
      CASE source_audit.action
        WHEN 'WARN_GUILD_MASTER_METRICS' THEN
          'Your metrics have fallen below Guild Master requirements. You have 30 days to improve before your badge is reviewed. Check your dashboard for details.'
        WHEN 'AUTO_REVOKE_GUILD_MEMBER' THEN source_audit.reason
        WHEN 'AUTO_REVOKE_GUILD_MASTER' THEN
          'Your metrics fell below requirements for two consecutive months. Your Guild Member badge remains active.'
      END
      INTO notification_link, notification_title, notification_body
      FROM public."SystemAuditLog" AS source_audit
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_audit."targetId"
      JOIN public."SellerProfilePrivate" AS source_seller_private
        ON source_seller_private."sellerProfileId" = source_seller.id
      JOIN public."MakerVerification" AS source_verification
        ON source_verification."sellerProfileId" = source_seller.id
     WHERE source_audit.id = p_source_id
       AND source_audit."actorType" = 'cron'
       AND source_audit."targetType" = 'SELLER_PROFILE'
       AND source_audit.action IN (
         'WARN_GUILD_MASTER_METRICS',
         'AUTO_REVOKE_GUILD_MEMBER',
         'AUTO_REVOKE_GUILD_MASTER'
       )
       AND source_audit."actorId" = CASE
         WHEN source_audit.action = 'AUTO_REVOKE_GUILD_MEMBER'
           THEN 'guild-member-check'
         ELSE 'guild-metrics'
       END
       AND source_audit.metadata ->> 'jobName' = source_audit."actorId"
       AND source_audit.metadata ->> 'sellerUserId' = source_seller."userId"
       AND source_seller."userId" = p_user_id
       AND p_related_user_id IS NULL
       AND p_type = 'VERIFICATION_REJECTED'::public."NotificationType"
       AND (source_audit.action <> 'AUTO_REVOKE_GUILD_MEMBER' OR source_audit.reason IS NOT NULL)
       AND (
         (source_audit.action = 'WARN_GUILD_MASTER_METRICS'
          AND source_seller."guildLevel" = 'GUILD_MASTER'
          AND source_verification.status = 'GUILD_MASTER_APPROVED'
          AND source_seller_private."consecutiveMetricFailures" > 0
          AND source_seller_private."metricWarningSentAt" IS NOT NULL)
         OR
         (source_audit.action = 'AUTO_REVOKE_GUILD_MEMBER'
          AND source_seller."guildLevel" = 'NONE'
          AND source_verification.status = 'REJECTED')
         OR
         (source_audit.action = 'AUTO_REVOKE_GUILD_MASTER'
          AND source_seller."guildLevel" = 'GUILD_MEMBER'
          AND source_verification.status = 'GUILD_MASTER_REJECTED')
       )
     FOR SHARE OF source_audit, source_seller, source_seller_private, source_verification;
  ELSIF p_source_type = 'listing_admin_review' THEN
    SELECT
      CASE source_audit.action
        WHEN 'APPROVE_LISTING' THEN '/listing/' || source_listing.id
        WHEN 'REJECT_LISTING' THEN '/dashboard/listings/' || source_listing.id || '/edit'
      END,
      CASE source_audit.action
        WHEN 'APPROVE_LISTING' THEN 'Listing approved'
        WHEN 'REJECT_LISTING' THEN 'Listing needs changes'
      END,
      CASE source_audit.action
        WHEN 'APPROVE_LISTING' THEN
          CASE source_audit.metadata ->> 'finalStatus'
            WHEN 'SOLD_OUT' THEN 'Your listing "' || source_listing.title
              || '" has been approved. Add stock to make it available to buyers.'
            ELSE 'Your listing "' || source_listing.title
              || '" has been approved and is now live!'
          END
        WHEN 'REJECT_LISTING' THEN 'Your listing "' || source_listing.title
          || '" was not approved. Reason: ' || source_audit.reason
          || '. Please edit and resubmit.'
      END
      INTO notification_link, notification_title, notification_body
      FROM public."AdminAuditLog" AS source_audit
      JOIN public."User" AS source_staff
        ON source_staff.id = source_audit."adminId"
      JOIN public."Listing" AS source_listing
        ON source_listing.id = source_audit."targetId"
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_listing."sellerId"
     WHERE source_audit.id = p_source_id
       AND source_audit."targetType" = 'LISTING'
       AND source_audit.undone = false
       AND source_audit.action IN ('APPROVE_LISTING', 'REJECT_LISTING')
       AND source_staff.role IN ('EMPLOYEE', 'ADMIN')
       AND source_staff.banned = false
       AND source_staff."deletedAt" IS NULL
       AND source_seller."userId" = p_user_id
       AND p_related_user_id IS NULL
       AND source_listing."reviewedByAdmin" = true
       AND source_listing."reviewedAt" IS NOT NULL
       AND (
         (source_audit.action = 'APPROVE_LISTING'
          AND source_audit.metadata ->> 'finalStatus' IN ('ACTIVE', 'SOLD_OUT')
          AND p_type = 'LISTING_APPROVED'::public."NotificationType")
         OR
         (source_audit.action = 'REJECT_LISTING'
          AND source_audit.reason IS NOT NULL
          AND source_audit.reason <> ''
          AND p_type = 'LISTING_REJECTED'::public."NotificationType")
       )
     FOR SHARE OF source_audit, source_staff, source_listing, source_seller;
  ELSIF p_source_type = 'listing_user_report' THEN
    SELECT
      '/dashboard/listings/' || source_listing.id || '/edit',
      'Listing report received',
      'A report about one of your listings was received and will be reviewed by Grainline staff.'
      INTO notification_link, notification_title, notification_body
      FROM public."UserReport" AS source_report
      JOIN public."Listing" AS source_listing
        ON source_listing.id = source_report."targetId"
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_listing."sellerId"
     WHERE source_report.id = p_source_id
       AND source_report."targetType" = 'LISTING'
       AND source_report."reportedId" = source_seller."userId"
       AND source_report."reportedId" = p_user_id
       AND source_report."reporterId" = p_related_user_id
       AND source_report."reporterId" <> source_report."reportedId"
       AND p_type = 'LISTING_FLAGGED_BY_USER'::public."NotificationType"
     FOR SHARE OF source_report, source_listing, source_seller;
  ELSIF p_source_type = 'admin_account_message' THEN
    SELECT
      '/account',
      pg_catalog.left(source_audit.reason, 200),
      pg_catalog.left(source_audit.metadata ->> 'notificationBody', 1000)
      INTO notification_link, notification_title, notification_body
      FROM public."AdminAuditLog" AS source_audit
      JOIN public."User" AS source_staff
        ON source_staff.id = source_audit."adminId"
     WHERE source_audit.id = p_source_id
       AND source_audit.action = 'SEND_EMAIL'
       AND source_audit."targetType" = 'USER'
       AND source_audit."targetId" = p_user_id
       AND source_audit.undone = false
       AND source_staff.role = 'ADMIN'
       AND source_staff.banned = false
       AND source_staff."deletedAt" IS NULL
       AND source_audit.reason IS NOT NULL
       AND source_audit.reason <> ''
       AND pg_catalog.jsonb_typeof(source_audit.metadata -> 'notificationBody') = 'string'
       AND source_audit.metadata ->> 'notificationBody' <> ''
       AND p_related_user_id IS NULL
       AND p_type = 'ACCOUNT_WARNING'::public."NotificationType"
     FOR SHARE OF source_audit, source_staff;
  ELSIF p_source_type = 'banned_seller_order' THEN
    SELECT
      '/dashboard/orders/' || source_order.id,
      'Order under support review',
      'The maker is currently unavailable. Grainline staff will review the order and next steps.'
      INTO notification_link, notification_title, notification_body
      FROM public."AdminAuditLog" AS source_audit
      JOIN public."User" AS source_staff
        ON source_staff.id = source_audit."adminId"
      JOIN public."User" AS source_banned_seller
        ON source_banned_seller.id = source_audit."targetId"
      JOIN public."Order" AS source_order
        ON source_order.id = pg_catalog.split_part(p_source_id, ':', 2)
     WHERE source_audit.id = pg_catalog.split_part(p_source_id, ':', 1)
       AND p_source_id = source_audit.id || ':' || source_order.id
       AND source_audit.action = 'BAN_USER'
       AND source_audit."targetType" = 'USER'
       AND source_audit.undone = false
       AND source_staff.role IN ('EMPLOYEE', 'ADMIN')
       AND source_staff.banned = false
       AND source_staff."deletedAt" IS NULL
       AND source_banned_seller.banned = true
       AND source_banned_seller."deletedAt" IS NULL
       AND source_order."buyerId" = p_user_id
       AND p_related_user_id = source_banned_seller.id
       AND p_type = 'ACCOUNT_WARNING'::public."NotificationType"
       AND source_order."reviewNeeded" = true
       AND EXISTS (
         SELECT 1
           FROM pg_catalog.jsonb_array_elements(
             COALESCE(source_audit.metadata -> 'flaggedOpenOrders', '[]'::jsonb)
           ) AS flagged_order
          WHERE flagged_order ->> 'id' = source_order.id
            AND flagged_order ->> 'buyerId' = source_order."buyerId"
       )
       AND EXISTS (
         SELECT 1
           FROM public."OrderItem" AS source_item
           JOIN public."Listing" AS source_item_listing
             ON source_item_listing.id = source_item."listingId"
           JOIN public."SellerProfile" AS source_item_seller
             ON source_item_seller.id = source_item_listing."sellerId"
          WHERE source_item."orderId" = source_order.id
            AND source_item_seller."userId" = source_banned_seller.id
       )
     FOR SHARE OF source_audit, source_staff, source_banned_seller, source_order;
  ELSIF p_source_type = 'order_checkout' THEN
    SELECT
      CASE
        WHEN p_user_id = source_order."buyerId"
          THEN '/dashboard/orders/' || source_order.id
        ELSE '/dashboard/sales/' || source_order.id
      END,
      CASE
        WHEN p_user_id = source_order."buyerId" THEN 'Order confirmed!'
        ELSE 'New sale! Congrats!'
      END,
      CASE
        WHEN p_user_id = source_order."buyerId" THEN
          'Your order from ' || COALESCE(source_seller."displayName", 'Maker')
          || ' is being prepared'
        ELSE COALESCE(source_buyer.name, 'A buyer') || ' purchased '
          || COALESCE(source_listing.title, 'an item')
      END
      INTO notification_link, notification_title, notification_body
      FROM public."Order" AS source_order
      JOIN public."User" AS source_buyer
        ON source_buyer.id = source_order."buyerId"
      JOIN public."OrderItem" AS source_item
        ON source_item.id = (
          SELECT candidate_item.id
            FROM public."OrderItem" AS candidate_item
           WHERE candidate_item."orderId" = source_order.id
           ORDER BY candidate_item.id
           LIMIT 1
        )
      JOIN public."Listing" AS source_listing
        ON source_listing.id = source_item."listingId"
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_listing."sellerId"
      JOIN public."SystemAuditLog" AS source_audit
        ON source_audit."targetId" = source_order.id
       AND source_audit."targetType" = 'ORDER'
       AND source_audit.action = 'STRIPE_CHECKOUT_ORDER_CREATED'
     WHERE source_order.id = p_source_id
       AND source_order."paidAt" IS NOT NULL
       AND source_order."sellerRefundId" IS NULL
       AND source_audit."actorType" = 'webhook'
       AND source_audit."actorId" IS NOT NULL
       AND source_audit.metadata ->> 'stripeSessionId' = source_order."stripeSessionId"
       AND p_type = 'NEW_ORDER'::public."NotificationType"
       AND (
         (p_user_id = source_order."buyerId"
          AND p_related_user_id = source_seller."userId")
         OR
         (p_user_id = source_seller."userId"
          AND p_related_user_id = source_order."buyerId")
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public."OrderItem" AS other_item
           JOIN public."Listing" AS other_listing
             ON other_listing.id = other_item."listingId"
          WHERE other_item."orderId" = source_order.id
            AND other_listing."sellerId" <> source_seller.id
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public."OrderPaymentEvent" AS refund_event
          WHERE refund_event."orderId" = source_order.id
            AND refund_event."eventType" = 'REFUND'
       )
     FOR SHARE OF source_order, source_buyer, source_item, source_listing, source_seller, source_audit;
  ELSIF p_source_type = 'order_fulfillment' THEN
    SELECT
      CASE
        WHEN source_audit."actorId" = source_order."buyerId"
          THEN '/dashboard/sales/' || source_order.id
        ELSE '/dashboard/orders/' || source_order.id
      END,
      CASE source_audit.metadata ->> 'action'
        WHEN 'shipped' THEN 'Your piece is on its way!'
        WHEN 'ready_for_pickup' THEN 'Ready for pickup!'
        WHEN 'delivered' THEN 'Buyer confirmed delivery'
        WHEN 'picked_up' THEN 'Buyer confirmed pickup'
      END,
      CASE source_audit.metadata ->> 'action'
        WHEN 'shipped' THEN CASE
          WHEN COALESCE(source_audit.metadata ->> 'trackingCarrier', '') <> ''
            THEN 'Shipped via ' || (source_audit.metadata ->> 'trackingCarrier')
          ELSE 'Your order has been shipped'
        END
        WHEN 'ready_for_pickup' THEN 'Your order is ready for pickup.'
        WHEN 'delivered' THEN 'The buyer confirmed delivery.'
        WHEN 'picked_up' THEN 'The buyer confirmed pickup.'
      END
      INTO notification_link, notification_title, notification_body
      FROM public."SystemAuditLog" AS source_audit
      JOIN public."Order" AS source_order
        ON source_order.id = source_audit."targetId"
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_order."sellerProfileId"
     WHERE source_audit.id = p_source_id
       AND source_audit.action = 'ORDER_FULFILLMENT_TRANSITION'
       AND source_audit."actorType" = 'user'
       AND source_audit."targetType" = 'ORDER'
       AND source_order."paidAt" IS NOT NULL
       AND source_order."sellerRefundId" IS NULL
       AND source_order."paymentRefundBlocked" = false
       AND source_order."paymentOpenDisputeBlocked" = false
       AND (
         (
           source_audit."actorId" = source_seller."userId"
           AND source_order."buyerId" = p_user_id
           AND p_related_user_id = source_seller."userId"
           AND source_audit.metadata ->> 'action' IN ('shipped', 'ready_for_pickup')
           AND source_audit.metadata ->> 'previousStatus' = 'PENDING'
           AND source_audit.metadata ->> 'newStatus' = CASE source_audit.metadata ->> 'action'
             WHEN 'shipped' THEN 'SHIPPED'
             WHEN 'ready_for_pickup' THEN 'READY_FOR_PICKUP'
           END
           AND p_type = 'ORDER_SHIPPED'::public."NotificationType"
         )
         OR
         (
           source_audit."actorId" = source_order."buyerId"
           AND source_seller."userId" = p_user_id
           AND p_related_user_id = source_order."buyerId"
           AND source_audit.metadata ->> 'action' IN ('delivered', 'picked_up')
           AND source_audit.metadata ->> 'fulfillmentMethod' = CASE source_audit.metadata ->> 'action'
             WHEN 'delivered' THEN 'SHIPPING'
             WHEN 'picked_up' THEN 'PICKUP'
           END
           AND source_audit.metadata ->> 'previousStatus' = CASE source_audit.metadata ->> 'action'
             WHEN 'delivered' THEN 'SHIPPED'
             WHEN 'picked_up' THEN 'READY_FOR_PICKUP'
           END
           AND source_audit.metadata ->> 'newStatus' = CASE source_audit.metadata ->> 'action'
             WHEN 'delivered' THEN 'DELIVERED'
             WHEN 'picked_up' THEN 'PICKED_UP'
           END
           AND source_order."fulfillmentMethod"::text = source_audit.metadata ->> 'fulfillmentMethod'
           AND source_order."fulfillmentStatus"::text = source_audit.metadata ->> 'newStatus'
           AND (
             (source_audit.metadata ->> 'action' = 'delivered' AND source_order."deliveredAt" IS NOT NULL)
             OR
             (source_audit.metadata ->> 'action' = 'picked_up' AND source_order."pickedUpAt" IS NOT NULL)
           )
           AND p_type = 'ORDER_DELIVERED'::public."NotificationType"
         )
       )
     FOR SHARE OF source_audit, source_order, source_seller;
  ELSIF p_source_type = 'order_payment' THEN
    SELECT
      CASE
        WHEN source_payment.metadata ->> 'localAction' = 'BLOCKED_CHECKOUT_REFUND_RECORDED'
          THEN '/dashboard/orders/' || source_order.id
        WHEN source_payment."eventType" = 'DISPUTE'
          THEN '/dashboard/sales/' || source_order.id
        ELSE '/dashboard/orders/' || source_order.id
      END,
      CASE
        WHEN source_payment.metadata ->> 'localAction' = 'SELLER_REFUND_RECORDED'
          THEN 'Refund from maker'
        WHEN source_payment.metadata ->> 'localAction' = 'BLOCKED_CHECKOUT_REFUND_RECORDED'
          THEN 'Payment refunded'
        WHEN source_payment."eventType" = 'DISPUTE'
          THEN 'Payment dispute opened'
      END,
      CASE
        WHEN source_payment.metadata ->> 'localAction' = 'SELLER_REFUND_RECORDED'
          THEN pg_catalog.left(source_payment.metadata ->> 'notificationBody', 1000)
        WHEN source_payment.metadata ->> 'localAction' = 'BLOCKED_CHECKOUT_REFUND_RECORDED'
          THEN 'This payment was refunded because the checkout was no longer eligible to complete.'
        WHEN source_payment."eventType" = 'DISPUTE'
          THEN 'Stripe reported a dispute for order ' || source_order.id || '.'
      END
      INTO notification_link, notification_title, notification_body
      FROM public."OrderPaymentEvent" AS source_payment
      JOIN public."Order" AS source_order
        ON source_order.id = source_payment."orderId"
      JOIN public."OrderItem" AS source_item
        ON source_item.id = (
          SELECT candidate_item.id
            FROM public."OrderItem" AS candidate_item
           WHERE candidate_item."orderId" = source_order.id
           ORDER BY candidate_item.id
           LIMIT 1
        )
      JOIN public."Listing" AS source_listing
        ON source_listing.id = source_item."listingId"
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_listing."sellerId"
     WHERE source_payment."stripeEventId" = p_source_id
       AND (
         (source_payment."eventType" = 'REFUND'
          AND source_payment.metadata ->> 'localAction' = 'SELLER_REFUND_RECORDED'
          AND pg_catalog.jsonb_typeof(source_payment.metadata -> 'notificationBody') = 'string'
          AND source_payment.metadata ->> 'notificationBody' <> ''
          AND source_order."buyerId" = p_user_id
          AND p_related_user_id = source_seller."userId"
          AND p_type = 'REFUND_ISSUED'::public."NotificationType")
         OR
         (source_payment."eventType" = 'REFUND'
          AND source_payment.metadata ->> 'localAction' = 'BLOCKED_CHECKOUT_REFUND_RECORDED'
          AND source_order."buyerId" = p_user_id
          AND p_related_user_id IS NULL
          -- Compatibility window: predecessor deployments still emit
          -- NEW_ORDER; the corrected application emits REFUND_ISSUED.
          AND p_type IN (
            'NEW_ORDER'::public."NotificationType",
            'REFUND_ISSUED'::public."NotificationType"
          ))
         OR
         (source_payment."eventType" = 'DISPUTE'
          AND source_payment.metadata ->> 'stripeEventType' IN (
            'charge.dispute.created',
            'charge.dispute.updated',
            'charge.dispute.closed',
            'charge.dispute.funds_withdrawn',
            'charge.dispute.funds_reinstated'
          )
          AND source_seller."userId" = p_user_id
          AND p_related_user_id IS NOT DISTINCT FROM source_order."buyerId"
          AND p_type = 'PAYMENT_DISPUTE'::public."NotificationType"
          AND EXISTS (
            SELECT 1
              FROM public."CaseStripeDisputeApplication" AS dispute_application
             WHERE dispute_application."paymentEventId" = source_payment.id
               AND dispute_application."orderId" = source_order.id
               AND dispute_application.action IN ('create', 'reopen')
          )
          AND EXISTS (
            SELECT 1
              FROM public."SystemAuditLog" AS dispute_audit
             WHERE dispute_audit."actorType" = 'webhook'
               AND dispute_audit."actorId" = source_payment."stripeEventId"
               AND dispute_audit.action = 'STRIPE_DISPUTE_RECORDED'
               AND dispute_audit."targetType" = 'ORDER'
               AND dispute_audit."targetId" = source_order.id
               AND dispute_audit.metadata ->> 'disputeSideEffectsApplied' = 'true'
          ))
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public."OrderItem" AS other_item
           JOIN public."Listing" AS other_listing
             ON other_listing.id = other_item."listingId"
          WHERE other_item."orderId" = source_order.id
            AND other_listing."sellerId" <> source_seller.id
       )
     FOR SHARE OF source_payment, source_order, source_item, source_listing, source_seller;
  ELSIF p_source_type = 'stripe_payout_failure' THEN
    SELECT
      '/dashboard/seller',
      'Payout failed',
      CASE
        WHEN COALESCE(source_payout."failureMessage", '') <> ''
          THEN 'Stripe could not complete a payout: '
            || pg_catalog.left(source_payout."failureMessage", 900)
        ELSE 'Stripe could not complete a payout. Review your Stripe account so the payout can be retried.'
      END
      INTO notification_link, notification_title, notification_body
      FROM public."SellerPayoutEvent" AS source_payout
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_payout."sellerProfileId"
     WHERE source_payout.id = p_source_id
       AND pg_catalog.lower(source_payout.status) = 'failed'
       AND source_payout."stripeEventId" IS NOT NULL
       AND source_seller."userId" = p_user_id
       AND p_related_user_id IS NULL
       AND p_type = 'PAYOUT_FAILED'::public."NotificationType"
     FOR SHARE OF source_payout, source_seller;
  ELSIF p_source_type = 'followed_maker_new_listing' THEN
    SELECT
      '/listing/' || source_listing.id,
      pg_catalog.left(
        'New listing from '
        || COALESCE(NULLIF(source_seller."displayName", ''), 'A maker you follow'),
        200
      ),
      pg_catalog.left(source_listing.title, 1000)
      INTO notification_link, notification_title, notification_body
      FROM public."Listing" AS source_listing
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_listing."sellerId"
      JOIN public."User" AS source_seller_user
        ON source_seller_user.id = source_seller."userId"
      JOIN public."Follow" AS source_follow
        ON source_follow."sellerProfileId" = source_seller.id
       AND source_follow."followerId" = p_user_id
     WHERE source_listing.id = p_source_id
       AND source_listing.status = 'ACTIVE'
       AND source_listing."isPrivate" = false
       AND source_seller."userId" = p_related_user_id
       AND source_seller."chargesEnabled" = true
       AND source_seller."vacationMode" = false
       AND source_seller."stripeAccountSupported" = true
       AND source_seller_user.banned = false
       AND source_seller_user."deletedAt" IS NULL
     FOR SHARE OF source_listing, source_seller, source_seller_user, source_follow;
  ELSIF p_source_type = 'followed_maker_new_blog' THEN
    SELECT
      '/blog/' || source_post.slug,
      pg_catalog.left(
        'New post from '
        || COALESCE(NULLIF(source_seller."displayName", ''), 'A maker you follow'),
        200
      ),
      pg_catalog.left(source_post.title, 1000)
      INTO notification_link, notification_title, notification_body
      FROM public."BlogPost" AS source_post
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_post."sellerProfileId"
      JOIN public."User" AS source_seller_user
        ON source_seller_user.id = source_seller."userId"
      JOIN public."Follow" AS source_follow
        ON source_follow."sellerProfileId" = source_seller.id
       AND source_follow."followerId" = p_user_id
     WHERE source_post.id = p_source_id
       AND source_post.status = 'PUBLISHED'
       AND source_post."publishedAt" IS NOT NULL
       AND source_post."publishedAt" <= pg_catalog.clock_timestamp()
       AND source_seller."userId" = p_related_user_id
       AND source_seller."chargesEnabled" = true
       AND source_seller."vacationMode" = false
       AND source_seller."stripeAccountSupported" = true
       AND source_seller_user.banned = false
       AND source_seller_user."deletedAt" IS NULL
     FOR SHARE OF source_post, source_seller, source_seller_user, source_follow;
  ELSIF p_source_type = 'seller_broadcast' THEN
    SELECT
      '/account/feed?broadcast=' || source_broadcast.id,
      pg_catalog.left(
        'Update from '
        || COALESCE(NULLIF(source_seller."displayName", ''), 'A maker you follow'),
        200
      ),
      CASE
        WHEN pg_catalog.char_length(source_broadcast.message) > 100
          THEN pg_catalog.left(source_broadcast.message, 100) || '…'
        ELSE source_broadcast.message
      END
      INTO notification_link, notification_title, notification_body
      FROM public."SellerBroadcast" AS source_broadcast
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_broadcast."sellerProfileId"
      JOIN public."User" AS source_seller_user
        ON source_seller_user.id = source_seller."userId"
      JOIN public."Follow" AS source_follow
        ON source_follow."sellerProfileId" = source_seller.id
       AND source_follow."followerId" = p_user_id
     WHERE source_broadcast.id = p_source_id
       AND source_seller."userId" = p_related_user_id
       AND source_seller."chargesEnabled" = true
       AND source_seller."vacationMode" = false
       AND source_seller."stripeAccountSupported" = true
       AND source_seller_user.banned = false
       AND source_seller_user."deletedAt" IS NULL
     FOR SHARE OF source_broadcast, source_seller, source_seller_user, source_follow;
  ELSIF p_source_type = 'favorite' THEN
    SELECT
      '/listing/' || source_listing.id,
      pg_catalog.left(
        COALESCE(NULLIF(source_actor.name, ''), 'Someone') || ' hearted your listing',
        200
      ),
      pg_catalog.left(source_listing.title, 1000)
      INTO notification_link, notification_title, notification_body
      FROM public."Favorite" AS source_favorite
      JOIN public."Listing" AS source_listing
        ON source_listing.id = source_favorite."listingId"
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_listing."sellerId"
      JOIN public."User" AS source_seller_user
        ON source_seller_user.id = source_seller."userId"
      JOIN public."User" AS source_actor
        ON source_actor.id = source_favorite."userId"
     WHERE source_favorite."listingId" = p_source_id
       AND source_favorite."userId" = p_related_user_id
       AND source_seller."userId" = p_user_id
       AND source_listing.status IN ('ACTIVE', 'SOLD_OUT')
       AND source_listing."isPrivate" = false
       AND source_seller."chargesEnabled" = true
       AND source_seller."vacationMode" = false
       AND source_seller."stripeAccountSupported" = true
       AND source_seller_user.banned = false
       AND source_seller_user."deletedAt" IS NULL
     FOR SHARE OF source_favorite, source_listing, source_seller, source_seller_user, source_actor;
  ELSIF p_source_type = 'follow' THEN
    SELECT
      '/dashboard/analytics',
      pg_catalog.left(
        COALESCE(NULLIF(source_actor.name, ''), 'Someone') || ' started following you',
        200
      ),
      'They can now see your new listings and posts in their feed'
      INTO notification_link, notification_title, notification_body
      FROM public."Follow" AS source_follow
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_follow."sellerProfileId"
      JOIN public."User" AS source_actor
        ON source_actor.id = source_follow."followerId"
     WHERE source_follow."sellerProfileId" = p_source_id
       AND source_follow."followerId" = p_related_user_id
       AND source_seller."userId" = p_user_id
     FOR SHARE OF source_follow, source_seller, source_actor;
  ELSIF p_source_type = 'message' THEN
    IF p_type = 'CUSTOM_ORDER_LINK' THEN
      SELECT
        '/listing/' || context_listing.id,
        'Your custom piece is ready to review!',
        pg_catalog.left(context_listing.title || ' - review and purchase', 1000)
        INTO notification_link, notification_title, notification_body
        FROM public."Message" AS source_message
        JOIN public."Conversation" AS source_conversation
          ON source_conversation.id = source_message."conversationId"
        JOIN public."Listing" AS context_listing
          ON context_listing.id = pg_catalog.substring(
            source_message.body,
            '"listingId":"([^"]+)"'
          )
         AND context_listing."customOrderConversationId" = source_conversation.id
        JOIN public."SellerProfile" AS context_seller
          ON context_seller.id = context_listing."sellerId"
       WHERE source_message.id = p_source_id
         AND source_message.kind = 'custom_order_link'
         AND source_message."senderId" = p_related_user_id
         AND source_message."recipientId" = p_user_id
         AND context_listing."reservedForUserId" = p_user_id
         AND context_seller."userId" = p_related_user_id
         AND context_listing.status IN ('ACTIVE', 'SOLD_OUT')
         AND (
           (source_conversation."userAId" = p_related_user_id
            AND source_conversation."userBId" = p_user_id)
           OR
           (source_conversation."userBId" = p_related_user_id
            AND source_conversation."userAId" = p_user_id)
         )
       FOR SHARE OF source_message, source_conversation, context_listing, context_seller;
    ELSE
      SELECT
        '/messages/' || source_conversation.id,
        pg_catalog.left(
          COALESCE(
            NULLIF(source_sender.name, ''),
            CASE
              WHEN p_type = 'CUSTOM_ORDER_REQUEST' THEN 'A customer'
              ELSE 'Someone'
            END
          )
          || CASE
            WHEN p_type = 'CUSTOM_ORDER_REQUEST' THEN ' wants a custom piece!'
            ELSE ' sent you a message'
          END,
          200
        ),
        CASE
          WHEN p_type = 'CUSTOM_ORDER_REQUEST'
            THEN pg_catalog.left(source_message.body::jsonb ->> 'description', 60)
          ELSE pg_catalog.left(
            COALESCE(NULLIF(source_message.body, ''), 'Sent an attachment'),
            1000
          )
        END
        INTO notification_link, notification_title, notification_body
        FROM public."Message" AS source_message
        JOIN public."Conversation" AS source_conversation
          ON source_conversation.id = source_message."conversationId"
        JOIN public."User" AS source_sender
          ON source_sender.id = source_message."senderId"
       WHERE source_message.id = p_source_id
         AND source_message."senderId" = p_related_user_id
         AND source_message."recipientId" = p_user_id
         AND (
           (source_conversation."userAId" = p_related_user_id
            AND source_conversation."userBId" = p_user_id)
           OR
           (source_conversation."userBId" = p_related_user_id
            AND source_conversation."userAId" = p_user_id)
         )
         AND (
           (p_type = 'CUSTOM_ORDER_REQUEST'
            AND source_message.kind = 'custom_order_request')
           OR
           (p_type = 'NEW_MESSAGE'
            AND source_message.kind IS DISTINCT FROM 'custom_order_request'
            AND source_message.kind IS DISTINCT FROM 'custom_order_link')
         )
       FOR SHARE OF source_message, source_conversation, source_sender;
    END IF;
  ELSIF p_source_type = 'review' AND p_type = 'REVIEW_REPLY' THEN
    -- The same review underlies two different notices. Only the reviewer
    -- can receive the reply. Neither the reply nor a private title is copied.
    SELECT
      '/account/reviews?review=' || pg_catalog.replace(source_review.id, ':', '%3A'),
      'A maker replied to your review',
      'Open My Reviews to read their reply.'
      INTO notification_link, notification_title, notification_body
      FROM public."Review" AS source_review
      JOIN public."Listing" AS source_listing
        ON source_listing.id = source_review."listingId"
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_listing."sellerId"
     WHERE source_review.id = p_source_id
       AND source_review.id ~ '^[A-Za-z0-9._:-]{1,191}$'
       AND source_review."reviewerId" = p_user_id
       AND source_review."reviewerAccountActive"
       AND source_review."sellerReplyAt" IS NOT NULL
       AND pg_catalog.btrim(source_review."sellerReply") <> ''
       AND source_seller."userId" = p_related_user_id
       AND source_seller."ownerAccountActive"
     FOR SHARE OF source_review, source_listing, source_seller;
  ELSIF p_source_type = 'review' THEN
    SELECT
      '/listing/' || source_listing.id || '#reviews',
      pg_catalog.left(
        COALESCE(NULLIF(source_reviewer.name, ''), 'A buyer')
        || ' left you a '
        || CASE
          WHEN source_review."ratingX2" % 2 = 0
            THEN (source_review."ratingX2" / 2)::text
          ELSE pg_catalog.to_char(source_review."ratingX2"::numeric / 2, 'FM9.0')
        END
        || '-star review',
        200
      ),
      pg_catalog.left(source_listing.title, 1000)
      INTO notification_link, notification_title, notification_body
      FROM public."Review" AS source_review
      JOIN public."Listing" AS source_listing
        ON source_listing.id = source_review."listingId"
      JOIN public."SellerProfile" AS source_seller
        ON source_seller.id = source_listing."sellerId"
      JOIN public."User" AS source_reviewer
        ON source_reviewer.id = source_review."reviewerId"
     WHERE source_review.id = p_source_id
       AND source_review."reviewerId" = p_related_user_id
       AND source_seller."userId" = p_user_id
     FOR SHARE OF source_review, source_listing, source_seller, source_reviewer;
  END IF;
  IF p_source_type IS NOT NULL AND NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF notification_title IS NULL
     OR notification_title = ''
     OR notification_body IS NULL THEN
    RAISE EXCEPTION 'derived notification payload is invalid' USING ERRCODE = '22023';
  END IF;

  -- Match the application payload contract without trusting application text.
  -- Legitimate source fields such as staff reasons may exceed the display
  -- bounds, so truncate the database-derived result instead of dropping the
  -- notification after the state transition has already committed.
  notification_title := pg_catalog.left(notification_title, 200);
  notification_body := pg_catalog.left(notification_body, 1000);

  IF notification_link IS NULL
     OR notification_link = ''
     OR pg_catalog.char_length(notification_link) > 2048
     OR pg_catalog.left(notification_link, 1) <> '/'
     OR pg_catalog.left(notification_link, 2) = '//'
     OR pg_catalog.strpos(notification_link, pg_catalog.chr(92)) > 0
     OR notification_link ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'derived notification link is invalid' USING ERRCODE = '22023';
  END IF;

  replay_material := pg_catalog.concat_ws(
    pg_catalog.chr(31),
    'grainline-notification-v1',
    p_user_id,
    p_type::text,
    p_source_type,
    p_source_id,
    COALESCE(p_related_user_id, '<system>')
  );
  notification_dedup_key :=
    pg_catalog.md5(replay_material)
    || pg_catalog.md5('grainline-notification-v1-secondary' || replay_material);

  INSERT INTO public."Notification" (
    id,
    "userId",
    "relatedUserId",
    "type",
    title,
    body,
    link,
    "sourceType",
    "sourceId",
    "dedupKey",
    read,
    "createdAt"
  ) VALUES (
    p_notification_id,
    p_user_id,
    p_related_user_id,
    p_type,
    notification_title,
    notification_body,
    notification_link,
    p_source_type,
    p_source_id,
    notification_dedup_key,
    false,
    pg_catalog.clock_timestamp()
  )
  ON CONFLICT ("userId", "type", "dedupKey") DO NOTHING
  RETURNING id INTO notification_id;

  IF notification_id IS NULL THEN
    SELECT notification.id
      INTO notification_id
      FROM public."Notification" AS notification
     WHERE notification."userId" = p_user_id
       AND notification."type" = p_type
       AND notification."dedupKey" = notification_dedup_key;
  END IF;

  RETURN notification_id;
END;
$grainline_notification_create_core$;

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

COMMIT;
