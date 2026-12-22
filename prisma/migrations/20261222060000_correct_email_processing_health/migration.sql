-- Correct email queue health without changing delivery behavior. Queued retries
-- are stale only after their next attempt is overdue; claimed rows have no
-- nextAttemptAt, so their processing lease must be checked separately.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';

DO $grainline_email_processing_health_preflight$
DECLARE
  routine pg_catalog.pg_proc%ROWTYPE;
BEGIN
  SELECT source.*
    INTO routine
    FROM pg_catalog.pg_proc AS source
   WHERE source.oid = pg_catalog.to_regprocedure(
     'public.grainline_email_service_ops_health(timestamp without time zone,timestamp without time zone)'
   );
  IF NOT FOUND
     OR routine.proowner <> (
       SELECT role.oid
         FROM pg_catalog.pg_roles AS role
        WHERE role.rolname = current_user
     )
     OR NOT routine.prosecdef
     OR routine.provolatile <> 's'
     OR routine.proparallel <> 'u'
     OR routine.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[]
     OR pg_catalog.md5(routine.prosrc) <> '7597126662f24eb7c87eba23e73e590e'
     OR NOT pg_catalog.has_function_privilege(
       'grainline_app_runtime', routine.oid, 'EXECUTE'
     )
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.aclexplode(
           COALESCE(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
         ) AS acl
        WHERE acl.grantee = 0
          AND acl.privilege_type = 'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Email processing health predecessor drifted';
  END IF;
END
$grainline_email_processing_health_preflight$;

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

REVOKE ALL ON FUNCTION
  public.grainline_email_service_ops_health(
    timestamp without time zone,
    timestamp without time zone
  )
  FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION
  public.grainline_email_service_ops_health(
    timestamp without time zone,
    timestamp without time zone
  )
  TO grainline_app_runtime;

DO $grainline_email_processing_health_postflight$
DECLARE
  routine pg_catalog.pg_proc%ROWTYPE;
BEGIN
  SELECT source.*
    INTO routine
    FROM pg_catalog.pg_proc AS source
   WHERE source.oid = pg_catalog.to_regprocedure(
     'public.grainline_email_service_ops_health(timestamp without time zone,timestamp without time zone)'
   );
  IF NOT FOUND
     OR routine.proowner <> (
       SELECT role.oid
         FROM pg_catalog.pg_roles AS role
        WHERE role.rolname = current_user
     )
     OR NOT routine.prosecdef
     OR routine.provolatile <> 's'
     OR routine.proparallel <> 'u'
     OR routine.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[]
     OR pg_catalog.md5(routine.prosrc) <> 'd1c373efb7d81f534adf32526a4dd2c2'
     OR NOT pg_catalog.has_function_privilege(
       'grainline_app_runtime', routine.oid, 'EXECUTE'
     )
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.aclexplode(
           COALESCE(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
         ) AS acl
        WHERE acl.grantee = 0
          AND acl.privilege_type = 'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Email processing health correction drifted';
  END IF;
END
$grainline_email_processing_health_postflight$;

COMMIT;
