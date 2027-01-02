// Read the featured-listing writer and its shipping predecessor in a single
// read-only snapshot. Never project the new attempt out until it is verified.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { LABEL_STEPS, verifyLabelSources } from "./order-label-rollout-stage.mjs";

const previous = "43a52b3b7126fef70af88ea8401006c51bffb79acb31eddda97c847517fa8617";
const corrected = "eaf645fa096f119924effdc7629775af1943cb41b10db099bb23c172568c7d10";
const target = "20261231110000_prepare_order_label_quote_snapshot";
const catalog = `
 SELECT encode(sha256(convert_to(actor.prosrc,'UTF8')),'hex') AS body,
        (actor.oid='public.grainline_seller_owner_featured_listing_toggle(text,text)'::regprocedure
      AND actor.proowner=current_user::regrole AND actor.prokind='f'
      AND actor.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
      AND actor.prosecdef AND NOT actor.proisstrict AND NOT actor.proleakproof
      AND actor.proparallel='u' AND actor.provolatile='v' AND actor.proretset
      AND actor.prorettype='record'::regtype AND actor.pronargs=2 AND actor.pronargdefaults=0
      AND actor.provariadic=0 AND actor.proconfig=ARRAY['search_path=pg_catalog']
      AND actor.proargnames=ARRAY['p_seller_profile_id','p_listing_id','applied','featured']
      AND actor.proargmodes=ARRAY['i','i','t','t']::"char"[]
      AND actor.proallargtypes=ARRAY['text'::regtype::oid,'text'::regtype::oid,'bool'::regtype::oid,'bool'::regtype::oid]
      AND has_function_privilege('grainline_app_runtime',actor.oid,'EXECUTE')
      AND NOT has_function_privilege('grainline_staff_read_runtime',actor.oid,'EXECUTE')
      AND NOT has_function_privilege('grainline_account_deletion_runtime',actor.oid,'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(actor.proacl,acldefault('f',actor.proowner))) a
         WHERE a.is_grantable OR a.grantor<>actor.proowner OR a.privilege_type<>'EXECUTE'
            OR a.grantee NOT IN (actor.proowner,'grainline_app_runtime'::regrole::oid))) AS identity_ok,
        encode(sha256(convert_to(jsonb_build_array(
          (SELECT string_agg(encode(sha256(convert_to(
            (CASE WHEN o.oid=actor.oid THEN to_jsonb(o)-'prosrc' ELSE to_jsonb(o) END)::text,
            'UTF8')),'hex'),'' ORDER BY o.oid)
             FROM pg_proc o WHERE o.pronamespace='public'::regnamespace),
          (SELECT jsonb_agg(jsonb_build_array(t.oid,t.relowner,t.relacl,t.relrowsecurity,t.relforcerowsecurity,
              (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.attnum) FROM pg_attribute a
                WHERE a.attrelid=t.oid AND a.attnum>0),
              (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.oid) FROM pg_policy p
                WHERE p.polrelid=t.oid)) ORDER BY t.oid)
            FROM pg_class t WHERE t.relnamespace='public'::regnamespace
             AND t.relname IN ('User','SellerProfile','Listing'))
        )::text,'UTF8')),'hex') AS preserved
 FROM pg_proc actor
 WHERE actor.pronamespace='public'::regnamespace AND actor.proname='grainline_seller_owner_featured_listing_toggle'`;

export async function inspectFeatured(client, sources, root, phase, inventoryReceipt) {
  assert.ok(phase === "before" || phase === "after");
  assert.equal(LABEL_STEPS.at(-1).name, target);
  const { readLabelSnapshot } = await import("./order-label-rollout-posture.mjs");
  const snapshot = await readLabelSnapshot(client, sources, target, root, inventoryReceipt);
  const { rows } = await client.query(catalog);
  return validateFeatured(snapshot, rows, phase);
}

export function validateFeatured(snapshot, rows, phase) {
  assert.ok(phase === "before" || phase === "after");
  assert.equal(snapshot.ledger.state, "applied");
  assert.equal(snapshot.ledger.applied, 475);
  assert.equal(snapshot.ledger.target, target);
  assert.equal(rows.length, 1);
  const [{ identity_ok, body, preserved }] = rows;
  assert.equal(identity_ok, true);
  assert.equal(body, phase === "before" ? previous : corrected);
  assert.match(preserved, /^[0-9a-f]{64}$/u);
  return { body, preserved, snapshot };
}

export function compareFeatured(before, after) {
  assert.equal(before.body, previous);
  assert.equal(after.body, corrected);
  assert.match(before.preserved, /^[0-9a-f]{64}$/u);
  assert.equal(after.preserved, before.preserved);
  // 475's retained hashes every public routine except db1_label_frozen.
  // Require that change and bind every public pg_proc field except this one body above.
  const { retained: oldDigest, ...pre } = before.snapshot;
  const { retained: newDigest, ...post } = after.snapshot;
  for (const digest of [oldDigest, newDigest]) assert.match(digest, /^[0-9a-f]{64}$/u);
  assert.notEqual(oldDigest, newDigest);
  assert.equal(pre.ledger.applied, 475);
  assert.equal(pre.ledger.state, "applied");
  assert.equal(pre.ledger.target, target);
  assert.deepEqual(pre, post);
}

export const successor = "20261231113000_retain_featured_listing_choices";
export const checksum = "105cadca93e48fd2a5f4ad2de4b79f0b5bc96c40787e840713390b6de06b06c6";
export const manifest = "a6c247a632909cc40b3f702cbeffb3b1c6e89a6358d6ca5b913efbbe8b716fc0";
const sha = (data) => createHash("sha256").update(data).digest("hex");
const precedingQuery = `
    SELECT id, migration_name, checksum, finished_at, rolled_back_at, applied_steps_count,
           (EXTRACT(EPOCH FROM started_at) * 1000000)::bigint::text AS started_us,
           (EXTRACT(EPOCH FROM finished_at) * 1000000)::bigint::text AS finished_us,
           (EXTRACT(EPOCH FROM rolled_back_at) * 1000000)::bigint::text AS rolled_back_us
      FROM public._prisma_migrations`;

export function checkedPrefix(sources) {
  const files = [...sources];
  assert.equal(files.length, 479);
  assert.equal(sha(files.map(([key, hash]) => key + " " + hash + "\n").join("")), manifest);
  assert.deepEqual(files.pop(), [successor, checksum]);
  const prefix = new Map(files);
  verifyLabelSources(prefix);
  return prefix;
}

// Verify the single successor *before* delegating all prior rows, including
// failed attempts, to the exact shipped 475 reader. Never read log contents.
export function partitionAttempts(rows, phase) {
  assert.ok(phase === "before" || phase === "after");
  const required = phase === "after";
  assert.equal(rows.length, 478 + Number(required));
  const old = rows.filter((r) => r.migration_name !== successor);
  assert.equal(old.length, 478);
  if (!required) return { old, receipt: null };
  const row = rows.find((r) => r.migration_name === successor);
  assert.match(row.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  assert.equal(row.checksum, checksum);
  assert.equal(row.applied_steps_count, 1);
  assert.equal(row.rolled_back_us, null);
  assert.equal(row.rolled_back_at, null);
  assert.equal(row.log_empty, true);
  assert.ok(row.finished_at instanceof Date && Number.isFinite(row.finished_at.valueOf()));
  assert.match(row.started_us, /^[1-9][0-9]*$/u);
  assert.match(row.finished_us, /^[1-9][0-9]*$/u);
  const started = BigInt(row.started_us);
  assert.ok(started <= BigInt(row.finished_us));
  for (const prior of old) {
    assert.notEqual(prior.id, row.id);
    const end = prior.finished_us ?? prior.rolled_back_us;
    assert.match(end, /^[1-9][0-9]*$/u);
    assert.ok(BigInt(end) < started);
  }
  return { old, receipt: sha(JSON.stringify([row.id, successor, checksum, row.started_us, row.finished_us])) };
}

export async function readRetained(client, sources, root, phase, inventoryReceipt) {
  const prefix = checkedPrefix(sources);
  let receipt;
  const delegate = {
    async query(sql, ...values) {
      if (sql !== precedingQuery) return client.query(sql, ...values);
      assert.equal(values.length, 0);
      assert.equal(receipt, undefined);
      const { rows } = await client.query(sql.replace("SELECT id,", "SELECT logs IS NULL AS log_empty, id,"));
      const result = partitionAttempts(rows, phase);
      receipt = result.receipt;
      return { rows: result.old };
    },
  };
  const predecessor = await inspectFeatured(delegate, prefix, root, phase, inventoryReceipt);
  assert.notEqual(receipt, undefined);
  return { successor, manifest, receipt, predecessor };
}

export function compareRetained(before, after) {
  for (const value of [before, after]) {
    assert.equal(value.successor, successor);
    assert.equal(value.manifest, manifest);
  }
  assert.equal(before.receipt, null);
  assert.match(after.receipt, /^[a-f0-9]{64}$/u);
  compareFeatured(before.predecessor, after.predecessor);
}
