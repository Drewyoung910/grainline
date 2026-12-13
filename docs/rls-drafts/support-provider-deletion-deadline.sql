-- Review draft only. Rehearse on the marked disposable database.
-- Preserve customer evidence and the original provider response deadline.
-- No backfill. Historical 'delete' records have no reliable origin marker.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_class t ON t.oid = 'public."SupportRequest"'::regclass
    WHERE p.oid = 'public.grainline_support_request_provider_deletion_upsert(text)'::regprocedure
      AND t.relrowsecurity AND t.relforcerowsecurity
      AND p.proowner = t.relowner AND p.prosecdef
      AND p.proconfig = ARRAY['search_path=pg_catalog']
      AND pg_catalog.has_function_privilege('grainline_app_runtime', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('grainline_staff_read_runtime', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege(0, p.oid, 'EXECUTE')
      AND pg_catalog.md5(p.prosrc) IN (
        '2b3bd2105b065a2051fae05fd03ac3fb', 'b8052772e1375238b9ad1872c3685315'
      )
  ) THEN
    RAISE EXCEPTION 'Unexpected provider deletion support authority';
  END IF;
  IF (SELECT pg_catalog.md5(prosrc) FROM pg_catalog.pg_proc
      WHERE oid = 'public.grainline_support_request_provider_deletion_upsert(text)'::regprocedure)
      = '2b3bd2105b065a2051fae05fd03ac3fb'
     AND EXISTS (SELECT 1 FROM public."SupportRequest" WHERE topic = 'provider-deletion') THEN
    RAISE EXCEPTION 'Reserved provider deletion topic already in use';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.grainline_support_request_provider_deletion_upsert(
  p_message text
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_support_request_provider_deletion_upsert$
DECLARE
  actor_id text := NULLIF(
    pg_catalog.btrim(pg_catalog.current_setting('app.user_id', true)),
    ''
  );
  actor public."User"%ROWTYPE;
  source_now timestamp(3) without time zone :=
    (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3);
  request_id text;
BEGIN
  IF actor_id IS NULL OR actor_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_message IS NULL OR pg_catalog.char_length(p_message) < 10
     OR pg_catalog.char_length(p_message) > 4000 THEN
    RAISE EXCEPTION 'Support request provider-deletion input is invalid'
      USING ERRCODE = '22023';
  END IF;
  SELECT source_actor.* INTO actor
    FROM public."User" AS source_actor
   WHERE source_actor.id = actor_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Support request provider-deletion actor is unavailable'
      USING ERRCODE = '42501';
  END IF;

  -- Reserved internal topic, rejected by customer submission. Never infer
  -- provenance from the wording of a legacy 'delete' request.
  SELECT request.id INTO request_id
    FROM public."SupportRequest" AS request
   WHERE request."userId" = actor_id
     AND request.kind = 'DATA_REQUEST'::public."SupportRequestKind"
     AND request.status IN (
       'OPEN'::public."SupportRequestStatus",
       'IN_PROGRESS'::public."SupportRequestStatus"
     )
     AND request.topic = 'provider-deletion'
   ORDER BY request."createdAt" DESC, request.id DESC
   LIMIT 1
   FOR UPDATE;

  IF request_id IS NOT NULL THEN
    UPDATE public."SupportRequest"
       SET message = p_message,
           "updatedAt" = source_now
     WHERE id = request_id AND message IS DISTINCT FROM p_message;
  ELSE
    request_id := pg_catalog.gen_random_uuid()::text;
    INSERT INTO public."SupportRequest" (
      id, "userId", kind, status, name, email, topic, message,
      "slaDueAt", "createdAt", "updatedAt"
    ) VALUES (
      request_id, actor_id, 'DATA_REQUEST'::public."SupportRequestKind",
      'OPEN'::public."SupportRequestStatus", actor.name, actor.email,
      'provider-deletion', p_message, source_now + INTERVAL '45 days', source_now, source_now
    );
  END IF;
  RETURN request_id;
END
$grainline_support_request_provider_deletion_upsert$;

COMMIT;
