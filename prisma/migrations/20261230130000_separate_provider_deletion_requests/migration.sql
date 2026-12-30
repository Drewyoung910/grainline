-- Preserve customer evidence and the original provider response deadline.
-- No backfill. Historical 'delete' records have no reliable origin marker.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '3500ms';
SET LOCAL idle_in_transaction_session_timeout = '1s';

-- PG17 production. Setting a shorter duration does not shorten a running
-- timer. Reject that case before taking a write lock. PG16 CI has only the
-- per-statement and idle-transaction limits.
DO $budget$
DECLARE
  prior_ms integer;
BEGIN
  IF current_setting('server_version_num')::integer >= 170000 THEN
    SELECT setting::integer INTO STRICT prior_ms FROM pg_settings
      WHERE name = 'transaction_timeout' AND unit = 'ms';
    IF prior_ms > 4000 THEN
      RAISE EXCEPTION 'Expected no transaction timer or a timer at most four seconds';
    ELSIF prior_ms = 0 THEN
      PERFORM set_config('transaction_timeout', '4s', true);
    END IF;
  END IF;
END
$budget$;

DO $deferral$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
     OR NOT EXISTS (
       SELECT FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
        WHERE p.oid = 'public.grainline_user_provider_deleted_defer(text)'::regprocedure
          AND p.proowner = current_user::regrole AND p.prokind = 'f'
          AND p.prosecdef AND p.provolatile = 'v' AND l.lanname = 'plpgsql'
          AND p.proconfig = ARRAY['search_path=pg_catalog']
          AND has_function_privilege('grainline_app_runtime', p.oid, 'EXECUTE')
          AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') =
              '931fd7323fa262c3cc8dbb2ed3d4a53947c62c4cbe9fd68b5719ec6ec75baf1d'
     )
     OR NOT EXISTS (
       SELECT FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
        WHERE p.oid = 'public.grainline_seller_account_deletion_pause(text,text,text,bigint,uuid)'::regprocedure
          AND p.proowner = current_user::regrole AND p.prokind = 'f'
          AND p.prosecdef AND p.provolatile = 'v' AND l.lanname = 'plpgsql'
          AND p.proconfig = ARRAY['search_path=pg_catalog']
          AND has_function_privilege('grainline_app_runtime', p.oid, 'EXECUTE')
          AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') =
              'fca80980d6349a78514d4e955b57df535b052b6fdfde90704bc5f9c5057b8fad'
     ) THEN
    RAISE EXCEPTION 'Expected the reviewed account deferral transaction';
  END IF;
END
$deferral$;

DO $authority$
BEGIN
 IF current_user<>session_user OR NOT EXISTS (
   SELECT FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
   JOIN pg_class t ON t.oid='public."SupportRequest"'::regclass
   WHERE p.oid='public.grainline_support_request_provider_deletion_upsert(text)'::regprocedure
    AND p.proowner=current_user::regrole AND t.relowner=p.proowner AND t.relrowsecurity AND t.relforcerowsecurity
    AND NOT row_security_active(t.oid) AND NOT EXISTS (SELECT FROM pg_policy WHERE polrelid=t.oid)
    AND p.prokind='f' AND l.lanname='plpgsql' AND p.prosecdef AND NOT p.proleakproof AND NOT p.proisstrict
    AND p.provolatile='v' AND p.proparallel='u' AND p.proretset=false AND p.prorettype='text'::regtype
    AND p.proargnames=ARRAY['p_message'] AND p.proconfig=ARRAY['search_path=pg_catalog']
    AND p.pronargdefaults=0 AND p.provariadic=0 AND p.proargmodes IS NULL
    AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='a86a07ebc617e406e5cd4288f1c283e7ed3a267ca23e294a7e42a5056e07d782'
    AND has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')
    AND NOT has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
    AND NOT has_function_privilege('grainline_account_deletion_runtime',p.oid,'EXECUTE')
    AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE a.is_grantable OR a.grantor<>p.proowner OR a.privilege_type<>'EXECUTE'
        OR a.grantee NOT IN (p.proowner,'grainline_app_runtime'::regrole::oid))
 ) OR (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace
       AND proname='grainline_support_request_provider_deletion_upsert')<>1
 THEN RAISE EXCEPTION 'Unexpected provider deletion authority or ticket access'; END IF;
END
$authority$;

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
  -- Every reviewed deletion deferral calls the seller pause in a separate
  -- earlier statement, even when no seller exists. Its FOR UPDATE OF both
  -- relations has a ROW SHARE lock on SellerProfilePrivate until transaction
  -- end. EXCLUSIVE excludes that lock while allowing ordinary SELECTs.
  -- Never start with the ticket lock. Prior callers need it to finish.
  LOCK TABLE ONLY public."SellerProfilePrivate" IN EXCLUSIVE MODE;
  LOCK TABLE public."SupportRequest" IN SHARE ROW EXCLUSIVE MODE;

  IF (SELECT pg_catalog.md5(prosrc) FROM pg_catalog.pg_proc
      WHERE oid = 'public.grainline_support_request_provider_deletion_upsert(text)'::regprocedure)
      = '2b3bd2105b065a2051fae05fd03ac3fb'
     AND EXISTS (SELECT 1 FROM public."SupportRequest" WHERE topic = 'provider-deletion') THEN
    RAISE EXCEPTION 'Reserved provider deletion topic already in use';
  END IF;
  -- No legacy provenance column exists. Hold for review, never infer from
  -- message content or repurpose a possible customer request on a retry.
  IF pg_catalog.row_security_active('public."SupportRequest"'::regclass) THEN
    RAISE EXCEPTION 'Support request preflight cannot see all records';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."SupportRequest"
     WHERE "userId" IS NOT NULL AND topic = 'delete' AND kind = 'DATA_REQUEST'
       AND status IN ('OPEN', 'IN_PROGRESS')
       AND (("emailSentAt" IS NULL AND "emailLastError" IS NULL AND "emailDeliveryToken" IS NULL)
            OR "slaDueAt" > "createdAt" + INTERVAL '45 days')
  ) THEN
    RAISE EXCEPTION 'Unresolved legacy deletion work needs review';
  END IF;
  -- A replay must not choose a winner among existing active tasks or
  -- overwrite a row with customer notification evidence.
  IF EXISTS (
    SELECT 1 FROM public."SupportRequest"
     WHERE "userId" IS NOT NULL AND topic = 'provider-deletion'
       AND status IN ('OPEN', 'IN_PROGRESS')
     GROUP BY "userId"
    HAVING pg_catalog.count(*) > 1
       OR pg_catalog.bool_or(kind <> 'DATA_REQUEST' OR "emailSentAt" IS NOT NULL
            OR "emailLastError" IS NOT NULL OR "emailDeliveryToken" IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'Conflicting internal deletion work needs review';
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

DO $authority$
BEGIN
 IF current_user<>session_user OR NOT EXISTS (
   SELECT FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
   JOIN pg_class t ON t.oid='public."SupportRequest"'::regclass
   WHERE p.oid='public.grainline_support_request_provider_deletion_upsert(text)'::regprocedure
    AND p.proowner=current_user::regrole AND t.relowner=p.proowner AND t.relrowsecurity AND t.relforcerowsecurity
    AND NOT row_security_active(t.oid) AND NOT EXISTS (SELECT FROM pg_policy WHERE polrelid=t.oid)
    AND p.prokind='f' AND l.lanname='plpgsql' AND p.prosecdef AND NOT p.proleakproof AND NOT p.proisstrict
    AND p.provolatile='v' AND p.proparallel='u' AND p.proretset=false AND p.prorettype='text'::regtype
    AND p.proargnames=ARRAY['p_message'] AND p.proconfig=ARRAY['search_path=pg_catalog']
    AND p.pronargdefaults=0 AND p.provariadic=0 AND p.proargmodes IS NULL
    AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='600c195173744934a0162b8fa7a51a77f7794c31d3f17606c66054fd22f09bed'
    AND has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')
    AND NOT has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
    AND NOT has_function_privilege('grainline_account_deletion_runtime',p.oid,'EXECUTE')
    AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE a.is_grantable OR a.grantor<>p.proowner OR a.privilege_type<>'EXECUTE'
        OR a.grantee NOT IN (p.proowner,'grainline_app_runtime'::regrole::oid))
 ) OR (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace
       AND proname='grainline_support_request_provider_deletion_upsert')<>1
 THEN RAISE EXCEPTION 'Unexpected provider deletion authority or ticket access'; END IF;
END
$authority$;

COMMIT;
