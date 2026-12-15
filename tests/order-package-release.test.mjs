import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { CASE_MIGRATION, PACKAGE_MIGRATION, REFUND_MIGRATION, CART_MIGRATION, packageSources, packageReleaseState } from "../scripts/order-package-release.mjs";
import { EXPECTED_SOURCE_COUNT, HELD_MIGRATIONS, MIGRATION } from "../scripts/usability-read-projections-production-inspect.mjs";
import {
  SCHEMA_NUMERIC_GUARDS_MIGRATION,
  SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256,
} from "../scripts/order-refund-immutable-event-production-ledger.mjs";
import { REVIEWED_MANUALLY_APPLIED_MIGRATIONS } from "../scripts/reviewed-manually-applied-migrations.mjs";

const sources = packageSources(process.cwd(), process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR);
function row(name) {
  const { checksum } = sources.get(name);
  return {
    migration_name: name,
    checksum: name === SCHEMA_NUMERIC_GUARDS_MIGRATION ? SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256 : checksum,
    finished_at: new Date(),
    rolled_back_at: null,
    applied_steps_count: REVIEWED_MANUALLY_APPLIED_MIGRATIONS.get(name) === checksum ? 0 : 1,
  };
}
const base = [...sources.keys()].filter(name => !HELD_MIGRATIONS.includes(name) && name !== PACKAGE_MIGRATION && name !== REFUND_MIGRATION && name !== CART_MIGRATION).map(row);
const ready = [...base, row(CASE_MIGRATION)];
const state = rows => packageReleaseState(rows, sources);

test("shipping requires the refund, delivery and Case corrections and accepts reviewed historical entries", () => {
  assert.equal(base.length, EXPECTED_SOURCE_COUNT - HELD_MIGRATIONS.length);
  assert.ok(base.some(r => r.applied_steps_count === 0));
  assert.equal(state(base), "case-required");
  assert.equal(state(ready), "ready");
  assert.equal(state([...ready, row(PACKAGE_MIGRATION)]), "installed");
  assert.equal(state([...ready, row(PACKAGE_MIGRATION), row(REFUND_MIGRATION)]), "refunds-installed");
  assert.equal(state([...ready, row(PACKAGE_MIGRATION), row(REFUND_MIGRATION), row(CART_MIGRATION)]), "cart-installed");
  assert.throws(() => state([...ready, row(PACKAGE_MIGRATION), row(CART_MIGRATION)]), /before refund/);
  assert.throws(() => state([...ready, row(REFUND_MIGRATION)]), /before packages/);
  assert.throws(() => state(ready.filter(r => r.migration_name !== MIGRATION)), /Seller delivery correction/);
  assert.throws(() => state(ready.filter(r => r.migration_name !== "20261212020000_correct_seller_refund_queue")),
    /peer migration is not applied exactly once: 20261212020000_correct_seller_refund_queue/);
  assert.throws(() => state([...base, row(PACKAGE_MIGRATION)]), /before Case/);
  assert.throws(() => state(ready.map(r => r.migration_name === SCHEMA_NUMERIC_GUARDS_MIGRATION
    ? { ...r, checksum: sources.get(r.migration_name).checksum } : r)), /checksum drift/);
});

test("unreviewed changes to the shipping predecessor stop the release", () => {
  for (const name of HELD_MIGRATIONS.slice(1)) {
    assert.throws(() => state([...ready, row(name)]), /unrelated release state/);
  }
  assert.throws(() => state([...ready, { ...row(CASE_MIGRATION), migration_name: "unknown" }]), /ledger-only/);
});

for (const name of [CASE_MIGRATION, PACKAGE_MIGRATION, REFUND_MIGRATION, CART_MIGRATION]) {
  test(`${name} must have exactly one successful Prisma record if present`, () => {
    const prior = name === CASE_MIGRATION ? base : name === PACKAGE_MIGRATION ? ready :
      name === REFUND_MIGRATION ? [...ready, row(PACKAGE_MIGRATION)] : [...ready, row(PACKAGE_MIGRATION), row(REFUND_MIGRATION)];
    assert.throws(() => state([...prior, row(name), row(name)]), /Multiple attempts/);
    for (const patch of [{ checksum: "changed" }, { finished_at: null }, { rolled_back_at: new Date() },
      { applied_steps_count: 0 }]) {
      assert.throws(() => state([...prior, { ...row(name), ...patch }]), /checksum changed|completed Prisma/);
    }
  });
}

test("the staged catalog fingerprint matches the release check and app build", () => {
  const digest = sources.get(PACKAGE_MIGRATION).sql.match(/IF definitions IS DISTINCT FROM '([a-f0-9]{64})'/)?.[1];
  assert.ok(digest);
  for (const script of ["order-package-release", "private-table-preparation-runtime-readiness"]) {
    assert.ok(readFileSync(new URL("../scripts/" + script + ".mjs", import.meta.url), "utf8").includes(digest), script);
  }
});
