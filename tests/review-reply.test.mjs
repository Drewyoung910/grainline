import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cpSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  renameSync,
  symlinkSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { HELD } from "../scripts/pending-order-case-ledger.mjs";
import { recipientSources } from "../scripts/message-recipient-stage.mjs";
import { checksum, checkedPrefix, manifest, successor } from "../scripts/review-reply-posture.mjs";
import { replySources, replyStage } from "../scripts/review-reply-stage.mjs";
import { refundLookupMigration, staffTicketMigration, noticeMigration, supportExportMigration, reviewedPreferenceSources } from "./helpers/reviewed-shipping-sources.mjs";
import { listMigrationArtifacts } from "../tools/database-full-chain/scenarios/migration-chain.mjs";

const migrationRoot = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
const actual = reviewedPreferenceSources(listMigrationArtifacts(process.cwd(), { migrationRoot }));
const expected = new Map(actual.slice(0,-1).map((m) => [m.name, m.checksum]));
const all = new Map(actual.map((m) => [m.name, m.checksum]));
test("only the sealed 1150 review preference can follow the recipient correction", () => {
  assert.equal(manifest, "7f3635027cdfdf932fd5b9d51b32f13393c98d7edad41581c212a3dd795d73d0");
  assert.equal(checksum, "45d67981c486783fd16fd97f83d29bdf4a1d0d79b408db9cdc901d1d9e837ef0");
  assert.equal(successor,"20261231115000_prepare_review_reply_preferences");
  assert.equal(createHash("sha256").update(Array.from(all, ([n,h]) => n+" "+h+"\n").join("")).digest("hex"),manifest);
  assert.deepEqual([...all].at(-1), [successor, checksum]);
  assert.deepEqual(checkedPrefix(all), expected);
  assert.throws(() => checkedPrefix(expected));
  assert.throws(() => checkedPrefix(new Map([...all].reverse())));
  for(const n of [successor, [...expected.keys()].at(-1), ...HELD]) {
    assert.throws(() => checkedPrefix(new Map(all).set(n,"0".repeat(64))));
  }
});

test("hold exactly the three historical sources and restore all 481 after staging or interruption", (t) => {
  const trial = mkdtempSync(join(realpathSync(tmpdir()), "review-reply-"));
  t.after(() => rmSync(trial, { force: true, recursive: true }));
  const root = join(trial, "clean");
  const source = join(root, "prisma/migrations");
  const temp = join(trial, "temp");
  const held = join(temp, "review-reply");
  mkdirSync(temp);
  cpSync(migrationRoot, source, { recursive: true });
  assert.throws(() => replySources(root));
  renameSync(join(source, refundLookupMigration), join(trial, refundLookupMigration));
  renameSync(join(source, staffTicketMigration), join(trial, staffTicketMigration));
  assert.throws(() => replySources(root));
  renameSync(join(source, supportExportMigration), join(trial, supportExportMigration));
  assert.throws(() => replySources(root));
  renameSync(join(source, noticeMigration), join(trial, noticeMigration));
  assert.deepEqual(replySources(root), all);
  const stage = (command) => replyStage(command, root, temp);
  const visible = () =>
    readdirSync(source)
      .filter((n) => n !== "migration_lock.toml")
      .sort();
  const before = visible();
  assert.equal(before.length, 481);
  assert.throws(() => recipientSources(root));
  const slot = join(source, successor);
  renameSync(slot, join(trial, "preference"));
  assert.deepEqual(recipientSources(root), expected);
  assert.throws(() => replySources(root));
  renameSync(join(trial, "preference"), slot);
  assert.deepEqual(stage("stage"), all);
  assert.deepEqual(checkedPrefix(all), expected);
  assert.deepEqual(
    visible(),
    before.filter((n) => !HELD.includes(n) && n !== successor),
  );
  assert.equal(visible().length, 477);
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
  assert.equal(visible().length, 478);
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
  assert.throws(() => replyStage("stage", root, root));
});
