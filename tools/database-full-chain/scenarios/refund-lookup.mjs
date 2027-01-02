import assert from "node:assert/strict";
import { applyFullMigrationChain, listMigrationArtifacts } from "./migration-chain.mjs";

// Replay only the new reader after proving both historical support readers.
export async function proveRefundLookup(client, chain, { root, name, checksum }) {
  const staged = listMigrationArtifacts(chain.repositoryRoot, { migrationRoot: root });
  assert.equal(name, "20261231115400_shortcut_empty_refund_history");
  assert.equal(checksum, "f3b7255dd16bfef52c409328eefacf0e8941302028f42eacd68bd3757f0e2ac7");
  assert.deepEqual(staged.map((file) => [file.name, file.checksum]), [[name, checksum]]);
  const history = async () => (await client.query(`
    SELECT to_jsonb(m)::text AS receipt FROM public._prisma_migrations m
    WHERE migration_name <> $1 ORDER BY id
  `, [name])).rows;
  const read = async (language, body) => {
    const { rows } = await client.query(`
      SELECT (to_jsonb(p)-'prosrc'-'prolang')::text AS metadata, l.lanname AS language,
        encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS body,
        has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE') AS app,
        has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE') AS staff
        FROM pg_proc p JOIN pg_language l ON p.prolang=l.oid
        WHERE p.oid='public.grainline_order_refund_evidence_v2(text)'::regprocedure
    `);
    assert.equal(rows.length, 1);
    const { metadata, ...observed } = rows[0];
    assert.deepEqual(observed, { language, body, app: false, staff: false });
    return metadata;
  };
  const original = await read("sql", "b6386cdb275725569a66068c0970293b31aa27c0bc65077c700ddd8a4a6ea6e1");
  const peers = await history();
  assert.equal(peers.length, 484);
  const result = await applyFullMigrationChain({ ...chain, migrationRoot: root });
  assert.deepEqual(result.applied, [name]);
  assert.deepEqual(result.roleConvergenceRetries, []);
  assert.deepEqual(result.deviations, []);
  assert.deepEqual(await history(), peers);
  const { rows } = await client.query(`
    SELECT checksum, finished_at BETWEEN started_at AND clock_timestamp()
      AND rolled_back_at IS NULL AND logs IS NULL AND applied_steps_count = 1 AS ok
    FROM public._prisma_migrations WHERE migration_name = $1
  `, [name]);
  assert.deepEqual(rows, [{ checksum, ok: true }]);
  assert.equal(await read("plpgsql", "c14e23a0b494936c31b041c246a01185048c2698a305570f60f864944afd9213"), original);
}
