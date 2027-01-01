import assert from "node:assert/strict";
import { applyFullMigrationChain, listMigrationArtifacts } from "./migration-chain.mjs";

// Prove the owner reader alone, after the reply notice receipt is settled.
export async function proveSupportExportReader(client, chain, { root, name, checksum }) {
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
  const reader = async () => (await client.query(`
    SELECT p.oid, p.proowner, p.proacl, p.prosecdef, p.proconfig,
           has_function_privilege('grainline_app_runtime', p.oid, 'EXECUTE') AS app,
           has_function_privilege('grainline_staff_read_runtime', p.oid, 'EXECUTE') AS staff,
           encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') AS body
      FROM pg_catalog.pg_proc p
     WHERE p.oid = 'public.grainline_support_request_owner_export()'::regprocedure
  `)).rows;

  const history = await prior();
  assert.equal(history.length, 482);
  assert.deepEqual(await receipts(), []);
  const before = await reader();
  assert.equal(before.length, 1);
  assert.equal(before[0].app, true);
  assert.equal(before[0].staff, false);
  assert.equal(before[0].body, "8cd11f0d82e1787a4108875d3c16fe654585d17f8ca756c6a28ac82017396e1a");

  const result = await applyFullMigrationChain({ ...chain, migrationRoot: root });
  assert.deepEqual(result.applied, [name]);
  assert.deepEqual(result.roleConvergenceRetries, []);
  assert.deepEqual(result.deviations, []);
  assert.deepEqual(await receipts(), [{ checksum, ok: true }]);
  assert.deepEqual(await prior(), history);
  assert.deepEqual(await reader(), [{
    ...before[0],
    body: "02eb3d5841eee8aa0907b3d3b75dd36c29b34929e2d5841ca28912e584edf859",
  }]);
}
