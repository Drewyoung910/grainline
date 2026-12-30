-- Private trial after the two shipping preparations. Bind this file's SHA-256
-- independently before execution and on the final receipt. Run as one query.
-- Caller must separately compare the protected receipts and access snapshots.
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
BEGIN
  -- Both runners insert one unfinished attempt before executing the file.
  -- Compare its checksum to the whole submitted query without embedding the
  -- file's own checksum. Reject split, decorated or normalized statements.
  IF (SELECT count(*) FROM public._prisma_migrations WHERE migration_name=own_name) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one featured listing attempt';
  END IF;
  SELECT * INTO STRICT attempt FROM public._prisma_migrations WHERE migration_name=own_name;
  IF attempt.finished_at IS NOT NULL OR attempt.rolled_back_at IS NOT NULL
     OR attempt.logs IS NOT NULL OR attempt.applied_steps_count IS DISTINCT FROM 0
     OR attempt.id !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
     OR attempt.checksum IS DISTINCT FROM encode(sha256(convert_to(current_query(),'UTF8')),'hex')
     OR attempt.started_at IS NULL OR attempt.started_at>clock_timestamp()
     OR EXISTS (SELECT FROM public._prisma_migrations p WHERE p.id<>attempt.id
               AND coalesce(p.finished_at,p.rolled_back_at)>=attempt.started_at) THEN
    RAISE EXCEPTION 'Expected the current unmodified featured listing attempt';
  END IF;

  -- The protected order has three recovered attempts and excludes all three
  -- held steps. Full-chain CI has the three held steps and no recoveries.
  -- Hash ledger bytes in C order, independent of source inventory order.
  SELECT count(*) FILTER (WHERE finished_at IS NOT NULL),
         encode(sha256(convert_to(string_agg(migration_name || ' ' || checksum || E'\n',
           '' ORDER BY migration_name COLLATE "C") FILTER (WHERE finished_at IS NOT NULL),'UTF8')),'hex'),
         encode(sha256(convert_to(string_agg(migration_name || ' ' || checksum || E'\n',
           '' ORDER BY migration_name COLLATE "C") FILTER (WHERE rolled_back_at IS NOT NULL),'UTF8')),'hex')
    INTO successes,successes_sha,reversals_sha FROM public._prisma_migrations;

  clean_ci := session_user='ci' AND current_database()='grainline_ci' AND successes=478;
  IF (SELECT count(*) FROM public._prisma_migrations WHERE id<>attempt.id) <> 478 OR EXISTS (
    SELECT FROM public._prisma_migrations WHERE id<>attempt.id AND (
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

  IF clean_ci AND successes_sha='9132123483f2ea28fb108838ddb536cad35c97e22966f071ae18d7a811732f72'
     AND reversals_sha IS NULL THEN
    expected := 'e0cb4aaf6a8e4ae73d0b43c4e033f45387261a51489c00d2ca89e2079ea064d5';
  ELSIF successes=475 AND successes_sha='f588de2900c4f8cb250a610a0365b555ea3a8165d6dc583334221a6c31c1bf3b'
     AND reversals_sha='1f6be2546bfb220358147cc8d3990c9fa9c90736e12b06ce3598a6772a9d5d4b' THEN
    expected := '43a52b3b7126fef70af88ea8401006c51bffb79acb31eddda97c847517fa8617';
  ELSE
    RAISE EXCEPTION 'Expected the reviewed predecessor receipts';
  END IF;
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
  PERFORM set_config('grainline.featured_shape',
    encode(sha256(convert_to((to_jsonb(actor)-'prosrc')::text,'UTF8')),'hex'),true);
END
$before$;

CREATE OR REPLACE FUNCTION public.grainline_seller_owner_featured_listing_toggle(
  p_seller_profile_id text,
  p_listing_id text
)
RETURNS TABLE (applied boolean, featured boolean)
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_seller_owner_featured_listing_toggle$
DECLARE
  request_user_id text := NULLIF(
    pg_catalog.current_setting('app.user_id', true),
    ''
  );
  source_featured_ids text[];
  retained_featured_ids text[];
  source_is_featured boolean;
  source_now timestamp(3) without time zone :=
    (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3);
BEGIN
  IF request_user_id IS NULL
     OR request_user_id !~ '^[A-Za-z0-9._:-]{1,191}$' THEN
    RAISE EXCEPTION 'Seller owner featured-listing context is invalid'
      USING ERRCODE = '42501';
  END IF;
  IF p_seller_profile_id IS NULL
     OR p_seller_profile_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_listing_id IS NULL
     OR p_listing_id !~ '^[A-Za-z0-9._:-]{1,191}$' THEN
    RAISE EXCEPTION 'Seller owner featured-listing input is invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(seller."featuredListingIds", ARRAY[]::text[])
    INTO source_featured_ids
    FROM public."User" AS account_user
    JOIN public."SellerProfile" AS seller
      ON seller."userId" = account_user.id
   WHERE account_user.id = request_user_id
     AND account_user.banned = false
     AND account_user."deletedAt" IS NULL
     AND seller.id = p_seller_profile_id
   FOR UPDATE OF seller;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, false;
    RETURN;
  END IF;

  -- Check removal against the stored array before pruning so a stale or
  -- hard-deleted id always remains removable.
  source_is_featured := pg_catalog.array_position(
    source_featured_ids,
    p_listing_id
  ) IS NOT NULL;

  -- Preserve the first occurrence and original order while dropping only
  -- missing, foreign-shop and archived rows. Public reads already filter
  -- temporarily hidden, sold-out, private or otherwise non-orderable rows;
  -- deleting those choices here would make a vacation or restock destructive.
  SELECT COALESCE(
           pg_catalog.array_agg(
             eligible.featured_listing_id
             ORDER BY eligible.first_ordinality
           ),
           ARRAY[]::text[]
         )
    INTO retained_featured_ids
    FROM (
      SELECT stored.featured_listing_id,
             pg_catalog.min(stored.ordinality) AS first_ordinality
        FROM pg_catalog.unnest(source_featured_ids) WITH ORDINALITY
          AS stored(featured_listing_id, ordinality)
        JOIN public."Listing" AS listing
          ON listing.id = stored.featured_listing_id
         AND listing."sellerId" = p_seller_profile_id
         AND listing."archivedAt" IS NULL
       GROUP BY stored.featured_listing_id
    ) AS eligible;

  IF source_is_featured THEN
    UPDATE public."SellerProfile"
       SET "featuredListingIds" = pg_catalog.array_remove(
             retained_featured_ids,
             p_listing_id
           ),
           "updatedAt" = source_now
     WHERE id = p_seller_profile_id;
    RETURN QUERY SELECT true, false;
    RETURN;
  END IF;

  PERFORM 1
    FROM public."Listing" AS listing
   WHERE listing.id = p_listing_id
     AND listing."sellerId" = p_seller_profile_id
     AND listing.status::text = 'ACTIVE'
     AND listing."isPrivate" = false
     AND listing."archivedAt" IS NULL
     AND listing."sellerPubliclyOrderable" = true
   FOR KEY SHARE OF listing;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, false;
    RETURN;
  END IF;

  IF pg_catalog.cardinality(retained_featured_ids) >= 6 THEN
    RETURN QUERY SELECT false, false;
    RETURN;
  END IF;

  UPDATE public."SellerProfile"
     SET "featuredListingIds" = pg_catalog.array_append(
           retained_featured_ids,
           p_listing_id
         ),
         "updatedAt" = source_now
   WHERE id = p_seller_profile_id;
  RETURN QUERY SELECT true, true;
END
$grainline_seller_owner_featured_listing_toggle$;

DO $after$
DECLARE
  actor pg_proc%ROWTYPE;
BEGIN
  SELECT * INTO STRICT actor FROM pg_proc
    WHERE pronamespace='public'::regnamespace AND proname='grainline_seller_owner_featured_listing_toggle';
  IF encode(sha256(convert_to((to_jsonb(actor)-'prosrc')::text,'UTF8')),'hex')
       IS DISTINCT FROM current_setting('grainline.featured_shape')
     OR encode(sha256(convert_to(actor.prosrc,'UTF8')),'hex')
       IS DISTINCT FROM 'eaf645fa096f119924effdc7629775af1943cb41b10db099bb23c172568c7d10' THEN
    RAISE EXCEPTION 'Featured writer metadata or resulting body differs';
  END IF;
END
$after$;

COMMIT;
