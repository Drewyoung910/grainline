import assert from "node:assert/strict";

const bodies = {
  pending: "601c16ca75b6da9d251b88d81c83e69df0568d0f56ffea870122e1c5be0f4e31",
  applied: "929928090f5b50b718cd4e09f2d8f0ffab72343ba5b5d0c971e9a7110be063d2",
};

// Only prosrc may change. Compare the returned digest across the same database's snapshots.
const sql = `
  WITH runtimes AS (
    SELECT oid, rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole,
           rolinherit, rolreplication, rolbypassrls
    FROM pg_catalog.pg_roles
    WHERE rolname IN ('grainline_app_runtime','grainline_staff_read_runtime','grainline_account_deletion_runtime')
  ), affected AS (
    SELECT c.oid, c.relname, c.relowner, c.relacl, c.relrowsecurity, c.relforcerowsecurity,
      (SELECT jsonb_agg(to_jsonb(pol) ORDER BY pol.oid)
       FROM pg_catalog.pg_policy pol WHERE pol.polrelid = c.oid) AS policies,
      (SELECT jsonb_agg(jsonb_build_array(a.attnum, a.attname, a.atttypid, a.atttypmod, a.attnotnull,
                                         a.attisdropped, a.attacl) ORDER BY a.attnum)
       FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0) AS columns
    FROM pg_catalog.pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
      AND c.relname IN ('User','Order','OrderItem','Listing','SellerProfile','OrderPaymentEvent',
                        'Case','CaseMessage','CaseOpenApplication','AdminAuditLog')
  )
  SELECT current_setting('transaction_read_only') = 'on' AS read_only,
    encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS body,
    p.oid = pg_catalog.to_regprocedure('public.grainline_case_open(text,text,text,text)')
      AND p.prokind = 'f' AND lang.lanname = 'plpgsql' AND p.prosecdef
      AND p.provolatile = 'v' AND p.proparallel = 'u' AND NOT p.proretset
      AND p.prorettype = 'jsonb'::regtype AND NOT p.proleakproof AND NOT p.proisstrict
      AND p.pronargdefaults = 0 AND p.provariadic = 0 AND p.proargmodes IS NULL
      AND p.proargnames = ARRAY['p_actor_user_id','p_order_id','p_reason','p_description']
      AND p.proconfig = ARRAY['search_path=pg_catalog']::text[] AS identity_ok,
    current_user = session_user AND pg_get_userbyid(p.proowner) = current_user
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles o WHERE o.oid = p.proowner
                  AND (o.rolbypassrls OR o.rolsuper)) AS owner_ok,
    (SELECT count(*) = 3 AND bool_and(NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR
       r.rolinherit OR r.rolreplication OR r.rolbypassrls) AND
       NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid))
     FROM runtimes r) AS roles_ok,
    has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')
      AND NOT has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
      AND NOT has_function_privilege('grainline_account_deletion_runtime',p.oid,'EXECUTE')
      AND NOT EXISTS (
        SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee NOT IN (p.proowner, 'grainline_app_runtime'::regrole::oid)
           OR a.grantor <> p.proowner OR a.is_grantable OR a.privilege_type <> 'EXECUTE'
      ) AS access_ok,
    (SELECT count(*)::int FROM affected t
     WHERE t.relowner = p.proowner AND t.relrowsecurity AND t.relforcerowsecurity) AS owned_forced,
    encode(sha256(convert_to(jsonb_build_array(p.oid, p.proowner, p.proacl,
      (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.oid) FROM runtimes r),
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.oid) FROM affected t))::text,'UTF8')),'hex') AS posture
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language lang ON lang.oid = p.prolang
  WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'grainline_case_open'`;

// The caller owns the read-only transaction, release identity checks and grant audits.
export async function readCasePosture(client, state) {
  assert.ok(state === "pending" || state === "applied");
  const { rows } = await client.query(sql);
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.read_only, true);
  assert.equal(row.body, bodies[state]);
  assert.equal(row.identity_ok, true);
  assert.equal(row.owner_ok, true);
  assert.equal(row.roles_ok, true);
  assert.equal(row.access_ok, true);
  assert.equal(row.owned_forced, 10);
  assert.match(row.posture, /^[0-9a-f]{64}$/u);
  return row.posture;
}
