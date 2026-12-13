import assert from "node:assert/strict";
import test from "node:test";

import {
  assertReviewedPeerMigrationLedger,
  SCHEMA_NUMERIC_GUARDS_CURRENT_SHA256,
  SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256,
  SCHEMA_NUMERIC_GUARDS_MIGRATION,
} from "../scripts/order-refund-immutable-event-production-ledger.mjs";

const checksum = "1".repeat(64);
const C715 = "20261023040000_repair_resend_failed_event_suppressions";
const C715_CHECKSUM =
  "7f438ca723b05cf2e91a581f48223c0a577fc58715e22ff7176de4206ad8a2c8";
const successful = (value) => ({
  checksum: value,
  finished_at: new Date("2026-01-01T00:00:00.000Z"),
  rolled_back_at: null,
  applied_steps_count: 1,
});
const rolledBack = (value = "2".repeat(64)) => ({
  checksum: value,
  finished_at: null,
  rolled_back_at: new Date("2026-01-01T00:00:01.000Z"),
  applied_steps_count: 0,
});

test("recognizes the two original short names only with the reviewed source and ledger", () => {
  for (const [name, digest] of [
    ["20260423_add_listing_variants", "a54d0d3371a6149a683719963466305b449a6206ef8ddb4d5dc7eb0db1bb5d5e"],
    ["20260424_add_performance_indexes_v2", "c603053c23da7c4c12b83e6f24c54c3d1af820cd9a8679c587a229a290915cd5"],
  ]) {
    const check = (migrationName, repositoryChecksum, recorded) => assertReviewedPeerMigrationLedger({
      migrationName, repositoryChecksum, rows: [successful(recorded)],
    });
    assert.doesNotThrow(() => check(name, digest, digest));
    assert.throws(() => check(name, checksum, checksum));
    assert.throws(() => check(name, digest, checksum));
    assert.throws(() => check("20260423_other", digest, digest));
  }
});

test("accepts one exact successful peer and terminal zero-step attempts", () => {
  assert.deepEqual(
    assertReviewedPeerMigrationLedger({
      migrationName: "20261001000000_example",
      repositoryChecksum: checksum,
      rows: [rolledBack(), successful(checksum), rolledBack("3".repeat(64))],
    }),
    {
      migrationName: "20261001000000_example",
      appliedChecksum: checksum,
      rollbackAttemptCount: 2,
      historicalChecksumException: false,
    },
  );
});

test("accepts only the exact reviewed Prisma-resolved C-715 peer", () => {
  assert.doesNotThrow(() => assertReviewedPeerMigrationLedger({
    migrationName: C715,
    repositoryChecksum: C715_CHECKSUM,
    rows: [{
      ...successful(C715_CHECKSUM),
      migration_name: C715,
      applied_steps_count: 0,
    }],
  }));
  assert.throws(
    () => assertReviewedPeerMigrationLedger({
      migrationName: C715,
      repositoryChecksum: C715_CHECKSUM,
      rows: [{
        ...successful("0".repeat(64)),
        migration_name: C715,
        applied_steps_count: 0,
      }],
    }),
    /successful ledger row drifted/u,
  );
});

test("accepts only the pinned numeric-guard Production checksum exception", () => {
  assert.deepEqual(
    assertReviewedPeerMigrationLedger({
      migrationName: SCHEMA_NUMERIC_GUARDS_MIGRATION,
      repositoryChecksum: SCHEMA_NUMERIC_GUARDS_CURRENT_SHA256,
      rows: [successful(SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256)],
    }),
    {
      migrationName: SCHEMA_NUMERIC_GUARDS_MIGRATION,
      appliedChecksum: SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256,
      rollbackAttemptCount: 0,
      historicalChecksumException: true,
    },
  );
  assert.throws(
    () => assertReviewedPeerMigrationLedger({
      migrationName: SCHEMA_NUMERIC_GUARDS_MIGRATION,
      repositoryChecksum: checksum,
      rows: [successful(SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256)],
    }),
    /repository bytes drifted/u,
  );
  assert.throws(
    () => assertReviewedPeerMigrationLedger({
      migrationName: SCHEMA_NUMERIC_GUARDS_MIGRATION,
      repositoryChecksum: SCHEMA_NUMERIC_GUARDS_CURRENT_SHA256,
      rows: [successful(SCHEMA_NUMERIC_GUARDS_CURRENT_SHA256)],
    }),
    /successful ledger row drifted/u,
  );
});

test("rejects duplicate success, unfinished attempts, and nonzero rollbacks", () => {
  for (const rows of [
    [successful(checksum), successful(checksum)],
    [successful(checksum), {
      checksum: "2".repeat(64),
      finished_at: null,
      rolled_back_at: null,
      applied_steps_count: 0,
    }],
    [successful(checksum), {
      checksum: "2".repeat(64),
      finished_at: null,
      rolled_back_at: new Date("2026-01-01T00:00:01.000Z"),
      applied_steps_count: 1,
    }],
  ]) {
    assert.throws(
      () => assertReviewedPeerMigrationLedger({
        migrationName: "20261001000000_example",
        repositoryChecksum: checksum,
        rows,
      }),
      /ledger row|ledger rows/u,
    );
  }
});
