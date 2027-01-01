import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { reviewedPreferenceSources } from "./helpers/reviewed-shipping-sources.mjs";
import { listMigrationArtifacts } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { HELD, SHOP_TARGET, TARGET as CASE } from "../scripts/pending-order-case-ledger.mjs";
import {
  SCHEMA_NUMERIC_GUARDS_MIGRATION as may,
  SCHEMA_NUMERIC_GUARDS_HISTORICAL_LEDGER_SHA256 as original,
} from "../scripts/order-refund-immutable-event-production-ledger.mjs";
import { REFUND_TARGET } from "../scripts/order-refund-history-stage.mjs";
import { LABEL_STEPS } from "../scripts/order-label-rollout-stage.mjs";
import { successor as featured, manifest as featuredManifest } from "../scripts/featured-choices-posture.mjs";
import {
  compareReply, manifest, readReply, successor,
} from "../scripts/review-reply-posture.mjs";
import { successor as recipient, manifest as mailManifest } from "../scripts/message-recipient-posture.mjs";
import { compareReceipts } from "../scripts/review-reply-release.mjs";

const sha = (x) => createHash("sha256").update(x).digest("hex");
const migrationRoot = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
const files = reviewedPreferenceSources(listMigrationArtifacts(process.cwd(), { migrationRoot }));
const sources = new Map(files.map((x) => [x.name, x.checksum]));
const images = "20261208010000_prepare_private_message_attachments";
const outbox = "20261201020000_enqueue_direct_message_email_outbox";
const health = "20261101080000_prepare_email_service_least_privilege";
function body(migration, name) {
  const sql = files.find((m) => m.name === migration).sql;
  const parts = sql.split("$grainline_" + name + "$");
  assert.equal(parts.length, 3);
  return sha(parts[1]);
}
const mailBodies = {
  before: [body(images, "conversation_enqueue_message_email"), body(health, "email_service_ops_health")],
  after: [body(recipient, "conversation_enqueue_message_email"), body(recipient, "email_service_ops_health")],
};

const oldLabels = [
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
  "SELLER_BROADCAST",
  "VERIFICATION_APPROVED",
  "VERIFICATION_REJECTED"
];
const labels = { before: oldLabels, after: [...oldLabels, "REVIEW_REPLY"].sort() };
const bodies = {
  before: [
    "384658d606c5524a7b30fbe28556bbfe267db2d085e26a97ddae279020fa01e5",
    "4cdd0ffd0753a6a3b8c2fc3b828408e00ba9b3401ef955023a48a0e1a34531cc",
    "049eafda86793350f31b89ff9af1259f0ca0b3e3b4c6de187c4838013dd89a21",
    "271848aa27a144a0cca81616eac7398f7d2a4e342a867cb7e6f65155dd0ae5e5"
  ],
  after: [
    "5824b1c2f200ef968bbd0fffc739362b539a2b30878195545d5511b59336c2f9",
    "51e8cfc87b3db2e84bf088f0eb7739120390165cefe90a9178e44644b2c4f873",
    "049eafda86793350f31b89ff9af1259f0ca0b3e3b4c6de187c4838013dd89a21",
    "271848aa27a144a0cca81616eac7398f7d2a4e342a867cb7e6f65155dd0ae5e5"
  ],
};

test("change just the two allowlists and one in-app enum label", () => {
  const sql = files.find((f) => f.name === successor).sql;
  assert.equal(sql.match(/ALTER TYPE public\."NotificationType" ADD VALUE 'REVIEW_REPLY';/g)?.length, 1);
  assert.equal(sql.match(/CREATE OR REPLACE FUNCTION/g)?.length, 2);
  // The read-only table privilege check itself names DELETE and TRUNCATE.
  const permissionList = "'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'";
  assert.equal(sql.split(permissionList).length, 2);
  assert.doesNotMatch(sql.replace(permissionList, ""), /\b(?:ALTER\s+TABLE|GRANT|REVOKE|DROP|DELETE|TRUNCATE)\b/iu);
  const text = (slot, marker) => files.find((f) => f.name === slot).sql.split(marker)[1].split("$$;")[0];
  const validator = 'public."grainline_notification_preferences_valid"(preferences JSONB)\nRETURNS boolean\nLANGUAGE plpgsql\nIMMUTABLE\nAS $$';
  const owner = "$grainline_user_owner_notification_preference_update$";
  for (const [index, slot, marker, added] of [
    [0, "20260531033000_prune_unsupported_email_preferences", validator, "      'REVIEW_REPLY',\n"],
    [1, "20261027030000_correct_email_eligibility_lock_order", owner, " 'REVIEW_REPLY',"],
  ]) {
    const segment = (name) => index === 0
      ? text(name, marker.replace('public."', name === slot ? '"' : 'public."'))
      : files.find((f) => f.name === name).sql.split(marker)[1];
    const original = segment(slot);
    const updated = segment(successor);
    assert.equal(sha(original), bodies.before[index]);
    assert.equal(sha(updated), bodies.after[index]);
    assert.equal(updated.replace(added, ""), original);
  }
});

const refund = new Map([...sources].slice(0, 476));
const stock = "20261228010000_correct_catalog_in_stock_availability";
const privacy = "20261222030000_prepare_seller_list_buyer_email_removal";
const manual = "20261023040000_repair_resend_failed_event_suppressions";
const base = 1800000000000000n;
function attempt(name, i) {
  const start = base + 2n * BigInt(i);
  return {
    id: "ok-" + i, migration_name: name, checksum: name === may ? original : sources.get(name),
    started_us: String(start), finished_us: String(start + 1n),
    finished_at: new Date(Number((start + 1n) / 1000n)), rolled_back_at: null, rolled_back_us: null,
    applied_steps_count: name === manual ? 0 : 1,
  };
}
const tail = [stock, privacy, CASE, SHOP_TARGET, REFUND_TARGET];
const applied = [...refund.keys()].filter(name => ![...HELD, ...tail].includes(name)).concat(tail).map(attempt);
const history = [
  ["20260423000000_add_listing_variants", sources.get("20260423_add_listing_variants")],
  ["20260801194000_enable_direct_upload_rls", "41c2099157737e7457997d5ad71932671f5813dcbb436b699671b8af29458ffb"],
  ["20261002160000_add_user_email_suppression_key_index", "a28a86aeec3084e4a41341d415fd1fd98446d32939f0fe55d0e53d5e27d8dece"],
].map(([migration_name, checksum], i) => ({
  id: "rollback-" + i, migration_name, checksum, started_us: String(base - 100n),
  finished_at: null, finished_us: null, rolled_back_at: new Date(Number((base - 99n) / 1000n)),
  rolled_back_us: String(base - 99n), applied_steps_count: 0,
}));

const ordered = [...applied, ...LABEL_STEPS.map((s, i) => attempt(s.name, applied.length + i))];
const current = [...history, ...ordered, ...[featured, recipient, successor].map((name, i) => ({
  ...attempt(name, ordered.length + i), id: "801cfbea-338d-475d-adde-00000000000" + i,
}))].map((r) => ({ ...r, tuple_hash: sha(r.id), log_empty: !r.rolled_back_at }));
const previous = current.slice(0, -1);
const complete = new Error("the unchanged 475 reader reached its first catalog query");

// Exercise real delegation down to the historical ledger. Stop before the older catalog queries.
function inspect(phase, attempts, overrides = {}) {
  let count = 0;
  return readReply({
    async query(text) {
      if (count++ === 0) {
        assert.match(text, /WITH expected/u);
        return { rows: [{
          bodies: bodies[phase], labels: labels[phase], preserved: sha("same catalog"),
          enum_ok: true, access_ok: true, identity_ok: true, ...overrides,
        }] };
      }
      if (count === 2) {
        assert.match(text, /WITH pair AS/u);
        return { rows: [{
          bodies: mailBodies.after, preserved: sha("mail"),
          roles_ok: true, access_ok: true, identity_ok: true,
        }] };
      }
      if (count === 3) {
        assert.match(text, /to_jsonb\(m\).* AS tuple_hash, logs IS NULL AS log_empty/u);
        assert.match(text, /FROM public\._prisma_migrations m$/u);
        assert.doesNotMatch(text, /\b(WHERE|LIMIT|DISTINCT|GROUP BY)\b/iu);
        return { rows: attempts };
      }
      assert.match(text, /grainline_case_open/u);
      throw complete;
    },
  }, sources, process.cwd(), phase);
}
const rejected = (promise) => assert.rejects(promise, (err) => err !== complete);

test("require installed mail migration, full history and one later preference receipt", async () => {
  assert.equal(previous.length, 480);
  await assert.rejects(inspect("before", previous), (err) => err === complete);
  await assert.rejects(inspect("after", current.toReversed()), (err) => err === complete);
  await rejected(inspect("unknown", current));
  await rejected(inspect("after", previous));
  await rejected(inspect("before", current));
  const receipt = current.at(-1);
  for (const bad of [
    { id: previous.at(-1).id }, { id: "invalid" }, { checksum: sha("other") },
    { applied_steps_count: 0 }, { applied_steps_count: 2 }, { log_empty: false }, { log_empty: null },
    { started_us: previous.at(-1).finished_us }, { started_us: null }, { finished_us: null },
    { finished_at: null }, { finished_at: new Date("invalid") }, { tuple_hash: "bad" },
    { rolled_back_at: new Date(0) }, { rolled_back_us: receipt.finished_us }, { finished_us: "1" },
  ]) await rejected(inspect("after", current.with(-1, { ...receipt, ...bad })));
  const change = (name, edit) => current.map((r) => r.migration_name === name ? { ...r, ...edit } : r);
  for (const bad of [
    current.with(0, receipt), current.with(-2, current[0]), current.with(1, current[2]),
    change(recipient, { checksum: sha("wrong mail receipt") }),
    change(featured, { checksum: sha("changed") }), change(featured, { log_empty: false }),
    change(outbox, { finished_us: previous.at(-1).finished_us }),
    change(images, { started_us: "1" }), change(may, { checksum: sources.get(may) }),
    change(health, { migration_name: HELD[0] }), change(health, { applied_steps_count: 2 }),
    change(health, { id: previous.at(-1).id }), change(health, { tuple_hash: null }),
  ]) await rejected(inspect("after", bad));
  await rejected(inspect("before", previous.with(-1, receipt)));
});

test("reject mixed phases and missing routine identity, privilege or role evidence", async () => {
  for (const phase of ["before", "after"]) {
    const attempts = phase === "before" ? previous : current;
    for (const change of [
      { enum_ok: false }, { labels: labels[phase].slice(1) }, { labels: labels[phase].toReversed() }, { identity_ok: false }, { access_ok: null }, { labels: [...labels.after, "UNKNOWN"] },
      { bodies: bodies.before.slice(0, 1) }, { bodies: [...bodies.after, sha("extra")] },
      { bodies: [bodies.before[0], bodies.after[1]] }, { bodies: [bodies.after[0], bodies.before[1]] },
      { bodies: bodies[phase].toReversed() },
    ]) await rejected(inspect(phase, attempts, change));
  }
});

function snapshot(phase) {
  return {
    successor, manifest, history: sha("all previous attempts"), bodies: bodies[phase], labels: labels[phase],
    preserved: sha("other objects"), receipt: phase === "before" ? null : sha("new row"),
    predecessor: {
      successor: recipient, manifest: mailManifest, receipt: sha("480"), history: sha("prior"),
      bodies: mailBodies.after, preserved: sha("mail-" + phase),
      predecessor: {
        successor: featured, manifest: featuredManifest, receipt: sha("479"),
        predecessor: {
          body: body(featured, "seller_owner_featured_listing_toggle"),
          preserved: sha("featured-" + phase),
          snapshot: {
            ledger: { applied: 475, state: "applied", history: [sha("474"), sha("475")] },
            casePosture: sha("case"), shopPosture: sha("shop"), installed: sha("refund"), retained: sha("labels-" + phase),
          },
        },
      },
    },
  };
}

test("only the reviewed catalog changes are allowed and both receipts belong to the same run", () => {
  const before = snapshot("before");
  const after = snapshot("after");
  const record = { release: "a".repeat(40), target: successor, runId: "316", attempt: "1" };
  const a = { ...record, snapshot: before };
  const b = { ...record, snapshot: after };
  compareReceipts(a, b);
  for (const key of Object.keys(record)) assert.throws(() => compareReceipts(a, { ...b, [key]: "changed" }));
  assert.throws(() => compareReply(after, after));
  assert.throws(() => compareReply(before, before));
  for (const change of [
    (v) => (v.successor = recipient), (v) => (v.manifest = mailManifest), (v) => (v.receipt = null),
    (v) => (v.history = sha("tuple changed")), (v) => (v.preserved = sha("other function, ACL or RLS changed")),
    (v) => (v.bodies[0] = bodies.before[0]), (v) => (v.bodies[1] = bodies.before[1]),
    (v) => (v.bodies[3] = sha("unexpected sender")), (v) => v.labels.pop(),
    (v) => (v.predecessor.receipt = sha("another attempt")), (v) => (v.predecessor.bodies[0] = mailBodies.before[0]),
    (v) => (v.predecessor.preserved = before.predecessor.preserved),
    (v) => (v.predecessor.predecessor.predecessor.body = sha("unexpected writer")),
    (v) => (v.predecessor.predecessor.predecessor.snapshot.installed = sha("changed reader")),
    (v) => v.predecessor.predecessor.predecessor.snapshot.ledger.history.reverse(),
  ]) {
    const altered = structuredClone(after);
    change(altered);
    assert.throws(() => compareReply(before, altered));
  }
});
