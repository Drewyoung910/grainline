import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { readCasePosture } from "./pending-order-case-posture.mjs";
import { readShopPosture } from "./shop-update-removal-posture.mjs";
import { readRefundPosture } from "./order-refund-history-posture.mjs";
import { compareLabelLedgers, readLabelLedger } from "./order-label-rollout-ledger.mjs";
import { LABEL_STEPS } from "./order-label-rollout-stage.mjs";

const hex = /^[a-f0-9]{64}$/u;
// Preserve the installed provider writer, its access and both protected
// tables. Shipping never decides which historical support requests qualify.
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

async function checkExistingAccess(client) {
  const { rows } = await client.query(catalog);
  assert.equal(rows.length, 1);
  const [row] = rows;
  for (const field of ["read_only", "owner_ok", "protected", "roles_ok", "identity_ok", "access_ok"]) {
    assert.equal(row[field], true, field);
  }
  assert.equal(row.body, "a86a07ebc617e406e5cd4288f1c283e7ed3a267ca23e294a7e42a5056e07d782");
  assert.match(row.preserved, hex);
}

const inventory = `
  SELECT to_regclass('public.db1_label_dispatch') IS NOT NULL AS journal,
    (SELECT count(*)::integer FROM pg_proc WHERE pronamespace='public'::regnamespace
      AND proname='db1_label_frozen') AS guards,
    to_regnamespace('postage965') IS NOT NULL AS snapshot,
    EXISTS(SELECT FROM pg_attribute WHERE attrelid='public."SellerProfilePrivate"'::regclass
      AND attname='shipFromRevision' AND NOT attisdropped) AS revision,
    (SELECT count(*)::integer FROM pg_proc WHERE pronamespace='public'::regnamespace
      AND proname = ANY($1::text[])) AS writers,
    (SELECT encode(sha256(convert_to(string_agg(encode(sha256(convert_to(
      to_jsonb(p)::text,
      'UTF8')),'hex'),'' ORDER BY p.oid),'UTF8')),'hex')
      FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
        AND p.proname<>'db1_label_frozen') AS retained`;

// Every existing function body and access list must stay unchanged.
const retainedFunctions = [
  "grainline_order_seller_label_claim",
  "grainline_order_seller_fulfillment_transition",
  "grainline_order_seller_label_provider_record",
  "grainline_order_seller_label_download",
  "grainline_order_buyer_summary_page",
  "grainline_order_buyer_summary_after_page",
];

function assertions(root, applied) {
  const step = LABEL_STEPS.at(-1);
  const bytes = readFileSync(join(root, "prisma/migrations", step.name, "migration.sql"));
  assert.equal(sha256(bytes), step.checksum);
  const text = bytes.toString("utf8");
  function block(tag) {
    const marker = "$" + tag + "$";
    const start = text.indexOf("DO " + marker);
    const end = text.indexOf(marker + ";", start);
    assert.ok(start >= 0 && end > start);
    return text.slice(start, end + marker.length + 1);
  }
  const checks = [block("preflight"), block("journal_stage"), block("no_cutover"),
    block("pair_check")];
  if (applied >= 474) checks.push(block("journal"));
  if (applied >= 475) checks.push(block("snapshot"));
  return checks;
}

// The catalog comparison runs in a repeatable-read, read-only transaction.
export async function readLabelSnapshot(client, sources, target, root = process.cwd(), inventoryReceipt) {
  const ledger = await readLabelLedger(client, sources, target);
  const casePosture = await readCasePosture(client, "applied");
  const shopPosture = await readShopPosture(client, "applied");
  const { installed } = await readRefundPosture(client, "applied", inventoryReceipt);
  await checkExistingAccess(client);
  const { rows } = await client.query(inventory, [retainedFunctions]);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.journal, ledger.applied >= 474);
  assert.equal(row.guards, row.journal ? 1 : 0);
  assert.equal(row.snapshot, ledger.applied >= 475);
  assert.equal(row.revision, row.snapshot);
  assert.equal(row.writers, retainedFunctions.length);
  assert.match(row.retained, hex);
  for (const query of assertions(root, ledger.applied)) await client.query(query);
  return { ledger, casePosture, shopPosture, installed, retained: row.retained };
}

export function compareLabelSnapshots(before, after) {
  compareLabelLedgers(before.ledger, after.ledger);
  for (const field of ["casePosture", "shopPosture", "installed", "retained"]) {
    assert.match(after[field], hex);
  }
  assert.deepEqual(before, { ...after, ledger: before.ledger });
}
