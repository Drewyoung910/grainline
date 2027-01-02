import assert from "node:assert/strict";
import { applyFullMigrationChain, listMigrationArtifacts } from "./migration-chain.mjs";

// Keep the owner export unchanged when adding exact staff lookup.
export async function proveStaffTicketReader(client, chain, { root, name, checksum }) {
  const staged = listMigrationArtifacts(chain.repositoryRoot, { migrationRoot: root });
  assert.deepEqual(staged.map((file) => [file.name, file.checksum]), [[name, checksum]]);
  const prior = async () => (await client.query(`
    SELECT to_jsonb(m)::text AS receipt FROM public._prisma_migrations m
     WHERE migration_name <> $1 ORDER BY id
  `, [name])).rows;
  const receipts = async () => (await client.query(`
    SELECT checksum, finished_at BETWEEN started_at AND clock_timestamp() AND rolled_back_at IS NULL
      AND logs IS NULL AND applied_steps_count = 1 AS ok
      FROM public._prisma_migrations WHERE migration_name = $1
  `, [name])).rows;
  const owner = async () => (await client.query(`
    SELECT p.oid, p.proowner, p.proacl, p.prosecdef, p.proconfig,
           has_function_privilege('grainline_app_runtime', p.oid, 'EXECUTE') AS app,
           has_function_privilege('grainline_staff_read_runtime', p.oid, 'EXECUTE') AS staff,
           encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') AS body
      FROM pg_catalog.pg_proc p
     WHERE p.oid = 'public.grainline_support_request_owner_export()'::regprocedure
  `)).rows;

  const ticket = async () => (await client.query(`
    SELECT p.proowner = current_user::regrole AS owned,
           p.prosecdef, p.proconfig,
           has_function_privilege(0::oid, p.oid, 'EXECUTE') AS world,
           has_function_privilege('grainline_app_runtime', p.oid, 'EXECUTE') AS app,
           has_function_privilege('grainline_staff_read_runtime', p.oid, 'EXECUTE') AS staff,
           has_function_privilege('grainline_account_deletion_runtime', p.oid, 'EXECUTE') AS deletion,
           encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') AS body
      FROM pg_catalog.pg_proc p
     WHERE p.oid = to_regprocedure('public.grainline_support_request_staff_by_id(text)')
  `)).rows;

  const history = await prior();
  assert.equal(history.length, 483);
  assert.deepEqual(await receipts(), []);
  assert.deepEqual(await ticket(), []);
  const before = await owner();
  assert.equal(before.length, 1);
  assert.equal(before[0].app, true);
  assert.equal(before[0].staff, false);
  assert.equal(before[0].body, "02eb3d5841eee8aa0907b3d3b75dd36c29b34929e2d5841ca28912e584edf859");

  const result = await applyFullMigrationChain({ ...chain, migrationRoot: root });
  assert.deepEqual(result.applied, [name]);
  assert.deepEqual(result.roleConvergenceRetries, []);
  assert.deepEqual(result.deviations, []);
  assert.deepEqual(await receipts(), [{ checksum, ok: true }]);
  assert.deepEqual(await prior(), history);
  assert.deepEqual(await owner(), before);
  assert.deepEqual(await ticket(), [{
    owned: true, prosecdef: true, proconfig: ["search_path=pg_catalog"],
    world: false, app: true, staff: false, deletion: false,
    body: "e2ef519cf223af3d2299a736a3edf207a80bdfdce6d164b0bc93566410783639",
  }]);
}
