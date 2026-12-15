import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { migratedSignatures, checkSourceCalls, signaturesFromSql, checkSqlCallSignatures as check } from "../scripts/check-sql-call-signatures.mjs";

function mismatches(call) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sql-calls-"));
  fs.mkdirSync(path.join(root, "prisma/migrations/1_a"), { recursive: true });
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "prisma/migrations/1_a/migration.sql"), `CREATE FUNCTION public.grainline_old(p_a text) RETURNS void AS $$ $$ LANGUAGE sql;
    DROP FUNCTION public.grainline_old(text);
    CREATE OR REPLACE FUNCTION public.grainline_inbox(p_user text, p_limit integer DEFAULT 10, OUT id text) AS $$ $$ LANGUAGE sql;`);
  fs.writeFileSync(path.join(root, "src/x.ts"), `const run = (db, a) => db.$queryRaw\`${call}\`;`);
  try {
    return check(root).mismatches.length;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("application SQL matches migrated functions except for two isolated, disabled staff reports", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const release = migratedSignatures(process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR ?? path.join(root, "prisma/migrations"));
  // A draft can supply exactly one call in its own reader. Other files and
  // extra calls must still resolve against the migrated schema.
  const isolated = new Map();
  for (const [draft, reader, name] of [
    ["admin-marketplace-summary", "adminMarketplaceSummary", "grainline_staff_marketplace_summary"],
    ["admin-refund-workload", "adminRefundWorkload", "grainline_staff_refund_workload"],
  ]) {
    const sql = fs.readFileSync(path.join(root, "docs/rls-drafts", draft + ".sql"), "utf8");
    const definitions = signaturesFromSql([sql]);
    assert.ok(definitions.has(name) && !release.has(name), name);
    isolated.set(`src/lib/${reader}.ts:${name}`, definitions.get(name));
  }
  const { calls, mismatches: found } = checkSourceCalls(root, (name, file) => {
    const key = `${file}:${name}`;
    const signature = isolated.get(key);
    isolated.delete(key); // each reviewed experimental call occurs exactly once
    return signature ?? release.get(name);
  });
  assert.ok(calls > 550, `found only ${calls} calls`);
  assert.deepEqual(found, []);
  assert.deepEqual([...isolated.keys()], []);
});

test("checks separate Prisma fragments, projections and nested calls against migrations alone", () => {
  assert.equal(mismatches("public.grainline_inbox()"), 1);
  assert.equal(mismatches("SELECT d.*, public.grainline_missing(1) AS packages"), 1);
  assert.equal(mismatches("SELECT CASE WHEN true THEN public.grainline_inbox(1::int) END"), 1);
  assert.equal(mismatches("SELECT public.grainline_inbox(public.grainline_missing())"), 1);
});

test("accepts a call with or without the optional argument", () => {
  assert.equal(mismatches("SELECT * FROM public.grainline_inbox(\\${a}::text)"), 0);
  assert.equal(mismatches("SELECT id FROM grainline_inbox(\\${a}::text, \\${a}::integer)"), 0);
});

test("rejects too many arguments, a wrong cast, and a dropped or unknown function", () => {
  assert.equal(mismatches("SELECT * FROM grainline_inbox(\\${a}, 1, 2)"), 1);
  assert.equal(mismatches("SELECT * FROM grainline_inbox(\\${a}::integer)"), 1);
  assert.equal(mismatches("SELECT * FROM grainline_old(\\${a}::text)"), 1);
  assert.equal(mismatches("SELECT * FROM grainline_missing()"), 1);
});

