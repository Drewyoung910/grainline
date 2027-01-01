import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { reviewedMailSources } from "./helpers/reviewed-shipping-sources.mjs";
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
  checkedPrefix, checksum, compareRecipient, manifest, readRecipient, successor,
} from "../scripts/message-recipient-posture.mjs";

const sha = (x) => createHash("sha256").update(x).digest("hex");
const migrationRoot = process.env.DATABASE_FULL_CHAIN_TEST_MIGRATIONS_DIR || "prisma/migrations";
const files = reviewedMailSources(listMigrationArtifacts(process.cwd(), { migrationRoot }));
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
const bodies = {
  before: [body(images, "conversation_enqueue_message_email"), body(health, "email_service_ops_health")],
  after: [body(successor, "conversation_enqueue_message_email"), body(successor, "email_service_ops_health")],
};

test("only the exact mail pair may follow all 479 reviewed sources", () => {
  const prior = checkedPrefix(sources);
  assert.equal(prior.size, 479);
  assert.equal([...prior.keys()].at(-1), featured);
  assert.deepEqual([...sources].at(-1), [successor, checksum]);
  assert.throws(() => checkedPrefix(prior));
  assert.throws(() => checkedPrefix(new Map([...sources, ["extra", checksum]])));
  assert.throws(() => checkedPrefix(new Map([...sources].reverse())));
  for (const name of [outbox, images, health, featured, successor]) {
    assert.throws(() => checkedPrefix(new Map(sources).set(name, sha("changed"))));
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
const current = [...history, ...ordered, ...[featured, successor].map((name, i) => ({
  ...attempt(name, ordered.length + i), id: "801cfbea-338d-475d-adde-00000000000" + i,
}))].map((r) => ({ ...r, tuple_hash: sha(r.id), log_empty: !r.rolled_back_at }));
const previous = current.slice(0, -1);
const complete = new Error("the unchanged 475 reader reached its first catalog query");

// Exercise real delegation down to the historical ledger. Stop before the older catalog queries.
function inspect(phase, attempts, overrides = {}) {
  let count = 0;
  return readRecipient({
    async query(text) {
      if (count++ === 0) {
        assert.match(text, /WITH pair AS/u);
        return { rows: [{
          bodies: bodies[phase], preserved: sha("unchanged"),
          roles_ok: true, access_ok: true, identity_ok: true, ...overrides,
        }] };
      }
      if (count === 2) {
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

test("require installed featured writer, full recovery history and one later mail receipt", async () => {
  assert.equal(previous.length, 479);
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
    change(featured, { checksum: sha("changed") }), change(featured, { log_empty: false }),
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
      { roles_ok: false }, { identity_ok: false }, { access_ok: null }, { preserved: "" },
      { bodies: bodies.before.slice(0, 1) }, { bodies: [...bodies.after, sha("extra")] },
      { bodies: [bodies.before[0], bodies.after[1]] }, { bodies: [bodies.after[0], bodies.before[1]] },
      { bodies: bodies[phase].toReversed() },
    ]) await rejected(inspect(phase, attempts, change));
  }
});

function snapshot(phase) {
  return {
    successor, manifest, history: sha("all 479 attempts"), bodies: bodies[phase],
    preserved: sha("all other bodies and access"), receipt: phase === "before" ? null : sha("480"),
    predecessor: {
      successor: featured, manifest: featuredManifest, receipt: sha("479"),
      predecessor: {
        body: body(featured, "seller_owner_featured_listing_toggle"), preserved: sha("featured-" + phase),
        snapshot: {
          ledger: { applied: 475, state: "applied", history: [sha("474"), sha("475")] },
          casePosture: sha("case"), shopPosture: sha("shop"), installed: sha("refund"), retained: sha("labels-" + phase),
        },
      },
    },
  };
}

test("only the two expected bodies and the new attempt can differ across snapshots", () => {
  const before = snapshot("before");
  const after = snapshot("after");
  compareRecipient(before, after);
  assert.throws(() => compareRecipient(after, after));
  assert.throws(() => compareRecipient(before, before));
  for (const change of [
    (v) => (v.successor = featured), (v) => (v.manifest = featuredManifest), (v) => (v.receipt = null),
    (v) => (v.history = sha("prior tuple altered")), (v) => (v.preserved = sha("unrelated body or ACL changed")),
    (v) => (v.bodies[1] = bodies.before[1]), (v) => (v.predecessor.receipt = sha("another attempt")),
    (v) => (v.predecessor.predecessor.body = sha("unexpected writer")),
    (v) => (v.predecessor.predecessor.preserved = before.predecessor.predecessor.preserved),
    (v) => (v.predecessor.predecessor.snapshot.retained = before.predecessor.predecessor.snapshot.retained),
    (v) => v.predecessor.predecessor.snapshot.ledger.history.reverse(),
    (v) => (v.predecessor.predecessor.snapshot.installed = sha("changed readers")),
  ]) {
    const altered = structuredClone(after);
    change(altered);
    assert.throws(() => compareRecipient(before, altered));
  }
});
