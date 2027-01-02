import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  manifest as mailManifest,
  readRecipient,
  successor as mail,
} from "./message-recipient-posture.mjs";
import {
  checkedPrefix as checkPreferences,
  successor as preferences,
  checksum as preferenceChecksum,
} from "./review-reply-posture.mjs";

export const successor = "20261231115100_enable_review_reply_notice";
export const checksum = "d66d601bd17c814436a1c9a4fe84e2a1fa039ab89370a55d1b1af053efa2afc2";
export const manifest = "29cf88f4f2f4511dac8c4bf2b9dc1b84b8d876e2b8cc8c5b7bb2836a038bf82e";
const sha = (data) => createHash("sha256").update(data).digest("hex");
const hex = /^[0-9a-f]{64}$/u;

export function checkedPrefix(sources) {
  const files = [...sources];
  assert.equal(files.length, 482);
  assert.equal(sha(files.map(([name, hash]) => name + " " + hash + "\n").join("")), manifest);
  assert.deepEqual(files.pop(), [successor, checksum]);
  const prefix = new Map(files);
  checkPreferences(prefix);
  return prefix;
}

// Match only the exact unfiltered query issued by readRecipient. Bind whole
// tuples inside PostgreSQL without returning log text or saving raw records.
const ledger = `
    SELECT logs IS NULL AS log_empty, id, migration_name, checksum, finished_at, rolled_back_at, applied_steps_count,
           (EXTRACT(EPOCH FROM started_at) * 1000000)::bigint::text AS started_us,
           (EXTRACT(EPOCH FROM finished_at) * 1000000)::bigint::text AS finished_us,
           (EXTRACT(EPOCH FROM rolled_back_at) * 1000000)::bigint::text AS rolled_back_us
      FROM public._prisma_migrations`;
const sealedLedger = ledger.replace("SELECT logs", "SELECT encode(sha256(convert_to(to_jsonb(m)::text,'UTF8')),'hex') AS tuple_hash, logs") + " m";

function checkedAttempt(rows, name, hash, count, installed) {
  assert.equal(rows.length, count + Number(installed));
  const previous = rows.filter((r) => r.migration_name !== name);
  assert.equal(previous.length, count);
  for (const row of rows) assert.match(row.tuple_hash, hex);
  const history = sha(previous.map((r) => r.tuple_hash).sort().join(""));
  if (!installed) return { previous, history, receipt: null };
  const row = rows.find((r) => r.migration_name === name);
  assert.match(row.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  assert.equal(row.checksum, hash);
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
  return { previous, history, receipt: row.tuple_hash };
}

const labels = [
  "ACCOUNT_WARNING",
  "BACK_IN_STOCK",
  "BLOG_COMMENT_REPLY",
  "CASE_MESSAGE",
  "CASE_OPENED",
  "CASE_RESOLVED",
  "COMMISSION_INTEREST",
  "CUSTOM_ORDER_LINK",
  "CUSTOM_ORDER_REQUEST",
  "FOLLOWED_MAKER_NEW_BLOG",
  "FOLLOWED_MAKER_NEW_LISTING",
  "LISTING_APPROVED",
  "LISTING_FLAGGED_BY_USER",
  "LISTING_REJECTED",
  "LOW_STOCK",
  "NEW_BLOG_COMMENT",
  "NEW_FAVORITE",
  "NEW_FOLLOWER",
  "NEW_MESSAGE",
  "NEW_ORDER",
  "NEW_REVIEW",
  "ORDER_DELIVERED",
  "ORDER_SHIPPED",
  "PAYMENT_DISPUTE",
  "PAYOUT_FAILED",
  "REFUND_ISSUED",
  "REVIEW_REPLY",
  "SELLER_BROADCAST",
  "VERIFICATION_APPROVED",
  "VERIFICATION_REJECTED"
];
const bodies = {
  before: [
    "5824b1c2f200ef968bbd0fffc739362b539a2b30878195545d5511b59336c2f9",
    "51e8cfc87b3db2e84bf088f0eb7739120390165cefe90a9178e44644b2c4f873",
    "049eafda86793350f31b89ff9af1259f0ca0b3e3b4c6de187c4838013dd89a21",
    "271848aa27a144a0cca81616eac7398f7d2a4e342a867cb7e6f65155dd0ae5e5"
  ],
  after: [
    "5824b1c2f200ef968bbd0fffc739362b539a2b30878195545d5511b59336c2f9",
    "51e8cfc87b3db2e84bf088f0eb7739120390165cefe90a9178e44644b2c4f873",
    "049eafda86793350f31b89ff9af1259f0ca0b3e3b4c6de187c4838013dd89a21",
    "dd491449529ead63191dc3a84cf41c4d5fdce8956d5140fa263e557af3a2e40e"
  ],
};

// The sender changes only the private core body. Preserve all enum OIDs,
// grants, preference writers, prior social wrapper and table policies.
const catalog = `
  WITH expected(signature, ordinal) AS (VALUES
    ('public.grainline_notification_preferences_valid(jsonb)'::regprocedure, 1),
    ('public.grainline_user_owner_notification_preference_update(text, text, boolean)'::regprocedure, 2),
    ('public.grainline_notification_create_social_event(text, text, public."NotificationType", text, text, text)'::regprocedure, 3),
    ('public.grainline_notification_create_core(text, text, public."NotificationType", text, text, text)'::regprocedure, 4)
  ), routines AS (
    SELECT p.*, e.ordinal
      FROM expected e JOIN pg_proc p ON p.oid=e.signature
     WHERE p.pronamespace='public'::regnamespace
  ), kind AS (SELECT 'public."NotificationType"'::regtype::oid AS id)
  SELECT
    (SELECT count(*)=4 AND bool_and((
      p.proowner=current_user::regrole AND p.prokind='f'
      AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
      AND p.prosecdef=(p.ordinal<>1) AND NOT p.proleakproof AND NOT p.proisstrict
      AND p.provolatile=(CASE WHEN p.ordinal=1 THEN 'i' ELSE 'v' END)::"char"
      AND p.proconfig IS NOT DISTINCT FROM
        (CASE WHEN p.ordinal<>1 THEN ARRAY['search_path=pg_catalog']::text[] END)
      AND p.proparallel='u' AND p.pronargdefaults=0 AND p.provariadic=0
      AND NOT p.proretset AND p.prorettype=(CASE WHEN p.ordinal<=2 THEN 'bool' ELSE 'text' END)::regtype
    ) IS TRUE) FROM routines p) AS identity_ok,
    (SELECT bool_and((
      has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')=(p.ordinal<>4)
      AND has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')=(p.ordinal=1)
      AND has_function_privilege('grainline_account_deletion_runtime',p.oid,'EXECUTE')=(p.ordinal=1)
      AND NOT (-- The immutable JSON validator alone is public. Pin its original direct
      -- grants too. No notification read or write is public.
      ARRAY(SELECT a.grantee FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
              ORDER BY a.grantee) IS DISTINCT FROM
        ARRAY(SELECT role_id FROM (VALUES (p.proowner),
               (CASE WHEN (p.ordinal=1) THEN 0::oid END),
               (CASE WHEN (p.ordinal<>4) THEN 'grainline_app_runtime'::regrole::oid END)
             ) AS required(role_id) WHERE role_id IS NOT NULL ORDER BY role_id))
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
           WHERE a.is_grantable OR a.grantor<>p.proowner OR a.privilege_type<>'EXECUTE'
         )
    ) IS TRUE) FROM routines p) AS access_ok,
    (SELECT typowner=current_user::regrole AND typtype='e' FROM pg_type WHERE oid=(SELECT id FROM kind)) AS enum_ok,
    ARRAY(SELECT enumlabel::text FROM pg_enum WHERE enumtypid=(SELECT id FROM kind)
          ORDER BY enumlabel::text COLLATE "C") AS labels,
    ARRAY(SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM routines ORDER BY ordinal) AS bodies,
    encode(sha256(convert_to(jsonb_build_array(
      (SELECT string_agg(encode(sha256(convert_to(
          (CASE WHEN o.oid IN (SELECT oid FROM routines WHERE ordinal=4)
                  THEN to_jsonb(o)-'prosrc' ELSE to_jsonb(o) END)::text,'UTF8')),'hex'),'' ORDER BY o.oid)
        FROM pg_proc o WHERE o.pronamespace='public'::regnamespace),
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.oid) FROM pg_type t WHERE t.oid=(SELECT id FROM kind)),
      (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.oid) FROM pg_enum e
        WHERE e.enumtypid=(SELECT id FROM kind)),
      (SELECT jsonb_agg(jsonb_build_array(t.oid,t.relowner,t.relacl,t.relrowsecurity,t.relforcerowsecurity,
        (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=t.oid AND a.attnum>0),
        (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.oid) FROM pg_policy p WHERE p.polrelid=t.oid)) ORDER BY t.oid)
        FROM pg_class t WHERE t.relnamespace='public'::regnamespace AND t.relkind IN ('r','p'))
    )::text,'UTF8')),'hex') AS preserved`;

function validate(value, phase) {
  assert.equal(value.successor, successor);
  assert.equal(value.manifest, manifest);
  assert.match(value.history, hex);
  assert.match(value.preferenceReceipt, hex);
  if (phase === "before") assert.equal(value.receipt, null);
  else assert.match(value.receipt, hex);
  assert.deepEqual(value.bodies, bodies[phase]);
  assert.deepEqual(value.labels, labels);
  assert.match(value.preserved, hex);
  const previous = value.predecessor;
  assert.equal(previous.successor, mail);
  assert.equal(previous.manifest, mailManifest);
  assert.match(previous.receipt, hex);
  assert.match(previous.history, hex);
  assert.match(previous.preserved, hex);
  const retained = previous.predecessor.predecessor;
  assert.match(retained.preserved, hex);
  assert.match(retained.snapshot.retained, hex);
  assert.equal(retained.snapshot.ledger.state, "applied");
  assert.equal(retained.snapshot.ledger.applied, 475);
}

export async function readNotice(client, sources, root, phase, inventoryReceipt) {
  assert.ok(phase === "before" || phase === "after");
  const prefix = checkPreferences(checkedPrefix(sources));
  const { rows } = await client.query(catalog);
  assert.equal(rows.length, 1);
  const [row] = rows;
  for (const field of ["identity_ok", "access_ok", "enum_ok"]) assert.equal(row[field], true, field);
  assert.deepEqual(row.bodies, bodies[phase]);
  assert.deepEqual(row.labels, labels);
  let checked;
  const predecessor = await readRecipient({
    async query(sql, ...values) {
      if (sql !== sealedLedger) return client.query(sql, ...values);
      assert.equal(values.length, 0);
      assert.equal(checked, undefined);
      const all = await client.query(sealedLedger);
      const current = checkedAttempt(all.rows, successor, checksum, 481, phase === "after");
      const prior = checkedAttempt(current.previous, preferences, preferenceChecksum, 480, true);
      checked = { receipt: current.receipt, history: current.history, preferenceReceipt: prior.receipt };
      return { rows: prior.previous };
    },
  }, prefix, root, "after", inventoryReceipt);
  assert.ok(checked);
  const result = {
    successor, manifest, ...checked, predecessor,
    bodies: row.bodies, labels: row.labels, preserved: row.preserved,
  };
  validate(result, phase);
  return result;
}

export function compareNotice(before, after) {
  validate(before, "before");
  validate(after, "after");
  const expected = structuredClone(before);
  expected.receipt = after.receipt;
  expected.bodies = bodies.after;
  // Only these three older hashes cover the change to the core body.
  const earlier = expected.predecessor;
  const newer = after.predecessor;
  for (const [a, b, field] of [
    [earlier, newer, "preserved"],
    [earlier.predecessor.predecessor, newer.predecessor.predecessor, "preserved"],
    [earlier.predecessor.predecessor.snapshot, newer.predecessor.predecessor.snapshot, "retained"],
  ]) {
    assert.notEqual(a[field], b[field]);
    a[field] = b[field];
  }
  assert.deepEqual(after, expected);
}
