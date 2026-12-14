import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { packageSources, PACKAGE_MIGRATION } from "../scripts/order-package-release.mjs";
import { HELD_MIGRATIONS } from "../scripts/usability-read-projections-production-inspect.mjs";
import { checkSourceCalls, signaturesFromSql, checkSqlCallSignatures as check } from "../scripts/check-sql-call-signatures.mjs";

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

test("source SQL matches the reviewed release or its own isolated experiment", () => {
  const root = path.resolve(import.meta.dirname, "..");
  // CI moves some migrations aside. Use the same full copy and checksum pins as the release.
  const sources = packageSources(root, process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR);
  const [, featured, payout, clerk] = HELD_MIGRATIONS;
  const release = signaturesFromSql([...sources.values()]
    .filter(({ name }) => ![featured, payout, clerk].includes(name)).map(({ sql }) => sql));

  // The package migration generates this function from the fulfillment writer.
  // Its explicit GRANT identifies the generated overload. PG17 verifies the actual body.
  const ship = "grainline_order_package_ship";
  const grant = sources.get(PACKAGE_MIGRATION).sql.match(
    /GRANT EXECUTE ON FUNCTION public\.grainline_order_package_ship\(([^)]+)\) TO grainline_app_runtime;/);
  assert.ok(grant);
  const types = grant[1].split(",").map(t => t.trim());
  assert.deepEqual(types, ["uuid", "text", "text", "text", "text", "text"]);
  assert.ok(!release.has(ship));
  release.set(ship, new Map([[types.join(), { types, required: types.length }]]));

  // Do not merge drafts into the release. In particular the refund experiment
  // defines other versions of routines already present in the staged release.
  const isolated = new Map();
  function bind(sql, files) {
    const definitions = signaturesFromSql([sql]);
    for (const [file, names] of Object.entries(files)) {
      for (const name of names) {
        assert.ok(definitions.has(name) && !release.has(name), name);
        isolated.set(`src/${file}:${name}`, definitions.get(name));
      }
    }
  }
  const draft = name => fs.readFileSync(path.join(root, "docs/rls-drafts", name + ".sql"), "utf8");
  bind(draft("admin-seller-milestones"), { "app/admin/users/milestones.ts": ["grainline_staff_seller_milestones"] });
  bind(draft("admin-marketplace-summary"), { "lib/adminMarketplaceSummary.ts": ["grainline_staff_marketplace_summary"] });
  bind(draft("admin-refund-workload"), { "lib/adminRefundWorkload.ts": ["grainline_staff_refund_workload"] });
  bind(draft("postage-evidence"), {
    "lib/orderStaffMutationAuthority.ts": ["grainline_postage_void"],
    "lib/postageStaff.ts": ["grainline_postage_panel", "grainline_postage_close", "grainline_postage_review"],
  });
  bind(draft("refund-lifecycle"), {
    "lib/refundChargeComparison.ts": ["grainline_order_staff_refund_snapshot"],
    "app/admin/orders/[id]/refundReconciliationActions.ts": ["grainline_order_staff_match_test_refunds"],
  });
  // These two workers are not connected to app routes. Their migrations stay held.
  bind(sources.get(payout).sql, { "lib/orderSellerPayoutAuthority.ts": [
    "grainline_order_seller_payout_claim_batch", "grainline_order_seller_payout_finalize", "grainline_order_seller_payout_health_summary",
  ] });
  bind(sources.get(clerk).sql, { "lib/userClerkLifecycleSync.ts": [
    "grainline_user_clerk_lifecycle_enqueue", "grainline_user_clerk_lifecycle_claim",
    "grainline_user_clerk_lifecycle_complete", "grainline_user_clerk_lifecycle_fail",
  ] });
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

