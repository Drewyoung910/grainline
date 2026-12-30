import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { reviewedShopSources } from "./helpers/reviewed-refund-history-sources.mjs";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import yaml from "js-yaml";
import { listMigrationArtifacts, sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { collectReviewedPendingMigrationIssues } from "../scripts/assert-reviewed-pending-migrations.mjs";
import { assertStockHistory, verifyStockSources } from "../scripts/catalog-stock-production-inspect.mjs";
import {
  SCHEMA_NUMERIC_GUARDS_MIGRATION, SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256,
} from "../scripts/order-refund-immutable-event-production-ledger.mjs";

const workflow = readFileSync(
  ".github/workflows/order-seller-list-privacy-production.yml",
  "utf8",
);

describe("seller list privacy Production workflow", () => {
  it("binds an exact main commit and successful push CI before credential access", () => {
    assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
    assert.match(workflow, /github\.run_attempt == 1/);
    assert.match(workflow, /inputs\.confirmation == 'apply-reviewed-order-seller-list-privacy'/);
    assert.match(workflow, /Verify exact main and completed CI before credential access/);
    assert.match(workflow, /main\.commit\.sha !== sha/);
    assert.match(workflow, /run\.event !== 'push'/);
    assert.match(workflow, /run\.head_branch !== 'main'/);
    assert.match(workflow, /run\.head_sha !== sha/);
    assert.match(workflow, /run\.conclusion !== 'success'/);
  });

  it("requires the current CI run and every supporting workflow on the same main push", async () => {
    const steps = yaml.load(workflow, { schema: yaml.JSON_SCHEMA }).jobs.apply.steps;
    const gate = steps.find(s => s.name === "Verify exact main and completed CI before credential access");
    assert.ok(steps.indexOf(gate) < steps.findIndex(s => s.env?.DIRECT_URL));
    const check = new (Object.getPrototypeOf(async function () {}).constructor)(
      "github", "context", "process", gate.with.script,
    );
    const sha = "a".repeat(40);
    const paths = ["ci", "account-deletion-worker-bootstrap-proof", "conversation-message-force-proof",
      "notification-rls-ephemeral-proof", "order-staff-bootstrap-proof", "order-paid-repair-lock-proof",
      "order-account-deletion-concurrency-proof"];
    const green = paths.map((name, i) => ({
      id: 10 + i, path: ".github/workflows/" + name + ".yml", name: i ? name : "CI",
      event: "push", head_branch: "main", head_sha: sha, status: "completed", conclusion: "success",
    }));
    const run = (list, head = sha, ci = green[0]) => check({
      rest: {
        repos: { getBranch: async () => ({ data: { commit: { sha: head } } }) },
        actions: { getWorkflowRun: async () => ({ data: ci }), listWorkflowRunsForRepo: Symbol("list") },
      },
      paginate: async (_, params) => {
        assert.deepEqual([params.branch, params.event, params.head_sha], ["main", "push", sha]);
        return list;
      },
    }, { sha, repo: {} }, { env: { REVIEWED_RELEASE_COMMIT: sha, REVIEWED_MAIN_CI_RUN_ID: "10" } });
    await run(green);
    for (const item of green.toReversed()) {
      const rest = green.filter(x => x !== item);
      await assert.rejects(run(rest), /Missing exact-main workflow/);
      await assert.rejects(run([...rest, { ...item, head_sha: "b".repeat(40) }]), /Missing exact-main workflow/);
      await assert.rejects(run([{ ...item, id: 100, conclusion: "failure" }, ...green]));
      await assert.rejects(run([...green, { ...item, id: 100, status: "in_progress", conclusion: null }]));
    }
    await run([{ ...green[1], id: 1, conclusion: "failure" }, ...green]);
    await assert.rejects(run([...green, { ...green[0], id: 100 }]));
    await assert.rejects(run(green, "b".repeat(40)));
    await assert.rejects(run(green, sha, { ...green[0], path: green[1].path }));
    await assert.rejects(run(green, sha, { ...green[0], id: 11 }));
  });

  it("repeats the same gate immediately before applying a pending migration", () => {
    const steps = yaml.load(workflow, { schema: yaml.JSON_SCHEMA }).jobs.apply.steps;
    const first = steps.find(s => s.name === "Verify exact main and completed CI before credential access");
    const index = steps.findIndex(s => s.run === "npx prisma migrate deploy");
    const last = steps[index - 1];
    assert.equal(last.if, steps[index].if);
    assert.equal(last.uses, first.uses);
    assert.match(last.uses, /^actions\/github-script@[a-f0-9]{40}$/u);
    assert.deepEqual(first.env, {
      REVIEWED_RELEASE_COMMIT: "${{ inputs.release_commit }}",
      REVIEWED_MAIN_CI_RUN_ID: "${{ inputs.main_ci_run_id }}",
    });
    assert.deepEqual(last.env, first.env);
    assert.deepEqual(last.with, first.with);
    for (const gate of [first, last]) assert.equal(gate["continue-on-error"], undefined);
  });

  it("pins the sole migration and isolates only the exact reviewed held set", () => {
    assert.match(
      workflow,
      /ee9672fe64e46c95f30984b1e9146513647ee92b9723338bac57bc51a5b0b266\s+prisma\/migrations\/20261222030000_prepare_seller_list_buyer_email_removal\/migration\.sql/,
    );
    assert.match(
      workflow,
      /latest.*20261228010000_correct_catalog_in_stock_availability/,
    );
    assert.match(
      workflow,
      /Require exact reviewed held and target pending set[\s\S]*assert-reviewed-pending-migrations\.mjs[\s\S]*Hold the four reviewed unrelated migrations[\s\S]*Apply only the reviewed seller list privacy migration/,
    );
    assert.match(
      workflow,
      /Restore held migration sources even on failure[\s\S]*Require only the four reviewed migrations remain pending/,
    );
  });

  it("audits only installed sources before seller privacy and restores the target on audit failure", (t) => {
    const target = "20261222030000_prepare_seller_list_buyer_email_removal";
    const steps = yaml.load(workflow, { schema: yaml.JSON_SCHEMA }).jobs.apply.steps;
    const i = steps.findIndex(s => s.run === "npx prisma migrate deploy");
    const before = steps[i - 3], after = steps[i + 2];
    assert.equal(after.run, "node scripts/audit-runtime-db-grants.mjs --require-direct-url");
    assert.ok(before.run.endsWith(after.run + "\n"));
    for (const step of [before, after]) {
      assert.equal(step.if, undefined);
      assert.equal(step["continue-on-error"], undefined);
      assert.equal(step.env.DIRECT_URL, "${{ secrets.PRODUCTION_MIGRATION_DIRECT_URL }}");
      assert.equal(step.env.GRANT_AUDIT_DATABASE_URL, step.env.DIRECT_URL);
    }
    assert.equal(before.env.STATE, "${{ steps.preflight.outputs.state }}");
    const cwd = mkdtempSync(join(tmpdir(), "privacy audit "));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const file = join(cwd, "prisma/migrations", target, "migration.sql");
    mkdirSync(join(cwd, "prisma/migrations", target), { recursive: true });
    mkdirSync(join(cwd, "seller-list-privacy-held"));
    writeFileSync(file, "fixture");
    const stub = `node() {
  [[ "$*" == "scripts/audit-runtime-db-grants.mjs --require-direct-url" ]] || return 2
  if [[ -f "prisma/migrations/${target}/migration.sql" ]]; then echo installed; else echo pending; fi
  return "$AUDIT_STATUS"
}`;
    for (const STATE of ["pending", "applied", "unknown"]) {
      for (const AUDIT_STATUS of ["0", "7"]) {
        const run = spawnSync("bash", ["-c", stub + "\n" + before.run], {
          cwd, encoding: "utf8", env: { RUNNER_TEMP: cwd, STATE, AUDIT_STATUS, PATH: "/usr/bin:/bin" },
        });
        assert.equal(run.stdout.trim(), { pending: "pending", applied: "installed", unknown: "" }[STATE]);
        assert.equal(run.status, STATE === "unknown" ? 1 : Number(AUDIT_STATUS), run.stderr);
        assert.equal(readFileSync(file, "utf8"), "fixture");
      }
    }
  });

  it("requires installed stock and stages only 030 on a fresh run or nothing on restart", () => {
    const target = "20261222030000_prepare_seller_list_buyer_email_removal";
    const held = [
      "20261130010000_correct_pending_order_case_eligibility",
      "20261201010000_correct_seller_featured_listing_eligibility",
      "20261202010000_prepare_order_seller_payout_ledger",
      "20261202020000_prepare_user_clerk_lifecycle_sync",
    ];
    const steps = yaml.load(workflow, { schema: yaml.JSON_SCHEMA }).jobs.apply.steps;
    const start = steps.findIndex(step => step.id === "preflight");
    assert.ok(start >= 0);
    const [pre, all, hold, , one, recheck, deploy, none, , restore, post, final] = steps.slice(start);
    const manifest = "a738c41ed3f9f98093c64c1a7ea5ed2763dc47094ab2ddd088f657eff8064888";
    for (const step of [pre, post]) {
      assert.ok(step.run.includes(manifest));
      assert.ok(step.run.includes("verifyStockSources(files.filter(f => f.name !== migration))"));
      assert.ok(step.run.includes("assert.equal(assertStockHistory(peers.rows, prior), 'applied')"));
    }
    assert.deepEqual(all.run.match(/expected="([^"]+)"/u)[1].split(","), held);
    assert.ok(all.run.includes('expected="$expected,' + target + '"'));
    for (const step of [hold, restore]) assert.deepEqual(step.run.match(/\d{14}_[a-z_]+/gu), held);
    assert.equal(restore.if, "always()");
    assert.equal(one.if, "steps.preflight.outputs.state == 'pending'");
    assert.equal(recheck.if, one.if);
    assert.equal(deploy.if, one.if);
    assert.equal(deploy.run, "npx prisma migrate deploy");
    assert.equal(steps.filter(step => step.run?.includes("prisma migrate deploy")).length, 1);
    for (const step of [one, none, final]) assert.equal(step.run, "node scripts/assert-reviewed-pending-migrations.mjs");
    assert.equal(one.env.REVIEWED_PENDING_MIGRATIONS, target);
    assert.equal(none.if, undefined);
    assert.equal(none.env.REVIEWED_PENDING_MIGRATIONS, "");
    assert.deepEqual(final.env.REVIEWED_PENDING_MIGRATIONS.split(/,\s*/u), held);

    const withRefund = listMigrationArtifacts(process.cwd(), {
      migrationRoot: process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || undefined,
    });
    // Check the sole downstream shop source before replaying the sealed privacy proof.
    const withShop = reviewedShopSources(withRefund);
    assert.equal(withShop.length, 475);
    assert.equal(withShop.at(-1).name, "20261230120000_correct_shop_update_removal");
    assert.equal(withShop.at(-1).checksum, "bed6510fe73a95357a993dca15eea6fa10ed65f23d9698ef15a36e36d3ab97eb");
    assert.throws(() => verifyStockSources(withShop));
    const files = withShop.slice(0, -1);
    assert.equal(files.length, 474);
    assert.equal(sha256(files.map(f => f.name + " " + f.checksum + "\n").join("")), manifest);
    assert.equal(files.at(-2).name, target);
    const prior = verifyStockSources(files.filter(f => f.name !== target));
    const names = files.map(f => f.name);
    const staged = names.filter(name => !held.includes(name));
    const complete = staged.map(name => ({
      migration_name: name, finished_at: new Date(1), rolled_back_at: null, applied_steps_count: 1,
      checksum: name === SCHEMA_NUMERIC_GUARDS_MIGRATION
        ? SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256 : files.find(f => f.name === name).checksum,
    }));
    const fresh = complete.filter(row => row.migration_name !== target);
    assert.equal(fresh.length, 469);
    assert.equal(assertStockHistory(fresh, prior), "applied");
    const issues = (directoryNames, rows, expectedPending) =>
      collectReviewedPendingMigrationIssues({ directoryNames, rows, expectedPending });
    assert.deepEqual(issues(names, fresh, [...held, target]), []);
    assert.deepEqual(issues(staged, fresh, [target]), []);
    assert.deepEqual(issues(staged, complete, []), []);
    assert.deepEqual(issues(names, complete, held), []);
    assert.ok(issues(staged, fresh.slice(0, -1), [target]).length);
    assert.ok(issues([...staged, held[0]], fresh, [target]).length);
    assert.ok(issues(staged, fresh, []).length);
    assert.ok(issues(staged, complete, [target]).length);
  });

  it("proves privacy, compatible rollback grants, and unchanged table posture", () => {
    for (const identity of [
      "grainline_order_seller_summary_page_v2",
      "grainline_order_seller_summary_after_page_v2",
      "grainline_order_seller_group_page_v2",
    ]) {
      assert.match(workflow, new RegExp(identity));
    }
    assert.match(workflow, /assert\.doesNotMatch\(row\.result_type, \/buyer_email\/i\)/);
    assert.match(workflow, /assert\.match\(row\.result_type, \/buyer_name\/i\)/);
    assert.match(workflow, /for \(const identity of predecessors\)/);
    assert.match(workflow, /assert\.equal\(privilege\.rows\[0\]\.runtime_execute, true/);
    assert.match(workflow, /assert\.equal\(privilege\.rows\[0\]\.public_execute, false/);
    assert.match(workflow, /assert\.deepEqual\(after\.rows, before\)/);
  });
});

it("checks both admin predecessors and the installed stock catalog in each seller privacy ledger read", async (t) => {
  const call = "const ledger = await readSellerListPrivacyLedger(client, migration);";
  assert.equal(workflow.split(call).length - 1, 2);
  assert.equal(workflow.split("from './scripts/order-seller-list-privacy-ledger.mjs'").length - 1, 2);
  const { readSellerListPrivacyLedger } = await import("../scripts/order-seller-list-privacy-ledger.mjs");
  const admin = [
    "20261222010000_prepare_admin_seller_timeline",
    "20261222020000_prepare_admin_marketplace_activity",
  ];
  const target = "20261222030000_prepare_seller_list_buyer_email_removal";
  const source = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR?.trim() || "prisma/migrations";
  const dir = mkdtempSync(join(tmpdir(), "seller-privacy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stock = "20261228010000_correct_catalog_in_stock_availability";
  const release = [...admin, target, stock];
  const sqlText = readFileSync(join(source, stock, "migration.sql"), "utf8");
  const parts = sqlText.split("$grainline_listing_public_catalog_page$");
  assert.equal(parts.length, 3);
  const body = createHash("sha256").update(parts[1]).digest("hex");
  const rows = release.map((migration_name) => {
    const bytes = readFileSync(join(source, migration_name, "migration.sql"));
    mkdirSync(join(dir, migration_name));
    writeFileSync(join(dir, migration_name, "migration.sql"), bytes);
    return {
      migration_name, checksum: createHash("sha256").update(bytes).digest("hex"),
      finished_at: new Date(0), rolled_back_at: null, applied_steps_count: 1,
    };
  });
  const prerequisites = rows.filter(row => row.migration_name !== target);
  let queries = 0;
  const check = (result, name = target, installed = body) => readSellerListPrivacyLedger({
    async query(sql, params) {
      queries++;
      assert.match(sql, /FROM public\._prisma_migrations WHERE migration_name = ANY\(\$1::text\[\]\)/u);
      assert.deepEqual(params, [release]);
      assert.ok(sql.includes("pg_catalog.to_regprocedure('public.grainline_listing_public_catalog_page(jsonb,integer,integer)')"));
      assert.ok(sql.includes("pg_catalog.sha256(pg_catalog.convert_to(p.prosrc, 'UTF8'))"));
      assert.ok(sql.includes("AS stock_body"));
      return { rows: result.map(row => ({ ...row, stock_body: installed })) };
    },
  }, name, dir);
  assert.deepEqual(await check(prerequisites), { rows: [] });
  assert.deepEqual(await check(rows.toReversed()), { rows: [rows[2]] });
  assert.equal(queries, 2);
  // An inverse can leave a completed stock ledger row behind.
  for (const stale of [null, "bae736a139612caab90ea864c1928a5c26deacbc0663795cace1b4fdcc3c146b",
    "54df7f5c6d1467925ebff2cb4c13c18934a4019aaf6c4c7656a3e12bd61b2469", "f".repeat(64)]) {
    for (const state of [prerequisites, rows]) {
      await assert.rejects(check(state, target, stale), /stock catalog body changed/u);
    }
  }
  // Preserve duplicate target evidence for the caller's existing rejection.
  assert.deepEqual((await check([...rows, rows[2]])).rows, [rows[2], rows[2]]);
  await assert.rejects(check([...rows, { ...rows[2], migration_name: "other" }]), /Unexpected/u);
  for (const row of prerequisites) {
    const others = rows.filter((candidate) => candidate !== row);
    await assert.rejects(check(prerequisites.filter(candidate => candidate !== row)), /count changed/u);
    await assert.rejects(check(others), /count changed/u);
    await assert.rejects(check([...rows, row]), /count changed/u);
    for (const patch of [{ checksum: "0".repeat(64) }, { finished_at: null }, { rolled_back_at: new Date(0) }, { applied_steps_count: 0 }]) {
      await assert.rejects(check([...others, { ...row, ...patch }]), /ledger row drifted/u);
    }
    const before = queries;
    const path = join(dir, row.migration_name);
    const file = join(path, "migration.sql");
    const bytes = readFileSync(file);
    writeFileSync(file, "changed");
    await assert.rejects(check(rows), /source changed/u);
    renameSync(path, path + "-missing");
    await assert.rejects(check(rows), /source order changed/u);
    renameSync(path + "-missing", path);
    writeFileSync(file, bytes);
    assert.equal(queries, before);
  }
  const before = queries;
  const targetPath = join(dir, target, "migration.sql");
  const targetSql = readFileSync(targetPath);
  writeFileSync(targetPath, "changed");
  await assert.rejects(check(prerequisites), /source changed/u);
  writeFileSync(targetPath, targetSql);
  await assert.rejects(check(rows, "other"), /source order changed/u);
  for (const name of ["20261222010000_other", "20261222015000_unreviewed", "20261222040000_unreviewed",
    "20261228010000_other", "20261229010000_unreviewed"]) {
    mkdirSync(join(dir, name));
    await assert.rejects(check(rows), /source order changed/u);
    rmSync(join(dir, name), { recursive: true });
  }
  assert.equal(queries, before);
});
