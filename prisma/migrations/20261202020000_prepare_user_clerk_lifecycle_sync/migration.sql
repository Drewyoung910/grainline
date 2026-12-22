-- Durable last-write-wins synchronization between the local User ban state and
-- Clerk. This preparation is dormant until the separately reviewed application
-- conversion calls the enqueue and worker functions.

-- The protected runner wraps this file in one transaction.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $grainline_user_clerk_lifecycle_preflight$
BEGIN
  IF pg_catalog.to_regclass('public."UserClerkLifecycleSync"') IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'public.grainline_user_clerk_lifecycle_enqueue(text,text,text,boolean)'
        ) IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'public.grainline_user_clerk_lifecycle_claim(text)'
        ) IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'public.grainline_user_clerk_lifecycle_repair_enqueue(text,text)'
        ) IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'public.grainline_user_clerk_lifecycle_unban_convergence_enqueue(text,text)'
        ) IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'public.grainline_user_clerk_lifecycle_health(timestamp without time zone)'
        ) IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'public.grainline_user_clerk_lifecycle_complete(text,bigint,uuid)'
        ) IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'public.grainline_user_clerk_lifecycle_fail(text,bigint,uuid,text)'
        ) IS NOT NULL THEN
    RAISE EXCEPTION 'User Clerk lifecycle sync is not at the clean predecessor';
  END IF;
END
$grainline_user_clerk_lifecycle_preflight$;

CREATE TABLE public."UserClerkLifecycleSync" (
  "userId" varchar(191) PRIMARY KEY,
  "desiredBanned" boolean NOT NULL,
  "desiredGeneration" bigint NOT NULL DEFAULT 1,
  "appliedGeneration" bigint NOT NULL DEFAULT 0,
  "appliedBanned" boolean,
  "sourceAuditLogId" varchar(191) NOT NULL,
  "claimGeneration" bigint,
  "claimDesiredBanned" boolean,
  "claimSourceAuditLogId" varchar(191),
  "claimToken" uuid,
  "attemptCount" integer NOT NULL DEFAULT 0,
  "processingStartedAt" timestamp(3),
  "nextAttemptAt" timestamp(3),
  "appliedAt" timestamp(3),
  "lastError" varchar(1000),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UserClerkLifecycleSync_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES public."User"(id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "UserClerkLifecycleSync_generation_check"
    CHECK (
      "desiredGeneration" >= 1
      AND "appliedGeneration" BETWEEN 0 AND "desiredGeneration"
      AND "attemptCount" >= 0
    ),
  CONSTRAINT "UserClerkLifecycleSync_applied_check"
    CHECK (
      ("appliedGeneration" = 0 AND "appliedBanned" IS NULL AND "appliedAt" IS NULL)
      OR
      ("appliedGeneration" >= 1 AND "appliedBanned" IS NOT NULL AND "appliedAt" IS NOT NULL)
    ),
  CONSTRAINT "UserClerkLifecycleSync_claim_check"
    CHECK (
      (
        "claimGeneration" IS NULL
        AND "claimDesiredBanned" IS NULL
        AND "claimSourceAuditLogId" IS NULL
        AND "claimToken" IS NULL
        AND "processingStartedAt" IS NULL
      )
      OR
      (
        "claimGeneration" IS NOT NULL
        AND "claimGeneration" BETWEEN 1 AND "desiredGeneration"
        AND "claimDesiredBanned" IS NOT NULL
        AND "claimSourceAuditLogId" IS NOT NULL
        AND "claimToken" IS NOT NULL
        AND "processingStartedAt" IS NOT NULL
      )
    )
);

CREATE INDEX "UserClerkLifecycleSync_pending_idx"
  ON public."UserClerkLifecycleSync"(
    "nextAttemptAt", "desiredGeneration", "appliedGeneration"
  );
CREATE INDEX "UserClerkLifecycleSync_processingStartedAt_idx"
  ON public."UserClerkLifecycleSync"("processingStartedAt");
CREATE INDEX "UserClerkLifecycleSync_sourceAuditLogId_idx"
  ON public."UserClerkLifecycleSync"("sourceAuditLogId");

ALTER TABLE public."UserClerkLifecycleSync" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."UserClerkLifecycleSync" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."UserClerkLifecycleSync"
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

CREATE FUNCTION public.grainline_user_clerk_lifecycle_enqueue(
  p_actor_id text,
  p_target_id text,
  p_source_audit_log_id text,
  p_desired_banned boolean
)
RETURNS bigint
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_user_clerk_lifecycle_enqueue$
DECLARE
  session_actor_id text;
  target_banned boolean;
  target_banned_at timestamp(3);
  target_banned_by text;
  target_deleted_at timestamp(3);
  existing_source_id text;
  result_generation bigint;
  now_utc timestamp(3) without time zone;
BEGIN
  IF SESSION_USER <> 'grainline_app_runtime' THEN
    RAISE EXCEPTION 'User Clerk lifecycle enqueue requires ordinary runtime'
      USING ERRCODE = '42501';
  END IF;
  IF p_actor_id IS NULL OR p_actor_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_target_id IS NULL OR p_target_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_actor_id = p_target_id
     OR p_source_audit_log_id IS NULL
     OR p_source_audit_log_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_desired_banned IS NULL THEN
    RAISE EXCEPTION 'User Clerk lifecycle enqueue input is invalid'
      USING ERRCODE = '22023';
  END IF;
  session_actor_id := NULLIF(
    pg_catalog.current_setting('app.user_id', true),
    ''
  );
  IF session_actor_id IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'User Clerk lifecycle actor context is invalid'
      USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public."User" AS actor
   WHERE actor.id = p_actor_id
     AND actor.role::text = 'ADMIN'
     AND actor.banned = false
     AND actor."deletedAt" IS NULL
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User Clerk lifecycle actor is not authorized'
      USING ERRCODE = '42501';
  END IF;
  SELECT target.banned, target."deletedAt", target."bannedAt", target."bannedBy"
    INTO target_banned, target_deleted_at, target_banned_at, target_banned_by
    FROM public."User" AS target
   WHERE target.id = p_target_id
   FOR UPDATE OF target;
  IF NOT FOUND OR target_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'User Clerk lifecycle target was not found'
      USING ERRCODE = 'P0002';
  ELSIF target_banned IS DISTINCT FROM p_desired_banned THEN
    RAISE EXCEPTION 'User Clerk lifecycle desired state is stale'
      USING ERRCODE = '40001';
  END IF;
  PERFORM 1 FROM public."AdminAuditLog" AS audit
   WHERE audit.id = p_source_audit_log_id
     AND audit."adminId" = p_actor_id
     AND audit."targetType" = 'USER'
     AND audit."targetId" = p_target_id
     AND (
       (p_desired_banned AND audit.action = 'BAN_USER' AND NOT audit.undone
          AND target_banned_by = audit."adminId"
          AND audit.metadata->>'externalSyncVersion' = '1'
          AND audit.metadata->>'appliedBannedAt' = pg_catalog.to_char(
            target_banned_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
          ))
       OR (
         NOT p_desired_banned
         AND audit.action = 'UNBAN_USER'
       )
       OR (
         NOT p_desired_banned
         AND audit.action = 'UNDO_BAN_USER'
         AND EXISTS (
           SELECT 1
             FROM public."AdminAuditLog" AS original_ban
            WHERE original_ban.id = audit.metadata->>'originalActionId'
              AND original_ban.action = 'BAN_USER'
              AND original_ban."targetType" = 'USER'
              AND original_ban."targetId" = p_target_id
              AND original_ban.undone = true
           )
         )
       OR (
         NOT p_desired_banned
         AND audit.action = 'UNBAN_USER_CLERK_SYNC_REQUESTED'
         AND audit.metadata->>'idempotentConvergence' = 'true'
         AND audit.metadata->'desiredBanned' = 'false'::jsonb
       )
     )
   -- An undo may be waiting for this target while holding the source.
   FOR SHARE OF audit NOWAIT;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User Clerk lifecycle source audit is invalid'
      USING ERRCODE = '42501';
  END IF;

  now_utc := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';
  SELECT sync."sourceAuditLogId", sync."desiredGeneration"
    INTO existing_source_id, result_generation
    FROM public."UserClerkLifecycleSync" AS sync
   WHERE sync."userId" = p_target_id
   FOR UPDATE OF sync;
  IF FOUND AND existing_source_id = p_source_audit_log_id THEN
    RETURN result_generation;
  END IF;

  INSERT INTO public."UserClerkLifecycleSync" (
    "userId", "desiredBanned", "desiredGeneration", "appliedGeneration",
    "sourceAuditLogId", "attemptCount", "nextAttemptAt", "createdAt", "updatedAt"
  ) VALUES (
    p_target_id, p_desired_banned, 1, 0,
    p_source_audit_log_id, 0, now_utc, now_utc, now_utc
  )
  ON CONFLICT ("userId") DO UPDATE
     SET "desiredBanned" = EXCLUDED."desiredBanned",
         "desiredGeneration" = public."UserClerkLifecycleSync"."desiredGeneration" + 1,
         "sourceAuditLogId" = EXCLUDED."sourceAuditLogId",
         "attemptCount" = 0,
         "nextAttemptAt" = now_utc,
         "lastError" = NULL,
         "updatedAt" = now_utc
  RETURNING "desiredGeneration" INTO result_generation;
  RETURN result_generation;
END
$grainline_user_clerk_lifecycle_enqueue$;

-- An idempotent staff unban still has to converge Clerk, but it has no honest
-- UNBAN_USER state-transition row to reuse as the durable source. Create a
-- purpose-specific request record and enqueue it atomically instead of
-- weakening the general audit authority or inventing previous ban state.
CREATE FUNCTION public.grainline_user_clerk_lifecycle_unban_convergence_enqueue(
  p_actor_id text,
  p_target_id text
)
RETURNS bigint
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_user_clerk_lifecycle_unban_convergence_enqueue$
DECLARE
  session_actor_id text;
  request_audit_id text := pg_catalog.gen_random_uuid()::text;
  result_generation bigint;
  now_utc timestamp(3) without time zone;
BEGIN
  IF SESSION_USER <> 'grainline_app_runtime' THEN
    RAISE EXCEPTION 'User Clerk lifecycle unban convergence requires ordinary runtime'
      USING ERRCODE = '42501';
  END IF;
  IF p_actor_id IS NULL OR p_actor_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_target_id IS NULL OR p_target_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_actor_id = p_target_id THEN
    RAISE EXCEPTION 'User Clerk lifecycle unban convergence input is invalid'
      USING ERRCODE = '22023';
  END IF;
  session_actor_id := NULLIF(
    pg_catalog.current_setting('app.user_id', true),
    ''
  );
  IF session_actor_id IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'User Clerk lifecycle unban convergence actor context is invalid'
      USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public."User" AS actor
   WHERE actor.id = p_actor_id
     AND actor.role::text = 'ADMIN'
     AND actor.banned = false
     AND actor."deletedAt" IS NULL
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User Clerk lifecycle unban convergence actor is not authorized'
      USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public."User" AS target
   WHERE target.id = p_target_id
     AND target.banned = false
     AND target."deletedAt" IS NULL
   FOR UPDATE OF target;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User Clerk lifecycle unban convergence target is invalid'
      USING ERRCODE = '40001';
  END IF;

  now_utc := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';
  INSERT INTO public."AdminAuditLog" (
    id, "adminId", action, "targetType", "targetId", metadata,
    undone, "createdAt"
  ) VALUES (
    request_audit_id,
    p_actor_id,
    'UNBAN_USER_CLERK_SYNC_REQUESTED',
    'USER',
    p_target_id,
    pg_catalog.jsonb_build_object(
      'actorKind', 'staff',
      'idempotentConvergence', true,
      'desiredBanned', false
    ),
    false,
    now_utc
  );

  SELECT public.grainline_user_clerk_lifecycle_enqueue(
    p_actor_id,
    p_target_id,
    request_audit_id,
    false
  ) INTO result_generation;
  RETURN result_generation;
END
$grainline_user_clerk_lifecycle_unban_convergence_enqueue$;

-- Move predecessor BAN_USER repair onto the same generation fence as new
-- writes. Lock the source audit before the target so an undo either wins first
-- and invalidates this request, or waits until the durable desired state is
-- recorded; the provider call happens only after this transaction commits.
CREATE FUNCTION public.grainline_user_clerk_lifecycle_repair_enqueue(
  p_source_audit_log_id text,
  p_target_id text
)
RETURNS bigint
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_user_clerk_lifecycle_repair_enqueue$
DECLARE
  source_actor text;
  source_banned_at text;
  target_banned boolean;
  target_banned_at timestamp(3);
  target_banned_by text;
  target_deleted_at timestamp(3);
  existing_source_id text;
  result_generation bigint;
  now_utc timestamp(3) without time zone;
BEGIN
  IF SESSION_USER <> 'grainline_staff_read_runtime' THEN
    RAISE EXCEPTION 'User Clerk lifecycle repair enqueue requires isolated staff runtime'
      USING ERRCODE = '42501';
  END IF;
  IF p_source_audit_log_id IS NULL
     OR p_source_audit_log_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_target_id IS NULL
     OR p_target_id !~ '^[A-Za-z0-9._:-]{1,191}$' THEN
    RAISE EXCEPTION 'User Clerk lifecycle repair enqueue input is invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT audit."adminId", audit.metadata->>'appliedBannedAt'
    INTO source_actor, source_banned_at
    FROM public."AdminAuditLog" AS audit
   WHERE audit.id = p_source_audit_log_id
     AND audit.action = 'BAN_USER'
     AND audit."targetType" = 'USER'
     AND audit."targetId" = p_target_id
     AND audit.undone = false
     AND audit.metadata->>'externalSyncVersion' = '1'
   FOR SHARE OF audit;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User Clerk lifecycle repair source audit is invalid'
      USING ERRCODE = '42501';
  END IF;

  SELECT target.banned, target."deletedAt", target."bannedAt", target."bannedBy"
    INTO target_banned, target_deleted_at, target_banned_at, target_banned_by
    FROM public."User" AS target
   WHERE target.id = p_target_id
   FOR UPDATE OF target;
  IF NOT FOUND OR target_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'User Clerk lifecycle repair target was not found'
      USING ERRCODE = 'P0002';
  ELSIF target_banned IS DISTINCT FROM true OR target_banned_at IS NULL
        OR target_banned_by IS DISTINCT FROM source_actor
        OR source_banned_at IS DISTINCT FROM pg_catalog.to_char(
          target_banned_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
        ) THEN
    RAISE EXCEPTION 'User Clerk lifecycle repair target has no matching active ban'
      USING ERRCODE = '40001';
  END IF;

  now_utc := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';
  SELECT sync."sourceAuditLogId", sync."desiredGeneration"
    INTO existing_source_id, result_generation
    FROM public."UserClerkLifecycleSync" AS sync
   WHERE sync."userId" = p_target_id
   FOR UPDATE OF sync;
  IF FOUND AND existing_source_id = p_source_audit_log_id THEN
    RETURN result_generation;
  END IF;

  INSERT INTO public."UserClerkLifecycleSync" (
    "userId", "desiredBanned", "desiredGeneration", "appliedGeneration",
    "sourceAuditLogId", "attemptCount", "nextAttemptAt", "createdAt", "updatedAt"
  ) VALUES (
    p_target_id, true, 1, 0,
    p_source_audit_log_id, 0, now_utc, now_utc, now_utc
  )
  ON CONFLICT ("userId") DO UPDATE
     SET "desiredBanned" = true,
         "desiredGeneration" = public."UserClerkLifecycleSync"."desiredGeneration" + 1,
         "sourceAuditLogId" = EXCLUDED."sourceAuditLogId",
         "attemptCount" = 0,
         "nextAttemptAt" = now_utc,
         "lastError" = NULL,
         "updatedAt" = now_utc
  RETURNING "desiredGeneration" INTO result_generation;
  RETURN result_generation;
END
$grainline_user_clerk_lifecycle_repair_enqueue$;

CREATE FUNCTION public.grainline_user_clerk_lifecycle_claim(
  p_target_id text
)
RETURNS TABLE (
  action text,
  "userId" text,
  "clerkId" text,
  "desiredBanned" boolean,
  "desiredGeneration" bigint,
  "sourceAuditLogId" text,
  "attemptCount" integer,
  "claimToken" uuid
)
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_user_clerk_lifecycle_claim$
DECLARE
  candidate_user_id text;
  claimed public."UserClerkLifecycleSync"%ROWTYPE;
  target_clerk_id text;
  now_utc timestamp(3) without time zone;
BEGIN
  IF SESSION_USER <> 'grainline_staff_read_runtime' THEN
    RAISE EXCEPTION 'User Clerk lifecycle claim requires isolated staff runtime'
      USING ERRCODE = '42501';
  END IF;
  IF p_target_id IS NOT NULL
     AND p_target_id !~ '^[A-Za-z0-9._:-]{1,191}$' THEN
    RAISE EXCEPTION 'User Clerk lifecycle claim input is invalid'
      USING ERRCODE = '22023';
  END IF;
  now_utc := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';

  SELECT sync."userId" INTO candidate_user_id
    FROM public."UserClerkLifecycleSync" AS sync
    JOIN public."User" AS target ON target.id = sync."userId"
   WHERE (p_target_id IS NULL OR sync."userId" = p_target_id)
     AND target."deletedAt" IS NULL
     AND sync."desiredGeneration" > sync."appliedGeneration"
     AND COALESCE(sync."nextAttemptAt", now_utc) <= now_utc
     -- Never steal an external-provider claim on elapsed time alone. A slow
     -- older Clerk request could otherwise finish after its replacement and
     -- overwrite the newer desired state. Abandoned claims require explicit
     -- operator repair after the original worker is known to be gone.
     AND sync."claimToken" IS NULL
   ORDER BY sync."nextAttemptAt" NULLS FIRST, sync."updatedAt", sync."userId"
   FOR UPDATE OF sync SKIP LOCKED
   LIMIT 1;

  IF NOT FOUND THEN
    IF p_target_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public."UserClerkLifecycleSync" AS source
          WHERE source."userId" = p_target_id
       ) THEN
      RETURN QUERY SELECT 'missing'::text, NULL::text, NULL::text, NULL::boolean,
                          NULL::bigint, NULL::text, NULL::integer, NULL::uuid;
    ELSE
      -- Scope concurrent completion to its exact generation. A later action
      -- can already have completed by the time the caller drains this job.
      RETURN QUERY
        SELECT 'done'::text, NULL::text, NULL::text, NULL::boolean,
               source."desiredGeneration", NULL::text, NULL::integer, NULL::uuid
          FROM public."UserClerkLifecycleSync" AS source
         WHERE source."userId" = p_target_id
           AND source."desiredGeneration" = source."appliedGeneration"
           AND source."desiredBanned" = source."appliedBanned"
           AND source."claimToken" IS NULL;
      IF FOUND THEN RETURN; END IF;
      RETURN QUERY SELECT 'unavailable'::text, NULL::text, NULL::text, NULL::boolean,
                          NULL::bigint, NULL::text, NULL::integer, NULL::uuid;
    END IF;
    RETURN;
  END IF;

  UPDATE public."UserClerkLifecycleSync" AS sync
     SET "claimGeneration" = sync."desiredGeneration",
         "claimDesiredBanned" = sync."desiredBanned",
         "claimSourceAuditLogId" = sync."sourceAuditLogId",
         "claimToken" = pg_catalog.gen_random_uuid(),
         "attemptCount" = sync."attemptCount" + 1,
         "processingStartedAt" = now_utc,
         "nextAttemptAt" = NULL,
         "updatedAt" = now_utc
   WHERE sync."userId" = candidate_user_id
  RETURNING sync.* INTO claimed;
  SELECT target."clerkId" INTO target_clerk_id
    FROM public."User" AS target
   WHERE target.id = candidate_user_id;

  RETURN QUERY SELECT
    'process'::text,
    claimed."userId"::text,
    target_clerk_id,
    claimed."claimDesiredBanned",
    claimed."claimGeneration",
    claimed."claimSourceAuditLogId"::text,
    claimed."attemptCount",
    claimed."claimToken";
END
$grainline_user_clerk_lifecycle_claim$;

CREATE FUNCTION public.grainline_user_clerk_lifecycle_complete(
  p_user_id text,
  p_claim_generation bigint,
  p_claim_token uuid
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_user_clerk_lifecycle_complete$
DECLARE
  sync public."UserClerkLifecycleSync"%ROWTYPE;
  now_utc timestamp(3) without time zone;
  result text;
BEGIN
  IF SESSION_USER <> 'grainline_staff_read_runtime' THEN
    RAISE EXCEPTION 'User Clerk lifecycle completion requires isolated staff runtime'
      USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_user_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_claim_generation IS NULL OR p_claim_generation < 1
     OR p_claim_token IS NULL THEN
    RAISE EXCEPTION 'User Clerk lifecycle completion input is invalid'
      USING ERRCODE = '22023';
  END IF;
  SELECT source.* INTO sync
    FROM public."UserClerkLifecycleSync" AS source
   WHERE source."userId" = p_user_id
   FOR UPDATE OF source;
  IF NOT FOUND THEN
    RETURN 'missing';
  ELSIF sync."claimGeneration" IS DISTINCT FROM p_claim_generation
        OR sync."claimToken" IS DISTINCT FROM p_claim_token THEN
    RETURN 'superseded';
  END IF;
  now_utc := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';
  result := CASE
    WHEN sync."desiredGeneration" = p_claim_generation
     AND sync."desiredBanned" = sync."claimDesiredBanned"
    THEN 'completed'
    ELSE 'superseded'
  END;
  UPDATE public."UserClerkLifecycleSync" AS target
     SET "appliedGeneration" = GREATEST(
           target."appliedGeneration", p_claim_generation
         ),
         "appliedBanned" = target."claimDesiredBanned",
         "appliedAt" = now_utc,
         "claimGeneration" = NULL,
         "claimDesiredBanned" = NULL,
         "claimSourceAuditLogId" = NULL,
         "claimToken" = NULL,
         "processingStartedAt" = NULL,
         "nextAttemptAt" = CASE WHEN result = 'completed' THEN NULL ELSE now_utc END,
         "lastError" = NULL,
         "updatedAt" = now_utc
   WHERE target."userId" = p_user_id;
  RETURN result;
END
$grainline_user_clerk_lifecycle_complete$;

CREATE FUNCTION public.grainline_user_clerk_lifecycle_fail(
  p_user_id text,
  p_claim_generation bigint,
  p_claim_token uuid,
  p_error text
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_user_clerk_lifecycle_fail$
DECLARE
  sync public."UserClerkLifecycleSync"%ROWTYPE;
  now_utc timestamp(3) without time zone;
  result text;
BEGIN
  IF SESSION_USER <> 'grainline_staff_read_runtime' THEN
    RAISE EXCEPTION 'User Clerk lifecycle failure requires isolated staff runtime'
      USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_user_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_claim_generation IS NULL OR p_claim_generation < 1
     OR p_claim_token IS NULL
     OR p_error IS NULL OR pg_catalog.char_length(p_error) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'User Clerk lifecycle failure input is invalid'
      USING ERRCODE = '22023';
  END IF;
  SELECT source.* INTO sync
    FROM public."UserClerkLifecycleSync" AS source
   WHERE source."userId" = p_user_id
   FOR UPDATE OF source;
  IF NOT FOUND THEN
    RETURN 'missing';
  ELSIF sync."claimGeneration" IS DISTINCT FROM p_claim_generation
        OR sync."claimToken" IS DISTINCT FROM p_claim_token THEN
    RETURN 'superseded';
  END IF;
  now_utc := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';
  result := CASE WHEN sync."desiredGeneration" = p_claim_generation
    THEN 'failed' ELSE 'superseded' END;
  UPDATE public."UserClerkLifecycleSync" AS target
     SET "claimGeneration" = NULL,
         "claimDesiredBanned" = NULL,
         "claimSourceAuditLogId" = NULL,
         "claimToken" = NULL,
         "processingStartedAt" = NULL,
         "nextAttemptAt" = CASE
           WHEN result = 'superseded' THEN now_utc
           WHEN target."attemptCount" = 1 THEN now_utc + interval '1 minute'
           WHEN target."attemptCount" = 2 THEN now_utc + interval '5 minutes'
           WHEN target."attemptCount" = 3 THEN now_utc + interval '30 minutes'
           ELSE now_utc + interval '2 hours'
         END,
         "lastError" = p_error,
         "updatedAt" = now_utc
   WHERE target."userId" = p_user_id;
  RETURN result;
END
$grainline_user_clerk_lifecycle_fail$;

CREATE FUNCTION public.grainline_user_clerk_lifecycle_health(
  p_stale_before timestamp(3) without time zone
)
RETURNS TABLE (
  "staleClaimCount" integer,
  "overdueRetryCount" integer
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_user_clerk_lifecycle_health$
DECLARE
  now_utc timestamp(3) without time zone;
BEGIN
  IF SESSION_USER <> 'grainline_staff_read_runtime' THEN
    RAISE EXCEPTION 'User Clerk lifecycle health requires isolated staff runtime'
      USING ERRCODE = '42501';
  END IF;
  now_utc := pg_catalog.statement_timestamp() AT TIME ZONE 'UTC';
  IF p_stale_before IS NULL
     OR p_stale_before > now_utc
     OR p_stale_before < now_utc - interval '7 days' THEN
    RAISE EXCEPTION 'User Clerk lifecycle health input is invalid'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    COUNT(*) FILTER (
      WHERE sync."claimToken" IS NOT NULL
        AND sync."processingStartedAt" < p_stale_before
    )::integer,
    COUNT(*) FILTER (
      WHERE sync."claimToken" IS NULL
        AND sync."desiredGeneration" > sync."appliedGeneration"
        AND COALESCE(sync."nextAttemptAt", sync."updatedAt") < p_stale_before
    )::integer
  FROM public."UserClerkLifecycleSync" AS sync
  JOIN public."User" AS target
    ON target.id = sync."userId"
   AND target."deletedAt" IS NULL;
END
$grainline_user_clerk_lifecycle_health$;

REVOKE ALL ON FUNCTION
  public.grainline_user_clerk_lifecycle_enqueue(text, text, text, boolean),
  public.grainline_user_clerk_lifecycle_unban_convergence_enqueue(text, text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;
REVOKE ALL ON FUNCTION
  public.grainline_user_clerk_lifecycle_repair_enqueue(text, text),
  public.grainline_user_clerk_lifecycle_claim(text),
  public.grainline_user_clerk_lifecycle_complete(text, bigint, uuid),
  public.grainline_user_clerk_lifecycle_fail(text, bigint, uuid, text),
  public.grainline_user_clerk_lifecycle_health(timestamp without time zone)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

GRANT EXECUTE ON FUNCTION
  public.grainline_user_clerk_lifecycle_enqueue(text, text, text, boolean),
  public.grainline_user_clerk_lifecycle_unban_convergence_enqueue(text, text)
  TO grainline_app_runtime;
GRANT EXECUTE ON FUNCTION
  public.grainline_user_clerk_lifecycle_repair_enqueue(text, text),
  public.grainline_user_clerk_lifecycle_claim(text),
  public.grainline_user_clerk_lifecycle_complete(text, bigint, uuid),
  public.grainline_user_clerk_lifecycle_fail(text, bigint, uuid, text),
  public.grainline_user_clerk_lifecycle_health(timestamp without time zone)
  TO grainline_staff_read_runtime;

DO $grainline_user_clerk_lifecycle_postflight$
DECLARE
  expected pg_catalog.regprocedure;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies AS policy
     WHERE policy.schemaname = 'public'
       AND policy.tablename = 'UserClerkLifecycleSync'
  )
     OR NOT (
       SELECT class.relrowsecurity AND class.relforcerowsecurity
         FROM pg_catalog.pg_class AS class
        WHERE class.oid = 'public."UserClerkLifecycleSync"'::pg_catalog.regclass
     )
     OR pg_catalog.has_table_privilege(
       'grainline_app_runtime', 'public."UserClerkLifecycleSync"', 'SELECT'
     )
     OR pg_catalog.has_table_privilege(
       'grainline_staff_read_runtime', 'public."UserClerkLifecycleSync"', 'SELECT'
     ) THEN
    RAISE EXCEPTION 'User Clerk lifecycle table posture is unsafe';
  END IF;

  FOREACH expected IN ARRAY ARRAY[
    'public.grainline_user_clerk_lifecycle_enqueue(text,text,text,boolean)'::pg_catalog.regprocedure,
    'public.grainline_user_clerk_lifecycle_unban_convergence_enqueue(text,text)'::pg_catalog.regprocedure,
    'public.grainline_user_clerk_lifecycle_repair_enqueue(text,text)'::pg_catalog.regprocedure,
    'public.grainline_user_clerk_lifecycle_claim(text)'::pg_catalog.regprocedure,
    'public.grainline_user_clerk_lifecycle_complete(text,bigint,uuid)'::pg_catalog.regprocedure,
    'public.grainline_user_clerk_lifecycle_fail(text,bigint,uuid,text)'::pg_catalog.regprocedure,
    'public.grainline_user_clerk_lifecycle_health(timestamp without time zone)'::pg_catalog.regprocedure
  ] LOOP
    IF NOT (
         SELECT routine.prosecdef FROM pg_catalog.pg_proc AS routine
          WHERE routine.oid = expected::oid
       )
       OR (
         SELECT routine.proconfig FROM pg_catalog.pg_proc AS routine
          WHERE routine.oid = expected::oid
       ) IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[]
       OR pg_catalog.has_function_privilege('public', expected::oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'User Clerk lifecycle function posture is unsafe: %', expected;
    END IF;
  END LOOP;

  IF NOT pg_catalog.has_function_privilege(
       'grainline_app_runtime',
       'public.grainline_user_clerk_lifecycle_enqueue(text,text,text,boolean)',
       'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'grainline_staff_read_runtime',
       'public.grainline_user_clerk_lifecycle_enqueue(text,text,text,boolean)',
       'EXECUTE'
     )
     OR NOT pg_catalog.has_function_privilege(
       'grainline_app_runtime',
       'public.grainline_user_clerk_lifecycle_unban_convergence_enqueue(text,text)',
       'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'grainline_staff_read_runtime',
       'public.grainline_user_clerk_lifecycle_unban_convergence_enqueue(text,text)',
       'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'grainline_app_runtime',
       'public.grainline_user_clerk_lifecycle_repair_enqueue(text,text)',
       'EXECUTE'
     )
     OR NOT pg_catalog.has_function_privilege(
       'grainline_staff_read_runtime',
       'public.grainline_user_clerk_lifecycle_repair_enqueue(text,text)',
       'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'grainline_app_runtime',
       'public.grainline_user_clerk_lifecycle_health(timestamp without time zone)',
       'EXECUTE'
     )
     OR NOT pg_catalog.has_function_privilege(
       'grainline_staff_read_runtime',
       'public.grainline_user_clerk_lifecycle_health(timestamp without time zone)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'User Clerk lifecycle function role grants are unsafe';
  END IF;
END
$grainline_user_clerk_lifecycle_postflight$;
