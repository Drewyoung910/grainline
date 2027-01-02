import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { STAFF_TICKET_BODY, STAFF_TICKET_IDENTITY, STAFF_TICKET_INSPECTION } from "./private-table-preparation-catalog.mjs";
import {
  checkedPrefix as supportPrefix,
  checksum as supportChecksum,
  manifest as supportManifest,
  readSupportExport,
  successor as support,
} from "./support-export-posture.mjs";

export const checksum = "8b049fb37c1be8a17ede5ea5d38c98d89874cceb9c58eb5dae05ff1b447a6f5c";
export const successor = "20261231115300_read_staff_support_ticket";
export const manifest = "ca3a5fe8269168a23b3d915b93f51b2dd224fbd71ea0cd6af93d0f67ee8924fe";
const hex = /^(?!0{64}$)[a-f0-9]{64}$/u;
const sha = (value) => createHash("sha256").update(value).digest("hex");

export function checkedPrefix(sources) {
  const entries = [...sources];
  assert.equal(entries.length, 484);
  assert.equal(sha(entries.map(([name, hash]) => name + " " + hash + "\n").join("")), manifest);
  assert.deepEqual(entries.pop(), [successor, checksum]);
  const prior = new Map(entries);
  supportPrefix(prior);
  return prior;
}

// The approved input is the independently verified, complete 1152 postflight snapshot.
function requireSupport(value, trustedDigest) {
  assert.match(trustedDigest, hex);
  assert.equal(value.target, support);
  assert.equal(value.manifest, supportManifest);
  assert.equal(value.reader.checksum, supportChecksum);
  assert.equal(value.reader.phase, "after");
  assert.match(value.receipt, hex);
  const canonical = JSON.stringify(value, (_, obj) =>
    obj && typeof obj === "object" && !Array.isArray(obj)
      ? Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]))
      : obj,
  );
  assert.equal(sha(canonical), trustedDigest, "installed 1152 predecessor changed");
}

function partition(rows, phase) {
  assert.ok(phase === "before" || phase === "after");
  assert.equal(rows.length, 483 + Number(phase === "after"));
  const previous = rows.filter((r) => r.migration_name !== successor);
  assert.equal(previous.length, 483);
  for (const r of rows) assert.match(r.tuple_hash, hex);
  if (phase === "before") return { previous, receipt: null };
  const row = rows.find((r) => r.migration_name === successor);
  assert.match(row.id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
  assert.equal(row.checksum, checksum);
  assert.equal(row.applied_steps_count, 1);
  assert.equal(row.log_empty, true);
  assert.equal(row.rolled_back_at, null);
  assert.equal(row.rolled_back_us, null);
  assert.equal(row.settled, true);
  assert.ok(row.finished_at instanceof Date && Number.isFinite(row.finished_at.getTime()));
  for (const s of [row.started_us, row.finished_us]) assert.match(s, /^[1-9][0-9]*$/u);
  const start = BigInt(row.started_us);
  assert.ok(start <= BigInt(row.finished_us));
  for (const old of previous) {
    assert.notEqual(old.id, row.id);
    const end = old.finished_us ?? old.rolled_back_us;
    assert.match(end, /^[1-9][0-9]*$/u);
    assert.ok(BigInt(end) < start);
  }
  return { previous, receipt: row.tuple_hash };
}

// Intercept only the original 1152 observation and its complete, unfiltered ledger read.
const supportQueryHash = "7dcc15cd4450ac1c96cb57871407b238f7a3707ee1c3fa1118968e4a1fb5189c";
const ledgerQueryHash = "544a7eaf6562158d5db3f5e39f0f044e8a034680c5a420fe17d35527ab97cc10";

const ticketQuery = `
  SELECT EXISTS (
    SELECT FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=i.indkey[0]
      JOIN pg_collation c ON c.oid=a.attcollation WHERE i.indrelid='public."SupportRequest"'::regclass
        AND i.indisprimary AND i.indisvalid AND i.indnkeyatts=1 AND a.attname='id'
        AND a.atttypid='text'::regtype AND c.collisdeterministic
  ) AS exact_id,
  (SELECT count(*)::int FROM pg_proc WHERE pronamespace='public'::regnamespace
     AND proname='grainline_support_request_staff_by_id') AS routines,
  (${STAFF_TICKET_INSPECTION}) AS reviewed,
  EXISTS (
    SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('${STAFF_TICKET_IDENTITY}')
      AND has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')
      AND NOT has_function_privilege(0::oid,p.oid,'EXECUTE')
      AND NOT has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
      AND NOT has_function_privilege('grainline_account_deletion_runtime',p.oid,'EXECUTE')
      AND (SELECT count(*) FROM aclexplode(p.proacl))=2
      AND EXISTS (SELECT FROM aclexplode(p.proacl) a WHERE a.grantee='grainline_app_runtime'::regrole)
  ) AS granted`;

export async function readStaffTicket(client, sources, root, phase, trustedDigest, inventoryReceipt) {
  assert.match(trustedDigest, hex);
  assert.ok(phase === "before" || phase === "after");
  const installed = phase === "after";
  const prior = checkedPrefix(sources);
  let inspected = false;
  let checked;
  // Re-run the installed 1152 gate in the same read-only snapshot, including its
  // exact owner body, prior grants, permissions, reserved rows and every prior tuple.
  const predecessor = await readSupportExport(
    {
      async query(sql, ...args) {
        const key = sha(sql);
        if (key === supportQueryHash) {
          assert.equal(args.length, 0);
          assert.equal(inspected, false);
          assert.deepEqual((await client.query(ticketQuery)).rows, [
            { exact_id: true, routines: Number(installed), reviewed: installed, granted: installed },
          ]);
          inspected = true;
          if (installed) {
            // Remove only the separately checked OID from the ten-routine inventory
            // and preserved fingerprint. All other public routines must match 1152.
            assert.ok(sql.startsWith("WITH expected("));
            return client.query(`WITH pg_proc AS NOT MATERIALIZED (
              SELECT * FROM pg_catalog.pg_proc WHERE oid <> '${STAFF_TICKET_IDENTITY}'::regprocedure
            ), ${sql.slice(5)}`);
          }
        }
        if (key !== ledgerQueryHash) return client.query(sql, ...args);
        assert.ok(inspected);
        assert.equal(args.length, 0);
        assert.equal(checked, undefined);
        checked = partition((await client.query(sql)).rows, phase);
        return { rows: checked.previous };
      },
    },
    prior,
    root,
    "after",
    trustedDigest,
    inventoryReceipt,
  );
  assert.ok(inspected && checked);
  if (!installed) requireSupport(predecessor, trustedDigest);
  return { target: successor, manifest, body: installed ? STAFF_TICKET_BODY : null, receipt: checked.receipt, predecessor };
}

export function compareStaffTicket(before, after, trustedDigest) {
  requireSupport(before.predecessor, trustedDigest);
  assert.deepEqual(before, { target: successor, manifest, body: null, receipt: null, predecessor: before.predecessor });
  assert.match(after.receipt, hex);
  const expected = structuredClone(before);
  expected.body = STAFF_TICKET_BODY;
  expected.receipt = after.receipt;
  // Four legacy hashes include the entire public routine catalog. The 1152
  // fingerprint above must stay identical after excluding the sole new OID.
  const old = expected.predecessor.predecessor;
  const next = after.predecessor.predecessor;
  const labels = old.predecessor.predecessor.predecessor;
  const current = next.predecessor.predecessor.predecessor;
  for (const [a, b, key] of [
    [old, next, "preserved"],
    [old.predecessor, next.predecessor, "preserved"],
    [labels, current, "preserved"],
    [labels.snapshot, current.snapshot, "retained"],
  ]) {
    assert.match(b[key], hex);
    assert.notEqual(a[key], b[key]);
    a[key] = b[key];
  }
  assert.deepEqual(after, expected);
}
