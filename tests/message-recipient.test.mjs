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
import { featuredSources } from "../scripts/featured-choices-stage.mjs";
import { checksum, checkedPrefix, manifest, successor } from "../scripts/message-recipient-posture.mjs";
import { recipientSources, recipientStage } from "../scripts/message-recipient-stage.mjs";
import { refundLookupMigration, staffTicketMigration, noticeMigration, supportExportMigration, preferenceMigration, reviewedMailSources } from "./helpers/reviewed-shipping-sources.mjs";
import { listMigrationArtifacts } from "../tools/database-full-chain/scenarios/migration-chain.mjs";

const migrationRoot = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
const actual = reviewedMailSources(listMigrationArtifacts(process.cwd(), { migrationRoot }));
const expected = new Map(actual.slice(0,-1).map((m) => [m.name, m.checksum]));
const all = new Map(actual.map((m) => [m.name, m.checksum]));
test("only the sealed 1145 message pair can follow the featured editor writer", () => {
  assert.equal(manifest, "612ffea58a4d972a3a0810ccfb961c28f6a530f0635c5fc9f3e634cc063f817f");
  assert.equal(checksum, "3713eb53e4ef8c2cc4e97f21fa6caca0b9490b6a126c12e3088820556bb21c5e");
  assert.equal(successor,"20261231114500_correct_direct_message_email_recipient_throttle");
  assert.equal(createHash("sha256").update(Array.from(all, ([n,h]) => n+" "+h+"\n").join("")).digest("hex"),manifest);
  assert.deepEqual([...all].at(-1), [successor, checksum]);
  assert.deepEqual(checkedPrefix(all), expected);
  assert.throws(() => checkedPrefix(expected));
  assert.throws(() => checkedPrefix(new Map([...all].reverse())));
  for(const n of [successor, [...expected.keys()].at(-1), ...HELD]) {
    assert.throws(() => checkedPrefix(new Map(all).set(n,"0".repeat(64))));
  }
});

test("hold exactly the three historical sources and restore all 480 after staging or interruption", (t) => {
  const trial = mkdtempSync(join(realpathSync(tmpdir()), "message-recipient-"));
  t.after(() => rmSync(trial, { force: true, recursive: true }));
  const root = join(trial, "clean");
  const source = join(root, "prisma/migrations");
  const temp = join(trial, "temp");
  const held = join(temp, "message-recipient");
  mkdirSync(temp);
  cpSync(migrationRoot, source, { recursive: true });
  assert.throws(() => recipientSources(root));
  renameSync(join(source, refundLookupMigration), join(trial, refundLookupMigration));
  renameSync(join(source, staffTicketMigration), join(trial, staffTicketMigration));
  assert.throws(() => recipientSources(root));
  renameSync(join(source, supportExportMigration), join(trial, supportExportMigration));
  assert.throws(() => recipientSources(root));
  renameSync(join(source, noticeMigration), join(trial, noticeMigration));
  assert.throws(() => recipientSources(root));
  renameSync(join(source, preferenceMigration), join(trial, preferenceMigration));
  assert.deepEqual(recipientSources(root), all);
  const stage = (command) => recipientStage(command, root, temp);
  const visible = () =>
    readdirSync(source)
      .filter((n) => n !== "migration_lock.toml")
      .sort();
  const before = visible();
  assert.equal(before.length, 480);
  assert.throws(() => featuredSources(root));
  const slot = join(source, successor);
  renameSync(slot, join(trial, "mail"));
  assert.deepEqual(featuredSources(root), expected);
  assert.throws(() => recipientSources(root));
  renameSync(join(trial, "mail"), slot);
  assert.deepEqual(stage("stage"), all);
  assert.deepEqual(checkedPrefix(all), expected);
  assert.deepEqual(
    visible(),
    before.filter((n) => !HELD.includes(n) && n !== successor),
  );
  assert.equal(visible().length, 476);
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
  assert.equal(visible().length, 477);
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
  assert.throws(() => recipientStage("stage", root, root));
});
