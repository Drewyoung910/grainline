// Compare the actual catalog before and after installing the read-only shortcut.
// This complements the existing predecessor check. It never edits its observations.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export const lookupName = "20261231115400_shortcut_empty_refund_history";
export const lookupChecksum = "f3b7255dd16bfef52c409328eefacf0e8941302028f42eacd68bd3757f0e2ac7";
const predecessor = "20261231115300_read_staff_support_ticket";
const previousChecksum = "8b049fb37c1be8a17ede5ea5d38c98d89874cceb9c58eb5dae05ff1b447a6f5c";
const currentBody = "b6386cdb275725569a66068c0970293b31aa27c0bc65077c700ddd8a4a6ea6e1";
const nextBody = "c14e23a0b494936c31b041c246a01185048c2698a305570f60f864944afd9213";
const hex = /^(?!0{64}$)[0-9a-f]{64}$/u;
const digest = (s) => createHash("sha256").update(JSON.stringify(s)).digest("hex");

const definition = `
 SELECT p.oid::text AS id, l.lanname AS language,
        encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS body,
        (p.oid='public.grainline_order_refund_evidence_v2(text)'::regprocedure
         AND p.proowner=current_user::regrole AND p.prokind='f'
         AND p.prosecdef AND NOT p.proleakproof AND NOT p.proisstrict
         AND p.proconfig=ARRAY['search_path=pg_catalog'] AND p.proparallel='s'
         AND p.provolatile='s' AND p.proretset AND p.pronargdefaults=0
         AND NOT EXISTS (
           SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
           WHERE a.grantee<>p.proowner OR a.grantor<>p.proowner OR a.is_grantable)
         AND NOT has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')
         AND NOT has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
         AND NOT has_function_privilege('grainline_account_deletion_runtime',p.oid,'EXECUTE')
        ) AS internal
 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
 WHERE p.pronamespace='public'::regnamespace AND p.proname='grainline_order_refund_evidence_v2'`;

// Only this OID's language and source may differ. Hash in the database, so
// no procedure text or role details enter the release receipt.
const inventory = `
 WITH relations AS (
   SELECT oid,relname,relkind,relowner,relacl,relrowsecurity,relforcerowsecurity
     FROM pg_class WHERE relnamespace='public'::regnamespace
 ), parts AS (
   SELECT 'routine' AS kind, p.oid::text AS id,
          CASE WHEN p.oid=$1::oid THEN to_jsonb(p)-'prolang'-'prosrc' ELSE to_jsonb(p) END AS data
   FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
   UNION ALL SELECT 'relation',r.oid::text,to_jsonb(r) FROM relations r
   UNION ALL SELECT 'column',a.attrelid::text||'/'||a.attnum::text,to_jsonb(a)
     FROM pg_attribute a JOIN relations r ON r.oid=a.attrelid WHERE a.attnum>0
   UNION ALL SELECT 'policy',p.oid::text,to_jsonb(p) FROM pg_policy p JOIN relations r ON r.oid=p.polrelid
   UNION ALL SELECT 'trigger',t.oid::text,to_jsonb(t) FROM pg_trigger t JOIN relations r ON r.oid=t.tgrelid
   UNION ALL SELECT 'namespace',n.oid::text,to_jsonb(n) FROM pg_namespace n WHERE n.nspname='public'
   UNION ALL SELECT 'role',r.oid::text,to_jsonb(r)-'rolpassword' FROM pg_roles r
   UNION ALL SELECT 'membership',m.oid::text,to_jsonb(m) FROM pg_auth_members m
   UNION ALL SELECT 'default',d.oid::text,to_jsonb(d) FROM pg_default_acl d
 )
 SELECT kind, count(*)::int AS size, encode(sha256(convert_to(string_agg(
     id||'='||encode(sha256(convert_to(data::text,'UTF8')),'hex'),',' ORDER BY id COLLATE "C"),'UTF8')),'hex') AS fingerprint
 FROM parts GROUP BY kind ORDER BY kind COLLATE "C"`;

const history = `
 SELECT migration_name,checksum,applied_steps_count,logs IS NULL AS clean,
        (extract(epoch FROM started_at)*1000000)::bigint::text AS started,
        (extract(epoch FROM finished_at)*1000000)::bigint::text AS finished,
        (extract(epoch FROM rolled_back_at)*1000000)::bigint::text AS reversed,
        (finished_at BETWEEN started_at AND clock_timestamp()) AS done,
        encode(sha256(convert_to(to_jsonb(m)::text,'UTF8')),'hex') AS hash
 FROM public._prisma_migrations m ORDER BY id COLLATE "C"`;

function applied(rows, name, checksum) {
  const selected = rows.filter((r) => r.migration_name === name);
  assert.equal(selected.length, 1);
  const [row] = selected;
  assert.equal(row.checksum, checksum);
  assert.equal(row.clean, true);
  assert.equal(row.applied_steps_count, 1);
  assert.equal(row.reversed, null);
  assert.equal(row.done, true);
  assert.match(row.hash, hex);
  assert.match(row.started, /^[1-9][0-9]*$/u);
  for (const peer of rows) {
    if (peer === row) continue;
    const end = peer.finished ?? peer.reversed;
    assert.match(end, /^[1-9][0-9]*$/u);
    assert.ok(BigInt(end) < BigInt(row.started));
  }
  return row.hash;
}

export async function readLookupDefinition(client, phase) {
  assert.ok(phase === "before" || phase === "after");
  const installed = phase === "after";
  const { rows: ops } = await client.query(definition);
  assert.equal(ops.length, 1);
  const [op] = ops;
  assert.equal(op.internal, true);
  assert.equal(op.language, installed ? "plpgsql" : "sql");
  assert.equal(op.body, installed ? nextBody : currentBody);
  return op;
}

export async function inspectLookup(client, phase) {
  assert.ok(phase === "before" || phase === "after");
  const installed = phase === "after";
  const { rows: context } = await client.query(`SELECT
    current_setting('transaction_read_only')='on' AND current_setting('transaction_isolation')='repeatable read'
    AND current_setting('search_path')='pg_catalog' AND session_user=current_user
    AND current_setting('server_version_num')::int / 10000=17 AS ok`);
  assert.deepEqual(context, [{ ok: true }]);
  const op = await readLookupDefinition(client, phase);
  const { rows: ledger } = await client.query(history);
  assert.equal(ledger.length, 484 + Number(installed));
  const peers = ledger.filter((row) => row.migration_name !== lookupName);
  assert.equal(peers.length, 484);
  const parent = applied(peers, predecessor, previousChecksum);
  const receipt = installed ? applied(ledger, lookupName, lookupChecksum) : null;
  const { rows } = await client.query(inventory, [op.id]);
  for (const kind of ["routine", "relation", "column", "policy", "namespace", "role"]) {
    const part = rows.find((r) => r.kind === kind);
    assert.ok(part?.size > 0);
    assert.match(part.fingerprint, hex);
  }
  return { oid: op.id, phase, body: op.body, parent, receipt, catalog: digest(rows), prior: digest(peers.map((r) => r.hash)) };
}

export function compareLookup(before, after) {
  assert.match(before.oid, /^[1-9][0-9]*$/u);
  for (const key of ["parent", "catalog", "prior"]) assert.match(before[key], hex);
  assert.equal(before.phase, "before");
  assert.equal(before.body, currentBody);
  assert.equal(before.receipt, null);
  assert.match(after.receipt, hex);
  assert.notEqual(after.receipt, before.parent);
  assert.deepEqual(after, { ...before, phase: "after", body: nextBody, receipt: after.receipt });
}
