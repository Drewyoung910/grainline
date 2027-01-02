import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  checkedPrefix,
  checksum,
  compareSupportExport,
  manifest,
  readSupportExport,
  successor,
} from "../scripts/support-export-posture.mjs";
import { supportExportSources, supportExportStage } from "../scripts/support-export-stage.mjs";
import { noticeSources } from "../scripts/review-notice-stage.mjs";
import { successor as notice, manifest as noticeManifest } from "../scripts/review-notice-posture.mjs";
import { successor as prefs } from "../scripts/review-reply-posture.mjs";
import { refundLookupMigration, staffTicketMigration, reviewedSupportExportSources } from "./helpers/reviewed-shipping-sources.mjs";
import { listMigrationArtifacts } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { HELD, SHOP_TARGET, TARGET as CASE } from "../scripts/pending-order-case-ledger.mjs";
import {
  SCHEMA_NUMERIC_GUARDS_MIGRATION as may,
  SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256 as original,
} from "../scripts/order-refund-immutable-event-production-ledger.mjs";
import { REFUND_TARGET } from "../scripts/order-refund-history-stage.mjs";
import { LABEL_STEPS } from "../scripts/order-label-rollout-stage.mjs";
import { successor as featured, manifest as featuredManifest } from "../scripts/featured-choices-posture.mjs";
import { successor as recipient, manifest as mailManifest } from "../scripts/message-recipient-posture.mjs";
const sha = (x) => createHash("sha256").update(x).digest("hex");
const migrationRoot = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
const files = reviewedSupportExportSources(listMigrationArtifacts(process.cwd(), { migrationRoot }));
const sources = new Map(files.map((x) => [x.name, x.checksum]));
function body(migration, name) {
  const sql = files.find((m) => m.name === migration).sql;
  const parts = sql.split("$grainline_" + name + "$");
  assert.equal(parts.length, 3);
  return sha(parts[1]);
}
const mailBodies = [
  body(recipient, "conversation_enqueue_message_email"),
  body(recipient, "email_service_ops_health"),
];

const labels = [
  "ACCOUNT_WARNING",
  "BACK_IN_STOCK",
  "BLOG_COMMENT_REPLY",
  "CASE_MESSAGE",
  "CASE_OPENED",
  "CASE_RESOLVED",
  "COMMISSION_INTEREST",
  "CUSTOM_ORDER_LINK",
  "CUSTOM_ORDER_REQUEST",
  "FOLLOWED_MAKER_NEW_BLOG",
  "FOLLOWED_MAKER_NEW_LISTING",
  "LISTING_APPROVED",
  "LISTING_FLAGGED_BY_USER",
  "LISTING_REJECTED",
  "LOW_STOCK",
  "NEW_BLOG_COMMENT",
  "NEW_FAVORITE",
  "NEW_FOLLOWER",
  "NEW_MESSAGE",
  "NEW_ORDER",
  "NEW_REVIEW",
  "ORDER_DELIVERED",
  "ORDER_SHIPPED",
  "PAYMENT_DISPUTE",
  "PAYOUT_FAILED",
  "REFUND_ISSUED",
  "REVIEW_REPLY",
  "SELLER_BROADCAST",
  "VERIFICATION_APPROVED",
  "VERIFICATION_REJECTED",
];
// The existing validator, preference writer and social wrapper are unchanged.
const stable = [
  "5824b1c2f200ef968bbd0fffc739362b539a2b30878195545d5511b59336c2f9",
  "51e8cfc87b3db2e84bf088f0eb7739120390165cefe90a9178e44644b2c4f873",
  "049eafda86793350f31b89ff9af1259f0ca0b3e3b4c6de187c4838013dd89a21",
];
const bodies = [...stable, body(notice, "notification_create_core")];

const refund = new Map([...sources].slice(0, 476));
const stock = "20261228010000_correct_catalog_in_stock_availability";
const privacy = "20261222030000_prepare_seller_list_buyer_email_removal";
const manual = "20261023040000_repair_resend_failed_event_suppressions";
const base = 1800000000000000n;
function attempt(name, i) {
  const start = base + 2n * BigInt(i);
  return {
    id: "ok-" + i,
    migration_name: name,
    checksum: name === may ? original : sources.get(name),
    started_us: String(start),
    finished_us: String(start + 1n),
    finished_at: new Date(Number((start + 1n) / 1000n)),
    rolled_back_at: null,
    rolled_back_us: null,
    applied_steps_count: name === manual ? 0 : 1,
  };
}
const tail = [stock, privacy, CASE, SHOP_TARGET, REFUND_TARGET];
const applied = [...refund.keys()]
  .filter((name) => ![...HELD, ...tail].includes(name))
  .concat(tail)
  .map(attempt);
const history = [
  ["20260423000000_add_listing_variants", sources.get("20260423_add_listing_variants")],
  [
    "20260801194000_enable_direct_upload_rls",
    "41c2099157737e7457997d5ad71932671f5813dcbb436b699671b8af29458ffb",
  ],
  [
    "20261002160000_add_user_email_suppression_key_index",
    "a28a86aeec3084e4a41341d415fd1fd98446d32939f0fe55d0e53d5e27d8dece",
  ],
].map(([migration_name, checksum], i) => ({
  id: "rollback-" + i,
  migration_name,
  checksum,
  started_us: String(base - 100n),
  finished_at: null,
  finished_us: null,
  rolled_back_at: new Date(Number((base - 99n) / 1000n)),
  rolled_back_us: String(base - 99n),
  applied_steps_count: 0,
}));

const ordered = [...applied, ...LABEL_STEPS.map((s, i) => attempt(s.name, applied.length + i))];
const current = [
  ...history,
  ...ordered,
  ...[featured, recipient, prefs, notice, successor].map((name, i) => ({
    ...attempt(name, ordered.length + i),
    id: "801cfbea-338d-475d-adde-00000000000" + i,
  })),
].map((r) => ({ ...r, tuple_hash: sha(r.id), settled: !!r.finished_at, log_empty: !r.rolled_back_at }));
const previous = current.slice(0, -1);

function temporary(t) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "support-export-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

test("use the exact 1151 tree plus the single owner reader, even during interrupted staging", (t) => {
  const trial = temporary(t),
    root = join(trial, "checkout"),
    temp = join(trial, "temp");
  const main = join(root, "prisma/migrations"),
    hidden = join(temp, "support-export");
  const stage = (command) => supportExportStage(command, root, temp);
  const visible = () =>
    readdirSync(main)
      .filter((n) => n !== "migration_lock.toml")
      .sort((a, b) => a.localeCompare(b, "en"));
  mkdirSync(temp);
  cpSync(migrationRoot, main, { recursive: true });
  assert.throws(() => supportExportSources(root));
  renameSync(join(main, refundLookupMigration), join(trial, refundLookupMigration));
  renameSync(join(main, staffTicketMigration), join(trial, staffTicketMigration));
  const prefix = checkedPrefix(sources);
  assert.equal(prefix.size, 482);
  assert.equal([...prefix.keys()].at(-1), notice);
  for (const bad of [
    prefix,
    new Map([...sources].reverse()),
    new Map(sources).set(notice, checksum),
    new Map(sources).set(successor, sha("wrong")),
  ]) {
    assert.throws(() => checkedPrefix(bad));
  }
  assert.deepEqual(supportExportSources(root), sources);
  assert.throws(() => noticeSources(root));
  const slot = join(main, successor);
  renameSync(slot, join(trial, "reader"));
  assert.deepEqual(noticeSources(root), prefix);
  assert.throws(() => supportExportSources(root));
  renameSync(join(trial, "reader"), slot);
  assert.throws(() => supportExportStage("stage", root, root));
  assert.deepEqual(stage("stage"), sources);
  const active = [...prefix.keys()].filter((name) => !HELD.includes(name));
  assert.equal(active.length, 479);
  assert.deepEqual(visible(), active);
  assert.throws(() => stage("verify"));
  for (const path of [join(main, notice, "migration.sql"), join(hidden, successor, "migration.sql")]) {
    const saved = join(trial, "saved");
    renameSync(path, saved);
    writeFileSync(path, "-- wrong source");
    assert.throws(() => stage("target"));
    assert.throws(() => stage("restore"));
    rmSync(path);
    renameSync(saved, path);
  }
  assert.deepEqual(stage("target"), sources);
  assert.deepEqual(visible(), [...active, successor]);
  assert.deepEqual(stage("verify"), sources);
  assert.throws(() => stage("target"));
  assert.deepEqual(stage("restore"), sources);
  renameSync(join(main, HELD[0]), join(hidden, HELD[0]));
  assert.deepEqual(stage("restore"), sources);
  renameSync(join(main, notice), join(hidden, notice));
  assert.throws(() => stage("restore"));
  renameSync(join(hidden, notice), join(main, notice));
  assert.deepEqual(visible(), [...sources.keys()]);
  assert.deepEqual(supportExportSources(root), sources);
});

// Independent digest of the synthetic 1151 snapshot below, never a live receipt.
const trusted = "c6e85a1b2f7c563719e2f03966833f81895890bbc8e3c67c66d66b8759a22730";
const reached = new Error("reached the existing Case catalog after checking all previous receipts");

test("enforce the reader and privilege checks before delegating the unchanged 1151 history", async (t) => {
  const root = temporary(t),
    dir = join(root, "prisma/migrations", successor);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "migration.sql"), files.at(-1).sql);
  const lookup = (phase, rows, { safe = true, owner = true, reader = {}, pin = trusted } = {}) =>
    readSupportExport(
      {
        async query(text) {
          if (text.includes(" AS safe")) return { rows: [{ safe }] };
          if (text.includes(" AS inventory_ok")) {
            assert.equal(sha(text), "7dcc15cd4450ac1c96cb57871407b238f7a3707ee1c3fa1118968e4a1fb5189c");
            return {
              rows: [
                {
                  owner_ok: true,
                  protected: true,
                  roles_ok: true,
                  inventory_ok: true,
                  unreserved: true,
                  prior_ok: phase === "before",
                  installed_ok: phase === "after",
                  preserved: sha("functions"),
                  ...reader,
                },
              ],
            };
          }
          if (text.includes(" AS expected_owner"))
            return { rows: [{ expected_owner: owner, permissions: sha("permissions") }] };
          if (text.includes("WITH expected(signature, ordinal)"))
            return {
              rows: [
                {
                  bodies,
                  labels,
                  preserved: sha("notice"),
                  enum_ok: true,
                  access_ok: true,
                  identity_ok: true,
                },
              ],
            };
          if (text.includes("WITH pair AS"))
            return {
              rows: [
                {
                  bodies: mailBodies,
                  preserved: sha("mail"),
                  roles_ok: true,
                  access_ok: true,
                  identity_ok: true,
                },
              ],
            };
          if (text.includes(" AS settled,")) {
            assert.match(text, /to_jsonb\(m\).* AS tuple_hash, logs IS NULL AS log_empty/u);
            assert.doesNotMatch(text, /\b(WHERE|LIMIT|DISTINCT|GROUP BY)\b/iu);
            return { rows };
          }
          assert.match(text, /grainline_case_open/u);
          throw reached;
        },
      },
      sources,
      root,
      phase,
      pin,
    );
  assert.equal(previous.length, 482);
  for (const [phase, rows] of [
    ["before", previous],
    ["after", current.toReversed()],
  ]) {
    await assert.rejects(lookup(phase, rows), (err) => err === reached);
    for (const opts of [
      { safe: false },
      { owner: false },
      { pin: null },
      ...[
        "owner_ok",
        "protected",
        "inventory_ok",
        "roles_ok",
        "unreserved",
        "preserved",
        "prior_ok",
        "installed_ok",
      ].map((key) => ({ reader: { [key]: null } })),
    ]) {
      await assert.rejects(lookup(phase, rows, opts), assert.AssertionError);
    }
  }
  const last = current.at(-1);
  const altered = (fields) => current.with(-1, { ...last, ...fields });
  await assert.rejects(lookup("before", current), assert.AssertionError);
  for (const bad of [
    previous,
    [...current, last],
    current.with(-2, last),
    current.with(-2, { ...previous.at(-1), checksum: sha("sender") }),
    ...[
      { checksum: sha("reader") },
      { id: "bad" },
      { id: previous.at(-1).id },
      { tuple_hash: null },
      { log_empty: false },
      { applied_steps_count: 0 },
      { settled: false },
      { started_us: previous.at(-1).finished_us },
      { finished_us: "1" },
      { finished_at: null },
      { rolled_back_us: "1" },
      { rolled_back_at: new Date(0) },
    ].map(altered),
  ]) {
    await assert.rejects(lookup("after", bad), assert.AssertionError);
  }
});
function prior() {
  return {
    successor: notice,
    manifest: noticeManifest,
    history: sha("all previous attempts"),
    bodies,
    labels,
    preferenceReceipt: sha("481"),
    preserved: sha("other objects"),
    receipt: sha("1151"),
    predecessor: {
      successor: recipient,
      manifest: mailManifest,
      receipt: sha("480"),
      history: sha("prior"),
      bodies: mailBodies,
      preserved: sha("mail"),
      predecessor: {
        successor: featured,
        manifest: featuredManifest,
        receipt: sha("479"),
        predecessor: {
          body: body(featured, "seller_owner_featured_listing_toggle"),
          preserved: sha("featured"),
          snapshot: {
            ledger: { applied: 475, state: "applied", history: [sha("474"), sha("475")] },
            casePosture: sha("case"),
            shopPosture: sha("shop"),
            installed: sha("refund"),
            retained: sha("retained"),
          },
        },
      },
    },
  };
}

test("trust the independent 1151 postflight and allow exactly the four dependent fingerprints to change", () => {
  const before = {
    target: successor,
    manifest,
    permissions: sha("permissions"),
    receipt: null,
    reader: { phase: "before", checksum, preserved: sha("functions") },
    predecessor: prior(),
  };
  const after = structuredClone(before);
  after.reader.phase = "after";
  after.receipt = sha("1152");
  const sender = after.predecessor,
    mail = sender.predecessor,
    featuredState = mail.predecessor.predecessor;
  sender.preserved = sha("notice with reader");
  mail.preserved = sha("mail with reader");
  featuredState.preserved = sha("featured with reader");
  featuredState.snapshot.retained = sha("labels with reader");
  compareSupportExport(before, after, trusted);
  for (const digest of [undefined, "", sha("different observation")])
    assert.throws(() => compareSupportExport(before, after, digest));
  const both = structuredClone([before, after]);
  for (const item of both) item.predecessor.history = sha("changed in both");
  assert.throws(() => compareSupportExport(...both, trusted));
  // A missing expected transition and any extra change must both stop.
  function verify(beforeNode, afterNode, path = []) {
    for (const [key, value] of Object.entries(afterNode)) {
      if (value !== null && typeof value === "object") {
        verify(beforeNode[key], value, [...path, key]);
        continue;
      }
      const copy = structuredClone(after);
      path.reduce((node, k) => node[k], copy)[key] =
        beforeNode[key] === value ? sha("changed") : beforeNode[key];
      assert.throws(() => compareSupportExport(before, copy, trusted));
    }
  }
  verify(before, after);
});
