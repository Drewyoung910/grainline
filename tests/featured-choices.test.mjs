import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cpSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  renameSync,
  symlinkSync,
  readFileSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { HELD } from "../scripts/pending-order-case-ledger.mjs";
import { labelSources } from "../scripts/order-label-rollout-stage.mjs";
import {
  partitionAttempts,
  checkedPrefix,
  compareRetained,
  manifest,
  checksum,
  successor,
} from "../scripts/featured-choices-posture.mjs";
import { featuredSources, retainedStage } from "../scripts/featured-choices-stage.mjs";
import { compareReceipts } from "../scripts/featured-choices-release.mjs";
import { listMigrationArtifacts } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { refundLookupMigration, staffTicketMigration, mailMigration, noticeMigration, supportExportMigration, preferenceMigration, reviewedFeaturedSources, reviewedShippingSources } from "./helpers/reviewed-shipping-sources.mjs";

const sha = (x) => createHash("sha256").update(x).digest("hex");
const migrationRoot = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
const actual = listMigrationArtifacts(process.cwd(), { migrationRoot });
const expected = new Map(reviewedShippingSources(actual).map((m) => [m.name, m.checksum]));
const all = new Map(reviewedFeaturedSources(actual).map((m) => [m.name, m.checksum]));

test("the exact shipping prefix precedes the single featured writer", () => {
  assert.deepEqual([...all].at(-1), [successor, checksum]);
  assert.deepEqual(checkedPrefix(all), expected);
  assert.throws(() => checkedPrefix(expected));
  assert.throws(() => checkedPrefix(new Map([...all, ["later", checksum]])));
  assert.throws(() => checkedPrefix(new Map([...all].reverse())));
  assert.throws(() => checkedPrefix(new Map([...all, [successor, sha("x")]])));
  assert.throws(() => checkedPrefix(new Map([...all, [[...expected.keys()][345], checksum]])));
});

test("the successor has one complete receipt strictly later than all earlier attempts", () => {
  const stop = (f) => assert.throws(f, assert.AssertionError);
  const rows = Array.from({ length: 478 }, (_, i) => ({
    id: "older-" + i,
    migration_name: [...expected.keys()][i],
    finished_us: i < 3 ? null : String(i + 20),
    rolled_back_us: i < 3 ? String(i + 20) : null,
  }));
  const active = {
    id: "5313dc21-b571-4b8b-8043-b2fc2adb794c",
    migration_name: successor,
    checksum,
    log_empty: true,
    applied_steps_count: 1,
    started_us: "498",
    finished_us: "499",
    finished_at: new Date(0),
    rolled_back_at: null,
    rolled_back_us: null,
  };
  const old = partitionAttempts(rows, "before");
  assert.deepEqual(old, { old: rows, receipt: null });
  const current = partitionAttempts([active, ...rows], "after");
  assert.deepEqual(current.old, rows);
  assert.match(current.receipt, /^[0-9a-f]{64}$/u);
  for (const bad of [
    { id: "" },
    { id: "5313dc21-b571-1b8b-8043-b2fc2adb794c" },
    { checksum: sha("a") },
    { migration_name: "another" },
    { log_empty: false },
    { log_empty: null },
    { applied_steps_count: 0 },
    { applied_steps_count: 2 },
    { started_us: "497" },
    { started_us: "500" },
    { started_us: null },
    { finished_us: null },
    { finished_at: null },
    { finished_at: new Date("invalid") },
    { rolled_back_us: "499" },
    { rolled_back_at: new Date(0) },
  ])
    stop(() => partitionAttempts([...rows, { ...active, ...bad }], "after"));
  for (const bad of [
    { id: active.id },
    { finished_us: "500" },
    { rolled_back_us: "498" },
    { rolled_back_us: null },
  ])
    stop(() => partitionAttempts([active, { ...rows[0], ...bad }, ...rows.slice(1)], "after"));
  stop(() => partitionAttempts([...rows, active], "before"));
  stop(() => partitionAttempts([active, ...rows.slice(1)], "before"));
  stop(() => partitionAttempts([active, active, ...rows.slice(1)], "after"));
  stop(() => partitionAttempts(rows, "after"));
  stop(() => partitionAttempts(rows, "unknown"));

  const source = readFileSync("scripts/featured-choices-posture.mjs", "utf8");
  const query = source.split("const precedingQuery = `")[1].split("`")[0];
  assert.ok(
    readFileSync("scripts/pending-order-case-ledger.mjs", "utf8").includes("client.query(`" + query + "`)"),
  );
  const body = (key) => source.match(new RegExp("const " + key + ' = "([0-9a-f]{64})"'))[1];
  const predecessor = {
    body: body("previous"),
    preserved: sha("policies"),
    snapshot: {
      ledger: {
        applied: 475,
        state: "applied",
        target: [...expected.keys()].at(-1),
        history: [sha("474"), sha("475")],
      },
      retained: sha("previous"),
      installed: sha("routes"),
    },
  };
  const before = { manifest, successor, receipt: null, predecessor };
  const after = structuredClone(before);
  after.receipt = current.receipt;
  after.predecessor.body = body("corrected");
  after.predecessor.snapshot.retained = sha("next");
  compareRetained(before, after);
  for (const edit of [
    (v) => (v.manifest = sha("x")),
    (v) => (v.successor = "other"),
    (v) => (v.receipt = null),
    (v) => v.predecessor.snapshot.ledger.history.reverse(),
    (v) => (v.predecessor.snapshot.installed = "x"),
    (v) => (v.predecessor.body = predecessor.body),
    (v) => (v.predecessor.preserved = sha("p")),
    (v) => (v.predecessor.snapshot.retained = predecessor.snapshot.retained),
  ]) {
    const value = structuredClone(after);
    edit(value);
    stop(() => compareRetained(before, value));
  }
  stop(() => compareRetained({ ...before, receipt: after.receipt }, after));

  const meta = { target: successor, release: "a".repeat(40), runId: "82", attempt: "1" };
  compareReceipts({ ...meta, snapshot: before }, { ...meta, snapshot: after });
  for (const key of Object.keys(meta))
    stop(() => compareReceipts({ ...meta, snapshot: before }, { ...meta, snapshot: after, [key]: "changed" }));
});

test("hold exactly the three historical sources and restore all 479 after staging or interruption", (t) => {
  const trial = mkdtempSync(join(realpathSync(tmpdir()), "featured-choices-"));
  t.after(() => rmSync(trial, { force: true, recursive: true }));
  const root = join(trial, "clean");
  const source = join(root, "prisma/migrations");
  const temp = join(trial, "temp");
  const held = join(temp, "retained-choices");
  mkdirSync(temp);
  cpSync(migrationRoot, source, { recursive: true });
  assert.throws(() => featuredSources(root));
  renameSync(join(source, refundLookupMigration), join(trial, refundLookupMigration));
  renameSync(join(source, staffTicketMigration), join(trial, staffTicketMigration));
  assert.throws(() => featuredSources(root));
  renameSync(join(source, supportExportMigration), join(trial, supportExportMigration));
  assert.throws(() => featuredSources(root));
  renameSync(join(source, noticeMigration), join(trial, noticeMigration));
  assert.throws(() => featuredSources(root));
  renameSync(join(source, preferenceMigration), join(trial, preferenceMigration));
  assert.throws(() => featuredSources(root));
  renameSync(join(source, mailMigration), join(trial, mailMigration));
  assert.deepEqual(featuredSources(root), all);
  const stage = (command) => retainedStage(command, root, temp);
  const visible = () =>
    readdirSync(source)
      .filter((n) => n !== "migration_lock.toml")
      .sort();
  const before = visible();
  assert.equal(before.length, 479);
  assert.throws(() => labelSources(root));
  assert.deepEqual(stage("stage"), all);
  assert.deepEqual(checkedPrefix(all), expected);
  assert.deepEqual(
    visible(),
    before.filter((n) => !HELD.includes(n) && n !== successor),
  );
  assert.equal(visible().length, 475);
  assert.throws(() => stage("stage"));
  const bad = join(held, HELD[0], "extra");
  writeFileSync(bad, "x");
  assert.throws(() => stage("target"));
  assert.ok(!visible().includes(successor));
  renameSync(bad, join(trial, "extra"));
  const file = join(held, successor, "migration.sql");
  renameSync(file, join(trial, "saved"));
  writeFileSync(file, "--changed");
  assert.throws(() => stage("target"));
  assert.throws(() => stage("restore"));
  renameSync(file, join(trial, "altered"));
  symlinkSync(join(trial, "saved"), file);
  assert.throws(() => stage("target"));
  renameSync(file, join(trial, "link"));
  renameSync(join(trial, "saved"), file);
  assert.deepEqual(stage("target"), all);
  assert.deepEqual(
    visible(),
    before.filter((n) => !HELD.includes(n)),
  );
  assert.equal(visible().length, 476);
  assert.deepEqual(stage("verify"), all);
  assert.throws(() => stage("target"));
  assert.deepEqual(stage("restore"), all);
  assert.deepEqual(visible(), before);
  assert.deepEqual(readdirSync(held), []);
  renameSync(join(source, HELD[0]), join(held, HELD[0]));
  assert.deepEqual(stage("restore"), all);
  const unrelated = before[4];
  renameSync(join(source, unrelated), join(held, unrelated));
  assert.throws(() => stage("restore"));
  renameSync(join(held, unrelated), join(source, unrelated));
  assert.deepEqual(stage("restore"), all);
  assert.throws(() => retainedStage("stage", root, root));
});
