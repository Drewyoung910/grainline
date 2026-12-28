import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "js-yaml";

import { classifyCiPaths, isLowRiskCiPath } from "../scripts/classify-ci-scope.mjs";
import { selectFastTests } from "../scripts/run-fast-ci-tests.mjs";

test("CI scope keeps a narrow fail-closed UI allowlist", () => {
  for (const path of [
    "docs/ui-notes.md",
    "public/logo.svg",
    "src/app/browse/error.tsx",
    "src/app/listing/[id]/page.tsx",
    "src/app/account/_components/EmptyState.tsx",
    "src/app/account/following/FollowingManagementSection.tsx",
    "src/app/dashboard/listings/[id]/edit/page.tsx",
    "src/components/Header.tsx",
    "src/lib/categories.ts",
    "src/lib/listingPackageInput.ts",
    "src/styles.css",
    "tests/account-management-staleness.test.mjs",
    "tests/listing-edit-action.test.mjs",
    "tests/listing-package-input.test.mjs",
    "tests/prelaunch-ui-correctness.test.mjs",
  ]) {
    assert.equal(isLowRiskCiPath(path), true, path);
  }

  for (const path of [
    ".github/workflows/ci.yml",
    "package-lock.json",
    "prisma/migrations/20261202010000_example/migration.sql",
    "scripts/audit-runtime-db-grants.mjs",
    "src/app/admin/users/page.tsx",
    "src/app/api/orders/route.ts",
    "src/lib/auth.ts",
    "tests/order-refund-postgres.test.mjs",
  ]) {
    assert.equal(isLowRiskCiPath(path), false, path);
  }
});

test("CI scope runs full on pushes, empty diffs, and any unknown path", () => {
  assert.equal(classifyCiPaths(["src/components/Header.tsx"], "push").runFullChain, true);
  assert.equal(classifyCiPaths([], "pull_request").runFullChain, true);
  assert.equal(
    classifyCiPaths([
      "src/components/Header.tsx",
      "prisma/schema.prisma",
    ]).runFullChain,
    true,
  );
  assert.deepEqual(
    classifyCiPaths([
      "src/components/Header.tsx",
      "tests/header-favorite-cart-review-regressions.test.mjs",
    ]),
    { runFullChain: false, reason: "low_risk_ui_only", blockedPaths: [] },
  );
});

test("fast CI includes its baseline, directly changed tests, and source-linked tests", () => {
  const selected = selectFastTests([
    "src/components/Header.tsx",
    "tests/categories.test.mjs",
  ]);
  assert.ok(selected.includes("tests/client-async-guardrails.test.mjs"));
  assert.ok(selected.includes("tests/categories.test.mjs"));
  assert.ok(selected.includes("tests/header-favorite-cart-review-regressions.test.mjs"));
  assert.ok(selected.length >= 6);
});

test("CI health probes stay outside the migration database during owner session checks", () => {
  const { jobs } = load(readFileSync(".github/workflows/ci.yml", "utf8"));
  for (const name of ["full_chain", "production-postgres17", "fast_check"]) {
    const service = jobs[name].services.postgres;
    assert.equal(service.env.POSTGRES_DB, "grainline_ci", name);
    assert.match(service.options, /--health-cmd "pg_isready -U ci -d postgres"/u, name);
  }
});

test("the required check fails closed over exactly one selected CI tier", () => {
  const { jobs } = load(readFileSync(".github/workflows/ci.yml", "utf8"));
  assert.equal(jobs.scope.outputs.run_full_chain, "${{ steps.scope.outputs.run_full_chain }}");
  assert.equal(jobs.full_chain.needs, "scope");
  assert.equal(jobs.full_chain.if, "needs.scope.outputs.run_full_chain == 'true'");
  assert.equal(jobs["production-postgres17"].needs, "scope");
  assert.equal(
    jobs["production-postgres17"].if,
    "needs.scope.outputs.run_full_chain == 'true'",
  );
  assert.equal(jobs.fast_check.needs, "scope");
  assert.equal(jobs.fast_check.if, "needs.scope.outputs.run_full_chain == 'false'");
  assert.deepEqual(jobs.check.needs, [
    "scope",
    "full_chain",
    "production-postgres17",
    "fast_check",
  ]);
  assert.equal(jobs.check.if, "always()");
  const gate = jobs.check.steps.at(-1).run;
  assert.match(gate, /test "\$FULL_CHAIN_RESULT" = success/u);
  assert.match(gate, /test "\$POSTGRES17_RESULT" = success/u);
  assert.match(gate, /test "\$FAST_CHECK_RESULT" = success/u);
});
