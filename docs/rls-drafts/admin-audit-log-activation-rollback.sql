-- Emergency database-first rollback for
-- 20261102020000_activate_admin_audit_log_rls.
--
-- Run this database transaction before directing any predecessor application
-- traffic at the database. It restores predecessor CRUD before removing FORCE
-- and ENABLE atomically. The prepared functions and insert fence remain.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

SELECT pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtextextended('grainline.admin-audit-log.rls.activation', 0)
);

LOCK TABLE public."AdminAuditLog", public."AccountDeletionSideEffect"
  IN ACCESS EXCLUSIVE MODE;

DO $grainline_admin_audit_rollback_preflight$
DECLARE
  runtime_oid oid;
  account_deletion_oid oid;
  table_oid oid := 'public."AdminAuditLog"'::pg_catalog.regclass;
  side_effect_table_oid oid :=
    'public."AccountDeletionSideEffect"'::pg_catalog.regclass;
  table_owner oid;
  side_effect_table_owner oid;
  side_effect_privileges text[];
BEGIN
  SELECT oid INTO runtime_oid FROM pg_catalog.pg_roles
   WHERE rolname = 'grainline_app_runtime';
  SELECT oid INTO account_deletion_oid FROM pg_catalog.pg_roles
   WHERE rolname = 'grainline_account_deletion_runtime';
  SELECT relowner INTO table_owner FROM pg_catalog.pg_class WHERE oid = table_oid;
  SELECT relowner INTO side_effect_table_owner
    FROM pg_catalog.pg_class WHERE oid = side_effect_table_oid;
  IF runtime_oid IS NULL OR account_deletion_oid IS NULL OR table_owner IS NULL
     OR side_effect_table_owner IS DISTINCT FROM table_owner
     OR current_user <> session_user
     OR table_owner IS DISTINCT FROM (
       SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user
     ) THEN
    RAISE EXCEPTION 'AdminAuditLog rollback identity drifted';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
     WHERE oid = table_oid AND relrowsecurity AND relforcerowsecurity
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = table_oid
  ) THEN
    RAISE EXCEPTION 'AdminAuditLog rollback requires exact policyless activation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
     WHERE oid = side_effect_table_oid
       AND relrowsecurity AND relforcerowsecurity
  ) THEN
    RAISE EXCEPTION
      'AccountDeletionSideEffect rollback RLS posture drifted';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.aclexplode(COALESCE(
      (SELECT relacl FROM pg_catalog.pg_class WHERE oid = table_oid),
      pg_catalog.acldefault('r', table_owner))) AS acl
     WHERE acl.grantee <> table_owner
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute AS attribute
    CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS acl
    WHERE attribute.attrelid = table_oid AND attribute.attnum > 0
      AND NOT attribute.attisdropped
  ) THEN
    RAISE EXCEPTION 'AdminAuditLog rollback ACL posture drifted';
  END IF;
  IF (
    SELECT pg_catalog.count(*)
      FROM pg_catalog.pg_policy AS policy
     WHERE policy.polrelid = side_effect_table_oid
  ) <> 3 OR (
    SELECT pg_catalog.count(*)
      FROM pg_catalog.pg_policy AS policy
     WHERE policy.polrelid = side_effect_table_oid
       AND policy.polpermissive
       AND policy.polroles = ARRAY[account_deletion_oid]::oid[]
       AND (
         (
           policy.polname =
             'AccountDeletionSideEffect_account_deletion_runtime_select'
           AND policy.polcmd = 'r'
           AND pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) = 'true'
           AND policy.polwithcheck IS NULL
         )
         OR (
           policy.polname =
             'AccountDeletionSideEffect_account_deletion_runtime_insert'
           AND policy.polcmd = 'a'
           AND policy.polqual IS NULL
           AND pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid) =
             $grainline_side_effect_insert_policy$(((status)::text = 'PENDING'::text) AND (attempts = 0) AND ("claimGeneration" = 0) AND ("claimToken" IS NULL) AND ("processingStartedAt" IS NULL) AND ("processedAt" IS NULL) AND ("lastError" IS NULL) AND ((((kind)::text = 'LOCAL_ANONYMIZE'::text) AND (("dedupKey")::text = ('account-delete:local:'::text || ("userId")::text)) AND (payload = '{}'::jsonb)) OR (((kind)::text = 'STRIPE_REJECT'::text) AND (("dedupKey")::text ~~ (('account-delete:stripe:'::text || ("userId")::text) || ':%'::text)) AND (jsonb_typeof(payload) = 'object'::text) AND (payload ?& ARRAY['stripeAccountId'::text, 'stripeAccountVersion'::text, 'stripeControllerType'::text]) AND ((payload - ARRAY['stripeAccountId'::text, 'stripeAccountVersion'::text, 'stripeControllerType'::text]) = '{}'::jsonb) AND (jsonb_typeof((payload -> 'stripeAccountId'::text)) = 'string'::text) AND (btrim((payload ->> 'stripeAccountId'::text)) <> ''::text) AND (((payload -> 'stripeAccountVersion'::text) = 'null'::jsonb) OR (jsonb_typeof((payload -> 'stripeAccountVersion'::text)) = 'string'::text)) AND (((payload -> 'stripeControllerType'::text) = 'null'::jsonb) OR (jsonb_typeof((payload -> 'stripeControllerType'::text)) = 'string'::text)))))$grainline_side_effect_insert_policy$
         )
         OR (
           policy.polname =
             'AccountDeletionSideEffect_account_deletion_runtime_delete_done'
           AND policy.polcmd = 'd'
           AND pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) =
             $grainline_side_effect_delete_policy$(((status)::text = 'DONE'::text) AND ("processedAt" IS NOT NULL) AND ("processedAt" < ((transaction_timestamp() AT TIME ZONE 'UTC'::text) - '90 days'::interval)))$grainline_side_effect_delete_policy$
           AND policy.polwithcheck IS NULL
         )
       )
  ) <> 3 THEN
    RAISE EXCEPTION
      'AccountDeletionSideEffect rollback policy posture drifted';
  END IF;
  SELECT COALESCE(
           pg_catalog.array_agg(
             DISTINCT pg_catalog.upper(acl.privilege_type)
             ORDER BY pg_catalog.upper(acl.privilege_type)
           ),
           ARRAY[]::text[]
         )
    INTO side_effect_privileges
    FROM pg_catalog.aclexplode(
      COALESCE(
        (SELECT relacl FROM pg_catalog.pg_class
          WHERE oid = side_effect_table_oid),
        pg_catalog.acldefault('r', table_owner)
      )
    ) AS acl
   WHERE acl.grantee = account_deletion_oid;
  IF side_effect_privileges IS DISTINCT FROM
       ARRAY['DELETE', 'INSERT', 'SELECT']::text[] OR EXISTS (
    SELECT 1
      FROM pg_catalog.aclexplode(
        COALESCE(
          (SELECT relacl FROM pg_catalog.pg_class
            WHERE oid = side_effect_table_oid),
          pg_catalog.acldefault('r', table_owner)
        )
      ) AS acl
     WHERE acl.grantee <> table_owner
       AND NOT (
         acl.grantee = account_deletion_oid
         AND acl.privilege_type IN ('SELECT', 'INSERT', 'DELETE')
         AND NOT acl.is_grantable
       )
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_attribute AS attribute
      CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS acl
     WHERE attribute.attrelid = side_effect_table_oid
       AND attribute.attnum > 0
       AND NOT attribute.attisdropped
  ) THEN
    RAISE EXCEPTION
      'AccountDeletionSideEffect rollback authority posture drifted';
  END IF;
  IF (
    SELECT pg_catalog.array_agg(
      trigger_state.tgname::text || ':' || trigger_state.tgenabled::text
      || ':' || trigger_state.tgtype::text || ':'
      || trigger_function.oid::pg_catalog.regprocedure::text
      ORDER BY trigger_state.tgname
    )
      FROM pg_catalog.pg_trigger AS trigger_state
      JOIN pg_catalog.pg_proc AS trigger_function
        ON trigger_function.oid = trigger_state.tgfoid
     WHERE trigger_state.tgrelid = table_oid
       AND NOT trigger_state.tgisinternal
  ) IS DISTINCT FROM ARRAY[
    'AdminAuditLog_insert_write_fence:O:7:grainline_admin_audit_insert_write_fence()'
  ]::text[] THEN
    RAISE EXCEPTION 'AdminAuditLog rollback trigger inventory drifted';
  END IF;
END
$grainline_admin_audit_rollback_preflight$;

DO $grainline_admin_audit_rollback_function_preflight$
DECLARE
  runtime_oid oid := (
    SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'grainline_app_runtime'
  );
  staff_oid oid := (
    SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'grainline_staff_read_runtime'
  );
  account_deletion_oid oid := (
    SELECT oid FROM pg_catalog.pg_roles
     WHERE rolname = 'grainline_account_deletion_runtime'
  );
  table_owner oid := (
    SELECT relowner FROM pg_catalog.pg_class
     WHERE oid = 'public."AdminAuditLog"'::pg_catalog.regclass
  );
  reviewed_function text;
  expected_source_md5 text;
  expected_security_definer boolean;
  expected_volatility "char";
  expected_parallel "char";
  expected_runtime_execute boolean;
  expected_staff_execute boolean;
  expected_account_deletion_execute boolean;
  procedure_oid oid;
BEGIN
  FOR reviewed_function, expected_source_md5, expected_security_definer,
      expected_volatility, expected_parallel, expected_runtime_execute,
      expected_staff_execute, expected_account_deletion_execute IN
    SELECT expected.identity, expected.source_md5, expected.security_definer,
           expected.volatility, expected.parallel_mode,
           expected.runtime_execute, expected.staff_execute,
           expected.account_deletion_execute
      FROM (VALUES
        ('public.grainline_account_deletion_side_effect_complete(text,bigint,uuid)', '9ccaa4d26070c023ce7ae2c800be1589', true, 'v'::"char", 'u'::"char", false, false, true),
        ('public.grainline_admin_audit_account_deletion_candidates(text,bigint,uuid,text[],text[],text,integer)', '26f38d75f6935ea3018060603c029689', true, 'v'::"char", 'u'::"char", true, false, false),
        ('public.grainline_admin_audit_account_deletion_redaction_plans_enqueue(text,bigint,uuid,text[],text[],jsonb)', 'dc3be2801a8996f2554f49c113dabce5', true, 'v'::"char", 'u'::"char", true, false, false),
        ('public.grainline_admin_audit_account_deletion_redaction_apply(text,bigint,uuid,text)', '11fab73e050d7a6be87be3c55ae81eab', true, 'v'::"char", 'u'::"char", false, false, true),
        ('public.grainline_admin_audit_redaction_json_transition_safe(jsonb,jsonb)', '713fbf383f41222cdcfd9aae3d51a1bb', false, 'i'::"char", 's'::"char", false, false, false)
      ) AS expected(
        identity, source_md5, security_definer, volatility, parallel_mode,
        runtime_execute, staff_execute, account_deletion_execute
      )
  LOOP
    procedure_oid := pg_catalog.to_regprocedure(reviewed_function);
    IF procedure_oid IS NULL OR NOT EXISTS (
      SELECT 1
        FROM pg_catalog.pg_proc AS procedure
       WHERE procedure.oid = procedure_oid
         AND procedure.proowner = table_owner
         AND procedure.prokind = 'f'
         AND procedure.prosecdef = expected_security_definer
         AND procedure.provolatile = expected_volatility
         AND procedure.proparallel = expected_parallel
         AND procedure.proconfig = ARRAY['search_path=pg_catalog']::text[]
         AND pg_catalog.md5(procedure.prosrc) = expected_source_md5
         AND pg_catalog.has_function_privilege(
               runtime_oid, procedure.oid, 'EXECUTE'
             ) IS NOT DISTINCT FROM expected_runtime_execute
         AND pg_catalog.has_function_privilege(
               staff_oid, procedure.oid, 'EXECUTE'
             ) IS NOT DISTINCT FROM expected_staff_execute
         AND pg_catalog.has_function_privilege(
               account_deletion_oid, procedure.oid, 'EXECUTE'
             ) IS NOT DISTINCT FROM expected_account_deletion_execute
         AND NOT pg_catalog.has_function_privilege(0, procedure.oid, 'EXECUTE')
         AND NOT EXISTS (
           SELECT 1
             FROM pg_catalog.aclexplode(
               COALESCE(
                 procedure.proacl,
                 pg_catalog.acldefault('f', procedure.proowner)
               )
             ) AS acl
            WHERE acl.privilege_type = 'EXECUTE'
              AND acl.grantee <> procedure.proowner
              AND (
                acl.is_grantable
                OR NOT (
                  (acl.grantee = runtime_oid AND expected_runtime_execute)
                  OR (acl.grantee = staff_oid AND expected_staff_execute)
                  OR (
                    acl.grantee = account_deletion_oid
                    AND expected_account_deletion_execute
                  )
                )
              )
         )
    ) THEN
      RAISE EXCEPTION
        'AdminAuditLog rollback function posture drifted: %',
        reviewed_function;
    END IF;
  END LOOP;
END
$grainline_admin_audit_rollback_function_preflight$;

DROP POLICY "AccountDeletionSideEffect_account_deletion_runtime_select"
  ON public."AccountDeletionSideEffect";
DROP POLICY "AccountDeletionSideEffect_account_deletion_runtime_insert"
  ON public."AccountDeletionSideEffect";
DROP POLICY "AccountDeletionSideEffect_account_deletion_runtime_delete_done"
  ON public."AccountDeletionSideEffect";

CREATE POLICY "AccountDeletionSideEffect_account_deletion_runtime_all"
  ON public."AccountDeletionSideEffect"
  FOR ALL
  TO grainline_account_deletion_runtime
  USING (true)
  WITH CHECK (true);

REVOKE ALL ON TABLE public."AccountDeletionSideEffect"
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime,
    grainline_account_deletion_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public."AccountDeletionSideEffect"
  TO grainline_account_deletion_runtime;

CREATE OR REPLACE FUNCTION public.grainline_account_deletion_side_effect_complete(
  p_side_effect_id text,
  p_claim_generation bigint,
  p_claim_token uuid
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_account_deletion_side_effect_complete$
DECLARE
  source_effect public."AccountDeletionSideEffect"%ROWTYPE;
  source_now timestamp(3) without time zone :=
    pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';
BEGIN
  IF p_side_effect_id IS NULL
     OR pg_catalog.btrim(p_side_effect_id) = ''
     OR pg_catalog.char_length(p_side_effect_id) > 191
     OR p_claim_generation IS NULL
     OR p_claim_generation < 1
     OR p_claim_token IS NULL THEN
    RAISE EXCEPTION 'Account deletion completion claim is invalid'
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public."AccountDeletionSideEffect" AS effect
     SET status = 'DONE',
         "processingStartedAt" = NULL,
         "processedAt" = source_now,
         "nextAttemptAt" = NULL,
         "lastError" = NULL,
         payload = '{}'::jsonb,
         "updatedAt" = source_now
   WHERE effect.id = p_side_effect_id
     AND effect.status = 'PROCESSING'
     AND effect."claimGeneration" = p_claim_generation
     AND effect."claimToken" = p_claim_token
  RETURNING effect.* INTO source_effect;

  IF FOUND THEN
    RETURN 'completed';
  END IF;

  SELECT effect.*
    INTO source_effect
    FROM public."AccountDeletionSideEffect" AS effect
   WHERE effect.id = p_side_effect_id;

  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  IF source_effect.status = 'DONE'
     AND source_effect."claimGeneration" = p_claim_generation
     AND source_effect."claimToken" = p_claim_token THEN
    RETURN 'already_completed';
  END IF;
  RETURN 'superseded';
END
$grainline_account_deletion_side_effect_complete$;

CREATE OR REPLACE FUNCTION public.grainline_admin_audit_account_deletion_candidates(
  p_side_effect_id text,
  p_claim_generation bigint,
  p_claim_token uuid,
  p_target_ids text[],
  p_reference_values text[],
  p_after_id text,
  p_limit integer
)
RETURNS TABLE (
  id text,
  metadata jsonb,
  reason text,
  "metadataSha256" text,
  "reasonSha256" text
)
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_admin_audit_account_deletion_candidates$
DECLARE
  actor_id text := NULLIF(pg_catalog.current_setting('app.user_id', true), '');
  claimed_user_id text;
BEGIN
  IF SESSION_USER <> 'grainline_app_runtime'
     OR p_side_effect_id IS NULL
     OR p_side_effect_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_claim_generation IS NULL
     OR p_claim_generation < 1
     OR p_claim_token IS NULL
     OR p_target_ids IS NULL
     OR pg_catalog.cardinality(p_target_ids) NOT BETWEEN 1 AND 16
     OR EXISTS (
       SELECT 1 FROM pg_catalog.unnest(p_target_ids) AS value
        WHERE value IS NULL OR pg_catalog.char_length(value) NOT BETWEEN 1 AND 255
     )
     OR p_reference_values IS NULL
     OR pg_catalog.cardinality(p_reference_values) NOT BETWEEN 1 AND 16
     OR EXISTS (
       SELECT 1 FROM pg_catalog.unnest(p_reference_values) AS value
        WHERE value IS NULL OR pg_catalog.char_length(value) NOT BETWEEN 1 AND 255
     )
     OR (p_after_id IS NOT NULL AND p_after_id !~ '^[A-Za-z0-9._:-]{1,191}$')
     OR p_limit IS NULL
     OR p_limit < 1
     OR p_limit > 500 THEN
    RAISE EXCEPTION 'Admin audit account-deletion candidate context is invalid'
      USING ERRCODE = '42501';
  END IF;

  claimed_user_id := public.grainline_account_deletion_claim_user(
    p_side_effect_id,
    p_claim_generation,
    p_claim_token
  );
  IF actor_id IS NULL
     OR actor_id <> claimed_user_id
     OR NOT (claimed_user_id = ANY(p_target_ids))
     OR NOT (claimed_user_id = ANY(p_reference_values)) THEN
    RAISE EXCEPTION 'Admin audit account-deletion candidate actor is invalid'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT audit.id::text,
         audit.metadata,
         audit.reason::text,
         pg_catalog.encode(
           pg_catalog.sha256(
             pg_catalog.convert_to(audit.metadata::text, 'UTF8')
           ),
           'hex'
         ),
         pg_catalog.encode(
           pg_catalog.sha256(
             pg_catalog.convert_to(
               pg_catalog.jsonb_build_object('reason', audit.reason)::text,
               'UTF8'
             )
           ),
           'hex'
         )
    FROM public."AdminAuditLog" AS audit
   WHERE (p_after_id IS NULL OR audit.id > p_after_id)
     AND (
       audit."adminId" = claimed_user_id
       OR audit."targetId" = ANY(p_target_ids)
       OR EXISTS (
         SELECT 1
           FROM pg_catalog.unnest(p_reference_values) AS reference_value
          WHERE pg_catalog.jsonb_path_exists(
            audit.metadata,
            '$.** ? (@ == $account_reference)'::pg_catalog.jsonpath,
            pg_catalog.jsonb_build_object(
              'account_reference',
              pg_catalog.to_jsonb(reference_value)
            ),
            true
          )
       )
     )
   ORDER BY audit.id ASC
   LIMIT p_limit;
END;
$grainline_admin_audit_account_deletion_candidates$;

CREATE OR REPLACE FUNCTION public.grainline_admin_audit_account_deletion_redaction_plans_enqueue(
  p_side_effect_id text,
  p_claim_generation bigint,
  p_claim_token uuid,
  p_target_ids text[],
  p_reference_values text[],
  p_plans jsonb
)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_admin_audit_account_deletion_redaction_plans_enqueue$
DECLARE
  actor_id text := NULLIF(pg_catalog.current_setting('app.user_id', true), '');
  claimed_user_id text;
  plan_count integer;
  distinct_plan_count integer;
  source_now timestamp(3) without time zone :=
    (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3);
BEGIN
  IF SESSION_USER <> 'grainline_app_runtime'
     OR p_side_effect_id IS NULL
     OR p_side_effect_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_claim_generation IS NULL
     OR p_claim_generation < 1
     OR p_claim_token IS NULL
     OR p_target_ids IS NULL
     OR pg_catalog.cardinality(p_target_ids) NOT BETWEEN 1 AND 16
     OR EXISTS (
       SELECT 1 FROM pg_catalog.unnest(p_target_ids) AS value
        WHERE value IS NULL OR pg_catalog.char_length(value) NOT BETWEEN 1 AND 255
     )
     OR p_reference_values IS NULL
     OR pg_catalog.cardinality(p_reference_values) NOT BETWEEN 1 AND 16
     OR EXISTS (
       SELECT 1 FROM pg_catalog.unnest(p_reference_values) AS value
        WHERE value IS NULL OR pg_catalog.char_length(value) NOT BETWEEN 1 AND 255
     )
     OR p_plans IS NULL
     OR pg_catalog.jsonb_typeof(p_plans) <> 'array'
     OR pg_catalog.jsonb_array_length(p_plans) NOT BETWEEN 1 AND 16
     OR pg_catalog.octet_length(p_plans::text) > 16000000 THEN
    RAISE EXCEPTION 'Admin audit account-deletion redaction plans are invalid'
      USING ERRCODE = '22023';
  END IF;

  claimed_user_id := public.grainline_account_deletion_claim_user(
    p_side_effect_id,
    p_claim_generation,
    p_claim_token
  );
  IF actor_id IS NULL
     OR actor_id <> claimed_user_id
     OR NOT (claimed_user_id = ANY(p_target_ids))
     OR NOT (claimed_user_id = ANY(p_reference_values)) THEN
    RAISE EXCEPTION 'Admin audit account-deletion redaction-plan actor is invalid'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_plans) AS supplied(plan)
     WHERE pg_catalog.jsonb_typeof(supplied.plan) <> 'object'
  ) THEN
    RAISE EXCEPTION 'Admin audit account-deletion redaction plan must be an object'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_plans) AS supplied(plan)
      CROSS JOIN LATERAL pg_catalog.jsonb_object_keys(supplied.plan) AS field(key)
     WHERE field.key NOT IN (
       'logId', 'planVersion', 'expectedMetadataSha256',
       'expectedReasonSha256', 'metadataPatches', 'reasonPatches'
     )
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_plans) AS supplied(plan)
     WHERE supplied.plan->>'logId' !~ '^[A-Za-z0-9._:-]{1,191}$'
        OR pg_catalog.jsonb_typeof(supplied.plan->'planVersion') <> 'number'
        OR supplied.plan->>'planVersion' <> '3'
        OR supplied.plan->>'expectedMetadataSha256' !~ '^[0-9a-f]{64}$'
        OR supplied.plan->>'expectedReasonSha256' !~ '^[0-9a-f]{64}$'
        OR (
          NOT (supplied.plan ? 'metadataPatches')
          AND NOT (supplied.plan ? 'reasonPatches')
        )
        OR (
          supplied.plan ? 'metadataPatches'
          AND (
            pg_catalog.jsonb_typeof(supplied.plan->'metadataPatches') <> 'array'
            OR pg_catalog.jsonb_array_length(supplied.plan->'metadataPatches')
                 NOT BETWEEN 1 AND 1024
          )
        )
        OR (
          supplied.plan ? 'reasonPatches'
          AND (
            pg_catalog.jsonb_typeof(supplied.plan->'reasonPatches') <> 'array'
            OR pg_catalog.jsonb_array_length(supplied.plan->'reasonPatches')
                 NOT BETWEEN 1 AND 128
          )
        )
        OR pg_catalog.octet_length(supplied.plan::text) > 1000000
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_plans) AS supplied(plan)
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
        COALESCE(supplied.plan->'metadataPatches', '[]'::jsonb)
      ) AS patch(value)
     WHERE pg_catalog.jsonb_typeof(patch.value) <> 'object'
        OR NOT (patch.value ? 'path')
        OR NOT (patch.value ? 'value')
        OR pg_catalog.jsonb_typeof(patch.value->'path') <> 'array'
        OR pg_catalog.jsonb_array_length(patch.value->'path') > 32
        OR EXISTS (
          SELECT 1
            FROM pg_catalog.jsonb_array_elements(patch.value->'path') AS part(value)
           WHERE pg_catalog.jsonb_typeof(part.value) <> 'string'
              OR pg_catalog.char_length(part.value #>> '{}') NOT BETWEEN 1 AND 255
        )
        OR EXISTS (
          SELECT 1
            FROM pg_catalog.jsonb_object_keys(patch.value) AS patch_field(key)
           WHERE patch_field.key NOT IN ('path', 'value')
        )
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_plans) AS supplied(plan)
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
        COALESCE(supplied.plan->'reasonPatches', '[]'::jsonb)
      ) AS patch(value)
     WHERE pg_catalog.jsonb_typeof(patch.value) <> 'object'
        OR patch.value->>'expectedSha256' !~ '^[0-9a-f]{64}$'
        OR pg_catalog.jsonb_typeof(patch.value->'length') <> 'number'
        OR (patch.value->>'length')::integer NOT BETWEEN 1 AND 1000
        OR pg_catalog.jsonb_typeof(patch.value->'replacement') <> 'string'
        OR pg_catalog.char_length(patch.value->>'replacement') NOT BETWEEN 1 AND 1000
        OR EXISTS (
          SELECT 1
            FROM pg_catalog.jsonb_object_keys(patch.value) AS patch_field(key)
           WHERE patch_field.key NOT IN ('expectedSha256', 'length', 'replacement')
        )
  ) THEN
    RAISE EXCEPTION 'Admin audit account-deletion redaction plan shape is invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.count(*)::integer,
         pg_catalog.count(DISTINCT supplied.plan->>'logId')::integer
    INTO plan_count, distinct_plan_count
    FROM pg_catalog.jsonb_array_elements(p_plans) AS supplied(plan);
  IF plan_count <> distinct_plan_count THEN
    RAISE EXCEPTION 'Admin audit account-deletion redaction plan ids are duplicated'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_plans) AS supplied(plan)
      LEFT JOIN public."AdminAuditLog" AS audit
        ON audit.id = supplied.plan->>'logId'
     WHERE audit.id IS NULL
        OR NOT (
          audit."adminId" = claimed_user_id
          OR audit."targetId" = ANY(p_target_ids)
          OR EXISTS (
            SELECT 1
              FROM pg_catalog.unnest(p_reference_values) AS reference_value
             WHERE pg_catalog.jsonb_path_exists(
               audit.metadata,
               '$.** ? (@ == $account_reference)'::pg_catalog.jsonpath,
               pg_catalog.jsonb_build_object(
                 'account_reference',
                 pg_catalog.to_jsonb(reference_value)
               ),
               true
             )
          )
        )
        OR supplied.plan->>'expectedMetadataSha256' <> pg_catalog.encode(
          pg_catalog.sha256(pg_catalog.convert_to(audit.metadata::text, 'UTF8')),
          'hex'
        )
        OR supplied.plan->>'expectedReasonSha256' <> pg_catalog.encode(
          pg_catalog.sha256(
            pg_catalog.convert_to(
              pg_catalog.jsonb_build_object('reason', audit.reason)::text,
              'UTF8'
            )
          ),
          'hex'
        )
  ) THEN
    RAISE EXCEPTION 'Admin audit account-deletion redaction plan source changed'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public."AccountDeletionSideEffect" (
    id, "userId", kind, "dedupKey", payload, status, attempts,
    "claimGeneration", "createdAt", "updatedAt"
  )
  SELECT pg_catalog.gen_random_uuid()::text,
         claimed_user_id,
         'AUDIT_REDACT',
         'account-delete:audit:' || claimed_user_id || ':' ||
           (supplied.plan->>'logId'),
         supplied.plan,
         'PENDING',
         0,
         0,
         source_now,
         source_now
    FROM pg_catalog.jsonb_array_elements(p_plans) AS supplied(plan)
  ON CONFLICT ("dedupKey") DO NOTHING;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_plans) AS supplied(plan)
      LEFT JOIN public."AccountDeletionSideEffect" AS effect
        ON effect."dedupKey" =
          'account-delete:audit:' || claimed_user_id || ':' ||
            (supplied.plan->>'logId')
     WHERE effect.id IS NULL
        OR effect."userId" <> claimed_user_id
        OR effect.kind <> 'AUDIT_REDACT'
        OR effect.payload IS DISTINCT FROM supplied.plan
  ) THEN
    RAISE EXCEPTION 'Admin audit account-deletion redaction plan was not retained'
      USING ERRCODE = '55000';
  END IF;

  RETURN plan_count;
END;
$grainline_admin_audit_account_deletion_redaction_plans_enqueue$;

CREATE OR REPLACE FUNCTION public.grainline_admin_audit_account_deletion_redaction_apply(
  p_side_effect_id text,
  p_claim_generation bigint,
  p_claim_token uuid,
  p_log_id text
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_admin_audit_account_deletion_redaction_apply$
DECLARE
  source_effect public."AccountDeletionSideEffect"%ROWTYPE;
  current_metadata jsonb;
  current_reason text;
  next_metadata jsonb;
  next_reason text;
  update_metadata boolean;
  update_reason boolean;
  patch record;
  patch_path text[];
  reason_patch record;
  search_position integer;
  patch_length integer;
  patch_replacement text;
  candidate_segment text;
  source_now timestamp(3) without time zone :=
    (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3);
BEGIN
  IF SESSION_USER <> 'grainline_account_deletion_runtime'
     OR p_side_effect_id IS NULL
     OR p_side_effect_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_claim_generation IS NULL
     OR p_claim_generation < 1
     OR p_claim_token IS NULL
     OR p_log_id IS NULL
     OR p_log_id !~ '^[A-Za-z0-9._:-]{1,191}$' THEN
    RAISE EXCEPTION 'Admin audit account-deletion redaction input is invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT effect.*
    INTO source_effect
    FROM public."AccountDeletionSideEffect" AS effect
   WHERE effect.id = p_side_effect_id
     AND effect.status = 'PROCESSING'
     AND effect.kind = 'AUDIT_REDACT'
     AND effect."dedupKey" = 'account-delete:audit:' || effect."userId" || ':' || p_log_id
     AND effect."claimGeneration" = p_claim_generation
     AND effect."claimToken" = p_claim_token
     AND effect.payload->>'logId' = p_log_id
     AND pg_catalog.jsonb_typeof(effect.payload->'planVersion') = 'number'
     AND effect.payload->>'planVersion' = '3'
     AND effect.payload->>'expectedMetadataSha256' ~ '^[0-9a-f]{64}$'
     AND effect.payload->>'expectedReasonSha256' ~ '^[0-9a-f]{64}$'
     AND NOT (effect.payload ? 'sensitiveValues')
     AND (
       pg_catalog.jsonb_typeof(effect.payload->'metadataPatches') = 'array'
       OR pg_catalog.jsonb_typeof(effect.payload->'reasonPatches') = 'array'
     )
     AND (
       NOT (effect.payload ? 'metadataPatches')
       OR (
         pg_catalog.jsonb_typeof(effect.payload->'metadataPatches') = 'array'
         AND pg_catalog.jsonb_array_length(effect.payload->'metadataPatches')
               BETWEEN 1 AND 1024
         AND pg_catalog.octet_length(
           (effect.payload->'metadataPatches')::text
         ) <= 1000000
       )
     )
     AND (
       NOT (effect.payload ? 'reasonPatches')
       OR (
         pg_catalog.jsonb_typeof(effect.payload->'reasonPatches') = 'array'
         AND pg_catalog.jsonb_array_length(effect.payload->'reasonPatches')
               BETWEEN 1 AND 128
         AND pg_catalog.octet_length(
           (effect.payload->'reasonPatches')::text
         ) <= 1000000
       )
     )
     AND pg_catalog.octet_length(effect.payload::text) <= 1000000
   FOR UPDATE;
  IF NOT FOUND
     OR NOT EXISTS (
       SELECT 1 FROM public."User" AS deleted_user
        WHERE deleted_user.id = source_effect."userId"
          AND deleted_user."deletedAt" IS NOT NULL
     )
     OR NOT EXISTS (
       SELECT 1 FROM public."AdminAuditLog" AS deletion_audit
        WHERE deletion_audit."adminId" = source_effect."userId"
          AND deletion_audit.action = 'USER_ACCOUNT_DELETE'
          AND deletion_audit."targetType" = 'USER'
          AND deletion_audit."targetId" = source_effect."userId"
     ) THEN
    RAISE EXCEPTION 'Admin audit account-deletion redaction claim is not authorized'
      USING ERRCODE = '42501';
  END IF;

  SELECT audit.metadata, audit.reason::text
    INTO current_metadata, current_reason
    FROM public."AdminAuditLog" AS audit
   WHERE audit.id = p_log_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Admin audit account-deletion redaction target is missing'
      USING ERRCODE = '55000';
  END IF;

  update_metadata := source_effect.payload ? 'metadataPatches';
  update_reason := source_effect.payload ? 'reasonPatches';

  -- Metadata plans are monotonic path edits. Apply them to the current row so
  -- a completed redaction for another account is never restored by an older
  -- whole-row snapshot. Reason patches carry only a hash and character count
  -- for the sensitive fragment, so they can rebase without retaining PII.

  next_metadata := current_metadata;
  IF update_metadata THEN
    FOR patch IN
      SELECT supplied.value
        FROM pg_catalog.jsonb_array_elements(
          source_effect.payload->'metadataPatches'
        ) WITH ORDINALITY AS supplied(value, ordinality)
       ORDER BY supplied.ordinality
    LOOP
      SELECT COALESCE(pg_catalog.array_agg(path_part.value #>> '{}' ORDER BY path_part.ordinality), ARRAY[]::text[])
        INTO patch_path
        FROM pg_catalog.jsonb_array_elements(patch.value->'path')
          WITH ORDINALITY AS path_part(value, ordinality);
      IF pg_catalog.cardinality(patch_path) = 0 THEN
        next_metadata := patch.value->'value';
      ELSE
        next_metadata := pg_catalog.jsonb_set(
          next_metadata,
          patch_path,
          patch.value->'value',
          true
        );
      END IF;
    END LOOP;
  END IF;
  next_reason := current_reason;
  IF update_reason AND next_reason IS NOT NULL THEN
    FOR reason_patch IN
      SELECT supplied.value
        FROM pg_catalog.jsonb_array_elements(
          source_effect.payload->'reasonPatches'
        ) WITH ORDINALITY AS supplied(value, ordinality)
       ORDER BY supplied.ordinality
    LOOP
      patch_length := (reason_patch.value->>'length')::integer;
      patch_replacement := reason_patch.value->>'replacement';
      search_position := 1;
      WHILE search_position <= pg_catalog.char_length(next_reason) - patch_length + 1 LOOP
        candidate_segment := pg_catalog.substring(
          next_reason,
          search_position,
          patch_length
        );
        IF pg_catalog.encode(
          pg_catalog.sha256(pg_catalog.convert_to(candidate_segment, 'UTF8')),
          'hex'
        ) = reason_patch.value->>'expectedSha256' THEN
          next_reason := pg_catalog.overlay(
            next_reason,
            patch_replacement,
            search_position,
            patch_length
          );
          search_position := search_position + pg_catalog.char_length(patch_replacement);
        ELSE
          search_position := search_position + 1;
        END IF;
      END LOOP;
    END LOOP;
    next_reason := pg_catalog.substring(next_reason, 1, 1000);
  END IF;

  UPDATE public."AdminAuditLog" AS audit
     SET metadata = CASE
           WHEN update_metadata THEN next_metadata
           ELSE audit.metadata
         END,
         reason = CASE
           WHEN update_reason THEN next_reason
           ELSE audit.reason
         END
   WHERE audit.id = p_log_id;

  UPDATE public."AccountDeletionSideEffect" AS effect
     SET status = 'DONE',
         "processingStartedAt" = NULL,
         "processedAt" = source_now,
         "nextAttemptAt" = NULL,
         "lastError" = NULL,
         payload = '{}'::jsonb,
         "updatedAt" = source_now
   WHERE effect.id = p_side_effect_id
     AND effect.status = 'PROCESSING'
     AND effect."claimGeneration" = p_claim_generation
     AND effect."claimToken" = p_claim_token;

  RETURN true;
END;
$grainline_admin_audit_account_deletion_redaction_apply$;

DROP FUNCTION public.grainline_admin_audit_redaction_json_transition_safe(
  jsonb,
  jsonb
);

REVOKE ALL ON FUNCTION
  public.grainline_account_deletion_side_effect_complete(text, bigint, uuid)
FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime,
  grainline_account_deletion_runtime;
REVOKE ALL ON FUNCTION
  public.grainline_admin_audit_account_deletion_candidates(
    text, bigint, uuid, text[], text[], text, integer
  )
FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime,
  grainline_account_deletion_runtime;
REVOKE ALL ON FUNCTION
  public.grainline_admin_audit_account_deletion_redaction_plans_enqueue(
    text, bigint, uuid, text[], text[], jsonb
  )
FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime,
  grainline_account_deletion_runtime;
REVOKE ALL ON FUNCTION
  public.grainline_admin_audit_account_deletion_redaction_apply(
    text, bigint, uuid, text
  )
FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime,
  grainline_account_deletion_runtime;

GRANT EXECUTE ON FUNCTION
  public.grainline_account_deletion_side_effect_complete(text, bigint, uuid)
TO grainline_account_deletion_runtime;
GRANT EXECUTE ON FUNCTION
  public.grainline_admin_audit_account_deletion_candidates(
    text, bigint, uuid, text[], text[], text, integer
  )
TO grainline_app_runtime;
GRANT EXECUTE ON FUNCTION
  public.grainline_admin_audit_account_deletion_redaction_plans_enqueue(
    text, bigint, uuid, text[], text[], jsonb
  )
TO grainline_app_runtime;
GRANT EXECUTE ON FUNCTION
  public.grainline_admin_audit_account_deletion_redaction_apply(
    text, bigint, uuid, text
  )
TO grainline_account_deletion_runtime;

REVOKE ALL ON TABLE public."AdminAuditLog"
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime,
    grainline_account_deletion_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."AdminAuditLog"
  TO grainline_app_runtime;

ALTER TABLE public."AdminAuditLog" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public."AdminAuditLog" DISABLE ROW LEVEL SECURITY;

DO $grainline_admin_audit_rollback_postflight$
DECLARE
  runtime_oid oid;
  account_deletion_oid oid;
  table_oid oid := 'public."AdminAuditLog"'::pg_catalog.regclass;
  side_effect_table_oid oid :=
    'public."AccountDeletionSideEffect"'::pg_catalog.regclass;
  table_owner oid;
  side_effect_table_owner oid;
  existing_privileges text[];
  side_effect_privileges text[];
BEGIN
  SELECT oid INTO runtime_oid FROM pg_catalog.pg_roles
   WHERE rolname = 'grainline_app_runtime';
  SELECT oid INTO account_deletion_oid FROM pg_catalog.pg_roles
   WHERE rolname = 'grainline_account_deletion_runtime';
  SELECT relowner INTO table_owner FROM pg_catalog.pg_class WHERE oid = table_oid;
  SELECT relowner INTO side_effect_table_owner
    FROM pg_catalog.pg_class WHERE oid = side_effect_table_oid;
  IF side_effect_table_owner IS DISTINCT FROM table_owner THEN
    RAISE EXCEPTION
      'AccountDeletionSideEffect rollback owner drifted';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
     WHERE oid = table_oid AND (relrowsecurity OR relforcerowsecurity)
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = table_oid
  ) THEN
    RAISE EXCEPTION 'AdminAuditLog rollback did not restore predecessor posture';
  END IF;
  SELECT COALESCE(pg_catalog.array_agg(
      DISTINCT pg_catalog.upper(acl.privilege_type)
      ORDER BY pg_catalog.upper(acl.privilege_type)), ARRAY[]::text[])
    INTO existing_privileges
    FROM pg_catalog.aclexplode(COALESCE(
      (SELECT relacl FROM pg_catalog.pg_class WHERE oid = table_oid),
      pg_catalog.acldefault('r', table_owner))) AS acl
   WHERE acl.grantee = runtime_oid;
  IF existing_privileges IS DISTINCT FROM
       ARRAY['DELETE','INSERT','SELECT','UPDATE']::text[] OR EXISTS (
    SELECT 1 FROM pg_catalog.aclexplode(COALESCE(
      (SELECT relacl FROM pg_catalog.pg_class WHERE oid = table_oid),
      pg_catalog.acldefault('r', table_owner))) AS acl
     WHERE acl.grantee = runtime_oid
       AND acl.is_grantable
  ) THEN
    RAISE EXCEPTION 'AdminAuditLog rollback did not restore predecessor grants';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.aclexplode(COALESCE(
      (SELECT relacl FROM pg_catalog.pg_class WHERE oid = table_oid),
      pg_catalog.acldefault('r', table_owner))) AS acl
     WHERE acl.grantee NOT IN (table_owner, runtime_oid)
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute AS attribute
    CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS acl
    WHERE attribute.attrelid = table_oid AND attribute.attnum > 0
      AND NOT attribute.attisdropped
  ) THEN
    RAISE EXCEPTION 'AdminAuditLog rollback left unexpected authority';
  END IF;
  IF (
    SELECT relrowsecurity AND relforcerowsecurity
      FROM pg_catalog.pg_class
     WHERE oid = side_effect_table_oid
  ) IS DISTINCT FROM true OR (
    SELECT pg_catalog.count(*)
      FROM pg_catalog.pg_policy AS policy
     WHERE policy.polrelid = side_effect_table_oid
       AND policy.polname =
           'AccountDeletionSideEffect_account_deletion_runtime_all'
       AND policy.polcmd = '*'
       AND policy.polpermissive
       AND policy.polroles = ARRAY[account_deletion_oid]::oid[]
       AND pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) = 'true'
       AND pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid) = 'true'
  ) <> 1 OR (
    SELECT pg_catalog.count(*)
      FROM pg_catalog.pg_policy AS policy
     WHERE policy.polrelid = side_effect_table_oid
  ) <> 1 THEN
    RAISE EXCEPTION
      'AccountDeletionSideEffect rollback did not restore predecessor policy';
  END IF;
  SELECT COALESCE(
           pg_catalog.array_agg(
             DISTINCT pg_catalog.upper(acl.privilege_type)
             ORDER BY pg_catalog.upper(acl.privilege_type)
           ),
           ARRAY[]::text[]
         )
    INTO side_effect_privileges
    FROM pg_catalog.aclexplode(
      COALESCE(
        (SELECT relacl FROM pg_catalog.pg_class
          WHERE oid = side_effect_table_oid),
        pg_catalog.acldefault('r', table_owner)
      )
    ) AS acl
   WHERE acl.grantee = account_deletion_oid;
  IF side_effect_privileges IS DISTINCT FROM
       ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']::text[] OR EXISTS (
    SELECT 1
      FROM pg_catalog.aclexplode(
        COALESCE(
          (SELECT relacl FROM pg_catalog.pg_class
            WHERE oid = side_effect_table_oid),
          pg_catalog.acldefault('r', table_owner)
        )
      ) AS acl
     WHERE acl.grantee <> table_owner
       AND NOT (
         acl.grantee = account_deletion_oid
         AND acl.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
         AND NOT acl.is_grantable
       )
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_attribute AS attribute
      CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS acl
     WHERE attribute.attrelid = side_effect_table_oid
       AND attribute.attnum > 0
       AND NOT attribute.attisdropped
  ) THEN
    RAISE EXCEPTION
      'AccountDeletionSideEffect rollback did not restore predecessor grants';
  END IF;
END
$grainline_admin_audit_rollback_postflight$;

DO $grainline_admin_audit_rollback_function_postflight$
DECLARE
  runtime_oid oid := (
    SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'grainline_app_runtime'
  );
  staff_oid oid := (
    SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'grainline_staff_read_runtime'
  );
  account_deletion_oid oid := (
    SELECT oid FROM pg_catalog.pg_roles
     WHERE rolname = 'grainline_account_deletion_runtime'
  );
  table_owner oid := (
    SELECT relowner FROM pg_catalog.pg_class
     WHERE oid = 'public."AdminAuditLog"'::pg_catalog.regclass
  );
  reviewed_function text;
  expected_source_md5 text;
  expected_runtime_execute boolean;
  expected_account_deletion_execute boolean;
  procedure_oid oid;
BEGIN
  IF pg_catalog.to_regprocedure(
       'public.grainline_admin_audit_redaction_json_transition_safe(jsonb,jsonb)'
     ) IS NOT NULL THEN
    RAISE EXCEPTION
      'AdminAuditLog rollback retained the activation-only JSON helper';
  END IF;

  FOR reviewed_function, expected_source_md5, expected_runtime_execute,
      expected_account_deletion_execute IN
    SELECT expected.identity, expected.source_md5,
           expected.runtime_execute, expected.account_deletion_execute
      FROM (VALUES
        ('public.grainline_account_deletion_side_effect_complete(text,bigint,uuid)', '3eda6245a674db0862eae89bbd2ea63a', false, true),
        ('public.grainline_admin_audit_account_deletion_candidates(text,bigint,uuid,text[],text[],text,integer)', 'cf296b4be263c7c4401b772ac2eefa27', true, false),
        ('public.grainline_admin_audit_account_deletion_redaction_plans_enqueue(text,bigint,uuid,text[],text[],jsonb)', 'aa23e82358410a83bcec6934e91c225f', true, false),
        ('public.grainline_admin_audit_account_deletion_redaction_apply(text,bigint,uuid,text)', '03e3bd3b6492fd92ac5cb185cdd8c140', false, true)
      ) AS expected(
        identity, source_md5, runtime_execute, account_deletion_execute
      )
  LOOP
    procedure_oid := pg_catalog.to_regprocedure(reviewed_function);
    IF procedure_oid IS NULL OR NOT EXISTS (
      SELECT 1
        FROM pg_catalog.pg_proc AS procedure
       WHERE procedure.oid = procedure_oid
         AND procedure.proowner = table_owner
         AND procedure.prokind = 'f'
         AND procedure.prosecdef
         AND procedure.provolatile = 'v'::"char"
         AND procedure.proparallel = 'u'::"char"
         AND procedure.proconfig = ARRAY['search_path=pg_catalog']::text[]
         AND pg_catalog.md5(procedure.prosrc) = expected_source_md5
         AND pg_catalog.has_function_privilege(
               runtime_oid, procedure.oid, 'EXECUTE'
             ) IS NOT DISTINCT FROM expected_runtime_execute
         AND NOT pg_catalog.has_function_privilege(
               staff_oid, procedure.oid, 'EXECUTE'
             )
         AND pg_catalog.has_function_privilege(
               account_deletion_oid, procedure.oid, 'EXECUTE'
             ) IS NOT DISTINCT FROM expected_account_deletion_execute
         AND NOT pg_catalog.has_function_privilege(0, procedure.oid, 'EXECUTE')
         AND NOT EXISTS (
           SELECT 1
             FROM pg_catalog.aclexplode(
               COALESCE(
                 procedure.proacl,
                 pg_catalog.acldefault('f', procedure.proowner)
               )
             ) AS acl
            WHERE acl.privilege_type = 'EXECUTE'
              AND acl.grantee <> procedure.proowner
              AND (
                acl.is_grantable
                OR NOT (
                  (acl.grantee = runtime_oid AND expected_runtime_execute)
                  OR (
                    acl.grantee = account_deletion_oid
                    AND expected_account_deletion_execute
                  )
                )
              )
         )
    ) THEN
      RAISE EXCEPTION
        'AdminAuditLog rollback predecessor function posture drifted: %',
        reviewed_function;
    END IF;
  END LOOP;
END
$grainline_admin_audit_rollback_function_postflight$;

COMMIT;

-- Keep the successfully applied Prisma ledger row intact: Prisma's rollback
-- resolution accepts failed migrations only and cannot rewrite this completed
-- row. Re-activation requires a new reviewed forward migration with a new name.
