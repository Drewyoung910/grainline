import assert from "node:assert/strict";

// Only a staff removal records this audit action. Keep account cleanup,
// redaction of existing records, buyer traffic and unrelated audits available.
// Rejecting the insert aborts the entire removal transaction on either app.
const body = `BEGIN
  IF NEW.action = 'DELETE_BROADCAST' THEN
    RAISE EXCEPTION 'Shop update removal paused for deployment' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;`;

const install = `
  CREATE SCHEMA grainline_shop_switch AUTHORIZATION CURRENT_USER;
  REVOKE ALL ON SCHEMA grainline_shop_switch FROM PUBLIC;
  CREATE FUNCTION grainline_shop_switch.pause_removal() RETURNS trigger
    LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
    AS $pause$${body}$pause$;
  REVOKE ALL ON FUNCTION grainline_shop_switch.pause_removal() FROM PUBLIC;
  CREATE TRIGGER grainline_shop_removal_pause
    BEFORE INSERT ON public."AdminAuditLog" FOR EACH ROW
    EXECUTE FUNCTION grainline_shop_switch.pause_removal();`;

// Deliberately no IF EXISTS or CASCADE. Unknown state requires review.
const remove = `
  DROP TRIGGER grainline_shop_removal_pause ON public."AdminAuditLog" RESTRICT;
  DROP FUNCTION grainline_shop_switch.pause_removal() RESTRICT;
  DROP SCHEMA grainline_shop_switch RESTRICT;`;

const status = `
  SELECT n.oid IS NOT NULL AS present, p.oid IS NOT NULL AS routine,
    t.oid IS NOT NULL AS installed, obj_description(t.oid, 'pg_trigger') AS release,
    c.relowner = current_user::regrole AND c.relkind = 'r'
      AND c.relrowsecurity AND c.relforcerowsecurity
      AND current_user = session_user AND current_setting('session_replication_role') = 'origin' AS authority,
    n.nspowner = c.relowner AND p.proowner = c.relowner AND NOT p.prosecdef
      AND p.proname = 'pause_removal' AND p.pronargs = 0 AND NOT p.proretset
      AND p.prokind = 'f' AND p.prorettype = 'trigger'::regtype
      AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
      AND p.proconfig = ARRAY['search_path=pg_catalog'] AND p.prosrc = $1
      AND NOT EXISTS (
        SELECT FROM aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
        WHERE a.grantee <> n.nspowner
      ) AND NOT EXISTS (
        SELECT FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE a.grantee <> p.proowner
      ) AND t.tgfoid = p.oid AND t.tgtype = 7 AND t.tgenabled = 'O'
      AND NOT t.tgisinternal AND t.tgnargs = 0 AND t.tgqual IS NULL
      AND (SELECT count(*) FROM pg_trigger x WHERE x.tgfoid = p.oid) = 1 AS valid
  FROM pg_class c
  LEFT JOIN pg_namespace n ON n.nspname = 'grainline_shop_switch'
  LEFT JOIN pg_proc p ON p.pronamespace = n.oid
  LEFT JOIN pg_trigger t ON t.tgrelid = c.oid AND t.tgname = 'grainline_shop_removal_pause'
  WHERE c.oid = 'public."AdminAuditLog"'::regclass`;

export async function shopPauseActive(client, release) {
  assert.match(release, /^[a-f0-9]{40}$/u);
  const { rows } = await client.query(status, [body]);
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.authority, true);
  assert.equal(row.present, row.installed);
  assert.equal(row.present, row.routine);
  if (row.present) {
    assert.equal(row.valid, true);
    assert.equal(row.release, release);
  }
  return row.present;
}

export async function changeShopPause(client, release, state, command) {
  assert.ok(["pending", "applied"].includes(state));
  const pause = command === "pause-staff-shop-removal";
  assert.ok(pause || (state === "applied" && command === "resume-staff-shop-removal")
    || (state === "pending" && command === "cancel-staff-shop-pause"));
  assert.match(release, /^[a-f0-9]{40}$/u);
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL search_path = pg_catalog");
    await client.query("SET LOCAL lock_timeout = '1s'");
    // Fail immediately on an active writer. These locks last only for
    // this transition, never across CI, a build or a request to a provider.
    await client.query('LOCK TABLE public."SellerBroadcast" IN SHARE ROW EXCLUSIVE MODE NOWAIT');
    await client.query(pause
      ? 'LOCK TABLE public."AdminAuditLog" IN SHARE ROW EXCLUSIVE MODE NOWAIT'
      : 'LOCK TABLE public."AdminAuditLog" IN ACCESS EXCLUSIVE MODE NOWAIT');
    const active = await shopPauseActive(client, release);
    if (pause && !active) {
      await client.query(install);
      await client.query(`COMMENT ON TRIGGER grainline_shop_removal_pause ON public."AdminAuditLog" IS '${release}'`);
    } else if (!pause && active) {
      await client.query(remove);
    }
    assert.equal(await shopPauseActive(client, release), pause);
    await client.query("COMMIT");
    return { active: pause, changed: active !== pause };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
