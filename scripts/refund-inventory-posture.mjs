import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as featured from "./featured-choices-posture.mjs";
import * as mail from "./message-recipient-posture.mjs";
import * as preferences from "./review-reply-posture.mjs";
import * as notice from "./review-notice-posture.mjs";
import * as owner from "./support-export-posture.mjs";
import { lookupName, lookupChecksum, readLookupDefinition, inspectLookup } from "./refund-lookup-posture.mjs";
import * as staff from "./staff-ticket-posture.mjs";
import { STAFF_TICKET_BODY } from "./private-table-preparation-catalog.mjs";

export const successor = "20261231115500_correct_order_refund_inventory";
export const checksum = "ff98430821c5bcef4c03fe199fd04dca700d79ba7f092fe03ae2ccdd94c2f203";
export const manifest = "322b3ca3037c69a39720e51227ebda83da2593488c0a22421c70f0bf04aaedb8";
const sha = (data) => createHash("sha256").update(data).digest("hex");
const hex = /^[0-9a-f]{64}$/u;

export function checkedPrefix(sources) {
  const files = [...sources];
  assert.equal(files.length, 486);
  assert.equal(sha(files.map(([name, hash]) => name + " " + hash + "\n").join("")), manifest);
  assert.deepEqual(files.pop(), [successor, checksum]);
  const prefix = new Map(files);
  assert.deepEqual(files.pop(), [lookupName, lookupChecksum]);
  staff.checkedPrefix(new Map(files));
  return prefix;
}

export const inventoryLedger = mail.sealedLedger.replace(
  "SELECT encode", "SELECT finished_at <= clock_timestamp() AS settled, encode",
);

// CI and the protected history have different older rows but the same seven
// committed predecessors. Match their strict ordering in the migration.
function partition(rows, name, digest) {
  const previous = rows.filter((r) => r.migration_name !== name);
  assert.equal(previous.length, rows.length - 1);
  const row = rows.find((r) => r.migration_name === name);
  assert.match(row.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  assert.equal(row.checksum, digest);
  assert.equal(row.settled, true);
  assert.equal(row.applied_steps_count, 1);
  assert.equal(row.log_empty, true);
  assert.equal(row.rolled_back_at, null);
  assert.equal(row.rolled_back_us, null);
  assert.ok(row.finished_at instanceof Date && Number.isFinite(row.finished_at.getTime()));
  assert.match(row.started_us, /^[1-9][0-9]*$/u);
  assert.match(row.finished_us, /^[1-9][0-9]*$/u);
  const start = BigInt(row.started_us);
  assert.ok(start <= BigInt(row.finished_us));
  for (const prior of previous) {
    assert.notEqual(prior.id, row.id);
    const end = prior.finished_us ?? prior.rolled_back_us;
    assert.match(end, /^[1-9][0-9]*$/u);
    assert.ok(BigInt(end) < start);
  }
  return previous;
}

export function inventoryAttempts(rows, phase) {
  assert.ok(phase === "before" || phase === "after");
  const installed = phase === "after";
  assert.equal(rows.length, 485 + Number(installed));
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
  for (const row of rows) assert.match(row.tuple_hash, hex);
  const previous = installed ? partition(rows, successor, checksum) : rows;
  assert.ok(!previous.some((r) => r.migration_name === successor));
  let prior = partition(previous, lookupName, lookupChecksum);
  for (const step of [staff, owner, notice, preferences, mail, featured]) {
    prior = partition(prior, step.successor, step.checksum);
  }
  const history = sha(previous.map((r) => r.tuple_hash).sort().join(""));
  const receipt = installed ? rows.find((r) => r.migration_name === successor).tuple_hash : null;
  return { previous, history, receipt };
}

const bodies = {
  before: [
    "2f1f84d731b8bdc7dfad52944d8fe13591560ea6fb2d7b788fc837a9aaed67d4",
    "e18d0082ac55f26dd825be4dc86e52a6c4000266a5e737636d0bb65d84877f30",
    "f70e758f6b40f8e65fbacd046d4259587c0a5d26232281b46110a9f0658df59e",
    "824f2752ea9c7f260a1eb63de6c9756a4b4086a1d9cb7d72c39d5f0c843e24c9",
    "02509c7304e27a7e0a7cfa11a9a5a05dd65aff4aa37d8670666fb95de773b460",
    "dff2425ab10ad25fd66618fa878cf3d1fd71aba3e5a72f7b6ab092bfef41240f",
  ],
  after: [
    "d8d5944b9adf221aeb6b99af8f6ba78bfc17cc2f19f88ce14a8db4a54d00d708",
    "f6b6797cf580654ad6cd9f791ff019eb2c7276219e12a365e8c3b27b7333df62",
    "80549f0f91ae67c839eadbb03be1bfe91084f843357905a4f7d9078e5e53458a",
    "7b2220aa4656f80dbc80673b8d25236c3a4d58d3c87a0aac11f8e0af0a1c01e9",
    "db54f82f2c03289d4c17f824174cea6cc6642d0f3bfd7fa49a391c1ba97caacd",
    "bedabd2416555eb1986de81aa33f78069836f3e03fa29bf87773eccf817db51b",
  ],
};

// Match the six exact identities in migration order. Preserve complete public
// metadata, omitting only the six bodies checked independently for each phase.
const catalog = `
 WITH expected(n, signature, app, reader) AS (VALUES
   (1,'public.grainline_seller_refund_record(text,text,bigint,text,text,text,integer)'::regprocedure::oid,true,false),
   (2,'public.grainline_blocked_checkout_refund_record_core(text,bigint,text,bigint,text,text,text,integer)'::regprocedure::oid,false,false),
   (3,'public.grainline_case_staff_resolution_prepare(text,text,public."CaseResolution",integer,jsonb)'::regprocedure::oid,true,false),
   (4,'public.grainline_case_staff_resolution_finalize(text,text)'::regprocedure::oid,true,false),
   (5,'public.grainline_case_staff_resolution_recovery_finalize(text,text)'::regprocedure::oid,true,false),
   (6,'public.grainline_order_staff_detail(text,text)'::regprocedure::oid,false,true)
 ), routines AS (
   SELECT p.oid, s.n, encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS body,
     p.oid=s.signature AND p.proowner=current_user::regrole AND p.prokind='f'
       AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
       AND p.prosecdef AND NOT p.proleakproof AND NOT p.proisstrict AND p.pronargdefaults=0
       AND p.provariadic=0 AND p.proconfig=ARRAY['search_path=pg_catalog']
       AND CASE WHEN s.reader THEN p.proretset AND p.prorettype='record'::regtype
                   AND p.proparallel='s' AND p.provolatile='s'
                ELSE NOT p.proretset AND p.prorettype='jsonb'::regtype
                   AND p.proparallel='u' AND p.provolatile='v' END AS identity_ok,
     has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')=s.app
       AND NOT has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
       AND NOT has_function_privilege('grainline_account_deletion_runtime',p.oid,'EXECUTE')
       AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
         WHERE a.is_grantable OR a.grantor<>p.proowner OR a.privilege_type<>'EXECUTE'
           OR (a.grantee<>p.proowner AND (NOT s.app OR a.grantee<>'grainline_app_runtime'::regrole))) AS access_ok
   FROM expected s JOIN pg_proc original ON original.oid=s.signature
   JOIN pg_proc p ON p.pronamespace='public'::regnamespace AND p.proname=original.proname
 ), actors AS (
   SELECT oid,rolname,rolcanlogin,rolsuper,rolinherit,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls,
     shobj_description(oid,'pg_authid') AS marker
   FROM pg_roles WHERE rolname IN (current_user,'grainline_app_runtime','grainline_staff_read_runtime','grainline_account_deletion_runtime')
 ), relations AS (
   SELECT t.oid,t.relname,t.relkind,t.relowner,t.relacl,t.relrowsecurity,t.relforcerowsecurity,
     (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=t.oid AND a.attnum>0) AS cols,
     (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.oid) FROM pg_policy p WHERE p.polrelid=t.oid) AS policies
   FROM pg_class t WHERE t.relnamespace='public'::regnamespace
 )
 SELECT current_user=session_user AND current_setting('search_path')='pg_catalog'
     AND current_setting('transaction_read_only')='on'
     AND current_setting('transaction_isolation')='repeatable read'
     AND (SELECT count(*)=4 AND bool_and(rolcanlogin AND
       CASE WHEN rolname=current_user THEN
          (rolname='neondb_owner' AND current_database()='neondb' AND rolbypassrls AND NOT rolsuper)
          OR (rolname='ci' AND current_database()='grainline_ci' AND rolsuper)
        ELSE NOT (rolsuper OR rolinherit OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
         AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid) END) FROM actors r) AS roles_ok,
   (SELECT count(*)=6 AND bool_and(identity_ok IS TRUE) FROM routines) AS identity_ok,
   (SELECT bool_and(access_ok IS TRUE) FROM routines) AS access_ok,
   (SELECT array_agg(body ORDER BY n) FROM routines) AS bodies,
   (SELECT count(*)=7 FROM relations t WHERE relkind='r' AND relowner=current_user::regrole
      AND relname IN ('Order','OrderItem','OrderPaymentEvent','CheckoutStockReservation','Listing','Case','CaseResolutionClaim')
      AND relrowsecurity AND relforcerowsecurity AND NOT row_security_active(t.oid)
      AND CASE WHEN relname='Listing' THEN
        (SELECT count(*)=1 AND bool_and(polname='listing_public_select' AND polcmd='r' AND polpermissive
           AND polroles=ARRAY['grainline_app_runtime'::regrole::oid] AND polwithcheck IS NULL)
           FROM pg_policy WHERE polrelid=t.oid)
        ELSE policies IS NULL END
      AND NOT EXISTS (SELECT FROM actors r WHERE r.rolname IN ('grainline_app_runtime','grainline_staff_read_runtime')
        AND (has_table_privilege(r.oid,t.oid,CASE WHEN current_setting('server_version_num')::int >= 170000
          THEN 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN'
          ELSE 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER' END)
          OR (t.relname<>'Listing' AND has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES'))))) AS tables_ok,
   encode(sha256(convert_to(jsonb_build_array(
     (SELECT string_agg(encode(sha256(convert_to(
       (CASE WHEN o.oid IN (SELECT oid FROM routines) THEN to_jsonb(o)-'prosrc' ELSE to_jsonb(o) END)::text,
       'UTF8')),'hex'),'' ORDER BY o.oid) FROM pg_proc o WHERE o.pronamespace='public'::regnamespace),
     (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.oid) FROM actors r),
     (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.oid) FROM relations t),
     (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.oid) FROM pg_default_acl a),
     (SELECT to_jsonb(n) FROM pg_namespace n WHERE oid='public'::regnamespace)
   )::text,'UTF8')),'hex') AS preserved`;

export async function readInventoryCatalog(client, phase) {
  assert.ok(phase === "before" || phase === "after");
  const { rows } = await client.query(catalog);
  assert.equal(rows.length, 1);
  const [row] = rows;
  for (const field of ["roles_ok", "identity_ok", "access_ok", "tables_ok"]) assert.equal(row[field], true, field);
  assert.deepEqual(row.bodies, bodies[phase]);
  assert.match(row.preserved, hex);
  return { bodies: row.bodies, preserved: row.preserved };
}

// The lookup changes six fingerprints in the earlier staff view. Bind its own
// protected postflight separately from the independently reviewed staff view.
export async function verifyLookupParent(client, predecessor, approvedSnapshot) {
  assert.match(predecessor, approved);
  assert.match(approvedSnapshot, approved);
  const observation = await inspectLookup(client, "after");
  const actual = { target: lookupName, predecessor, observation };
  assert.equal(canonicalDigest(actual), approvedSnapshot, "installed 1154 predecessor changed");
}

const approved = /^(?!0{64}$)[a-f0-9]{64}$/u;
function canonicalDigest(value) {
  const canonical = JSON.stringify(value, (_, obj) =>
    obj && typeof obj === "object" && !Array.isArray(obj)
      ? Object.fromEntries(Object.keys(obj).sort().map((key) => [key, obj[key]]))
      : obj,
  );
  return sha(canonical);
}

function requireStaff(value, trustedDigest) {
  assert.match(trustedDigest, approved);
  assert.equal(canonicalDigest(value), trustedDigest, "installed 1153 predecessor changed");
}

export async function readInventory(client, sources, root, phase, trustedDigest) {
  assert.match(trustedDigest, approved);
  const prefix = checkedPrefix(sources);
  const inventory = await readInventoryCatalog(client, phase);
  // Only intercept the exact unfiltered query used by the 1153 reader.
  // The ordered checksum check consumes 1154 separately. Keep it in the history digest.
  // The staff reader independently validates all 484 earlier receipts.
  const { rows } = await client.query(inventoryLedger);
  const checked = inventoryAttempts(rows, phase);
  await readLookupDefinition(client, "after");
  let consumed = false;
  const predecessor = await staff.readStaffTicket({
    async query(sql, ...values) {
      if (sql !== inventoryLedger) return client.query(sql, ...values);
      assert.equal(values.length, 0);
      assert.equal(consumed, false);
      consumed = true;
      return { rows: checked.previous.filter(row => row.migration_name !== lookupName) };
    },
  }, new Map([...prefix].slice(0, -1)), root, "after", trustedDigest, {
    lookup: checked.previous.find(r => r.migration_name === lookupName).tuple_hash,
    inventory: checked.receipt ?? undefined,
  });
  assert.equal(consumed, true);
  if (phase === "before") requireStaff(predecessor, trustedDigest);
  return {
    successor, manifest, receipt: checked.receipt, history: checked.history, predecessor, ...inventory,
  };
}

function validate(value, phase) {
  assert.equal(value.successor, successor);
  assert.equal(value.manifest, manifest);
  assert.match(value.history, hex);
  if (phase === "before") assert.equal(value.receipt, null);
  else assert.match(value.receipt, approved);
  assert.deepEqual(value.bodies, bodies[phase]);
  assert.match(value.preserved, hex);
  const ticket = value.predecessor;
  assert.equal(ticket.target, staff.successor);
  assert.equal(ticket.manifest, staff.manifest);
  assert.equal(ticket.body, STAFF_TICKET_BODY);
  assert.match(ticket.receipt, approved);
  const support = ticket.predecessor;
  assert.equal(support.target, owner.successor);
  assert.equal(support.manifest, owner.manifest);
  assert.equal(support.reader.phase, "after");
  assert.equal(support.reader.checksum, owner.checksum);
  assert.match(support.permissions, hex);
  assert.match(support.receipt, approved);
  const sender = support.predecessor;
  assert.equal(sender.successor, notice.successor);
  assert.equal(sender.manifest, notice.manifest);
  assert.match(sender.preferenceReceipt, approved);
  assert.match(sender.receipt, approved);
  mail.validateRecipient(sender.predecessor, "after");
}

export function verifyInventoryBefore(before, trustedDigest) {
  requireStaff(before.predecessor, trustedDigest);
  validate(before, "before");
}

export function compareInventory(before, after, trustedDigest) {
  verifyInventoryBefore(before, trustedDigest);
  validate(after, "after");
  const expected = structuredClone(before);
  expected.receipt = after.receipt;
  expected.bodies = bodies.after;
  // Five earlier fingerprints include the six replacement bodies. Every
  // other value, including our digest excluding only those bodies, is fixed.
  const support = expected.predecessor.predecessor;
  const next = after.predecessor.predecessor;
  const recipient = support.predecessor.predecessor;
  const current = next.predecessor.predecessor;
  const labels = recipient.predecessor.predecessor;
  const installed = current.predecessor.predecessor;
  for (const [a, b, key] of [
    [support.reader, next.reader, "preserved"],
    [support.predecessor, next.predecessor, "preserved"],
    [recipient, current, "preserved"],
    [labels, installed, "preserved"],
    [labels.snapshot, installed.snapshot, "retained"],
  ]) {
    assert.match(a[key], hex);
    assert.match(b[key], hex);
    assert.notEqual(a[key], b[key]);
    a[key] = b[key];
  }
  assert.deepEqual(after, expected);
}
