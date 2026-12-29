import assert from "node:assert/strict";
import { sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { readShopLedger, SHOP_MANIFEST, SHOP_TARGET } from "./pending-order-case-ledger.mjs";
import { readCasePosture } from "./pending-order-case-posture.mjs";

const bodies = {
  pending: [
    "fa6a7a107def4c7bb173b3fa82b7aa8c81fb201160e56886af1774f52d0ed5f5",
    "8c0fc3a6975c1d4735741ae58062b4e55b3674ff2b898bbd17f2f951285a7f63",
  ],
  applied: [
    "980d7fdc34d77223fbbb901278cf5ee76f67171e2636607a82843b6e0a8c9615",
    "0427afb517b9ecabbeb93059b4fc723da59384bfe0c5df374badcc1089645eb5",
  ],
};

// Pin the two bodies separately. Keep all other routine metadata, including
// identity, ACLs and owner, in the before/after digest. Never select table data.
const sql = `
  WITH affected AS (
    SELECT c.oid, c.relname, c.relowner, c.relacl, c.relrowsecurity, c.relforcerowsecurity,
      (SELECT jsonb_agg(to_jsonb(pol) ORDER BY pol.oid)
       FROM pg_catalog.pg_policy pol WHERE pol.polrelid = c.oid) AS policies,
      (SELECT jsonb_agg(jsonb_build_array(a.attnum,a.attname,a.atttypid,a.attisdropped,a.attacl) ORDER BY a.attnum)
       FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0) AS columns
    FROM pg_catalog.pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
      AND c.relname IN ('AdminAuditLog','BlogComment','BlogPost','EmailOutbox','Listing',
                        'Notification','Review','SellerBroadcast','SellerProfile','User')
  )
  SELECT p.proname AS name, encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS body,
    current_setting('transaction_read_only') = 'on'
      AND current_setting('transaction_isolation') = 'repeatable read' AS read_only,
    p.prokind = 'f' AND lang.lanname = 'plpgsql' AND p.prosecdef AND NOT p.proleakproof
      AND p.provolatile = 'v' AND p.proparallel = 'u' AND NOT p.proisstrict
      AND p.pronargdefaults = 0 AND p.provariadic = 0 AND p.proconfig = ARRAY['search_path=pg_catalog']
      AND CASE WHEN p.proname = 'grainline_admin_audit_append' THEN
        p.oid = to_regprocedure('public.grainline_admin_audit_append(text,text,text,text,text,jsonb)')
        AND p.proretset AND p.prorettype = 'record'::regtype AND p.proargmodes::text = '{i,i,i,i,i,i,t,t}'
        AND p.proallargtypes[7] = 'text'::regtype AND p.proallargtypes[8] = 'timestamp'::regtype
        AND p.proargnames = ARRAY['p_actor_id','p_action','p_target_type','p_target_id','p_reason','p_metadata','id','createdAt']
      ELSE
        p.oid = to_regprocedure('public.grainline_email_outbox_cancel_seller_broadcast(text)')
        AND NOT p.proretset AND p.prorettype = 'integer'::regtype AND p.proargmodes IS NULL
        AND p.proargnames = ARRAY['p_broadcast_id']
      END AS identity_ok,
    current_user = session_user AND pg_get_userbyid(p.proowner) = current_user
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles o WHERE o.oid = p.proowner
                  AND (o.rolbypassrls OR o.rolsuper)) AS owner_ok,
    has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')
      AND NOT has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
      AND NOT has_function_privilege('grainline_account_deletion_runtime',p.oid,'EXECUTE')
      AND NOT EXISTS (
        SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee NOT IN (p.proowner, 'grainline_app_runtime'::regrole::oid)
           OR a.grantor <> p.proowner OR a.is_grantable OR a.privilege_type <> 'EXECUTE'
      ) AS access_ok,
    (SELECT count(*)::int FROM affected WHERE relowner = p.proowner) AS table_count,
    (SELECT count(*)::int FROM affected WHERE relname IN ('AdminAuditLog','Listing')
      AND relrowsecurity AND relforcerowsecurity) AS forced_count,
    encode(sha256(convert_to(jsonb_build_array(to_jsonb(p) - 'prosrc',
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.oid) FROM affected t))::text,'UTF8')),'hex') AS posture
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language lang ON lang.oid = p.prolang
  WHERE p.pronamespace = 'public'::regnamespace
    AND p.proname IN ('grainline_admin_audit_append','grainline_email_outbox_cancel_seller_broadcast')
  ORDER BY p.proname::text COLLATE "C"`;

export async function readShopPosture(client, state) {
  assert.ok(state === "pending" || state === "applied", "Unknown shop state");
  const { rows } = await client.query(sql);
  assert.deepEqual(rows.map(r => r.name), ["grainline_admin_audit_append", "grainline_email_outbox_cancel_seller_broadcast"]);
  assert.deepEqual(rows.map(r => r.body), bodies[state]);
  for (const row of rows) {
    for (const flag of ["read_only", "identity_ok", "owner_ok", "access_ok"]) assert.equal(row[flag], true, flag);
    assert.equal(row.table_count, 10);
    assert.equal(row.forced_count, 2);
    assert.match(row.posture, /^[a-f0-9]{64}$/u);
  }
  return sha256(JSON.stringify(rows.map(r => r.posture)));
}

// The release runner owns the read-only transaction, connection identity and grant audits.
export async function readShopSnapshot(client, sources) {
  const ledger = await readShopLedger(client, sources);
  const casePosture = await readCasePosture(client, "applied");
  const shopPosture = await readShopPosture(client, ledger.state);
  return { ...ledger, casePosture, shopPosture };
}

export function compareShopReceipts(before, after) {
  assert.equal(after.target, SHOP_TARGET);
  assert.equal(after.manifest, SHOP_MANIFEST);
  assert.equal(after.state, "applied");
  assert.equal(after.applied, 472);
  assert.match(after.release, /^[a-f0-9]{40}$/u);
  assert.match(after.runId, /^[1-9][0-9]*$/u);
  for (const field of ["targetHistory", "peerHistory", "casePosture", "shopPosture"]) {
    assert.match(after[field], /^[a-f0-9]{64}$/u);
  }
  assert.deepEqual(before, before.state === "pending"
    ? { ...after, state: "pending", applied: 471, targetHistory: null }
    : after);
}
