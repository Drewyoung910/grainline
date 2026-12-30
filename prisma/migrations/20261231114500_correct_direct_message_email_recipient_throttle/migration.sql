-- Held atomic mail function pair. No deployment slot assigned.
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
  ) THEN RAISE EXCEPTION 'Mail predecessor owner or access differs'; END IF;
END
$preflight$;

LOCK TABLE public._prisma_migrations IN SHARE MODE;

DO $before$
DECLARE
  actor pg_proc%ROWTYPE;
  successes integer;
  successes_sha text;
  reversals_sha text;
  clean_ci boolean;
  expected text;
  own_name CONSTANT text := '20261231113000_retain_featured_listing_choices';
  attempt public._prisma_migrations%ROWTYPE;
  mail_name CONSTANT text := '20261231114500_correct_direct_message_email_recipient_throttle';
  mail public._prisma_migrations%ROWTYPE;
BEGIN
  -- Both runners insert one unfinished attempt before executing the file.
  -- Compare its checksum to the whole submitted query without embedding the
  -- file's own checksum. Reject split, decorated or normalized statements.
  IF (SELECT count(*) FROM public._prisma_migrations WHERE migration_name=mail_name) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one paired mail attempt';
  END IF;
  SELECT * INTO STRICT mail FROM public._prisma_migrations WHERE migration_name=mail_name;
  IF mail.finished_at IS NOT NULL OR mail.rolled_back_at IS NOT NULL
     OR mail.logs IS NOT NULL OR mail.applied_steps_count IS DISTINCT FROM 0
     OR mail.id !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
     OR mail.checksum IS DISTINCT FROM encode(sha256(convert_to(current_query(),'UTF8')),'hex')
     OR mail.started_at IS NULL OR mail.started_at>clock_timestamp()
     OR EXISTS (SELECT FROM public._prisma_migrations p WHERE p.id<>mail.id
               AND coalesce(p.finished_at,p.rolled_back_at)>=mail.started_at) THEN
    RAISE EXCEPTION 'Expected the current unmodified paired mail attempt';
  END IF;

  IF (SELECT count(*) FROM public._prisma_migrations WHERE migration_name=own_name) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one featured listing attempt';
  END IF;
  SELECT * INTO STRICT attempt FROM public._prisma_migrations WHERE migration_name=own_name;
  IF attempt.finished_at IS NULL OR attempt.finished_at NOT BETWEEN attempt.started_at AND clock_timestamp() OR attempt.rolled_back_at IS NOT NULL
     OR attempt.logs IS NOT NULL OR attempt.applied_steps_count IS DISTINCT FROM 1
     OR attempt.id !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
     OR attempt.checksum IS DISTINCT FROM '105cadca93e48fd2a5f4ad2de4b79f0b5bc96c40787e840713390b6de06b06c6'
     OR attempt.started_at IS NULL OR attempt.started_at>clock_timestamp()
     OR EXISTS (SELECT FROM public._prisma_migrations p WHERE p.id NOT IN (attempt.id, mail.id)
               AND coalesce(p.finished_at,p.rolled_back_at)>=attempt.started_at) THEN
    RAISE EXCEPTION 'Expected the committed retained listing writer';
  END IF;

  -- The protected order has three recovered attempts and excludes all three
  -- held steps. Full-chain CI has the three held steps and no recoveries.
  -- Hash ledger bytes in C order, independent of source inventory order.
  SELECT count(*) FILTER (WHERE finished_at IS NOT NULL),
         encode(sha256(convert_to(string_agg(migration_name || ' ' || checksum || E'\n',
           '' ORDER BY migration_name COLLATE "C") FILTER (WHERE finished_at IS NOT NULL),'UTF8')),'hex'),
         encode(sha256(convert_to(string_agg(migration_name || ' ' || checksum || E'\n',
           '' ORDER BY migration_name COLLATE "C") FILTER (WHERE rolled_back_at IS NOT NULL),'UTF8')),'hex')
    INTO successes,successes_sha,reversals_sha FROM public._prisma_migrations WHERE id NOT IN (attempt.id, mail.id);

  clean_ci := session_user='ci' AND current_database()='grainline_ci' AND successes=478;
  IF (SELECT count(*) FROM public._prisma_migrations WHERE id NOT IN (attempt.id, mail.id)) <> 478 OR EXISTS (
    SELECT FROM public._prisma_migrations WHERE id NOT IN (attempt.id, mail.id) AND (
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

  IF ((clean_ci AND successes_sha='9132123483f2ea28fb108838ddb536cad35c97e22966f071ae18d7a811732f72' AND reversals_sha IS NULL)
      OR (successes=475 AND successes_sha='f588de2900c4f8cb250a610a0365b555ea3a8165d6dc583334221a6c31c1bf3b'
          AND reversals_sha='1f6be2546bfb220358147cc8d3990c9fa9c90736e12b06ce3598a6772a9d5d4b')) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected the reviewed predecessor receipts';
  END IF;
  expected := 'eaf645fa096f119924effdc7629775af1943cb41b10db099bb23c172568c7d10';
  IF NOT EXISTS (
    SELECT FROM public._prisma_migrations older JOIN public._prisma_migrations newer
      ON newer.migration_name='20261208010000_prepare_private_message_attachments'
    WHERE older.migration_name='20261201020000_enqueue_direct_message_email_outbox'
      AND older.finished_at<=newer.started_at AND newer.finished_at<attempt.started_at
  ) THEN RAISE EXCEPTION 'Expected ordered message and attachment receipts'; END IF;
  IF to_regclass('public.db1_label_dispatch') IS NULL OR to_regclass('postage965.picker') IS NULL
     OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public."SellerProfilePrivate"'::regclass
            AND attname='shipFromRevision' AND NOT attisdropped AND attnotnull AND atttypid='bigint'::regtype)
     OR NOT EXISTS (SELECT FROM public._prisma_migrations a JOIN public._prisma_migrations b
                       ON b.migration_name='20261231110000_prepare_order_label_quote_snapshot'
                    WHERE a.migration_name='20261231100000_prepare_order_label_dispatch_journal'
                      AND a.finished_at<=b.started_at) THEN
    RAISE EXCEPTION 'Expected committed dispatch journal and sender snapshot';
  END IF;

  SELECT * INTO STRICT actor FROM pg_proc
    WHERE pronamespace='public'::regnamespace AND proname='grainline_seller_owner_featured_listing_toggle';
  IF (actor.oid='public.grainline_seller_owner_featured_listing_toggle(text,text)'::regprocedure
      AND actor.proowner=current_user::regrole AND actor.prokind='f'
      AND actor.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
      AND actor.prosecdef AND NOT actor.proisstrict AND NOT actor.proleakproof
      AND actor.proparallel='u' AND actor.provolatile='v' AND actor.proretset
      AND actor.prorettype='record'::regtype AND actor.pronargs=2 AND actor.pronargdefaults=0
      AND actor.provariadic=0 AND actor.proconfig=ARRAY['search_path=pg_catalog']
      AND actor.proargnames=ARRAY['p_seller_profile_id','p_listing_id','applied','featured']
      AND actor.proargmodes=ARRAY['i','i','t','t']::"char"[]
      AND actor.proallargtypes=ARRAY['text'::regtype::oid,'text'::regtype::oid,'bool'::regtype::oid,'bool'::regtype::oid]
      AND encode(sha256(convert_to(actor.prosrc,'UTF8')),'hex')=expected
      AND has_function_privilege('grainline_app_runtime',actor.oid,'EXECUTE')
      AND NOT has_function_privilege('grainline_staff_read_runtime',actor.oid,'EXECUTE')
      AND NOT has_function_privilege('grainline_account_deletion_runtime',actor.oid,'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(actor.proacl,acldefault('f',actor.proowner))) a
         WHERE a.is_grantable OR a.grantor<>actor.proowner OR a.privilege_type<>'EXECUTE'
            OR a.grantee NOT IN (actor.proowner,'grainline_app_runtime'::regrole::oid))) IS NOT TRUE THEN
    RAISE EXCEPTION 'Featured writer identity, access or prior definition differs';
  END IF;
END
$before$;

DO $paired_mail_guard$
DECLARE
  expected record;
  routine pg_catalog.pg_proc%ROWTYPE;
BEGIN
  FOR expected IN
    SELECT * FROM (VALUES
      ('public.grainline_conversation_enqueue_message_email(text,text,text,text,text,text)', 'v', '63160c5c77a160fc13fd42f92330b01689617b1cda19b5922015eb49a63665af'),
      ('public.grainline_email_service_ops_health(timestamp without time zone,timestamp without time zone)', 's', '78cc50d4b586d3af14b98cf84a9daeaf1ab24b7688c87afa3b259d692a68c3fc')
    ) AS required(signature, volatility, body_hash)
  LOOP
    SELECT p.* INTO routine FROM pg_catalog.pg_proc AS p
     WHERE p.oid = pg_catalog.to_regprocedure(expected.signature);
    IF NOT FOUND
       OR session_user <> current_user
       OR routine.proowner <> current_user::pg_catalog.regrole
       OR routine.prokind <> 'f'
       OR routine.prolang <> (SELECT oid FROM pg_catalog.pg_language WHERE lanname = 'plpgsql')
       OR NOT routine.prosecdef OR routine.proleakproof OR routine.proisstrict
       OR routine.provolatile::text <> expected.volatility
       OR routine.proparallel <> 'u'
       OR routine.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[]
       OR pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(routine.prosrc, 'UTF8')), 'hex')
            IS DISTINCT FROM expected.body_hash
       OR NOT pg_catalog.has_function_privilege('grainline_app_runtime', routine.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('grainline_staff_read_runtime', routine.oid, 'EXECUTE')
       OR EXISTS (
         SELECT FROM pg_catalog.aclexplode(
           COALESCE(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
         ) AS acl
         WHERE acl.privilege_type = 'EXECUTE' AND acl.grantee <> routine.proowner
           AND (acl.grantee <> 'grainline_app_runtime'::pg_catalog.regrole OR acl.is_grantable)
       ) THEN
      RAISE EXCEPTION 'Mail authority drift for %', expected.signature;
    END IF;
  END LOOP;
END;
$paired_mail_guard$;

CREATE OR REPLACE FUNCTION public.grainline_conversation_enqueue_message_email(
  p_actor_id text,
  p_message_id text,
  p_outbox_id text,
  p_recipient_email text,
  p_subject text,
  p_html text
)
RETURNS TABLE (
  "jobId" text,
  created boolean,
  outcome text
)
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_conversation_enqueue_message_email$
DECLARE
  source_message record;
  locked_conversation record;
  enqueue_result record;
  recipient_throttled boolean;
BEGIN
  IF p_actor_id IS NULL
     OR p_actor_id !~ '^[A-Za-z0-9._:-]{1,128}$'
     OR p_message_id IS NULL
     OR pg_catalog.char_length(p_message_id) NOT BETWEEN 1 AND 191
     OR p_outbox_id IS NULL
     OR pg_catalog.char_length(p_outbox_id) NOT BETWEEN 1 AND 191
     OR p_recipient_email IS NULL
     OR p_recipient_email IS DISTINCT FROM
          pg_catalog.lower(pg_catalog.btrim(p_recipient_email))
     OR pg_catalog.char_length(p_recipient_email) NOT BETWEEN 3 AND 254
     OR pg_catalog.strpos(p_recipient_email, '@') <= 1
     OR p_subject IS NULL
     OR pg_catalog.char_length(p_subject) > 300
     OR p_html IS NULL
     OR pg_catalog.char_length(p_html) > 200000 THEN
    RAISE EXCEPTION 'message email-outbox input is invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT
    message."conversationId",
    message."recipientId",
    message."createdAt"
    INTO source_message
    FROM public."Message" AS message
   WHERE message.id = p_message_id
     AND message."senderId" = p_actor_id
     AND (message.kind IS NULL OR (
       message.kind = 'file'
       AND message.body = 'Sent an attachment'
       AND EXISTS (
         SELECT
           FROM public."MessageAttachment" AS attachment
           JOIN public."DirectUpload" AS upload
             ON upload.id = attachment."directUploadId"
           JOIN public."DirectUploadReference" AS reference
             ON reference."directUploadId" = upload.id
          WHERE attachment."messageId" = message.id
            AND attachment."uploaderId" = p_actor_id
            AND upload.status = 'CLAIMED'
            AND upload."storageClass" = 'PRIVATE'
            AND upload."publicUrl" IS NULL
            AND upload.endpoint = 'messagePrivateImage'
            AND reference."sourceType" = 'MESSAGE_ATTACHMENT'
            AND reference."sourceId" = attachment.id
            AND reference."releasedAt" IS NULL
       )
     ))
     AND message."isSystemMessage" = false;
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::text, false, 'source_ineligible'::text;
    RETURN;
  END IF;

  SELECT conversation.id
    INTO locked_conversation
    FROM public."Conversation" AS conversation
   WHERE conversation.id = source_message."conversationId"
     AND p_actor_id IN (conversation."userAId", conversation."userBId")
     AND source_message."recipientId" IN (
       conversation."userAId",
       conversation."userBId"
     )
     AND source_message."recipientId" <> p_actor_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::text, false, 'source_ineligible'::text;
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT
      FROM public."Message" AS previous_message
      JOIN public."EmailOutbox" AS previous_outbox
        ON previous_outbox."dedupKey" = 'new-message:' || previous_message.id
       AND previous_outbox."userId" = source_message."recipientId"
       AND previous_outbox."preferenceKey" = 'EMAIL_NEW_MESSAGE'
       AND previous_outbox."templateName" = 'new_message'
     WHERE previous_message."conversationId" = source_message."conversationId"
       AND previous_message."recipientId" = source_message."recipientId"
       AND previous_message."createdAt"
             >= source_message."createdAt" - interval '5 minutes'
       AND previous_message."isSystemMessage" = false
  ) INTO recipient_throttled;
  IF recipient_throttled THEN
    RETURN QUERY SELECT NULL::text, false, 'throttled'::text;
    RETURN;
  END IF;

  SELECT *
    INTO enqueue_result
    FROM public.grainline_email_outbox_enqueue_legacy(
      p_outbox_id,
      p_recipient_email,
      source_message."recipientId"::text,
      'EMAIL_NEW_MESSAGE',
      'new_message',
      1,
      NULL,
      NULL,
      p_subject,
      p_html,
      'new-message:' || p_message_id
    );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'message email-outbox enqueue returned no row';
  END IF;

  IF enqueue_result."jobId" IS NOT NULL THEN
    UPDATE public."Conversation" AS conversation
       SET "lastMessageEmailSentAt" = GREATEST(conversation."lastMessageEmailSentAt", source_message."createdAt")
     WHERE conversation.id = source_message."conversationId";
  END IF;

  RETURN QUERY SELECT
    enqueue_result."jobId"::text,
    enqueue_result.created::boolean,
    enqueue_result.outcome::text;
END
$grainline_conversation_enqueue_message_email$;

CREATE OR REPLACE FUNCTION public.grainline_email_service_ops_health(
  p_stale_email_before timestamp(3) without time zone,
  p_stale_svix_before timestamp(3) without time zone
)
RETURNS TABLE (
  "staleEmailCount" integer,
  "deadEmailCount" integer,
  "stalledResendCount" integer
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_email_service_ops_health$
BEGIN
  IF p_stale_email_before IS NULL OR p_stale_svix_before IS NULL THEN
    RAISE EXCEPTION 'Email service health input is invalid'
      USING ERRCODE = '22023';
  END IF;
  RETURN QUERY SELECT
    (
      SELECT pg_catalog.count(*)::integer
        FROM public."EmailOutbox" AS outbox
       WHERE (
         outbox.status IN ('PENDING', 'FAILED')
         AND (
           outbox."nextAttemptAt" IS NULL
           OR outbox."nextAttemptAt" < p_stale_email_before
         )
       ) OR (
         outbox.status = 'PROCESSING'
         AND COALESCE(outbox."processingStartedAt", outbox."updatedAt")
               < p_stale_email_before
       )
    ),
    (
      SELECT pg_catalog.count(*)::integer
        FROM public."EmailOutbox" AS outbox
       WHERE outbox.status = 'DEAD'
         AND outbox."acknowledgedAt" IS NULL
    ),
    (
      SELECT pg_catalog.count(*)::integer
        FROM public."ResendWebhookEvent" AS event
       WHERE event."processedAt" IS NULL
         AND event."acknowledgedAt" IS NULL
         AND (
           event."lastError" IS NOT NULL
           OR event."processingStartedAt" IS NULL
           OR event."processingStartedAt" < p_stale_svix_before
         )
    )
  ;
END
$grainline_email_service_ops_health$;

DO $paired_mail_guard$
DECLARE
  expected record;
  routine pg_catalog.pg_proc%ROWTYPE;
BEGIN
  FOR expected IN
    SELECT * FROM (VALUES
      ('public.grainline_conversation_enqueue_message_email(text,text,text,text,text,text)', 'v', '85aa3937b95fd209a1d50a23a5dd82068ffbc4a6251d95158d641e398e176a69'),
      ('public.grainline_email_service_ops_health(timestamp without time zone,timestamp without time zone)', 's', 'a59424af24cfcb2fbbb0f81595eac7752ebb4b24c39aefe0d4dfcd342f7949c4')
    ) AS required(signature, volatility, body_hash)
  LOOP
    SELECT p.* INTO routine FROM pg_catalog.pg_proc AS p
     WHERE p.oid = pg_catalog.to_regprocedure(expected.signature);
    IF NOT FOUND
       OR session_user <> current_user
       OR routine.proowner <> current_user::pg_catalog.regrole
       OR routine.prokind <> 'f'
       OR routine.prolang <> (SELECT oid FROM pg_catalog.pg_language WHERE lanname = 'plpgsql')
       OR NOT routine.prosecdef OR routine.proleakproof OR routine.proisstrict
       OR routine.provolatile::text <> expected.volatility
       OR routine.proparallel <> 'u'
       OR routine.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[]
       OR pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(routine.prosrc, 'UTF8')), 'hex')
            IS DISTINCT FROM expected.body_hash
       OR NOT pg_catalog.has_function_privilege('grainline_app_runtime', routine.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('grainline_staff_read_runtime', routine.oid, 'EXECUTE')
       OR EXISTS (
         SELECT FROM pg_catalog.aclexplode(
           COALESCE(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
         ) AS acl
         WHERE acl.privilege_type = 'EXECUTE' AND acl.grantee <> routine.proowner
           AND (acl.grantee <> 'grainline_app_runtime'::pg_catalog.regrole OR acl.is_grantable)
       ) THEN
      RAISE EXCEPTION 'Mail authority drift for %', expected.signature;
    END IF;
  END LOOP;
END;
$paired_mail_guard$;

COMMIT;
