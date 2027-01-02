import assert from "node:assert/strict";
import { sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { STAFF_READ_BOOTSTRAP_MARKER_PATTERN } from "./audit-runtime-db-grants.mjs";
import { readCasePosture } from "./pending-order-case-posture.mjs";
import { readShopPosture } from "./shop-update-removal-posture.mjs";
import { readRefundLedger } from "./order-refund-history-ledger.mjs";
import { REFUND_MANIFEST, REFUND_TARGET } from "./order-refund-history-stage.mjs";

// Preserve the thirteen callable predecessors, their item helper and four refund writers. Neither
// inspection invokes a business routine. The new helpers have no runtime grant.
const predecessors = [
  ["grainline_order_seller_group_counts(text)", "app", "67683da7be1388b9d8a1877dbef4b4d0bb0d2c28be0de9eba6d2266a37046e2f"],
  ["grainline_order_seller_page(text,integer,bigint,text)", "app", "102feecec37725314b6c7d0c1fcba528a2c83fb9b679faa1c4ca52dabfce9270"],
  ["grainline_order_seller_summary_page(text,integer,bigint,text)", "app", "e95b9f4685200071b25750f6119985f653df2e42742183f71d2efd3d7b35053c"],
  ["grainline_order_seller_summary_after_page(text,integer,bigint,text)", "app", "199b1afea7539022b17e7c120752be079da21e06841a76c58a8c9174269e4205"],
  ["grainline_order_seller_group_page(text,text,integer,bigint,text,boolean)", "app", "48090109c6deb7beaf269983d8e13efa5133c943566f6c1d937ecd71b9a1f455"],
  ["grainline_order_seller_summary_page_v2(text,integer,bigint,text)", "app", "e01e9424c3d57bf1790717866fd6e728766caa82584edac24687c442c84624ce"],
  ["grainline_order_seller_summary_after_page_v2(text,integer,bigint,text)", "app", "6e5bac5b3b0c8bf2b82841dca44bbde8c13564ecdea4a96d4fa9e07b2640ef3a"],
  ["grainline_order_seller_group_page_v2(text,text,integer,bigint,text,boolean)", "app", "b017c5c5e76be246cf400a33afe219356fe272b87389cca81e5aea3b3140803f"],
  ["grainline_order_payment_buyer_refund_outcomes(text,text[])", "app", "e1e00e664b5d3725d68539fa43dccc09b5b0e2992a0b512a73af0c07f7bab3dd"],
  ["grainline_order_payment_seller_refund_outcomes(text,text[])", "app", "feb8b812366b758ef3182faabb658fe7ccb7c653ec59662edff468135dc2170c"],
  ["grainline_order_payment_staff_timeline(text,text,integer)", "app", "f3aa08db5da59a5e9993349bef5ac27a0189851f040c2b9565b0493fab568942"],
  ["grainline_order_staff_page_v2(text,text,integer,integer)", "staff", "2959991977575dd9e229ce0fb76ad1118d7ace75378c332232e8d39bc7886646"],
  ["grainline_order_staff_detail_v2(text,text)", "staff", "efd347ed955afe053bbd17e4f9f4cb0929a9be4d752fa5479a023c7cba832c88"],
  ["grainline_order_summary_items(text)", "internal", "f3bac85cd78d871fbbb064c459abe07dd254d5ccea49e41af5961f4af759bad6"],
];
const writers = [
  ["grainline_order_payment_signed_refund_apply(text,bigint,text,bigint,integer,text,text,integer,text,bigint,text)", "app", "16b15e4f2592143a56111ec709a0bb85c7f2e406b25b28dd5fb09e6cec22a4da"],
  ["grainline_order_refund_reconcile(text,text,bigint,text,text,bigint,text,text)", "app", "f3fafba64791a6f97da01799b2e5af648a8d5b6e25e6957b74f13eae081136f3"],
  ["grainline_seller_refund_record(text,text,bigint,text,text,text,integer)", "app", "2f1f84d731b8bdc7dfad52944d8fe13591560ea6fb2d7b788fc837a9aaed67d4"],
  ["grainline_case_seller_refund_apply(text,text)", "internal", "1298be7c5b6750d24ff295909f8188c347745b94396c9311649cdba4848e477e"],
];
const previous = [...predecessors, ...writers];
const readers = [
  ["grainline_order_refund_evidence_v2(text)", "internal", "b6386cdb275725569a66068c0970293b31aa27c0bc65077c700ddd8a4a6ea6e1"],
  ["grainline_order_seller_list_group_v2(text)", "internal", "8b24ed220a919d994465ec0792abd4c1b437e310d27e2160a9f989e502601e3b"],
  ["grainline_order_seller_group_counts_v2(text)", "app", "ec06693b1aa508d9ea456e0b4425619a94ab45ff0fc2772300b2f7334b13908b"],
  ["grainline_order_seller_group_page_v3(text,text,integer,bigint,text,boolean)", "app", "ee1bf308d9e35f3a21de165d8a7a14544fcc0e578c6547947385e53b9f436a63"],
  ["grainline_order_payment_buyer_refund_outcomes_v2(text,text[])", "app", "202e0ce4570d3d985368d66b3dab12818862784a93eaf3ea28b8625fd92b1e41"],
  ["grainline_order_payment_seller_refund_outcomes_v2(text,text[])", "app", "ca10b1be0a6d9800f80c1bca78d99ae5b3e89d2ee5a48745c8c0b5601d320574"],
  ["grainline_order_payment_staff_timeline_v2(text,text,integer)", "app", "3460a41c69a194f0d68afcbeeeedfd2673747a68c2f03a6b752174adb1a5b70f"],
  ["grainline_order_staff_page_v3(text,text,integer,integer)", "staff", "055cac53ad8eb29070ee15751c8c466c219135e35dc114bdbf4b987d29aabe82"],
];
const functions = [...previous, ...readers];
const nameOf = ([sig]) => sig.split("(")[0];

// Compare the full catalog rows of every prior public routine, including bodies,
// owners, ACLs and OIDs. Return only digests and checks for the protected tables.
const catalog = `
  WITH affected AS (
    SELECT c.oid, c.relname, c.relowner, c.relacl, c.relrowsecurity, c.relforcerowsecurity,
      (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.oid) FROM pg_policy p WHERE p.polrelid=c.oid) AS policies,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0) AS columns
    FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
      AND c.relname IN ('Order','OrderItem','OrderPaymentEvent','StripeWebhookEvent','SellerProfile','User','SystemAuditLog')
  )
  SELECT current_setting('transaction_read_only')='on'
      AND current_setting('transaction_isolation')='repeatable read' AS read_only,
    current_user=session_user AND (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname=current_user)
      AND (SELECT count(*)=7 AND bool_and(relowner=current_user::regrole) FROM affected) AS owner_ok,
    (SELECT count(*)=6 AND bool_and(relrowsecurity AND relforcerowsecurity AND policies IS NULL)
      FROM affected WHERE relname<>'SystemAuditLog') AS forced,
    (SELECT shobj_description(oid,'pg_authid') FROM pg_roles WHERE rolname='grainline_staff_read_runtime') AS marker,
    (SELECT count(*)=2 AND bool_and(rolcanlogin AND NOT EXISTS (
      SELECT FROM affected t WHERE t.relname<>'SystemAuditLog' AND (
        has_table_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES'))))
      FROM pg_roles r WHERE rolname IN ('grainline_app_runtime','grainline_staff_read_runtime')) AS restricted,
    encode(sha256(convert_to((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.oid) FROM affected t)::text,'UTF8')),'hex') AS tables,
    (SELECT encode(sha256(convert_to(string_agg(encode(sha256(convert_to(to_jsonb(p)::text,'UTF8')),'hex'),
      '' ORDER BY p.oid),'UTF8')),'hex') FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
      AND NOT (p.proname::text=ANY($1::text[]))) AS routines`;

const operations = `
  SELECT p.proname AS name, p.oid=to_regprocedure('public.'||s.sig) AND p.prokind='f'
      AND p.proowner=current_user::regrole AND p.prosecdef AND NOT p.proleakproof
      AND p.proconfig=ARRAY['search_path=pg_catalog'] AND p.provariadic=0
      AND CASE WHEN p.proname::text=ANY($3::text[]) THEN p.provolatile='v' AND p.proparallel='u'
               ELSE p.provolatile='s' AND p.proparallel='s' END AS identity_ok,
    encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS body,
    encode(sha256(convert_to(to_jsonb(p)::text,'UTF8')),'hex') AS metadata,
    jsonb_build_array(l.lanname, p.proargnames, p.proargmodes, p.proretset, pg_get_function_result(p.oid),
      pg_get_function_arguments(p.oid),p.proisstrict) AS shape,
    has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')=(s.audience='app')
      AND has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')=(s.audience='staff')
      AND NOT has_function_privilege('grainline_account_deletion_runtime',p.oid,'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.is_grantable OR a.grantor<>p.proowner OR a.privilege_type<>'EXECUTE'
          OR (a.grantee<>p.proowner AND a.grantee<>CASE s.audience
            WHEN 'app' THEN 'grainline_app_runtime'::regrole::oid
            WHEN 'staff' THEN 'grainline_staff_read_runtime'::regrole::oid
            ELSE p.proowner END)) AS access_ok
    FROM unnest($1::text[], $2::text[]) WITH ORDINALITY s(sig,audience,n)
    JOIN pg_proc p ON p.pronamespace='public'::regnamespace AND p.proname=split_part(s.sig,'(',1)
    JOIN pg_language l ON l.oid=p.prolang ORDER BY s.n`;

const digest = rows => sha256(JSON.stringify(rows));
const hex = /^[0-9a-f]{64}$/u;
export async function readRefundPosture(client, state, proof) {
  const lookup = proof !== null && typeof proof === "object";
  const inventoryReceipt = lookup ? proof.inventory : proof;
  if (lookup) {
    assert.equal(state, "applied");
    assert.deepEqual(Object.keys(proof).sort(), ["inventory", "lookup"]);
    assert.match(proof.lookup, /^(?!0{64}$)[a-f0-9]{64}$/u);
    const installed = await client.query(`
      SELECT encode(sha256(convert_to(to_jsonb(m)::text,'UTF8')),'hex') AS receipt
        FROM public._prisma_migrations m
       WHERE migration_name='20261231115400_shortcut_empty_refund_history' AND checksum='f3b7255dd16bfef52c409328eefacf0e8941302028f42eacd68bd3757f0e2ac7'
         AND finished_at BETWEEN started_at AND clock_timestamp() AND rolled_back_at IS NULL
         AND logs IS NULL AND applied_steps_count=1`);
    assert.deepEqual(installed.rows, [{ receipt: proof.lookup }]);
  }
  assert.ok(state === "pending" || state === "applied");
  const { rows: posture } = await client.query(catalog, [readers.map(nameOf)]);
  assert.equal(posture.length, 1);
  const [row] = posture;
  for (const flag of ["read_only", "owner_ok", "forced", "restricted"]) assert.equal(row[flag], true, flag);
  assert.ok(STAFF_READ_BOOTSTRAP_MARKER_PATTERN.test(row.marker), "Combined staff reader bootstrap required");
  assert.match(row.tables, hex);
  assert.match(row.routines, hex);
  const { rows } = await client.query(operations, [
    functions.map(f => f[0]), functions.map(f => f[1]), writers.map(nameOf),
  ]);
  const expected = state === "pending" ? previous : functions;
  assert.deepEqual(rows.map(r => r.name), expected.map(nameOf));
  for (const [i, op] of rows.entries()) {
    assert.equal(op.identity_ok, true);
    assert.equal(op.access_ok, true);
    if (lookup && op.name === "grainline_order_refund_evidence_v2") {
      assert.equal(op.body, "c14e23a0b494936c31b041c246a01185048c2698a305570f60f864944afd9213");
    } else if (inventoryReceipt !== undefined && op.name === "grainline_seller_refund_record") {
      assert.equal(state, "applied");
      // Only the inventory postflight supplies the already verified tuple hash.
      assert.match(inventoryReceipt, hex);
      const installed = await client.query(`
        SELECT encode(sha256(convert_to(to_jsonb(m)::text,'UTF8')),'hex') AS receipt
          FROM public._prisma_migrations m
         WHERE migration_name='20261231115500_correct_order_refund_inventory' AND checksum='ff98430821c5bcef4c03fe199fd04dca700d79ba7f092fe03ae2ccdd94c2f203'
           AND finished_at BETWEEN started_at AND clock_timestamp() AND rolled_back_at IS NULL
           AND logs IS NULL AND applied_steps_count=1`);
      assert.deepEqual(installed.rows, [{ receipt: inventoryReceipt }]);
      assert.equal(op.body, "d8d5944b9adf221aeb6b99af8f6ba78bfc17cc2f19f88ce14a8db4a54d00d708");
    } else {
      assert.equal(op.body, expected[i][2]);
    }
    assert.match(op.metadata, hex);
  }
  const prior = rows.slice(0, previous.length);
  const current = rows.slice(previous.length);
  assert.equal(digest(prior.map(r => r.shape)), "1904e696b5f9b4472f1f09115ff3c7cf2c000d6cbdc284fa67da810c9cffb5e9");
  if (current.length) {
    const shape = lookup
      ? "b738e5cb8536ce613b21e71e558bed5f10423e572931f54eb8421e13c46a6c4a"
      : "07cb3602145ffe6b1c3dff9063e9092734374e3f7e095a175358eeee36c5aa4d";
    assert.equal(digest(current.map(r => r.shape)), shape);
  }
  return {
    preserved: digest([row.routines, row.tables, row.marker]),
    installed: current.length ? digest(current.map(r => r.metadata)) : null,
  };
}

export async function readRefundSnapshot(client, sources) {
  const ledger = await readRefundLedger(client, sources);
  const casePosture = await readCasePosture(client, "applied");
  const shopPosture = await readShopPosture(client, "applied");
  const readersPosture = await readRefundPosture(client, ledger.state);
  return { ...ledger, casePosture, shopPosture, ...readersPosture };
}

export function compareRefundReceipts(before, after) {
  assert.equal(after.target, REFUND_TARGET);
  assert.equal(after.manifest, REFUND_MANIFEST);
  assert.equal(after.state, "applied");
  assert.equal(after.applied, 473);
  assert.match(after.release, /^[a-f0-9]{40}$/u);
  assert.match(after.runId, /^[1-9][0-9]*$/u);
  for (const field of ["peerHistory", "shopHistory", "targetHistory", "casePosture", "shopPosture", "preserved", "installed"]) {
    assert.match(after[field], hex);
  }
  assert.deepEqual(before, before.state === "pending"
    ? { ...after, state: "pending", applied: 472, targetHistory: null, installed: null }
    : after);
}
