BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;
DO $check$
DECLARE
  spec record;
  routine pg_proc%ROWTYPE;
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    ('public.grainline_admin_audit_append(text,text,text,text,text,jsonb)'::regprocedure, 'fa6a7a107def4c7bb173b3fa82b7aa8c81fb201160e56886af1774f52d0ed5f5'),
    ('public.grainline_email_outbox_cancel_seller_broadcast(text)'::regprocedure, '8c0fc3a6975c1d4735741ae58062b4e55b3674ff2b898bbd17f2f951285a7f63')
  ) AS expected(identity_oid, body_sha) LOOP
    SELECT * INTO STRICT routine FROM pg_proc WHERE oid = spec.identity_oid;
    IF routine.proowner <> CURRENT_USER::regrole OR CURRENT_USER = 'grainline_app_runtime'
       OR routine.prokind <> 'f' OR NOT routine.prosecdef OR routine.proleakproof
       OR routine.provolatile <> 'v' OR routine.proparallel <> 'u'
       OR routine.prolang <> (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
       OR routine.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
       OR encode(sha256(convert_to(routine.prosrc, 'UTF8')), 'hex') <> spec.body_sha
       OR NOT has_function_privilege('grainline_app_runtime', routine.oid, 'EXECUTE')
       OR EXISTS (
         SELECT FROM aclexplode(coalesce(routine.proacl, acldefault('f',routine.proowner))) acl
          WHERE acl.grantee NOT IN (routine.proowner, 'grainline_app_runtime'::regrole)
             OR (acl.grantee <> routine.proowner AND (acl.is_grantable OR acl.grantor <> routine.proowner))
       ) THEN
      RAISE EXCEPTION 'Unexpected shop update routine or authority for %', spec.identity_oid;
    END IF;
  END LOOP;
END
$check$;

CREATE OR REPLACE FUNCTION public.grainline_admin_audit_append(
  p_actor_id text,
  p_action text,
  p_target_type text,
  p_target_id text,
  p_reason text,
  p_metadata jsonb
)
RETURNS TABLE (
  id text,
  "createdAt" timestamp(3) without time zone
)
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_admin_audit_append$
DECLARE
  actor_id text := NULLIF(pg_catalog.current_setting('app.user_id', true), '');
  actor_role text;
  actor_active boolean := false;
  actor_deleted boolean := false;
  source_now timestamp(3) without time zone :=
    (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3);
  audit_id text := pg_catalog.gen_random_uuid()::text;
  stored_metadata jsonb := COALESCE(p_metadata, '{}'::jsonb);
BEGIN
  IF actor_id IS NULL
     OR actor_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_actor_id IS NULL
     OR p_actor_id <> actor_id THEN
    RAISE EXCEPTION 'Admin audit actor context is invalid'
      USING ERRCODE = '42501';
  END IF;

  IF p_action IS NULL
     OR pg_catalog.char_length(p_action) NOT BETWEEN 1 AND 100
     OR p_target_type IS NULL
     OR pg_catalog.char_length(p_target_type) NOT BETWEEN 1 AND 100
     OR p_target_id IS NULL
     OR pg_catalog.char_length(p_target_id) NOT BETWEEN 1 AND 255
     OR (p_reason IS NOT NULL AND pg_catalog.char_length(p_reason) > 1000)
     OR pg_catalog.jsonb_typeof(stored_metadata) <> 'object'
     OR pg_catalog.octet_length(stored_metadata::text) > 1000000 THEN
    RAISE EXCEPTION 'Admin audit append input is invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT actor.role::text,
         actor.banned = false AND actor."deletedAt" IS NULL,
         actor."deletedAt" IS NOT NULL
    INTO actor_role, actor_active, actor_deleted
    FROM public."User" AS actor
   WHERE actor.id = actor_id
   FOR SHARE;
  IF NOT FOUND
     OR actor_deleted
     OR (NOT actor_active AND p_action <> 'USER_ACCOUNT_DELETE') THEN
    RAISE EXCEPTION 'Admin audit actor context is invalid'
      USING ERRCODE = '42501';
  END IF;

  CASE p_action
    WHEN 'TERMS_ACCEPTED', 'ACCOUNT_EXPORT', 'USER_ACCOUNT_DELETE' THEN
      IF p_target_type <> 'USER' OR p_target_id <> actor_id THEN
        RAISE EXCEPTION 'Admin audit self-action target is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object(
        'actorKind', 'user'
      );

    WHEN 'AI_HOLD_LISTING' THEN
      IF p_target_type <> 'LISTING'
         OR NOT EXISTS (
           SELECT 1
             FROM public."Listing" AS listing
             JOIN public."SellerProfile" AS seller
               ON seller.id = listing."sellerId"
            WHERE listing.id = p_target_id
              AND seller."userId" = actor_id
              AND listing.status::text = 'PENDING_REVIEW'
         ) THEN
        RAISE EXCEPTION 'Admin audit automated listing source is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object(
        'actorKind', 'automated'
      );

    WHEN 'ADMIN_PIN_VERIFY_OK',
         'ADMIN_PIN_VERIFY_FAIL',
         'ADMIN_PIN_RATE_LIMIT' THEN
      IF actor_role NOT IN ('ADMIN', 'EMPLOYEE')
         OR p_target_type <> 'USER'
         OR p_target_id <> actor_id THEN
        RAISE EXCEPTION 'Admin audit PIN actor is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object(
        'actorKind', 'staff'
      );

    WHEN 'APPROVE_GUILD_MEMBER_BLOCKED',
         'APPROVE_GUILD_MASTER_BLOCKED' THEN
      IF actor_role NOT IN ('ADMIN', 'EMPLOYEE')
         OR p_target_type <> 'SELLER_PROFILE'
         OR NOT EXISTS (
           SELECT 1 FROM public."SellerProfile" AS seller
            WHERE seller.id = p_target_id
         ) THEN
        RAISE EXCEPTION 'Admin audit Guild actor or target is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object(
        'actorKind', 'staff'
      );

    WHEN 'APPROVE_BLOG_COMMENT' THEN
      IF actor_role NOT IN ('ADMIN', 'EMPLOYEE')
         OR p_target_type <> 'BLOG_COMMENT'
         OR NOT EXISTS (
           SELECT 1 FROM public."BlogComment" AS comment
            WHERE comment.id = p_target_id
              AND comment.approved = true
         ) THEN
        RAISE EXCEPTION 'Admin audit comment approval source is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object(
        'actorKind', 'staff'
      );

    WHEN 'DELETE_BROADCAST' THEN
      -- The caller still holds the source row until audit and removal commit.
      IF actor_role NOT IN ('ADMIN', 'EMPLOYEE')
         OR p_target_type <> 'SELLER_BROADCAST' OR p_reason IS NOT NULL
         OR NOT EXISTS (
           SELECT 1 FROM public."SellerBroadcast" AS broadcast
            WHERE broadcast.id = p_target_id
              AND stored_metadata = pg_catalog.jsonb_build_object(
                'sellerProfileId', broadcast."sellerProfileId",
                'recipientCount', broadcast."recipientCount"
              )
         ) THEN
        RAISE EXCEPTION 'Admin audit shop update source is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object('actorKind', 'staff');

    WHEN 'DELETE_BLOG_COMMENT' THEN
      IF actor_role NOT IN ('ADMIN', 'EMPLOYEE')
         OR p_target_type <> 'BLOG_COMMENT'
         OR pg_catalog.jsonb_typeof(stored_metadata->'postId') <> 'string'
         OR pg_catalog.jsonb_typeof(stored_metadata->'authorId') <> 'string'
         OR pg_catalog.char_length(stored_metadata->>'postId') NOT BETWEEN 1 AND 191
         OR pg_catalog.char_length(stored_metadata->>'authorId') NOT BETWEEN 1 AND 191
         OR NOT EXISTS (
           SELECT 1 FROM public."BlogPost" AS post
            WHERE post.id = stored_metadata->>'postId'
         )
         OR NOT EXISTS (
           SELECT 1 FROM public."User" AS author
            WHERE author.id = stored_metadata->>'authorId'
         )
         OR EXISTS (
           SELECT 1 FROM public."BlogComment" AS comment
            WHERE comment.id = p_target_id
         ) THEN
        RAISE EXCEPTION 'Admin audit comment deletion source is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object(
        'actorKind', 'staff'
      );

    WHEN 'DELETE_REVIEW' THEN
      IF actor_role <> 'ADMIN'
         OR p_target_type <> 'Review'
         OR pg_catalog.jsonb_typeof(stored_metadata->'listingId') <> 'string'
         OR pg_catalog.jsonb_typeof(stored_metadata->'reviewerId') <> 'string'
         OR pg_catalog.char_length(stored_metadata->>'listingId') NOT BETWEEN 1 AND 191
         OR pg_catalog.char_length(stored_metadata->>'reviewerId') NOT BETWEEN 1 AND 191
         OR NOT EXISTS (
           SELECT 1 FROM public."Listing" AS listing
            WHERE listing.id = stored_metadata->>'listingId'
         )
         OR NOT EXISTS (
           SELECT 1 FROM public."User" AS reviewer
            WHERE reviewer.id = stored_metadata->>'reviewerId'
         )
         OR EXISTS (
           SELECT 1 FROM public."Review" AS review
            WHERE review.id = p_target_id
         ) THEN
        RAISE EXCEPTION 'Admin audit review deletion source is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object(
        'actorKind', 'staff'
      );

    WHEN 'SEND_EMAIL' THEN
      IF actor_role <> 'ADMIN'
         OR p_target_type <> 'USER'
         OR NOT EXISTS (
           SELECT 1 FROM public."User" AS target
            WHERE target.id = p_target_id
         ) THEN
        RAISE EXCEPTION 'Admin audit email target is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object(
        'actorKind', 'staff'
      );

    WHEN 'REMOVE_LISTING' THEN
      IF actor_role <> 'ADMIN'
         OR p_target_type <> 'Listing'
         OR NOT EXISTS (
           SELECT 1 FROM public."Listing" AS listing
            WHERE listing.id = p_target_id
              AND listing.status::text = 'REJECTED'
              AND listing."isPrivate" = true
              AND pg_catalog.jsonb_typeof(stored_metadata->'title') = 'string'
              AND stored_metadata->>'title' = listing.title
              AND pg_catalog.jsonb_typeof(stored_metadata->'sellerId') = 'string'
              AND stored_metadata->>'sellerId' = listing."sellerId"
         ) THEN
        RAISE EXCEPTION 'Admin audit listing removal source is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object(
        'actorKind', 'staff'
      );

    WHEN 'BAN_USER' THEN
      IF actor_role <> 'ADMIN'
         OR p_target_type <> 'USER'
         OR p_target_id = actor_id
         OR NOT EXISTS (
           SELECT 1 FROM public."User" AS target
            WHERE target.id = p_target_id
              AND target.banned = true
              AND target."bannedBy" = actor_id
              AND target."bannedAt" IS NOT NULL
              AND stored_metadata->>'externalSyncVersion' = '1'
              AND stored_metadata->>'appliedBannedAt' = pg_catalog.to_char(
                target."bannedAt",
                'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
              )
         ) THEN
        RAISE EXCEPTION 'Admin audit ban source is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object(
        'actorKind', 'staff'
      );

    WHEN 'UNBAN_USER' THEN
      IF actor_role <> 'ADMIN'
         OR p_target_type <> 'USER'
         OR p_target_id = actor_id
         OR pg_catalog.jsonb_typeof(stored_metadata->'previousUser') <> 'object'
         OR stored_metadata->'previousUser'->>'banned' <> 'true'
         OR NOT EXISTS (
           SELECT 1 FROM public."User" AS target
            WHERE target.id = p_target_id
              AND target.banned = false
         ) THEN
        RAISE EXCEPTION 'Admin audit unban source is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object(
        'actorKind', 'staff'
      );

    WHEN 'BAN_USER_CLERK_SYNC',
         'BAN_USER_CLERK_SYNC_FAILED',
         'BAN_USER_CHECKOUT_SESSIONS_EXPIRED' THEN
      IF actor_role <> 'ADMIN'
         OR p_target_type <> 'USER'
         OR p_target_id = actor_id
         OR NOT EXISTS (
           SELECT 1 FROM public."User" AS target
            WHERE target.id = p_target_id
              AND target.banned = true
         )
         OR NOT (
           (
             pg_catalog.jsonb_typeof(stored_metadata->'originalActionId') = 'string'
             AND EXISTS (
               SELECT 1 FROM public."AdminAuditLog" AS source_audit
                WHERE source_audit.id = stored_metadata->>'originalActionId'
                  AND source_audit.action = 'BAN_USER'
                  AND source_audit."targetType" = 'USER'
                  AND source_audit."targetId" = p_target_id
                  AND source_audit.undone = false
             )
           )
           OR (
             p_action <> 'BAN_USER_CHECKOUT_SESSIONS_EXPIRED'
             AND stored_metadata->>'idempotentConvergence' = 'true'
             AND stored_metadata->>'unmatchedHistoricalBan' = 'true'
           )
         ) THEN
        RAISE EXCEPTION 'Admin audit ban side-effect source is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object(
        'actorKind', 'staff'
      );

    WHEN 'UNBAN_USER_CLERK_SYNC',
         'UNBAN_USER_CLERK_SYNC_FAILED' THEN
      IF actor_role <> 'ADMIN'
         OR p_target_type <> 'USER'
         OR p_target_id = actor_id
         OR NOT EXISTS (
           SELECT 1 FROM public."User" AS target
            WHERE target.id = p_target_id
              AND target.banned = false
         )
         OR NOT (
           (
             pg_catalog.jsonb_typeof(stored_metadata->'originalActionId') = 'string'
             AND EXISTS (
               SELECT 1 FROM public."AdminAuditLog" AS source_audit
                WHERE source_audit.id = stored_metadata->>'originalActionId'
                  AND source_audit.action = 'UNBAN_USER'
                  AND source_audit."targetType" = 'USER'
                  AND source_audit."targetId" = p_target_id
             )
           )
           OR stored_metadata->>'idempotentConvergence' = 'true'
         ) THEN
        RAISE EXCEPTION 'Admin audit unban side-effect source is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object(
        'actorKind', 'staff'
      );

    WHEN 'UNDO_BAN_USER_CLERK_SYNC',
         'UNDO_BAN_USER_CLERK_SYNC_FAILED' THEN
      IF actor_role <> 'ADMIN'
         OR p_target_type <> 'USER'
         OR p_target_id = actor_id
         OR NOT EXISTS (
           SELECT 1 FROM public."User" AS target
            WHERE target.id = p_target_id
              AND target.banned = false
         )
         OR pg_catalog.jsonb_typeof(stored_metadata->'originalActionId') <> 'string'
         OR NOT EXISTS (
           SELECT 1 FROM public."AdminAuditLog" AS source_audit
            WHERE source_audit.id = stored_metadata->>'originalActionId'
              AND source_audit.action = 'BAN_USER'
              AND source_audit."targetType" = 'USER'
              AND source_audit."targetId" = p_target_id
              AND source_audit.undone = true
         ) THEN
        RAISE EXCEPTION 'Admin audit undo-ban side-effect source is invalid'
          USING ERRCODE = '42501';
      END IF;
      stored_metadata := stored_metadata || pg_catalog.jsonb_build_object(
        'actorKind', 'staff'
      );

    ELSE
      RAISE EXCEPTION 'Admin audit action is not available to the application writer'
        USING ERRCODE = '42501';
  END CASE;

  INSERT INTO public."AdminAuditLog" (
    id, "adminId", action, "targetType", "targetId", reason, metadata,
    undone, "createdAt"
  )
  VALUES (
    audit_id, actor_id, p_action, p_target_type, p_target_id, p_reason,
    stored_metadata, false, source_now
  );

  RETURN QUERY SELECT audit_id, source_now;
END;
$grainline_admin_audit_append$;

CREATE OR REPLACE FUNCTION public.grainline_email_outbox_cancel_seller_broadcast(
  p_broadcast_id text
)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_email_outbox_cancel_seller_broadcast$
DECLARE
  actor_id text := NULLIF(
    pg_catalog.btrim(pg_catalog.current_setting('app.user_id', true)),
    ''
  );
  maker_id text;
  source_now timestamp(3) without time zone;
  deleted_count integer;
BEGIN
  IF actor_id IS NULL OR actor_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_broadcast_id IS NULL
     OR pg_catalog.char_length(p_broadcast_id) NOT BETWEEN 1 AND 191
     OR NOT EXISTS (
       SELECT 1
         FROM public."User" AS actor
        WHERE actor.id = actor_id
          AND actor."deletedAt" IS NULL
          AND NOT actor.banned
          AND actor.role::text IN ('EMPLOYEE', 'ADMIN')
     ) THEN
    RAISE EXCEPTION 'Seller broadcast email cancellation context is invalid'
      USING ERRCODE = '42501';
  END IF;
  -- Use the same order as enqueue and begin_provider_attempt. If either
  -- wins, observe its committed state. Other operations on this maker wait
  -- until the source and all side effects have committed together.
  maker_id := public.grainline_email_outbox_source_owner('seller_broadcast', p_broadcast_id);
  IF maker_id IS NULL THEN RETURN -2; END IF;
  PERFORM public.grainline_email_outbox_lock_keys(ARRAY[maker_id], ARRAY[]::text[]);
  PERFORM 1 FROM public."SellerBroadcast" AS source
    WHERE source.id = p_broadcast_id FOR UPDATE;
  IF NOT FOUND THEN RETURN -2; END IF;
  IF public.grainline_email_outbox_source_owner('seller_broadcast', p_broadcast_id)
     IS DISTINCT FROM maker_id THEN
    RAISE EXCEPTION 'Shop update owner changed' USING ERRCODE = '40001';
  END IF;

  PERFORM 1 FROM public."EmailOutbox" AS outbox
   WHERE outbox."sourceType" = 'seller_broadcast'
     AND outbox."sourceId" = p_broadcast_id
   ORDER BY outbox.id FOR UPDATE;
  source_now := (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3);
  IF EXISTS (
    SELECT 1 FROM public."EmailOutbox" AS outbox
     WHERE outbox."sourceType" = 'seller_broadcast'
       AND outbox."sourceId" = p_broadcast_id
       AND outbox."providerAttemptGeneration" IS NOT NULL
       AND outbox."providerMessageId" IS NULL
       AND (outbox."firstProviderAttemptAt" IS NULL
            OR outbox."firstProviderAttemptAt" > source_now - INTERVAL '23 hours')
  ) THEN
    -- No write on refusal. Keep the source for both account-deletion fences.
    RETURN -1;
  END IF;

  DELETE FROM public."EmailOutbox" AS outbox
   WHERE outbox."preferenceKey" = 'EMAIL_SELLER_BROADCAST'
     AND outbox."sourceType" = 'seller_broadcast'
     AND outbox."sourceId" = p_broadcast_id
     AND outbox.status IN ('PENDING', 'FAILED');
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  -- Claim-only jobs cannot start after this point. Keep terminal delivery
  -- evidence but remove the maker content while it is still attributable.
  UPDATE public."EmailOutbox" AS outbox
     SET status = CASE WHEN outbox.status = 'PROCESSING' THEN 'SKIPPED' ELSE outbox.status END,
         "claimToken" = NULL, "processingStartedAt" = NULL,
         "nextAttemptAt" = NULL, "providerAttemptGeneration" = NULL,
         "sentAt" = CASE WHEN outbox.status = 'PROCESSING' THEN source_now ELSE outbox."sentAt" END,
         "lastError" = CASE WHEN outbox.status = 'PROCESSING' THEN 'Shop update removed.' ELSE NULL END,
         subject = CASE WHEN outbox."payloadVersion" IS NULL THEN 'Shop update removed' ELSE NULL END,
         html = CASE WHEN outbox."payloadVersion" IS NULL THEN '[Shop update removed]' ELSE NULL END,
         payload = CASE WHEN outbox."payloadVersion" IS NULL THEN NULL ELSE '{}'::jsonb END,
         "updatedAt" = source_now
   WHERE outbox."sourceType" = 'seller_broadcast' AND outbox."sourceId" = p_broadcast_id;
  RETURN deleted_count;
END
$grainline_email_outbox_cancel_seller_broadcast$;

DO $check$
DECLARE
  spec record;
  routine pg_proc%ROWTYPE;
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    ('public.grainline_admin_audit_append(text,text,text,text,text,jsonb)'::regprocedure, '980d7fdc34d77223fbbb901278cf5ee76f67171e2636607a82843b6e0a8c9615'),
    ('public.grainline_email_outbox_cancel_seller_broadcast(text)'::regprocedure, '0427afb517b9ecabbeb93059b4fc723da59384bfe0c5df374badcc1089645eb5')
  ) AS expected(identity_oid, body_sha) LOOP
    SELECT * INTO STRICT routine FROM pg_proc WHERE oid = spec.identity_oid;
    IF routine.proowner <> CURRENT_USER::regrole OR CURRENT_USER = 'grainline_app_runtime'
       OR routine.prokind <> 'f' OR NOT routine.prosecdef OR routine.proleakproof
       OR routine.provolatile <> 'v' OR routine.proparallel <> 'u'
       OR routine.prolang <> (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
       OR routine.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
       OR encode(sha256(convert_to(routine.prosrc, 'UTF8')), 'hex') <> spec.body_sha
       OR NOT has_function_privilege('grainline_app_runtime', routine.oid, 'EXECUTE')
       OR EXISTS (
         SELECT FROM aclexplode(coalesce(routine.proacl, acldefault('f',routine.proowner))) acl
          WHERE acl.grantee NOT IN (routine.proowner, 'grainline_app_runtime'::regrole)
             OR (acl.grantee <> routine.proowner AND (acl.is_grantable OR acl.grantor <> routine.proowner))
       ) THEN
      RAISE EXCEPTION 'Unexpected shop update routine or authority for %', spec.identity_oid;
    END IF;
  END LOOP;
END
$check$;
COMMIT;
