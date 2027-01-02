import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkedPrefix as noticePrefix,
  readNotice,
  successor as notice,
  manifest as noticeManifest,
} from "./review-notice-posture.mjs";

export const checksum = "549901a5ee5dabee02c9db6b5a50b78f6c30a8cadbf7b6194810e13f965ff048";
export const successor = "20261231115200_isolate_internal_support_exports";
export const manifest = "c62e82bfe803be16d101235519d28ea40be7366594132c1746add1fe1bbc822f";
const sha = (value) => createHash("sha256").update(value).digest("hex");
const hex = /^[a-f0-9]{64}$/u;

const canonical = (data) =>
  JSON.stringify(data, (_, a) =>
    a && typeof a === "object" && !Array.isArray(a)
      ? Object.fromEntries(
          Object.keys(a)
            .sort()
            .map((k) => [k, a[k]]),
        )
      : a,
  );

// This is the independently approved 1151 postflight snapshot, without its release envelope.
// The caller must obtain the digest separately, never from this inspection.
function requireNotice(value, trustedDigest) {
  assert.match(trustedDigest, hex);
  assert.equal(value.successor, notice);
  assert.equal(value.manifest, noticeManifest);
  assert.equal(sha(canonical(value)), trustedDigest, "installed 1151 predecessor changed");
}

// Reuse only the read-only observation from the exact reviewed file.
function readerQuery(root) {
  const sql = readFileSync(join(root, "prisma/migrations", successor, "migration.sql"), "utf8");
  assert.equal(sha(sql), checksum);
  const query = sql.split("SELECT * INTO STRICT snapshot FROM (\n")[1].split("    ) AS observation;")[0];
  assert.equal(sha(query), "7dcc15cd4450ac1c96cb57871407b238f7a3707ee1c3fa1118968e4a1fb5189c");
  return query;
}

export function checkedPrefix(sources) {
  const entries = [...sources];
  assert.equal(entries.length, 483);
  assert.equal(sha(entries.map(([name, hash]) => name + " " + hash + "\n").join("")), manifest);
  assert.deepEqual(entries.pop(), [successor, checksum]);
  const prior = new Map(entries);
  noticePrefix(prior);
  return prior;
}

// Match only the predecessor's exact unfiltered query. The historical sources stay intact.
const ledger = `
    SELECT logs IS NULL AS log_empty, id, migration_name, checksum, finished_at, rolled_back_at, applied_steps_count,
           (EXTRACT(EPOCH FROM started_at) * 1000000)::bigint::text AS started_us,
           (EXTRACT(EPOCH FROM finished_at) * 1000000)::bigint::text AS finished_us,
           (EXTRACT(EPOCH FROM rolled_back_at) * 1000000)::bigint::text AS rolled_back_us
      FROM public._prisma_migrations`;
const sealedLedger =
  ledger.replace(
    "SELECT logs",
    "SELECT encode(sha256(convert_to(to_jsonb(m)::text,'UTF8')),'hex') AS tuple_hash, logs",
  ) + " m";
const allAttempts = sealedLedger.replace(
  "SELECT encode",
  "SELECT finished_at <= clock_timestamp() AS settled, encode",
);
function partition(rows, phase) {
  assert.ok(phase === "before" || phase === "after");
  assert.equal(rows.length, 482 + Number(phase === "after"));
  const previous = rows.filter((r) => r.migration_name !== successor);
  assert.equal(previous.length, 482);
  for (const r of rows) assert.match(r.tuple_hash, hex);
  if (phase === "before") return { previous, receipt: null };
  const row = rows.find((r) => r.migration_name === successor);
  assert.match(row.id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
  assert.equal(row.checksum, checksum);
  assert.equal(row.applied_steps_count, 1);
  assert.equal(row.log_empty, true);
  assert.equal(row.rolled_back_at, null);
  assert.equal(row.rolled_back_us, null);
  assert.equal(row.settled, true);
  assert.ok(row.finished_at instanceof Date && Number.isFinite(row.finished_at.getTime()));
  for (const s of [row.started_us, row.finished_us]) assert.match(s, /^[1-9][0-9]*$/u);
  const start = BigInt(row.started_us);
  assert.ok(start <= BigInt(row.finished_us));
  for (const old of previous) {
    assert.notEqual(old.id, row.id);
    const end = old.finished_us ?? old.rolled_back_us;
    assert.match(end, /^[1-9][0-9]*$/u);
    assert.ok(BigInt(end) < start);
  }
  return { previous, receipt: row.tuple_hash };
}

// The reader query binds all routine metadata and bodies except the one known delta.
// Cover the table access and role fields included in the changing mail digest.
const access = `
 WITH actors AS (
   SELECT oid,rolname,rolcanlogin,rolsuper,rolinherit,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls,
     shobj_description(oid,'pg_authid') AS marker FROM pg_roles
     WHERE rolname IN (current_user,'grainline_app_runtime','grainline_staff_read_runtime','grainline_account_deletion_runtime')
 ), relations AS (
   SELECT t.oid,t.relname,t.relkind,t.relowner,t.relacl,t.relrowsecurity,t.relforcerowsecurity,
     (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=t.oid AND a.attnum>0) AS cols,
     (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.oid) FROM pg_policy p WHERE p.polrelid=t.oid) AS policies
     FROM pg_class t WHERE t.relnamespace='public'::regnamespace
 )
 SELECT session_user=current_user AND current_user='neondb_owner' AND current_database()='neondb'
     AND current_setting('server_version_num')::int/10000=17
     AND (SELECT rolbypassrls AND NOT rolsuper FROM actors WHERE rolname=current_user) AS expected_owner,
   encode(sha256(convert_to(jsonb_build_array(
     (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.oid) FROM actors a),
     (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.oid) FROM relations t),
     (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.oid) FROM pg_default_acl d),
     (SELECT to_jsonb(n) FROM pg_namespace n WHERE oid='public'::regnamespace)
   )::text,'UTF8')),'hex') AS permissions`;

function validate(rows, phase) {
  assert.ok(phase === "before" || phase === "after");
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.match(row.preserved, hex);
  assert.deepEqual(row, {
    owner_ok: true,
    protected: true,
    roles_ok: true,
    inventory_ok: true,
    prior_ok: phase === "before",
    installed_ok: phase === "after",
    unreserved: true,
    preserved: row.preserved,
  });
  return { phase, checksum, preserved: row.preserved };
}
async function inspect(client, root, phase) {
  const result = await client.query(
    "SELECT current_setting('transaction_read_only')='on' AND current_setting('transaction_isolation')='repeatable read' AND current_setting('search_path')='pg_catalog' AS safe",
  );
  assert.deepEqual(result.rows, [{ safe: true }]);
  return validate((await client.query(readerQuery(root))).rows, phase);
}
function compareReader(before, after) {
  assert.match(before.preserved, hex);
  assert.deepEqual(before, { phase: "before", checksum, preserved: before.preserved });
  assert.deepEqual(after, { ...before, phase: "after" });
}

export async function readSupportExport(client, sources, root, phase, trustedDigest, inventoryReceipt) {
  assert.match(trustedDigest, hex);
  assert.ok(phase === "before" || phase === "after");
  const base = checkedPrefix(sources);
  const reader = await inspect(client, root, phase);
  const { rows } = await client.query(access);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].expected_owner, true);
  assert.match(rows[0].permissions, hex);
  let checked;
  const predecessor = await readNotice(
    {
      async query(sql, ...args) {
        if (sql !== sealedLedger) return client.query(sql, ...args);
        assert.equal(args.length, 0);
        assert.equal(checked, undefined);
        checked = partition((await client.query(allAttempts)).rows, phase);
        return { rows: checked.previous };
      },
    },
    base,
    root,
    "after",
    inventoryReceipt,
  );
  assert.ok(checked);
  if (phase === "before") requireNotice(predecessor, trustedDigest);
  return {
    target: successor,
    manifest,
    permissions: rows[0].permissions,
    reader,
    receipt: checked.receipt,
    predecessor,
  };
}

export function compareSupportExport(before, after, trustedDigest) {
  requireNotice(before.predecessor, trustedDigest);
  assert.equal(before.target, successor);
  assert.equal(before.manifest, manifest);
  assert.equal(before.receipt, null);
  assert.match(before.permissions, hex);
  assert.match(after.receipt, hex);
  compareReader(before.reader, after.reader);
  // The notice receipt seals the 481 earlier tuples plus its own complete tuple.
  // Only the next four public catalog fingerprints include this changed body.
  const expected = structuredClone(before);
  expected.receipt = after.receipt;
  expected.reader = after.reader;
  const old = expected.predecessor.predecessor,
    next = after.predecessor.predecessor;
  for (const [a, b, key] of [
    [expected.predecessor, after.predecessor, "preserved"],
    [old, next, "preserved"],
    [old.predecessor.predecessor, next.predecessor.predecessor, "preserved"],
    [old.predecessor.predecessor.snapshot, next.predecessor.predecessor.snapshot, "retained"],
  ]) {
    assert.match(b[key], hex);
    assert.notEqual(a[key], b[key]);
    a[key] = b[key];
  }
  assert.deepEqual(after, expected);
}
