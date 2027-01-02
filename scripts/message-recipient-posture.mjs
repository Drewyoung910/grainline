import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  checkedPrefix as checkFeatured,
  manifest as featuredManifest,
  readRetained,
  successor as featured,
} from "./featured-choices-posture.mjs";

export const successor = "20261231114500_correct_direct_message_email_recipient_throttle";
export const checksum = "3713eb53e4ef8c2cc4e97f21fa6caca0b9490b6a126c12e3088820556bb21c5e";
export const manifest = "612ffea58a4d972a3a0810ccfb961c28f6a530f0635c5fc9f3e634cc063f817f";
const sha = (data) => createHash("sha256").update(data).digest("hex");
const hex = /^[0-9a-f]{64}$/u;

export function checkedPrefix(sources) {
  const files = [...sources];
  assert.equal(files.length, 480);
  assert.equal(sha(files.map(([name, hash]) => name + " " + hash + "\n").join("")), manifest);
  assert.deepEqual(files.pop(), [successor, checksum]);
  const prefix = new Map(files);
  checkFeatured(prefix);
  return prefix;
}

// Match only the exact unfiltered query issued by readRetained. Bind whole
// tuples inside PostgreSQL without returning log text or saving raw records.
const ledger = `
    SELECT logs IS NULL AS log_empty, id, migration_name, checksum, finished_at, rolled_back_at, applied_steps_count,
           (EXTRACT(EPOCH FROM started_at) * 1000000)::bigint::text AS started_us,
           (EXTRACT(EPOCH FROM finished_at) * 1000000)::bigint::text AS finished_us,
           (EXTRACT(EPOCH FROM rolled_back_at) * 1000000)::bigint::text AS rolled_back_us
      FROM public._prisma_migrations`;
export const sealedLedger = ledger.replace("SELECT logs", "SELECT encode(sha256(convert_to(to_jsonb(m)::text,'UTF8')),'hex') AS tuple_hash, logs") + " m";

function attempts(rows, phase) {
  const installed = phase === "after";
  assert.equal(rows.length, 479 + Number(installed));
  const previous = rows.filter((r) => r.migration_name !== successor);
  assert.equal(previous.length, 479);
  for (const row of rows) assert.match(row.tuple_hash, hex);
  const history = sha(previous.map((r) => r.tuple_hash).sort().join(""));
  const outbox = previous.find((r) => r.migration_name === "20261201020000_enqueue_direct_message_email_outbox");
  const images = previous.find((r) => r.migration_name === "20261208010000_prepare_private_message_attachments");
  assert.match(outbox?.finished_us, /^[1-9][0-9]*$/u);
  assert.match(images?.started_us, /^[1-9][0-9]*$/u);
  assert.ok(BigInt(outbox.finished_us) <= BigInt(images.started_us));
  if (!installed) return { previous, history, receipt: null };
  const row = rows.find((r) => r.migration_name === successor);
  assert.match(row.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  assert.equal(row.checksum, checksum);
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

const bodies = {
  before: ["63160c5c77a160fc13fd42f92330b01689617b1cda19b5922015eb49a63665af", "78cc50d4b586d3af14b98cf84a9daeaf1ab24b7688c87afa3b259d692a68c3fc"],
  after: ["85aa3937b95fd209a1d50a23a5dd82068ffbc4a6251d95158d641e398e176a69", "a59424af24cfcb2fbbb0f81595eac7752ebb4b24c39aefe0d4dfcd342f7949c4"],
};

// Cover all public routines, excluding only the two target prosrc fields.
// Retain the featured reader's table coverage and the mail tables' access.
const catalog = `
 WITH pair AS (
   SELECT p.oid, p.proname, encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS body,
     p.proowner=current_user::regrole AND p.prokind='f' AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
       AND p.prosecdef AND NOT p.proisstrict AND NOT p.proleakproof
       AND p.proparallel='u' AND p.proretset AND p.prorettype='record'::regtype
       AND p.pronargdefaults=0 AND p.provariadic=0 AND p.proconfig=ARRAY['search_path=pg_catalog']
       AND CASE WHEN p.proname='grainline_conversation_enqueue_message_email' THEN
         p.oid='public.grainline_conversation_enqueue_message_email(text,text,text,text,text,text)'::regprocedure
         AND p.provolatile='v' AND p.pronargs=6
         AND p.proargnames=ARRAY['p_actor_id','p_message_id','p_outbox_id','p_recipient_email','p_subject','p_html','jobId','created','outcome']
         AND p.proargmodes=ARRAY['i','i','i','i','i','i','t','t','t']::"char"[]
         AND p.proallargtypes=(array_fill('text'::regtype::oid,ARRAY[7]) || ARRAY['bool'::regtype::oid,'text'::regtype::oid])
       ELSE
         p.oid='public.grainline_email_service_ops_health(timestamp without time zone,timestamp without time zone)'::regprocedure
         AND p.provolatile='s' AND p.pronargs=2
         AND p.proargnames=ARRAY['p_stale_email_before','p_stale_svix_before','staleEmailCount','deadEmailCount','stalledResendCount']
         AND p.proargmodes=ARRAY['i','i','t','t','t']::"char"[]
         AND p.proallargtypes=ARRAY['timestamp'::regtype::oid,'timestamp'::regtype::oid,
           'int4'::regtype::oid,'int4'::regtype::oid,'int4'::regtype::oid]
       END AS identity_ok,
     has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')
       AND NOT has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
       AND NOT has_function_privilege('grainline_account_deletion_runtime',p.oid,'EXECUTE')
       AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
         WHERE a.is_grantable OR a.grantor<>p.proowner OR a.privilege_type<>'EXECUTE'
            OR a.grantee NOT IN (p.proowner,'grainline_app_runtime'::regrole::oid)) AS access_ok
   FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND
     p.proname IN ('grainline_conversation_enqueue_message_email','grainline_email_service_ops_health')
 ), actors AS (
   SELECT oid,rolname,rolcanlogin,rolsuper,rolinherit,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls,
          shobj_description(oid,'pg_authid') AS marker
   FROM pg_roles WHERE rolname IN (current_user,'grainline_app_runtime','grainline_staff_read_runtime','grainline_account_deletion_runtime')
 )
 SELECT current_user=session_user AND current_setting('search_path')='pg_catalog'
     AND current_setting('transaction_read_only')='on'
     AND current_setting('transaction_isolation')='repeatable read'
     AND (SELECT count(*)=4 AND bool_and(rolcanlogin AND
       CASE WHEN rolname=current_user THEN rolsuper OR rolbypassrls ELSE
         NOT (rolsuper OR rolinherit OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
         AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid) END) FROM actors r) AS roles_ok,
   (SELECT bool_and(identity_ok IS TRUE) FROM pair) AS identity_ok,
   (SELECT bool_and(access_ok IS TRUE) FROM pair) AS access_ok,
   (SELECT array_agg(body ORDER BY proname COLLATE "C") FROM pair) AS bodies,
   encode(sha256(convert_to(jsonb_build_array(
     (SELECT string_agg(encode(sha256(convert_to(
       (CASE WHEN o.oid IN (SELECT oid FROM pair) THEN to_jsonb(o)-'prosrc' ELSE to_jsonb(o) END)::text,
       'UTF8')),'hex'),'' ORDER BY o.oid) FROM pg_proc o WHERE o.pronamespace='public'::regnamespace),
     (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.oid) FROM actors r),
     (SELECT jsonb_agg(jsonb_build_array(t.oid,t.relowner,t.relacl,t.relrowsecurity,t.relforcerowsecurity,
       (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=t.oid AND a.attnum>0),
       (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.oid) FROM pg_policy p WHERE p.polrelid=t.oid)) ORDER BY t.oid)
       FROM pg_class t WHERE t.relnamespace='public'::regnamespace AND t.relname IN
         ('User','SellerProfile','Listing','Message','MessageAttachment','DirectUpload','DirectUploadReference',
          'Conversation','EmailOutbox','ResendWebhookEvent'))
   )::text,'UTF8')),'hex') AS preserved`;

export function validateRecipient(value, phase) {
  assert.equal(value.successor, successor);
  assert.equal(value.manifest, manifest);
  assert.match(value.history, hex);
  if (phase === "before") assert.equal(value.receipt, null);
  else assert.match(value.receipt, hex);
  assert.deepEqual(value.bodies, bodies[phase]);
  assert.match(value.preserved, hex);
  const prior = value.predecessor;
  assert.equal(prior.successor, featured);
  assert.equal(prior.manifest, featuredManifest);
  assert.match(prior.receipt, hex);
  assert.equal(prior.predecessor.body, "eaf645fa096f119924effdc7629775af1943cb41b10db099bb23c172568c7d10");
  assert.match(prior.predecessor.preserved, hex);
  assert.match(prior.predecessor.snapshot.retained, hex);
  assert.equal(prior.predecessor.snapshot.ledger.state, "applied");
  assert.equal(prior.predecessor.snapshot.ledger.applied, 475);
}

export async function readRecipient(client, sources, root, phase, inventoryReceipt) {
  assert.ok(phase === "before" || phase === "after");
  const prefix = checkedPrefix(sources);
  const { rows } = await client.query(catalog);
  assert.equal(rows.length, 1);
  const [row] = rows;
  for (const field of ["roles_ok", "identity_ok", "access_ok"]) assert.equal(row[field], true, field);
  assert.deepEqual(row.bodies, bodies[phase]);
  assert.match(row.preserved, hex);
  let checked;
  const predecessor = await readRetained({
    async query(sql, ...values) {
      if (sql !== ledger) return client.query(sql, ...values);
      assert.equal(values.length, 0);
      assert.equal(checked, undefined);
      const { rows } = await client.query(sealedLedger);
      checked = attempts(rows, phase);
      return { rows: checked.previous };
    },
  }, prefix, root, "after", inventoryReceipt);
  assert.ok(checked);
  return {
    successor, manifest, receipt: checked.receipt, history: checked.history, predecessor,
    bodies: row.bodies, preserved: row.preserved,
  };
}

export function compareRecipient(before, after) {
  validateRecipient(before, "before");
  validateRecipient(after, "after");
  // Both predecessor digests include the two changed bodies. Our preserved
  // digest covers every other field, including all original owner and ACL data.
  const old = before.predecessor.predecessor;
  const next = after.predecessor.predecessor;
  assert.notEqual(old.preserved, next.preserved);
  assert.notEqual(old.snapshot.retained, next.snapshot.retained);
  assert.deepEqual(after, {
    ...before,
    receipt: after.receipt,
    bodies: bodies.after,
    predecessor: {
      ...before.predecessor,
      predecessor: {
        ...old,
        preserved: next.preserved,
        snapshot: { ...old.snapshot, retained: next.snapshot.retained },
      },
    },
  });
}
