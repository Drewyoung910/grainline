// No provider credentials, dispatch or migration execution. The caller supplies
// a checked connection and a new temporary directory outside the source tree.
import { verifyRefundReadiness } from "./refund-runtime-readiness.mjs";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HELD_MIGRATIONS, assertUsabilityLedger } from "./usability-read-projections-production-inspect.mjs";
import { listMigrationArtifacts, sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { auditLiveDatabase, deriveGrantInventory } from "./audit-runtime-db-grants.mjs";

export const CASE_MIGRATION = "20261130010000_correct_pending_order_case_eligibility";
export const PACKAGE_MIGRATION = "20261213010000_prepare_order_unit_packages";
export const PACKAGE_SHA = "c2b30df35bc8fcb953661fc788e7e6cce26188b75ff630681d51b4f999358a24";
export const REFUND_MIGRATION = "20261213020000_prepare_refund_lifecycle";
export const CART_MIGRATION = "20261214010000_preserve_paid_cart_remainder";
export const RELEASE_TARGETS = Object.freeze([CASE_MIGRATION, PACKAGE_MIGRATION, REFUND_MIGRATION, CART_MIGRATION]);
const held = [
  "20261201010000_correct_seller_featured_listing_eligibility",
  "20261202010000_prepare_order_seller_payout_ledger",
  "20261202020000_prepare_user_clerk_lifecycle_sync",
];

export function packageSources(root, migrationRoot) {
  const base = listMigrationArtifacts(root, { migrationRoot });
  assert.deepEqual(HELD_MIGRATIONS, [CASE_MIGRATION, ...held]);
  assert.equal(sha256(JSON.stringify(base.map(a => [a.name, a.checksum]).sort())),
    "e4448912672c4b41c4d7a588586098bbbdc0ed124daad146d63bd5df1db2a332",
    "Shipping predecessor source set changed");
  const sql = readFileSync(join(root, "prisma/staged", PACKAGE_MIGRATION, "migration.sql"), "utf8");
  assert.equal(sha256(sql), PACKAGE_SHA, "Staged shipping migration changed");
  const refund = readFileSync(join(root, "prisma/staged", REFUND_MIGRATION, "migration.sql"), "utf8");
  const checksum = sha256(refund);
  assert.equal(checksum, "65a7ae19281ef62dcf9e2ad964b4bfe08bf379a73dea6a347cc1293e7bd450da", "Staged refund migration changed");
  const cart = readFileSync(join(root, "prisma/staged", CART_MIGRATION, "migration.sql"), "utf8");
  const cartChecksum = sha256(cart);
  assert.equal(cartChecksum, "a12df6f0035d7031af2c3cbd228668c81655b206037f4eb036aa983459d578b5", "Staged cart migration changed");
  return new Map([...base, { name: PACKAGE_MIGRATION, sql, checksum: PACKAGE_SHA },
    { name: REFUND_MIGRATION, sql: refund, checksum }, { name: CART_MIGRATION, sql: cart, checksum: cartChecksum }].map(a => [a.name, a]));
}

export function packageReleaseState(rows, sources, options) {
  const peers = new Map(sources);
  peers.delete(PACKAGE_MIGRATION);
  peers.delete(REFUND_MIGRATION);
  peers.delete(CART_MIGRATION);
  const base = rows.filter(row => !RELEASE_TARGETS.includes(row.migration_name));
  assert.equal(assertUsabilityLedger(base, peers, options).state, "applied", "Refund queue correction required");
  const installed = name => {
    const attempts = rows.filter(row => row.migration_name === name);
    if (!attempts.length) return false;
    assert.equal(attempts.length, 1, "Multiple attempts require reconciliation");
    const [row] = attempts;
    assert.equal(row.checksum, sources.get(name).checksum, "Shipping ledger checksum changed");
    assert.ok(row.finished_at && row.rolled_back_at === null && row.applied_steps_count === 1,
      "Expected a completed Prisma migration");
    return true;
  };
  const hasCase = installed(CASE_MIGRATION);
  const hasPackages = installed(PACKAGE_MIGRATION);
  assert.ok(hasCase || !hasPackages, "Packages recorded before Case correction");
  const hasRefunds = installed(REFUND_MIGRATION);
  const hasCart = installed(CART_MIGRATION);
  assert.ok(hasRefunds || !hasCart, "Cart recorded before refund lifecycle");
  if (hasRefunds) {
    assert.ok(hasPackages, "Refund lifecycle recorded before packages");
    return hasCart ? "cart-installed" : "refunds-installed";
  }
  return !hasCase ? "case-required" : hasPackages ? "installed" : "ready";
}

// Materialize only the reviewed bytes. Never move the checked-out migrations.
// An installed release can be inspected again but has no executable target.
function stagePackageCatalog(root, destination, sources, state) {
  const applied = ["case-required", "ready", "installed", "refunds-installed", "cart-installed"].indexOf(state);
  assert.ok(applied >= 0);
  const migrations = join(destination, "prisma/migrations");
  mkdirSync(join(destination, "prisma"));
  mkdirSync(migrations);
  mkdirSync(join(destination, "scripts"));
  for (const file of ["prisma/schema.prisma", "prisma/migrations/migration_lock.toml",
    "scripts/provision-runtime-db-role.sql"]) {
    writeFileSync(join(destination, file), readFileSync(join(root, file)), { flag: "wx" });
  }
  for (const [name, artifact] of sources) {
    if (held.includes(name) || RELEASE_TARGETS.indexOf(name) >= applied) continue;
    assert.equal(sha256(artifact.sql), artifact.checksum);
    mkdirSync(join(migrations, name));
    writeFileSync(join(migrations, name, "migration.sql"), artifact.sql, { flag: "wx" });
  }
}

export async function inspectPackageRelease(client, root, destination, requested = PACKAGE_MIGRATION) {
  assert.ok(RELEASE_TARGETS.includes(requested), "Unknown release target");
  const sources = packageSources(root);
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await client.query("SET LOCAL statement_timeout = '15s'; SET LOCAL lock_timeout = '5s'");
    const [identity] = (await client.query(`SELECT current_user AS actor, session_user AS login,
      current_database() AS db, current_setting('server_version_num')::int AS version,
      current_setting('grainline.disposable_lab',true) AS marker,
      current_setting('transaction_read_only') AS readonly,
      (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user) AS bypass,
      (SELECT count(*) = 2 FROM pg_class WHERE oid IN
        ('public."Order"'::regclass, 'public."OrderItem"'::regclass)
        AND relowner=current_user::regrole AND relrowsecurity AND relforcerowsecurity) AS orders_ready`)).rows;
    assert.equal(identity.actor, identity.login);
    assert.equal(identity.readonly, "on");
    assert.equal(Math.floor(identity.version / 10000), 17);
    const lab = identity.actor === "ci" && identity.db === "grainline_ci" && identity.marker === "label_claims";
    assert.ok(lab || (identity.actor === "neondb_owner" && identity.db === "neondb"));
    assert.ok(identity.bypass && identity.orders_ready, "Unexpected order package predecessor or owner");
    const rows = (await client.query(`SELECT migration_name, checksum, finished_at, rolled_back_at,
      applied_steps_count FROM public._prisma_migrations`)).rows;
    const state = packageReleaseState(rows, sources, { historicalNumericGuard: !lab });
    const cart = state === "cart-installed";
    const refunds = state === "refunds-installed" || cart;
    const installed = state === "installed" || refunds;
    if (requested === CART_MIGRATION) {
      assert.ok(refunds, "Apply the refund lifecycle separately first");
      const [writer] = (await client.query(`
        SELECT encode(sha256(convert_to(prosrc,'UTF8')), 'hex') AS digest
          FROM pg_proc WHERE oid = 'public.grainline_stripe_checkout_order_create(text,bigint,text,text,timestamp without time zone,jsonb)'::regprocedure
           AND prosecdef AND proowner=current_user::regrole AND proconfig=ARRAY['search_path=pg_catalog']
           AND (SELECT count(*)=2 FROM pg_class
             WHERE oid IN ('public."Cart"'::regclass,'public."CartItem"'::regclass)
               AND relrowsecurity AND relforcerowsecurity AND relowner=current_user::regrole)`)).rows;
      assert.equal(writer?.digest, cart
        ? "ec5ec2a2a11c92db22648d1a3fbf8bae5fe04b5c113596a6a49eddbf4cd78742"
        : "10593d084718b4a5d33c12ce17c5d49bab65602d9ed547747c5a6c47e27add69",
      "Paid cart writer or RLS differs from the recorded release");
    } else if (requested === REFUND_MIGRATION) {
      assert.ok(!cart, "Refund preparation superseded by cart release");
      assert.ok(installed, "Apply the package preparation separately first");
    } else if (requested === PACKAGE_MIGRATION) {
      assert.ok(!refunds, "Package preparation superseded by refund release");
      assert.notEqual(state, "case-required", "Apply the Case correction separately first");
    } else {
      assert.ok(!installed, "Case correction superseded by package release");
    }
    const [tables] = (await client.query(`SELECT count(*)::int AS n FROM pg_class
      WHERE relnamespace='public'::regnamespace AND relname IN ('RefundInspection','RefundObservation')`)).rows;
    assert.equal(tables.n, refunds ? 2 : 0, "Refund tables and ledger disagree");
    if (refunds) {
      for (const role of ["grainline_app_runtime", "grainline_staff_read_runtime"]) {
        await verifyRefundReadiness(client, identity.actor, role);
      }
    }
    const [recovery] = (await client.query(`SELECT count(*)=3 AND bool_and(
      proowner=current_user::regrole AND prosecdef AND proconfig IS NOT DISTINCT FROM ARRAY['search_path=pg_catalog']
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(proacl,acldefault('f',proowner))) WHERE grantee<>proowner)
      AND ($1::boolean OR encode(sha256(convert_to(prosrc,'UTF8')),'hex') = CASE proname
        WHEN 'grainline_order_staff_page' THEN '88c8e155f49eaca3c1c6c40d0e2824281b0e59fb2bca4823eb3d7d0ed168bc4b'
        WHEN 'grainline_order_label_ambiguous_claim_read' THEN '341e6ece9b56c9eb99e9c0e45edb11062ca5f45563e35880a539f250018430a8'
        ELSE '66b83a08cd46e5e185123734a5831998657679d219c223fdcf1b544100d0138e' END)) AS ready
      FROM pg_proc WHERE oid IN ('public.grainline_order_staff_page(text,text,integer,integer)'::regprocedure,
        'public.grainline_order_label_ambiguous_claim_read(text,text,text,bigint)'::regprocedure,
        'public.grainline_order_label_ambiguous_release(text,text,text,bigint,text,text)'::regprocedure)`,
    [installed])).rows;
    assert.equal(recovery?.ready, true, "Label recovery must remain owner-only");
    const [catalog] = (await client.query(String.raw`
      SELECT to_regclass('public."OrderPackage"') IS NOT NULL AS installed,
        bool_and(proowner=current_user::regrole) AS owned,
        encode(sha256(convert_to(string_agg(pg_get_functiondef(oid), E'\n'
          ORDER BY proname COLLATE "C"), 'UTF8')), 'hex') AS digest
      FROM pg_proc WHERE pronamespace='public'::regnamespace AND (proname IN
        ('grainline_order_label_clawback_claim_batch','grainline_order_seller_label_download',
         'grainline_order_seller_label_preflight','grainline_order_seller_label_quote_replace',
         'grainline_order_seller_label_claim','grainline_order_seller_label_provider_record',
         'grainline_order_seller_fulfillment_transition','grainline_case_open','grainline_order_buyer_detail_v4',
         'grainline_package_seed','grainline_package_sync','grainline_next_package','grainline_order_packages',
         'grainline_order_package_download','grainline_order_staff_packages','grainline_order_staff_package_void','grainline_order_package_ship') OR ($1::boolean AND proname IN ('grainline_order_staff_page','grainline_order_ops_health_summary','grainline_order_label_ambiguous_claim_read','grainline_order_label_ambiguous_release')))`, [installed])).rows;
    assert.equal(catalog.installed, installed, "Package table and ledger disagree");
    assert.equal(catalog.owned, true);
    assert.equal(catalog.digest, state === "case-required" ? "a5e6557889b5d7cbd432540fa6279c12355c1a8ab975f677968e1200fc4e28de" : installed
      ? "c2234027af56c72e0d34745c8f705cdb520c1257b8d22958b6febac40c1f9a1a"
      : "258327b82ad6aac5fb1f49449e18eb669e6cc745cc28db4772bbf92794b38730",
    "Package routine definitions changed");
    stagePackageCatalog(root, destination, sources, state);
    const issues = await auditLiveDatabase({ client, inventory: deriveGrantInventory(destination),
      runtimeRole: "grainline_app_runtime", migrationRole: identity.actor, staffReadStage: "order-user-combined" });
    assert.deepEqual(issues, [], "Package grant audit failed");
    const pending = state === "case-required" || (state === "ready" && requested === PACKAGE_MIGRATION)
      || (state === "installed" && requested === REFUND_MIGRATION)
      || (state === "refunds-installed" && requested === CART_MIGRATION);
    if (pending) {
      const dir = join(destination, "prisma/migrations", requested);
      mkdirSync(dir);
      writeFileSync(join(dir, "migration.sql"), sources.get(requested).sql, { flag: "wx" });
    }
    return Object.freeze({ state, target: pending ? requested : null, checksum: sources.get(requested).checksum });
  } finally {
    await client.query("ROLLBACK");
  }
}
