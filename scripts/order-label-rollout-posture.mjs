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

// Preserve the broader table and writer checks before the later snapshot is staged.
const catalogGuard = `DO $preflight$
BEGIN
  -- Keep production on PostgreSQL 17. The CI role and owner checks below apply to both jobs.
  IF NOT (current_setting('server_version_num')::int/10000 = 17
          OR (current_setting('server_version_num')::int/10000 = 16
              AND session_user = 'ci' AND current_database() = 'grainline_ci')) OR NOT (
WITH owner_role AS (
  SELECT r.oid
  FROM pg_catalog.pg_roles r
  WHERE session_user = current_user AND current_user = r.rolname AND r.rolcanlogin
    AND ((r.rolname = 'ci' AND current_database() = 'grainline_ci' AND r.rolsuper)
         OR (r.rolname = 'neondb_owner' AND current_database()='neondb' AND NOT r.rolsuper AND r.rolbypassrls))
), protected(rel) AS (
  VALUES ('Order'), ('OrderItem'), ('OrderPaymentEvent'), ('StripeWebhookEvent'), ('SellerProfile'), ('SellerProfilePrivate'), ('OrderShippingRateQuote'), ('Listing'), ('User')
), matching AS (
  SELECT c.oid FROM protected t JOIN pg_catalog.pg_class c
    ON c.relname = t.rel AND c.relnamespace = 'public'::regnamespace
    JOIN owner_role o ON o.oid=c.relowner
   WHERE c.relrowsecurity AND c.relforcerowsecurity
     AND CASE WHEN c.relname='Listing' THEN
       (SELECT count(*)=1 AND bool_and(p.polname='listing_public_select' AND p.polcmd='r' AND p.polpermissive
         AND p.polroles=ARRAY['grainline_app_runtime'::regrole::oid] AND p.polwithcheck IS NULL)
        FROM pg_policy p WHERE p.polrelid=c.oid)
     ELSE NOT EXISTS (SELECT FROM pg_policy p WHERE p.polrelid=c.oid) END
     AND NOT EXISTS (SELECT FROM pg_catalog.pg_roles r
       WHERE r.rolname IN ('grainline_app_runtime','grainline_staff_read_runtime')
       AND pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
)
SELECT (SELECT count(*) FROM matching)=9 AND
 (SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname IN ('grainline_app_runtime','grainline_staff_read_runtime')
   AND rolcanlogin AND NOT (rolinherit OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolsuper))=2
  ) THEN RAISE EXCEPTION 'Order quote binding owner or predecessor access differs'; END IF;
END
$preflight$;`;
const writerGuard = `DO $no_cutover$
BEGIN
 IF EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN
    ('grainline_order_seller_label_preflight_v3','grainline_order_seller_label_quote_replace_v3',
     'grainline_stripe_checkout_order_create_v2','grainline_seller_origin_revision_on_change'))
   OR to_regnamespace('postage966') IS NOT NULL THEN
   RAISE EXCEPTION 'Unexpected shipping cutover';
 END IF;
END
$no_cutover$;`;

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
  const checks = [catalogGuard, block("journal_stage"), writerGuard,
    block("pair_check")];
  if (applied >= 474) checks.push(block("journal"));
  return checks;
}

// The catalog comparison runs in a repeatable-read, read-only transaction.
export async function readLabelSnapshot(client, sources, target, root = process.cwd()) {
  const ledger = await readLabelLedger(client, sources, target);
  const casePosture = await readCasePosture(client, "applied");
  const shopPosture = await readShopPosture(client, "applied");
  const { installed } = await readRefundPosture(client, "applied");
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
