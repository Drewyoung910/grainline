import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  assertReviewedMigrationTail,
  collectReviewedMigrationTailIssues,
} from "../scripts/assert-reviewed-migration-tail.mjs";

const FIRST = "20261001000000_first";
const RELEASE = "20261002000000_release";
const LATER = "20261003000000_later";

test("accepts one exact reviewed release prefix and later pending suffix", () => {
  assert.deepEqual(collectReviewedMigrationTailIssues({
    directoryNames: [FIRST, RELEASE, LATER],
    releaseMigrations: [RELEASE],
    laterPendingMigrations: [LATER],
  }), []);
});

test("rejects unknown later, missing, duplicate, and out-of-order migrations", () => {
  for (const values of [
    {
      directoryNames: [FIRST, RELEASE, LATER, "20261004000000_unknown"],
      releaseMigrations: [RELEASE],
      laterPendingMigrations: [LATER],
    },
    {
      directoryNames: [FIRST, RELEASE],
      releaseMigrations: [RELEASE],
      laterPendingMigrations: [LATER],
    },
    {
      directoryNames: [FIRST, RELEASE, LATER],
      releaseMigrations: [RELEASE],
      laterPendingMigrations: [RELEASE],
    },
    {
      directoryNames: [FIRST, RELEASE, LATER],
      releaseMigrations: [LATER],
      laterPendingMigrations: [RELEASE],
    },
  ]) {
    assert.notDeepEqual(collectReviewedMigrationTailIssues(values), []);
  }
});

test("accepts an explicit preserved migration source directory", () => {
  const migrationsDir = mkdtempSync(
    path.join(tmpdir(), "grainline-reviewed-migration-tail-"),
  );
  try {
    for (const name of [FIRST, RELEASE, LATER]) {
      mkdirSync(path.join(migrationsDir, name));
    }
    assert.deepEqual(assertReviewedMigrationTail({
      env: {
        REVIEWED_RELEASE_MIGRATIONS: RELEASE,
        REVIEWED_LATER_MIGRATION_SOURCES: LATER,
      },
      migrationsDir,
    }), {
      releaseMigrationCount: 1,
      laterMigrationCount: 1,
    });

    rmSync(path.join(migrationsDir, LATER), { recursive: true, force: true });
    assert.throws(() => assertReviewedMigrationTail({
      env: {
        REVIEWED_RELEASE_MIGRATIONS: RELEASE,
        REVIEWED_LATER_MIGRATION_SOURCES: LATER,
      },
      migrationsDir,
    }), /reviewed migration tail check stopped/u);
  } finally {
    rmSync(migrationsDir, { recursive: true, force: true });
  }
});
