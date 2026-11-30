BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

SELECT pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtextextended('grainline.admin-audit-log.rls.activation', 0)
);

LOCK TABLE public."AdminAuditLog", public."AccountDeletionSideEffect"
  IN ACCESS EXCLUSIVE MODE;

DO $grainline_admin_audit_rls_preflight$
DECLARE
  runtime_oid oid;
  staff_oid oid;
  account_deletion_oid oid;
  table_oid oid;
  side_effect_table_oid oid;
  table_owner oid;
  current_role_oid oid;
  reviewed_function text;
  expected_source_md5 text;
  expected_volatility "char";
  expected_runtime_execute boolean;
  expected_staff_execute boolean;
  expected_account_deletion_execute boolean;
  existing_privileges text[];
BEGIN
  SELECT oid INTO runtime_oid FROM pg_catalog.pg_roles
   WHERE rolname = 'grainline_app_runtime';
  SELECT oid INTO staff_oid FROM pg_catalog.pg_roles
   WHERE rolname = 'grainline_staff_read_runtime';
  SELECT oid INTO account_deletion_oid FROM pg_catalog.pg_roles
   WHERE rolname = 'grainline_account_deletion_runtime';
  IF runtime_oid IS NULL OR staff_oid IS NULL OR account_deletion_oid IS NULL THEN
    RAISE EXCEPTION 'AdminAuditLog runtime roles are missing';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
     WHERE oid IN (runtime_oid, staff_oid, account_deletion_oid)
       AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit
            OR rolreplication OR rolbypassrls)
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_auth_members
     WHERE member IN (runtime_oid, staff_oid, account_deletion_oid)
  ) THEN
    RAISE EXCEPTION 'AdminAuditLog runtime role posture is unsafe';
  END IF;

  SELECT relation.oid, relation.relowner INTO table_oid, table_owner
    FROM pg_catalog.pg_class AS relation
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = relation.relnamespace
   WHERE namespace.nspname = 'public'
     AND relation.relname = 'AdminAuditLog'
     AND relation.relkind = 'r';
  SELECT oid INTO current_role_oid FROM pg_catalog.pg_roles
   WHERE rolname = current_user;
  SELECT relation.oid INTO side_effect_table_oid
    FROM pg_catalog.pg_class AS relation
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = relation.relnamespace
   WHERE namespace.nspname = 'public'
     AND relation.relname = 'AccountDeletionSideEffect'
     AND relation.relkind = 'r'
     AND relation.relowner = table_owner;
  IF table_oid IS NULL OR side_effect_table_oid IS NULL
     OR table_owner IS DISTINCT FROM current_role_oid
     OR current_user <> session_user
     OR table_owner IN (runtime_oid, staff_oid, account_deletion_oid) THEN
    RAISE EXCEPTION 'AdminAuditLog activation must run as the non-runtime table owner';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles AS owner_role
     WHERE owner_role.oid = table_owner
       AND (owner_role.rolsuper OR owner_role.rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'AdminAuditLog owner must bypass RLS';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_class AS relation
     WHERE relation.oid = side_effect_table_oid
       AND relation.relowner = table_owner
       AND relation.relrowsecurity
       AND relation.relforcerowsecurity
  ) OR (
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
    RAISE EXCEPTION 'AccountDeletionSideEffect predecessor policy drifted';
  END IF;
  IF pg_catalog.has_table_privilege(
    'grainline_app_runtime', side_effect_table_oid,
    'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'
  ) OR NOT pg_catalog.has_table_privilege(
    'grainline_account_deletion_runtime', side_effect_table_oid,
    'SELECT,INSERT,UPDATE,DELETE'
  ) OR pg_catalog.has_table_privilege(
    'grainline_account_deletion_runtime', side_effect_table_oid,
    'TRUNCATE,REFERENCES,TRIGGER'
  ) OR EXISTS (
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
    RAISE EXCEPTION 'AccountDeletionSideEffect predecessor authority drifted';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
     WHERE oid = table_oid AND (relrowsecurity OR relforcerowsecurity)
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = table_oid
  ) THEN
    RAISE EXCEPTION 'AdminAuditLog predecessor RLS posture drifted';
  END IF;

  IF (
    SELECT pg_catalog.array_agg(
      attribute.attname::text || ':'
      || pg_catalog.format_type(attribute.atttypid, attribute.atttypmod)
      || ':' || attribute.attnotnull::text
      ORDER BY attribute.attnum
    )
      FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = table_oid
       AND attribute.attnum > 0 AND NOT attribute.attisdropped
  ) IS DISTINCT FROM ARRAY[
    'id:text:true',
    'adminId:text:true',
    'action:character varying(100):true',
    'targetType:character varying(100):true',
    'targetId:character varying(255):true',
    'reason:character varying(1000):false',
    'metadata:jsonb:true',
    'undone:boolean:true',
    'undoneAt:timestamp(3) without time zone:false',
    'undoneBy:character varying(255):false',
    'undoneReason:character varying(1000):false',
    'createdAt:timestamp(3) without time zone:true'
  ]::text[] THEN
    RAISE EXCEPTION 'AdminAuditLog columns drifted';
  END IF;
  IF (
    SELECT pg_catalog.array_agg(
      constraint_state.conname::text || ':' || constraint_state.contype::text
      || ':' || pg_catalog.pg_get_constraintdef(constraint_state.oid, true)
      ORDER BY constraint_state.conname
    )
      FROM pg_catalog.pg_constraint AS constraint_state
     WHERE constraint_state.conrelid = table_oid
       AND constraint_state.convalidated
  ) IS DISTINCT FROM ARRAY[
    'AdminAuditLog_adminId_fkey:f:FOREIGN KEY ("adminId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE RESTRICT',
    'AdminAuditLog_pkey:p:PRIMARY KEY (id)'
  ]::text[] THEN
    RAISE EXCEPTION 'AdminAuditLog constraints drifted';
  END IF;
  IF (
    SELECT pg_catalog.array_agg(
      index_relation.relname::text || ':' || index_state.indisprimary::text
      || ':' || index_state.indisunique::text || ':'
      || pg_catalog.pg_get_indexdef(index_state.indexrelid)
      ORDER BY index_relation.relname
    )
      FROM pg_catalog.pg_index AS index_state
      JOIN pg_catalog.pg_class AS index_relation
        ON index_relation.oid = index_state.indexrelid
     WHERE index_state.indrelid = table_oid
       AND index_state.indisvalid AND index_state.indisready
       AND NOT index_state.indisexclusion
       AND index_state.indpred IS NULL AND index_state.indexprs IS NULL
  ) IS DISTINCT FROM ARRAY[
    'AdminAuditLog_action_createdAt_id_idx:false:false:CREATE INDEX "AdminAuditLog_action_createdAt_id_idx" ON public."AdminAuditLog" USING btree (action, "createdAt" DESC, id DESC)',
    'AdminAuditLog_adminId_idx:false:false:CREATE INDEX "AdminAuditLog_adminId_idx" ON public."AdminAuditLog" USING btree ("adminId")',
    'AdminAuditLog_createdAt_id_idx:false:false:CREATE INDEX "AdminAuditLog_createdAt_id_idx" ON public."AdminAuditLog" USING btree ("createdAt" DESC, id DESC)',
    'AdminAuditLog_createdAt_idx:false:false:CREATE INDEX "AdminAuditLog_createdAt_idx" ON public."AdminAuditLog" USING btree ("createdAt")',
    'AdminAuditLog_pkey:true:true:CREATE UNIQUE INDEX "AdminAuditLog_pkey" ON public."AdminAuditLog" USING btree (id)',
    'AdminAuditLog_targetType_targetId_idx:false:false:CREATE INDEX "AdminAuditLog_targetType_targetId_idx" ON public."AdminAuditLog" USING btree ("targetType", "targetId")',
    'AdminAuditLog_undone_idx:false:false:CREATE INDEX "AdminAuditLog_undone_idx" ON public."AdminAuditLog" USING btree (undone)'
  ]::text[] THEN
    RAISE EXCEPTION 'AdminAuditLog indexes drifted';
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
    RAISE EXCEPTION 'AdminAuditLog trigger inventory drifted';
  END IF;

  FOR reviewed_function, expected_source_md5, expected_volatility,
      expected_runtime_execute, expected_staff_execute,
      expected_account_deletion_execute IN
    SELECT expected.identity, expected.source_md5, expected.volatility,
           expected.runtime_execute, expected.staff_execute,
           expected.account_deletion_execute
      FROM (VALUES
        ('public.grainline_account_deletion_side_effect_complete(text,bigint,uuid)', '3eda6245a674db0862eae89bbd2ea63a', 'v'::"char", false, false, true),
        ('public.grainline_admin_audit_account_deletion_candidates(text,bigint,uuid,text[],text[],text,integer)', 'cf296b4be263c7c4401b772ac2eefa27', 'v'::"char", true, false, false),
        ('public.grainline_admin_audit_account_deletion_legacy_redaction_apply(text,bigint,uuid,text)', '291d008c79a54361457db79af0866c90', 'v'::"char", false, false, true),
        ('public.grainline_admin_audit_account_deletion_redaction_apply(text,bigint,uuid,text)', '03e3bd3b6492fd92ac5cb185cdd8c140', 'v'::"char", false, false, true),
        ('public.grainline_admin_audit_account_deletion_redaction_plans_enqueue(text,bigint,uuid,text[],text[],jsonb)', 'aa23e82358410a83bcec6934e91c225f', 'v'::"char", true, false, false),
        ('public.grainline_admin_audit_account_deletion_write_fence(text,bigint,uuid)', '1946c865fc7648ed804b7843560bd12d', 'v'::"char", true, false, false),
        ('public.grainline_admin_audit_append(text,text,text,text,text,jsonb)', '2717795403771ca43185a692fd044327', 'v'::"char", true, false, false),
        ('public.grainline_admin_audit_ban_repair_append(text,text,text,jsonb)', '1badcedb29501f9673047d4956fd3082', 'v'::"char", false, true, false),
        ('public.grainline_admin_audit_ban_repair_candidates(integer)', '7a71e9ad2909ea9b69681d0af4c07ce1', 's'::"char", false, true, false),
        ('public.grainline_admin_audit_ban_repair_state(text,text)', '4bf70e7a81bb1425e25b967ace591c93', 's'::"char", false, true, false),
        ('public.grainline_admin_audit_redact_deleted_references(jsonb)', 'c551f59a4db7f8983f0303ff39f75081', 's'::"char", false, false, false),
        ('public.grainline_admin_audit_insert_write_fence()', '4bcd56446a8a9315e4db051953e254db', 'v'::"char", false, false, false),
        ('public.grainline_admin_audit_staff_ban_rows(text,text,boolean,integer)', 'da0d1f371915d4514ed707228f13c288', 's'::"char", false, true, false),
        ('public.grainline_admin_audit_staff_count(text,text)', 'f35d09c1ff1ff28358b00368fcfcb74c', 's'::"char", false, true, false),
        ('public.grainline_admin_audit_staff_page(text,text,integer,integer)', 'b3a5996b00f0beebb9a500d82ed85cca', 's'::"char", false, true, false),
        ('public.grainline_admin_audit_staff_undo_source(text,text)', 'ea64170385a49bfa73a7e87e5b9727d5', 's'::"char", false, true, false),
        ('public.grainline_admin_audit_undo_claim(text,text,text,text,text,text,text,jsonb)', '507a0c3289b6e486c714fe212708a7e5', 'v'::"char", true, false, false),
        ('public.grainline_case_escalate(text,text)', '7fb704ae47cceb2ac55b60aa61618e91', 'v'::"char", true, false, false),
        ('public.grainline_case_mark_resolved(text,text)', '27dd289e4be60e8b3df75c7a8b39f148', 'v'::"char", true, false, false),
        ('public.grainline_case_open(text,text,text,text)', '741cef386e47a5047c059656f22f3812', 'v'::"char", true, false, false),
        ('public.grainline_case_staff_resolution_finalize(text,text)', 'd1e73a4b90457eebc4cb8b65a04df528', 'v'::"char", true, false, false),
        ('public.grainline_case_staff_resolution_prepare(text,text,"CaseResolution",integer,jsonb)', 'd5412288461f814b1cbdc8955e871002', 'v'::"char", true, false, false),
        ('public.grainline_case_staff_resolution_provider_recover(text,text,text,bigint,text)', '7840bfc168798289fe9ef3ddab4ebb48', 'v'::"char", true, false, false),
        ('public.grainline_case_staff_resolution_provider_recovery_load(text,text,"CaseResolution",integer)', '327fc22237b066f9985ffea5536351a7', 'v'::"char", true, false, false),
        ('public.grainline_case_staff_resolution_provider_recovery_record(text,text,text,text,text[],text[],text,integer,boolean,boolean)', '4298465f21eb922679fbcdf4cf618f4e', 'v'::"char", true, false, false),
        ('public.grainline_case_staff_resolution_reconcile(text,text,text,text)', '7377d9d6edc8afbda7e1cfb646bfec7a', 'v'::"char", true, false, false),
        ('public.grainline_case_staff_resolution_recovery_finalize(text,text)', '231d5a66f8578e36d878962ae6f6518e', 'v'::"char", true, false, false),
        ('public.grainline_notification_create_core(text,text,"NotificationType",text,text,text)', '974a228c0b6feb00564f107a858ff526', 'v'::"char", false, false, false),
        ('public.grainline_order_refund_reconcile(text,text,bigint,text,text,bigint,text,text)', '8f71265e548591a89822e303f3e38edc', 'v'::"char", true, false, false),
        ('public.grainline_order_staff_append_note(text,text,text)', '41e7da012f172b02c422646b45e14331', 'v'::"char", false, true, false),
        ('public.grainline_order_staff_mark_reviewed(text,text)', '35caba734684baa1a9e9fdf881ef6f6e', 'v'::"char", false, true, false),
        ('public.grainline_order_staff_record_label_voided(text,text)', 'f0d0df1cc7ccafcba5a6cc9576c717c5', 'v'::"char", false, true, false),
        ('public.grainline_seller_guild_staff_transition(text,text,text,text,text,boolean)', 'f9a3129394ea98c3dde69f81d4702477', 'v'::"char", false, true, false),
        ('public.grainline_seller_guild_staff_transition_prepared_impl(text,text,text,text,text,boolean)', '5cc52746e1be3955628192bf32364d7f', 'v'::"char", false, false, false),
        ('public.grainline_seller_staff_feature_transition(text,text,text)', 'd39ae1720ea58ca08ae2cb973e614f97', 'v'::"char", false, true, false),
        ('public.grainline_seller_staff_listing_review_transition(text,text,text,text)', '22c9d7589dba4a2beed64272f8c2225b', 'v'::"char", false, true, false),
        ('public.grainline_support_request_staff_transition(text,text,text)', '2db010ae88a75ccdd31ffe3fb3442828', 'v'::"char", true, false, false),
        ('public.grainline_user_ban_repair_target(text,text)', '2b5da72431dffa128eca1da12ae8f7d3', 's'::"char", false, true, false),
        ('public.grainline_user_report_staff_resolve(text,text,text,text)', 'bd046f573657ed7a948ef85aa034002f', 'v'::"char", false, true, false)
      ) AS expected(
        identity, source_md5, volatility, runtime_execute, staff_execute,
        account_deletion_execute
      )
  LOOP
    IF pg_catalog.to_regprocedure(reviewed_function) IS NULL OR NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc AS procedure
      JOIN pg_catalog.pg_roles AS owner_role ON owner_role.oid = procedure.proowner
      WHERE procedure.oid = pg_catalog.to_regprocedure(reviewed_function)
        AND procedure.proowner = table_owner AND procedure.prosecdef
        AND procedure.prokind = 'f'
        AND procedure.provolatile = expected_volatility
        AND procedure.proparallel = CASE
          WHEN reviewed_function =
            'public.grainline_admin_audit_redact_deleted_references(jsonb)'
          THEN 's'::"char"
          ELSE 'u'::"char"
        END
        AND procedure.proconfig = ARRAY['search_path=pg_catalog']::text[]
        AND pg_catalog.md5(procedure.prosrc) = expected_source_md5
        AND (owner_role.rolsuper OR owner_role.rolbypassrls)
        AND NOT pg_catalog.has_function_privilege(0, procedure.oid, 'EXECUTE')
        AND pg_catalog.has_function_privilege(runtime_oid, procedure.oid, 'EXECUTE')
              IS NOT DISTINCT FROM expected_runtime_execute
        AND pg_catalog.has_function_privilege(staff_oid, procedure.oid, 'EXECUTE')
              IS NOT DISTINCT FROM expected_staff_execute
        AND pg_catalog.has_function_privilege(
              account_deletion_oid, procedure.oid, 'EXECUTE'
            ) IS NOT DISTINCT FROM expected_account_deletion_execute
    ) THEN
      RAISE EXCEPTION 'AdminAuditLog reviewed function posture drifted: %',
        reviewed_function;
    END IF;
  END LOOP;

  -- Production can already contain the later Listing preparation when this
  -- held activation is applied. Those successor functions are optional in a
  -- timestamp-ordered rebuild, but when present they must match their exact
  -- reviewed owner, body, security posture, and isolated-staff grant.
  FOR reviewed_function, expected_source_md5 IN
    SELECT expected.identity, expected.source_md5
      FROM (VALUES
        ('public.grainline_seller_staff_listing_review_transition(text,text,text,text,timestamp without time zone)', 'b5d1b63fea0f7e56b366a9e80e9f38e4'),
        ('public.grainline_seller_staff_listing_remove_transition(text,text,text,timestamp without time zone)', '2b657d81f4f84053e10781018a80eef6'),
        ('public.grainline_seller_staff_listing_undo_transition(text,text,text)', '6dcbda0ca1fda2f0be64d674ac397168')
      ) AS expected(identity, source_md5)
  LOOP
    IF pg_catalog.to_regprocedure(reviewed_function) IS NOT NULL
       AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc AS procedure
      JOIN pg_catalog.pg_roles AS owner_role ON owner_role.oid = procedure.proowner
      WHERE procedure.oid = pg_catalog.to_regprocedure(reviewed_function)
        AND procedure.proowner = table_owner AND procedure.prosecdef
        AND procedure.prokind = 'f' AND procedure.provolatile = 'v'::"char"
        AND procedure.proparallel = 'u'::"char"
        AND procedure.proconfig = ARRAY['search_path=pg_catalog']::text[]
        AND pg_catalog.md5(procedure.prosrc) = expected_source_md5
        AND (owner_role.rolsuper OR owner_role.rolbypassrls)
        AND NOT pg_catalog.has_function_privilege(0, procedure.oid, 'EXECUTE')
        AND NOT pg_catalog.has_function_privilege(
          runtime_oid, procedure.oid, 'EXECUTE'
        )
        AND pg_catalog.has_function_privilege(
          staff_oid, procedure.oid, 'EXECUTE'
        )
        AND NOT pg_catalog.has_function_privilege(
          account_deletion_oid, procedure.oid, 'EXECUTE'
        )
    ) THEN
      RAISE EXCEPTION 'AdminAuditLog reviewed successor function posture drifted: %',
        reviewed_function;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc AS procedure
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = procedure.pronamespace
    WHERE namespace.nspname = 'public'
      AND procedure.prosrc LIKE '%public."AdminAuditLog"%'
      AND procedure.oid <> ALL (ARRAY[
        pg_catalog.to_regprocedure('public.grainline_admin_audit_account_deletion_candidates(text,bigint,uuid,text[],text[],text,integer)'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_account_deletion_legacy_redaction_apply(text,bigint,uuid,text)'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_account_deletion_redaction_apply(text,bigint,uuid,text)'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_account_deletion_redaction_plans_enqueue(text,bigint,uuid,text[],text[],jsonb)'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_account_deletion_write_fence(text,bigint,uuid)'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_append(text,text,text,text,text,jsonb)'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_ban_repair_append(text,text,text,jsonb)'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_ban_repair_candidates(integer)'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_ban_repair_state(text,text)'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_redact_deleted_references(jsonb)'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_insert_write_fence()'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_staff_ban_rows(text,text,boolean,integer)'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_staff_count(text,text)'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_staff_page(text,text,integer,integer)'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_staff_undo_source(text,text)'),
        pg_catalog.to_regprocedure('public.grainline_admin_audit_undo_claim(text,text,text,text,text,text,text,jsonb)'),
        pg_catalog.to_regprocedure('public.grainline_case_escalate(text,text)'),
        pg_catalog.to_regprocedure('public.grainline_case_mark_resolved(text,text)'),
        pg_catalog.to_regprocedure('public.grainline_case_open(text,text,text,text)'),
        pg_catalog.to_regprocedure('public.grainline_case_staff_resolution_finalize(text,text)'),
        pg_catalog.to_regprocedure('public.grainline_case_staff_resolution_prepare(text,text,"CaseResolution",integer,jsonb)'),
        pg_catalog.to_regprocedure('public.grainline_case_staff_resolution_provider_recover(text,text,text,bigint,text)'),
        pg_catalog.to_regprocedure('public.grainline_case_staff_resolution_provider_recovery_load(text,text,"CaseResolution",integer)'),
        pg_catalog.to_regprocedure('public.grainline_case_staff_resolution_provider_recovery_record(text,text,text,text,text[],text[],text,integer,boolean,boolean)'),
        pg_catalog.to_regprocedure('public.grainline_case_staff_resolution_reconcile(text,text,text,text)'),
        pg_catalog.to_regprocedure('public.grainline_case_staff_resolution_recovery_finalize(text,text)'),
        pg_catalog.to_regprocedure('public.grainline_notification_create_core(text,text,"NotificationType",text,text,text)'),
        pg_catalog.to_regprocedure('public.grainline_order_refund_reconcile(text,text,bigint,text,text,bigint,text,text)'),
        pg_catalog.to_regprocedure('public.grainline_order_staff_append_note(text,text,text)'),
        pg_catalog.to_regprocedure('public.grainline_order_staff_mark_reviewed(text,text)'),
        pg_catalog.to_regprocedure('public.grainline_order_staff_record_label_voided(text,text)'),
        pg_catalog.to_regprocedure('public.grainline_seller_guild_staff_transition(text,text,text,text,text,boolean)'),
        pg_catalog.to_regprocedure('public.grainline_seller_guild_staff_transition_prepared_impl(text,text,text,text,text,boolean)'),
        pg_catalog.to_regprocedure('public.grainline_seller_staff_feature_transition(text,text,text)'),
        pg_catalog.to_regprocedure('public.grainline_seller_staff_listing_review_transition(text,text,text,text)'),
        COALESCE(
          pg_catalog.to_regprocedure('public.grainline_seller_staff_listing_review_transition(text,text,text,text,timestamp without time zone)'),
          0::oid
        ),
        COALESCE(
          pg_catalog.to_regprocedure('public.grainline_seller_staff_listing_remove_transition(text,text,text,timestamp without time zone)'),
          0::oid
        ),
        COALESCE(
          pg_catalog.to_regprocedure('public.grainline_seller_staff_listing_undo_transition(text,text,text)'),
          0::oid
        ),
        pg_catalog.to_regprocedure('public.grainline_support_request_staff_transition(text,text,text)'),
        pg_catalog.to_regprocedure('public.grainline_user_ban_repair_target(text,text)'),
        pg_catalog.to_regprocedure('public.grainline_user_report_staff_resolve(text,text,text,text)')
      ]::oid[])
  ) THEN
    RAISE EXCEPTION 'AdminAuditLog has an unreviewed function reader or writer';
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
       ARRAY['DELETE','INSERT','SELECT','UPDATE']::text[] THEN
    RAISE EXCEPTION 'AdminAuditLog runtime predecessor grants drifted';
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
    RAISE EXCEPTION 'AdminAuditLog predecessor ACL drifted';
  END IF;
END
$grainline_admin_audit_rls_preflight$;

DO $grainline_admin_audit_plan_drain_preflight$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public."AccountDeletionSideEffect" AS effect
     WHERE effect.kind = 'AUDIT_REDACT'
       AND effect.status IN ('PENDING', 'PROCESSING', 'FAILED')
  ) THEN
    RAISE EXCEPTION
      'AdminAuditLog activation requires every legacy or unreviewed audit-redaction plan to drain';
  END IF;
END
$grainline_admin_audit_plan_drain_preflight$;

DROP POLICY "AccountDeletionSideEffect_account_deletion_runtime_all"
  ON public."AccountDeletionSideEffect";

CREATE POLICY "AccountDeletionSideEffect_account_deletion_runtime_select"
  ON public."AccountDeletionSideEffect"
  FOR SELECT
  TO grainline_account_deletion_runtime
  USING (true);

CREATE POLICY "AccountDeletionSideEffect_account_deletion_runtime_insert"
  ON public."AccountDeletionSideEffect"
  FOR INSERT
  TO grainline_account_deletion_runtime
  WITH CHECK (
    status = 'PENDING'
    AND attempts = 0
    AND "claimGeneration" = 0
    AND "claimToken" IS NULL
    AND "processingStartedAt" IS NULL
    AND "processedAt" IS NULL
    AND "lastError" IS NULL
    AND (
      (
        kind = 'LOCAL_ANONYMIZE'
        AND "dedupKey" = 'account-delete:local:' || "userId"
        AND payload = '{}'::jsonb
      )
      OR
      (
        kind = 'STRIPE_REJECT'
        AND "dedupKey" LIKE 'account-delete:stripe:' || "userId" || ':%'
        AND pg_catalog.jsonb_typeof(payload) = 'object'
        AND payload ?& ARRAY[
          'stripeAccountId',
          'stripeAccountVersion',
          'stripeControllerType'
        ]::text[]
        AND payload - ARRAY[
          'stripeAccountId',
          'stripeAccountVersion',
          'stripeControllerType'
        ]::text[] = '{}'::jsonb
        AND pg_catalog.jsonb_typeof(payload -> 'stripeAccountId') = 'string'
        AND pg_catalog.btrim(payload ->> 'stripeAccountId') <> ''
        AND (
          payload -> 'stripeAccountVersion' = 'null'::jsonb
          OR pg_catalog.jsonb_typeof(payload -> 'stripeAccountVersion') = 'string'
        )
        AND (
          payload -> 'stripeControllerType' = 'null'::jsonb
          OR pg_catalog.jsonb_typeof(payload -> 'stripeControllerType') = 'string'
        )
      )
    )
  );

CREATE POLICY "AccountDeletionSideEffect_account_deletion_runtime_delete_done"
  ON public."AccountDeletionSideEffect"
  FOR DELETE
  TO grainline_account_deletion_runtime
  USING (
    status = 'DONE'
    AND "processedAt" IS NOT NULL
    AND "processedAt" < (
      pg_catalog.transaction_timestamp() AT TIME ZONE 'UTC'
    ) - INTERVAL '90 days'
  );

REVOKE ALL ON TABLE public."AccountDeletionSideEffect"
  FROM PUBLIC, grainline_app_runtime, grainline_account_deletion_runtime;
GRANT SELECT, INSERT, DELETE
  ON TABLE public."AccountDeletionSideEffect"
  TO grainline_account_deletion_runtime;

-- AUDIT_REDACT is completed atomically by its specialized apply authority.
-- The generic lifecycle completion must not be able to erase an unapplied
-- redaction plan, while the worker's normal complete-after-dispatch call must
-- still observe the exact specialized DONE claim as already completed.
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
     AND effect.kind <> 'AUDIT_REDACT'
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

REVOKE ALL ON FUNCTION
  public.grainline_account_deletion_side_effect_complete(text, bigint, uuid)
FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime,
  grainline_account_deletion_runtime;
GRANT EXECUTE ON FUNCTION
  public.grainline_account_deletion_side_effect_complete(text, bigint, uuid)
TO grainline_account_deletion_runtime;

-- A fixed redaction plan may rebase onto metadata already redacted for another
-- account, but it must remain monotonic: preserve the JSON shape and every
-- non-redacted value, replace only non-empty text fragments with the fixed
-- marker, and add only the redaction marker emitted by the application planner.
CREATE FUNCTION public.grainline_admin_audit_redaction_json_transition_safe(
  p_before jsonb,
  p_after jsonb
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = pg_catalog
AS $grainline_admin_audit_redaction_json_transition_safe$
DECLARE
  before_type text := pg_catalog.jsonb_typeof(p_before);
  after_type text := pg_catalog.jsonb_typeof(p_after);
  before_text text;
  after_text text;
  marker constant text := '[deleted account]';
  parts text[];
  part text;
  part_index integer;
  source_cursor integer := 1;
  pending_markers integer := 0;
  part_position integer;
  field record;
  element record;
BEGIN
  IF p_before IS NOT DISTINCT FROM p_after THEN
    RETURN true;
  END IF;
  IF p_before IS NULL OR p_after IS NULL THEN
    RETURN false;
  END IF;

  IF before_type = 'string' AND after_type = 'string' THEN
    before_text := p_before #>> '{}';
    after_text := p_after #>> '{}';
    IF pg_catalog.strpos(after_text, marker) = 0 THEN
      RETURN false;
    END IF;

    parts := pg_catalog.string_to_array(after_text, marker);
    part := parts[1];
    IF pg_catalog.left(before_text, pg_catalog.char_length(part)) <> part THEN
      RETURN false;
    END IF;
    source_cursor := pg_catalog.char_length(part) + 1;

    FOR part_index IN 2..pg_catalog.cardinality(parts) LOOP
      pending_markers := pending_markers + 1;
      part := parts[part_index];
      IF part = '' THEN
        CONTINUE;
      END IF;

      IF part_index = pg_catalog.cardinality(parts) THEN
        part_position :=
          pg_catalog.char_length(before_text) - pg_catalog.char_length(part) + 1;
        IF pg_catalog.right(before_text, pg_catalog.char_length(part)) <> part
           OR part_position < source_cursor + pending_markers THEN
          RETURN false;
        END IF;
      ELSE
        part_position := pg_catalog.strpos(
          pg_catalog.substr(before_text, source_cursor + pending_markers),
          part
        );
        IF part_position = 0 THEN
          RETURN false;
        END IF;
        part_position := source_cursor + pending_markers + part_position - 1;
      END IF;
      source_cursor := part_position + pg_catalog.char_length(part);
      pending_markers := 0;
    END LOOP;

    RETURN pending_markers = 0
      OR pg_catalog.char_length(before_text) - source_cursor + 1
           >= pending_markers;
  END IF;

  IF before_type = 'array' AND after_type = 'array' THEN
    IF pg_catalog.jsonb_array_length(p_before)
         <> pg_catalog.jsonb_array_length(p_after) THEN
      RETURN false;
    END IF;
    FOR element IN
      SELECT before_element.value AS before_value,
             after_element.value AS after_value
        FROM pg_catalog.jsonb_array_elements(p_before)
          WITH ORDINALITY AS before_element(value, position)
        JOIN pg_catalog.jsonb_array_elements(p_after)
          WITH ORDINALITY AS after_element(value, position)
          USING (position)
    LOOP
      IF NOT public.grainline_admin_audit_redaction_json_transition_safe(
        element.before_value,
        element.after_value
      ) THEN
        RETURN false;
      END IF;
    END LOOP;
    RETURN true;
  END IF;

  IF before_type = 'object' AND after_type = 'object' THEN
    IF EXISTS (
      SELECT 1
        FROM pg_catalog.jsonb_object_keys(p_after) AS after_key(key)
       WHERE NOT (p_before ? after_key.key)
         AND after_key.key <> 'redactedForAccountDeletion'
    ) OR EXISTS (
      SELECT 1
        FROM pg_catalog.jsonb_object_keys(p_before) AS before_key(key)
       WHERE NOT (p_after ? before_key.key)
    ) OR p_after->'redactedForAccountDeletion' IS DISTINCT FROM 'true'::jsonb THEN
      RETURN false;
    END IF;

    FOR field IN
      SELECT entry.key, entry.value
        FROM pg_catalog.jsonb_each(p_before) AS entry(key, value)
    LOOP
      IF field.key = 'redactedForAccountDeletion' THEN
        IF p_after->field.key IS DISTINCT FROM 'true'::jsonb THEN
          RETURN false;
        END IF;
      ELSIF NOT public.grainline_admin_audit_redaction_json_transition_safe(
        field.value,
        p_after->field.key
      ) THEN
        RETURN false;
      END IF;
    END LOOP;
    RETURN true;
  END IF;

  IF before_type <> 'object'
     AND after_type = 'object'
     AND (
       SELECT pg_catalog.array_agg(key ORDER BY key)
         FROM pg_catalog.jsonb_object_keys(p_after) AS supplied(key)
     ) = ARRAY['redactedForAccountDeletion', 'value']::text[]
     AND p_after->'redactedForAccountDeletion' = 'true'::jsonb THEN
    RETURN public.grainline_admin_audit_redaction_json_transition_safe(
      p_before,
      p_after->'value'
    );
  END IF;

  RETURN false;
END;
$grainline_admin_audit_redaction_json_transition_safe$;

REVOKE ALL ON FUNCTION
  public.grainline_admin_audit_redaction_json_transition_safe(jsonb, jsonb)
FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime,
  grainline_account_deletion_runtime;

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
  expected_target_ids text[];
  expected_reference_values text[];
BEGIN
  IF SESSION_USER <> 'grainline_app_runtime'
     OR p_side_effect_id IS NULL
     OR p_side_effect_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_claim_generation IS NULL
     OR p_claim_generation < 1
     OR p_claim_token IS NULL
     OR p_target_ids IS NULL
     OR pg_catalog.cardinality(p_target_ids) < 1
     OR EXISTS (
       SELECT 1 FROM pg_catalog.unnest(p_target_ids) AS value
        WHERE value IS NULL OR pg_catalog.char_length(value) NOT BETWEEN 1 AND 255
     )
     OR p_reference_values IS NULL
     OR pg_catalog.cardinality(p_reference_values) < 1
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
  IF actor_id IS NULL OR actor_id <> claimed_user_id THEN
    RAISE EXCEPTION 'Admin audit account-deletion candidate actor is invalid'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.array_agg(scope.value ORDER BY scope.value)
    INTO expected_target_ids
    FROM (
      SELECT claimed_user_id AS value
      UNION
      SELECT seller.id
        FROM public."SellerProfile" AS seller
       WHERE seller."userId" = claimed_user_id
      UNION
      SELECT listing.id
        FROM public."Listing" AS listing
        JOIN public."SellerProfile" AS seller ON seller.id = listing."sellerId"
       WHERE seller."userId" = claimed_user_id
    ) AS scope;
  SELECT pg_catalog.array_agg(scope.value ORDER BY scope.value)
    INTO expected_reference_values
    FROM (
      SELECT account_user.id AS value
        FROM public."User" AS account_user
       WHERE account_user.id = claimed_user_id
      UNION
      SELECT account_user."clerkId"
        FROM public."User" AS account_user
       WHERE account_user.id = claimed_user_id
      UNION
      SELECT seller.id
        FROM public."SellerProfile" AS seller
       WHERE seller."userId" = claimed_user_id
    ) AS scope;
  IF expected_reference_values IS NULL
     OR (
       SELECT pg_catalog.array_agg(value ORDER BY value)
         FROM pg_catalog.unnest(p_target_ids) AS supplied(value)
     ) IS DISTINCT FROM expected_target_ids
     OR (
       SELECT pg_catalog.array_agg(value ORDER BY value)
         FROM pg_catalog.unnest(p_reference_values) AS supplied(value)
     ) IS DISTINCT FROM expected_reference_values THEN
    RAISE EXCEPTION 'Admin audit account-deletion candidate scope is invalid'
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
       OR audit."targetId" = ANY(expected_target_ids)
       OR EXISTS (
         SELECT 1
           FROM pg_catalog.unnest(expected_reference_values) AS reference_value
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
  expected_target_ids text[];
  expected_reference_values text[];
  plan_count integer;
  distinct_plan_count integer;
  supplied_plan record;
  source_metadata jsonb;
  source_reason text;
  proposed_metadata jsonb;
  metadata_patch record;
  patch_path text[];
  stored_plan jsonb;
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
     OR pg_catalog.cardinality(p_target_ids) < 1
     OR EXISTS (
       SELECT 1 FROM pg_catalog.unnest(p_target_ids) AS value
        WHERE value IS NULL OR pg_catalog.char_length(value) NOT BETWEEN 1 AND 255
     )
     OR p_reference_values IS NULL
     OR pg_catalog.cardinality(p_reference_values) < 1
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
  IF actor_id IS NULL OR actor_id <> claimed_user_id THEN
    RAISE EXCEPTION 'Admin audit account-deletion redaction-plan actor is invalid'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.array_agg(scope.value ORDER BY scope.value)
    INTO expected_target_ids
    FROM (
      SELECT claimed_user_id AS value
      UNION
      SELECT seller.id
        FROM public."SellerProfile" AS seller
       WHERE seller."userId" = claimed_user_id
      UNION
      SELECT listing.id
        FROM public."Listing" AS listing
        JOIN public."SellerProfile" AS seller ON seller.id = listing."sellerId"
       WHERE seller."userId" = claimed_user_id
    ) AS scope;
  SELECT pg_catalog.array_agg(scope.value ORDER BY scope.value)
    INTO expected_reference_values
    FROM (
      SELECT account_user.id AS value
        FROM public."User" AS account_user
       WHERE account_user.id = claimed_user_id
      UNION
      SELECT account_user."clerkId"
        FROM public."User" AS account_user
       WHERE account_user.id = claimed_user_id
      UNION
      SELECT seller.id
        FROM public."SellerProfile" AS seller
       WHERE seller."userId" = claimed_user_id
    ) AS scope;
  IF expected_reference_values IS NULL
     OR (
       SELECT pg_catalog.array_agg(value ORDER BY value)
         FROM pg_catalog.unnest(p_target_ids) AS supplied(value)
     ) IS DISTINCT FROM expected_target_ids
     OR (
       SELECT pg_catalog.array_agg(value ORDER BY value)
         FROM pg_catalog.unnest(p_reference_values) AS supplied(value)
     ) IS DISTINCT FROM expected_reference_values THEN
    RAISE EXCEPTION 'Admin audit account-deletion redaction-plan scope is invalid'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_plans) AS supplied(plan)
     WHERE pg_catalog.jsonb_typeof(supplied.plan) <> 'object'
  ) OR EXISTS (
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
        OR patch.value->>'replacement' <> '[deleted account]'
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
      CROSS JOIN LATERAL (
        SELECT ARRAY(
                 SELECT part.value #>> '{}'
                   FROM pg_catalog.jsonb_array_elements(patch.value->'path')
                     WITH ORDINALITY AS part(value, position)
                  ORDER BY part.position
               ) AS path,
               patch.position
          FROM pg_catalog.jsonb_array_elements(
            COALESCE(supplied.plan->'metadataPatches', '[]'::jsonb)
          ) WITH ORDINALITY AS patch(value, position)
      ) AS left_patch
      JOIN LATERAL (
        SELECT ARRAY(
                 SELECT part.value #>> '{}'
                   FROM pg_catalog.jsonb_array_elements(patch.value->'path')
                     WITH ORDINALITY AS part(value, position)
                  ORDER BY part.position
               ) AS path,
               patch.position
          FROM pg_catalog.jsonb_array_elements(
            COALESCE(supplied.plan->'metadataPatches', '[]'::jsonb)
          ) WITH ORDINALITY AS patch(value, position)
      ) AS right_patch ON right_patch.position > left_patch.position
     WHERE left_patch.path = right_patch.path
        OR left_patch.path[1:pg_catalog.cardinality(right_patch.path)] = right_patch.path
        OR right_patch.path[1:pg_catalog.cardinality(left_patch.path)] = left_patch.path
  ) THEN
    RAISE EXCEPTION 'Admin audit account-deletion metadata patch paths overlap'
      USING ERRCODE = '22023';
  END IF;

  FOR supplied_plan IN
    SELECT supplied.plan
      FROM pg_catalog.jsonb_array_elements(p_plans) AS supplied(plan)
  LOOP
    SELECT audit.metadata, audit.reason::text
      INTO source_metadata, source_reason
      FROM public."AdminAuditLog" AS audit
     WHERE audit.id = supplied_plan.plan->>'logId'
       AND (
         audit."adminId" = claimed_user_id
         OR audit."targetId" = ANY(expected_target_ids)
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.unnest(expected_reference_values) AS reference_value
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
       AND supplied_plan.plan->>'expectedMetadataSha256' = pg_catalog.encode(
         pg_catalog.sha256(pg_catalog.convert_to(audit.metadata::text, 'UTF8')),
         'hex'
       )
       AND supplied_plan.plan->>'expectedReasonSha256' = pg_catalog.encode(
         pg_catalog.sha256(
           pg_catalog.convert_to(
             pg_catalog.jsonb_build_object('reason', audit.reason)::text,
             'UTF8'
           )
         ),
         'hex'
       )
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Admin audit account-deletion redaction plan source changed'
        USING ERRCODE = '55000';
    END IF;

    proposed_metadata := source_metadata;
    IF supplied_plan.plan ? 'metadataPatches' THEN
      FOR metadata_patch IN
        SELECT supplied.value
          FROM pg_catalog.jsonb_array_elements(
            supplied_plan.plan->'metadataPatches'
          ) WITH ORDINALITY AS supplied(value, position)
         ORDER BY supplied.position
      LOOP
        SELECT COALESCE(
                 pg_catalog.array_agg(path_part.value #>> '{}' ORDER BY path_part.position),
                 ARRAY[]::text[]
               )
          INTO patch_path
          FROM pg_catalog.jsonb_array_elements(metadata_patch.value->'path')
            WITH ORDINALITY AS path_part(value, position);
        IF pg_catalog.cardinality(patch_path) = 0 THEN
          proposed_metadata := metadata_patch.value->'value';
        ELSE
          proposed_metadata := pg_catalog.jsonb_set(
            proposed_metadata, patch_path, metadata_patch.value->'value', true
          );
        END IF;
      END LOOP;
      IF NOT public.grainline_admin_audit_redaction_json_transition_safe(
        source_metadata, proposed_metadata
      ) THEN
        RAISE EXCEPTION 'Admin audit account-deletion metadata transition is unsafe'
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;

  INSERT INTO public."AccountDeletionSideEffect" (
    id, "userId", kind, "dedupKey", payload, status, attempts,
    "claimGeneration", "createdAt", "updatedAt"
  )
  SELECT pg_catalog.gen_random_uuid()::text,
         claimed_user_id,
         'AUDIT_REDACT',
         'account-delete:audit:' || claimed_user_id || ':' ||
           (supplied.plan->>'logId'),
         supplied.plan || pg_catalog.jsonb_build_object('authorityVersion', 1),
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
        OR effect.payload IS DISTINCT FROM
           supplied.plan || pg_catalog.jsonb_build_object('authorityVersion', 1)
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
  metadata_patch record;
  patch_path text[];
  normalized_patch_value jsonb;
  marked_string_path text[];
  reason_patch record;
  search_position integer;
  patch_length integer;
  patch_replacement text;
  candidate_segment text;
  affected_rows integer;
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
     AND pg_catalog.jsonb_typeof(effect.payload->'authorityVersion') = 'number'
     AND effect.payload->>'authorityVersion' = '1'
     AND effect.payload->>'expectedMetadataSha256' ~ '^[0-9a-f]{64}$'
     AND effect.payload->>'expectedReasonSha256' ~ '^[0-9a-f]{64}$'
     AND NOT EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_object_keys(effect.payload) AS field(key)
        WHERE field.key NOT IN (
          'logId', 'planVersion', 'authorityVersion',
          'expectedMetadataSha256', 'expectedReasonSha256',
          'metadataPatches', 'reasonPatches'
        )
     )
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
       )
     )
     AND (
       NOT (effect.payload ? 'reasonPatches')
       OR (
         pg_catalog.jsonb_typeof(effect.payload->'reasonPatches') = 'array'
         AND pg_catalog.jsonb_array_length(effect.payload->'reasonPatches')
               BETWEEN 1 AND 128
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

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(
        COALESCE(source_effect.payload->'metadataPatches', '[]'::jsonb)
      ) AS supplied(value)
     WHERE pg_catalog.jsonb_typeof(supplied.value) <> 'object'
        OR NOT (supplied.value ? 'path')
        OR NOT (supplied.value ? 'value')
        OR pg_catalog.jsonb_typeof(supplied.value->'path') <> 'array'
        OR pg_catalog.jsonb_array_length(supplied.value->'path') > 32
        OR EXISTS (
          SELECT 1
            FROM pg_catalog.jsonb_array_elements(supplied.value->'path') AS part(value)
           WHERE pg_catalog.jsonb_typeof(part.value) <> 'string'
              OR pg_catalog.char_length(part.value #>> '{}') NOT BETWEEN 1 AND 255
        )
        OR EXISTS (
          SELECT 1 FROM pg_catalog.jsonb_object_keys(supplied.value) AS field(key)
           WHERE field.key NOT IN ('path', 'value')
        )
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(
        COALESCE(source_effect.payload->'reasonPatches', '[]'::jsonb)
      ) AS supplied(value)
     WHERE pg_catalog.jsonb_typeof(supplied.value) <> 'object'
        OR supplied.value->>'expectedSha256' !~ '^[0-9a-f]{64}$'
        OR pg_catalog.jsonb_typeof(supplied.value->'length') <> 'number'
        OR (supplied.value->>'length')::integer NOT BETWEEN 1 AND 1000
        OR supplied.value->>'replacement' <> '[deleted account]'
        OR EXISTS (
          SELECT 1 FROM pg_catalog.jsonb_object_keys(supplied.value) AS field(key)
           WHERE field.key NOT IN ('expectedSha256', 'length', 'replacement')
        )
  ) THEN
    RAISE EXCEPTION 'Admin audit account-deletion redaction payload is invalid'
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
  next_metadata := current_metadata;
  IF update_metadata THEN
    FOR metadata_patch IN
      SELECT supplied.value
        FROM pg_catalog.jsonb_array_elements(
          source_effect.payload->'metadataPatches'
        ) WITH ORDINALITY AS supplied(value, position)
       ORDER BY supplied.position
    LOOP
      SELECT COALESCE(
               pg_catalog.array_agg(path_part.value #>> '{}' ORDER BY path_part.position),
               ARRAY[]::text[]
             )
        INTO patch_path
        FROM pg_catalog.jsonb_array_elements(metadata_patch.value->'path')
          WITH ORDINALITY AS path_part(value, position);
      normalized_patch_value := metadata_patch.value->'value';
      FOR marked_string_path IN
        WITH RECURSIVE patch_value_tree(node_path, node_value) AS (
          SELECT ARRAY[]::text[], normalized_patch_value
          UNION ALL
          SELECT patch_value_tree.node_path || child.path_part,
                 child.value
            FROM patch_value_tree
            CROSS JOIN LATERAL (
              SELECT object_field.key AS path_part,
                     object_field.value
                FROM pg_catalog.jsonb_each(
                  CASE
                    WHEN pg_catalog.jsonb_typeof(patch_value_tree.node_value) =
                         'object'
                    THEN patch_value_tree.node_value
                    ELSE '{}'::jsonb
                  END
                ) AS object_field(key, value)
              UNION ALL
              SELECT (array_element.position - 1)::text AS path_part,
                     array_element.value
                FROM pg_catalog.jsonb_array_elements(
                  CASE
                    WHEN pg_catalog.jsonb_typeof(patch_value_tree.node_value) =
                         'array'
                    THEN patch_value_tree.node_value
                    ELSE '[]'::jsonb
                  END
                ) WITH ORDINALITY AS array_element(value, position)
            ) AS child(path_part, value)
        )
        SELECT node_path
          FROM patch_value_tree
         WHERE pg_catalog.jsonb_typeof(node_value) = 'string'
           AND pg_catalog.strpos(
                 node_value #>> '{}',
                 '[deleted account]'
               ) > 0
         ORDER BY pg_catalog.cardinality(node_path) DESC, node_path
      LOOP
        IF pg_catalog.cardinality(marked_string_path) = 0 THEN
          normalized_patch_value :=
            pg_catalog.to_jsonb('[deleted account]'::text);
        ELSE
          normalized_patch_value := pg_catalog.jsonb_set(
            normalized_patch_value,
            marked_string_path,
            pg_catalog.to_jsonb('[deleted account]'::text),
            false
          );
        END IF;
      END LOOP;
      IF pg_catalog.cardinality(patch_path) = 0 THEN
        next_metadata := normalized_patch_value;
      ELSE
        next_metadata := pg_catalog.jsonb_set(
          next_metadata, patch_path, normalized_patch_value, true
        );
      END IF;
    END LOOP;
    IF NOT public.grainline_admin_audit_redaction_json_transition_safe(
      current_metadata, next_metadata
    ) THEN
      RAISE EXCEPTION 'Admin audit account-deletion metadata rebase is unsafe'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  next_reason := current_reason;
  IF update_reason AND next_reason IS NOT NULL THEN
    FOR reason_patch IN
      SELECT supplied.value
        FROM pg_catalog.jsonb_array_elements(
          source_effect.payload->'reasonPatches'
        ) WITH ORDINALITY AS supplied(value, position)
       ORDER BY supplied.position
    LOOP
      patch_length := (reason_patch.value->>'length')::integer;
      patch_replacement := reason_patch.value->>'replacement';
      search_position := 1;
      WHILE search_position <= pg_catalog.char_length(next_reason) - patch_length + 1 LOOP
        candidate_segment := pg_catalog.substr(
          next_reason, search_position, patch_length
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
    next_reason := pg_catalog.substr(next_reason, 1, 1000);
  END IF;

  UPDATE public."AdminAuditLog" AS audit
     SET metadata = CASE WHEN update_metadata THEN next_metadata ELSE audit.metadata END,
         reason = CASE WHEN update_reason THEN next_reason ELSE audit.reason END
   WHERE audit.id = p_log_id;
  GET DIAGNOSTICS affected_rows = ROW_COUNT;
  IF affected_rows <> 1 THEN
    RAISE EXCEPTION 'Admin audit account-deletion redaction target update drifted'
      USING ERRCODE = '55000';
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
     AND effect."claimToken" = p_claim_token;
  GET DIAGNOSTICS affected_rows = ROW_COUNT;
  IF affected_rows <> 1 THEN
    RAISE EXCEPTION 'Admin audit account-deletion effect completion drifted'
      USING ERRCODE = '55000';
  END IF;

  RETURN true;
END;
$grainline_admin_audit_account_deletion_redaction_apply$;

REVOKE ALL ON TABLE public."AdminAuditLog"
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime,
       grainline_account_deletion_runtime;

ALTER TABLE public."AdminAuditLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AdminAuditLog" FORCE ROW LEVEL SECURITY;

DO $grainline_admin_audit_rls_postflight$
DECLARE
  table_oid oid := 'public."AdminAuditLog"'::pg_catalog.regclass;
  side_effect_table_oid oid :=
    'public."AccountDeletionSideEffect"'::pg_catalog.regclass;
  account_deletion_oid oid := (
    SELECT oid FROM pg_catalog.pg_roles
     WHERE rolname = 'grainline_account_deletion_runtime'
  );
  table_owner oid;
  side_effect_privileges text[];
BEGIN
  SELECT relowner INTO table_owner FROM pg_catalog.pg_class WHERE oid = table_oid;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
     WHERE oid = table_oid AND relrowsecurity AND relforcerowsecurity
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = table_oid
  ) THEN
    RAISE EXCEPTION 'AdminAuditLog activation posture drifted';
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
    RAISE EXCEPTION 'AdminAuditLog activation left direct authority';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
     WHERE oid = side_effect_table_oid
       AND relrowsecurity AND relforcerowsecurity
  ) THEN
    RAISE EXCEPTION
      'AccountDeletionSideEffect hardened RLS posture drifted';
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
      'AccountDeletionSideEffect hardened policy catalog drifted';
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
      'AccountDeletionSideEffect hardened authority drifted';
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
    RAISE EXCEPTION 'AdminAuditLog trigger drifted after activation';
  END IF;
END
$grainline_admin_audit_rls_postflight$;

COMMIT;
