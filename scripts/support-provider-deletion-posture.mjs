import assert from "node:assert/strict";
import { readCasePosture } from "./pending-order-case-posture.mjs";
import { readShopPosture } from "./shop-update-removal-posture.mjs";
import { readRefundPosture } from "./order-refund-history-posture.mjs";
import { readSupportLedger } from "./support-provider-deletion-ledger.mjs";
import { SUPPORT_MANIFEST, SUPPORT_TARGET } from "./support-provider-deletion-stage.mjs";

const bodies = { pending: "a86a07ebc617e406e5cd4288f1c283e7ed3a267ca23e294a7e42a5056e07d782", applied: "600c195173744934a0162b8fa7a51a77f7794c31d3f17606c66054fd22f09bed" };
const hex = /^[0-9a-f]{64}$/u;
// Only the provider routine body may change. Bind the rest of every public
// function, both affected tables, the staff marker and all runtime roles.
const catalog = `
 WITH affected AS (
   SELECT t.oid,t.relowner,t.relacl,t.relrowsecurity,t.relforcerowsecurity,
     (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.attnum) FROM pg_attribute a
       WHERE a.attrelid=t.oid AND a.attnum>0) AS cols,
     (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.oid) FROM pg_policy p WHERE p.polrelid=t.oid) AS policies
   FROM pg_class t WHERE t.relnamespace='public'::regnamespace AND t.relkind='r'
     AND t.relname IN ('SupportRequest','User')
 ), runtimes AS (
   SELECT oid,rolname,rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolreplication,rolbypassrls,
     shobj_description(oid,'pg_authid') AS marker
   FROM pg_roles WHERE rolname IN ('grainline_app_runtime','grainline_staff_read_runtime','grainline_account_deletion_runtime')
 )
 SELECT current_setting('transaction_read_only')='on' AND current_setting('transaction_isolation')='repeatable read' AS read_only,
   current_user=session_user AND p.proowner=current_user::regrole AND
    (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE oid=p.proowner) AS owner_ok,
   (SELECT count(*)=2 AND bool_and(relowner=p.proowner AND relrowsecurity AND relforcerowsecurity
      AND policies IS NULL AND NOT row_security_active(oid)) FROM affected) AS protected,
   (SELECT count(*)=3 AND bool_and(rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR
     rolinherit OR rolreplication OR rolbypassrls)
     AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
     AND NOT EXISTS (SELECT FROM affected a WHERE
       has_table_privilege(r.oid,a.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
       OR has_any_column_privilege(r.oid,a.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) FROM runtimes r) AS roles_ok,
   p.oid='public.grainline_support_request_provider_deletion_upsert(text)'::regprocedure
    AND p.prokind='f' AND l.lanname='plpgsql' AND p.prosecdef AND NOT p.proleakproof AND NOT p.proisstrict
    AND p.provolatile='v' AND p.proparallel='u' AND NOT p.proretset AND p.prorettype='text'::regtype
    AND p.proargnames=ARRAY['p_message'] AND p.proconfig=ARRAY['search_path=pg_catalog']
    AND p.pronargdefaults=0 AND p.provariadic=0 AND p.proargmodes IS NULL AS identity_ok,
   has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')
    AND NOT has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
    AND NOT has_function_privilege('grainline_account_deletion_runtime',p.oid,'EXECUTE')
    AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE a.is_grantable OR a.grantor<>p.proowner OR a.privilege_type<>'EXECUTE'
        OR a.grantee NOT IN (p.proowner,'grainline_app_runtime'::regrole::oid)) AS access_ok,
   encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS body,
   encode(sha256(convert_to(jsonb_build_array(to_jsonb(p)-'prosrc',
    (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.oid) FROM affected a),
    (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.oid) FROM runtimes r),
    (SELECT string_agg(encode(sha256(convert_to(to_jsonb(o)::text,'UTF8')),'hex'),'' ORDER BY o.oid)
      FROM pg_proc o WHERE o.pronamespace='public'::regnamespace AND o.oid<>p.oid))::text,'UTF8')),'hex') AS preserved
 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
 WHERE p.pronamespace='public'::regnamespace AND p.proname='grainline_support_request_provider_deletion_upsert'`;

// Return only a decision. A true origin for an ambiguous old request cannot
// be reconstructed from its contents. Repeat inside the locked migration.
const evidence = `
 SELECT NOT EXISTS (SELECT FROM public."SupportRequest"
   WHERE "userId" IS NOT NULL AND topic='delete' AND kind='DATA_REQUEST' AND status IN ('OPEN','IN_PROGRESS')
   AND (("emailSentAt" IS NULL AND "emailLastError" IS NULL AND "emailDeliveryToken" IS NULL)
     OR "slaDueAt">"createdAt"+interval '45 days'))
 AND NOT ($1::boolean AND EXISTS (SELECT FROM public."SupportRequest" WHERE topic='provider-deletion'))
 AND NOT EXISTS (SELECT FROM public."SupportRequest"
    WHERE "userId" IS NOT NULL AND topic='provider-deletion' AND status IN ('OPEN','IN_PROGRESS')
    GROUP BY "userId" HAVING count(*)>1 OR bool_or(kind<>'DATA_REQUEST' OR "emailSentAt" IS NOT NULL
      OR "emailLastError" IS NOT NULL OR "emailDeliveryToken" IS NOT NULL)) AS ready`;

export async function readSupportPosture(client, state) {
  assert.ok(state === "pending" || state === "applied");
  const { rows } = await client.query(catalog);
  assert.equal(rows.length, 1);
  const [row] = rows;
  for (const field of ["read_only", "owner_ok", "protected", "roles_ok", "identity_ok", "access_ok"]) {
    assert.equal(row[field], true, field);
  }
  assert.equal(row.body, bodies[state]);
  assert.match(row.preserved, hex);
  assert.deepEqual((await client.query(evidence, [state === "pending"])).rows, [{ ready: true }]);
  return row.preserved;
}

export async function readSupportSnapshot(client, sources) {
  const ledger = await readSupportLedger(client, sources);
  const casePosture = await readCasePosture(client, "applied");
  const shopPosture = await readShopPosture(client, "applied");
  const { installed } = await readRefundPosture(client, "applied");
  const preserved = await readSupportPosture(client, ledger.state);
  return { ...ledger, casePosture, shopPosture, installed, preserved };
}

export function compareSupportReceipts(before, after) {
  assert.equal(after.target, SUPPORT_TARGET);
  assert.equal(after.manifest, SUPPORT_MANIFEST);
  assert.equal(after.state, "applied");
  assert.equal(after.applied, 474);
  assert.match(after.release, /^[a-f0-9]{40}$/u);
  assert.match(after.runId, /^[1-9][0-9]*$/u);
  for (const field of ["peerHistory", "shopHistory", "refundHistory", "targetHistory", "casePosture", "shopPosture", "installed", "preserved"]) {
    assert.match(after[field], hex);
  }
  assert.deepEqual(before, before.state === "pending"
    ? { ...after, state: "pending", applied: 473, targetHistory: null }
    : after);
}
