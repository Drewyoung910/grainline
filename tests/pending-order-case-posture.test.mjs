import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { readCasePosture } from "../scripts/pending-order-case-posture.mjs";

function bodyHash(migration) {
  const root = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
  const source = readFileSync(join(root, migration, "migration.sql"), "utf8");
  const parts = source.split("$grainline_case_open$");
  assert.equal(parts.length, 3);
  return createHash("sha256").update(parts[1]).digest("hex");
}

const pending = bodyHash("20260928010000_correct_order_deauthorized_case_access");
const applied = bodyHash("20261130010000_correct_pending_order_case_eligibility");
const row = {
  read_only: true, body: pending, identity_ok: true, owner_ok: true,
  roles_ok: true, access_ok: true, owned_forced: 10, posture: "a".repeat(64),
};
const client = (...rows) => ({ async query() { return { rows }; } });

test("Case posture binds both migration bodies and preserves the caller's transaction", async () => {
  const calls = [];
  const connection = {
    async query(sql) {
      calls.push(sql);
      return { rows: [{ ...row, body: calls.length === 1 ? pending : applied }] };
    },
  };
  assert.equal(await readCasePosture(connection, "pending"), row.posture);
  assert.equal(await readCasePosture(connection, "applied"), row.posture);
  assert.equal(calls.length, 2);
  assert.equal(calls[0], calls[1]);
  assert.match(calls[0], /^\s*WITH\b/u);
  assert.doesNotMatch(calls[0], /;|\b(?:BEGIN|COMMIT|ROLLBACK|SET|INSERT|DELETE|UPDATE|ALTER|GRANT|REVOKE)\b/iu);
  const changed = { ...row, body: applied, posture: "b".repeat(64) };
  assert.equal(await readCasePosture(client(changed), "applied"), changed.posture);
});

test("Case posture rejects the wrong version, missing routines, overloads and unsafe catalog results", async () => {
  await assert.rejects(readCasePosture(client(row), "applied"));
  await assert.rejects(readCasePosture(client({ ...row, body: applied }), "pending"));
  await assert.rejects(readCasePosture(client(), "pending"));
  await assert.rejects(readCasePosture(client(row, row), "pending"));
  for (const drift of [
    { read_only: false }, { body: "f".repeat(64) }, { identity_ok: false }, { owner_ok: false },
    { roles_ok: false }, { access_ok: false }, { access_ok: null }, { owned_forced: 9 },
    { posture: "a".repeat(63) }, { posture: "X".repeat(64) },
  ]) {
    await assert.rejects(readCasePosture(client({ ...row, ...drift }), "pending"));
  }
});

test("Case posture stops before querying on unknown state and propagates catalog errors", async () => {
  let queries = 0;
  const failing = { async query() { queries++; throw new Error("catalog unavailable"); } };
  await assert.rejects(readCasePosture(failing, "other"), { code: "ERR_ASSERTION" });
  assert.equal(queries, 0);
  await assert.rejects(readCasePosture(failing, "pending"), /catalog unavailable/u);
  assert.equal(queries, 1);
});

// Exercise the release query on PostgreSQL. Row doubles above only test the decoder.
test("Case inspection reads actual roles, grants and all ten protected tables on both sides of the migration", async () => {
  const db = new PGlite();
  const source = name => readFileSync(join(
    process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations",
    name, "migration.sql",
  ), "utf8");
  const previous = source("20260928010000_correct_order_deauthorized_case_access");
  const declaration = previous.match(/CREATE OR REPLACE FUNCTION public\.grainline_case_open\([\s\S]+?\$grainline_case_open\$;/u);
  assert.ok(declaration);
  const name = "public.grainline_case_open(text,text,text,text)";
  const inspect = async state => {
    await db.exec("BEGIN READ ONLY; SET LOCAL search_path = pg_catalog");
    try {
      return await readCasePosture(db, state);
    } finally {
      await db.exec("ROLLBACK");
    }
  };
  try {
    await db.exec(`
      CREATE ROLE grainline_app_runtime NOINHERIT;
      CREATE ROLE grainline_staff_read_runtime NOINHERIT;
      CREATE ROLE grainline_account_deletion_runtime NOINHERIT;
      CREATE TYPE public."CaseReason" AS ENUM
        ('NOT_RECEIVED','NOT_AS_DESCRIBED','DAMAGED','WRONG_ITEM','OTHER');
      ${declaration[0]}
      REVOKE ALL ON FUNCTION ${name} FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION ${name} TO grainline_app_runtime;
    `);
    const tables = ["User", "Order", "OrderItem", "Listing", "SellerProfile", "OrderPaymentEvent",
      "Case", "CaseMessage", "CaseOpenApplication", "AdminAuditLog"];
    for (const table of tables) {
      await db.exec(`
        CREATE TABLE public."${table}" (id text);
        ALTER TABLE public."${table}" ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public."${table}" FORCE ROW LEVEL SECURITY;
      `);
    }
    const before = await inspect("pending");
    await assert.rejects(readCasePosture(db, "pending"), assert.AssertionError);
    await db.exec(source("20261130010000_correct_pending_order_case_eligibility"));
    assert.equal(await inspect("applied"), before);
    await assert.rejects(inspect("pending"), assert.AssertionError);
    for (const table of tables) {
      await db.exec(`ALTER TABLE public."${table}" NO FORCE ROW LEVEL SECURITY`);
      await assert.rejects(inspect("applied"), assert.AssertionError, table);
      await db.exec(`ALTER TABLE public."${table}" FORCE ROW LEVEL SECURITY`);
    }
    for (const role of ["PUBLIC", "grainline_staff_read_runtime", "grainline_account_deletion_runtime"]) {
      await db.exec(`GRANT EXECUTE ON FUNCTION ${name} TO ${role}`);
      await assert.rejects(inspect("applied"), assert.AssertionError, role);
      await db.exec(`REVOKE EXECUTE ON FUNCTION ${name} FROM ${role}`);
    }
    assert.equal(await inspect("applied"), before);
    await db.exec('CREATE POLICY fixture ON public."Case" USING (false)');
    assert.notEqual(await inspect("applied"), before);
  } finally {
    await db.close();
  }
});
