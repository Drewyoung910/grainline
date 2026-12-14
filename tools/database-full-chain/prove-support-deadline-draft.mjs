// Expendable, marked PostgreSQL 17 only. Run after apply-ci-chain.mjs, without fixtures.
import { normalizeSupportRequest, normalizeSupportRequestClosureEvidence } from "../../src/lib/supportRequest.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { loadWithStubs } from "../../tests/helpers/load-with-stubs.mjs";
import { assertDisposablePostgresTarget } from "./postgres/adapter.mjs";

const url = assertDisposablePostgresTarget(process.env.DATABASE_FULL_CHAIN_PROOF_DATABASE_URL,
  undefined, { expectedMajor: "17" });
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.search, "?sslmode=disable");
assert.equal(url.port, "55191");
const owner = new pg.Client({ connectionString: url.href });
const runtime = new URL(url);
runtime.username = "grainline_app_runtime";
runtime.password = randomUUID();
const [app, retry, staff] = Array.from({ length: 3 }, () => new pg.Client({ connectionString: runtime.href }));
const actor = (db, id) => db.query("SELECT set_config('app.user_id', $1, false)", [id]);
const send = async (db, note) => (await db.query(
  "SELECT public.grainline_support_request_provider_deletion_upsert($1) AS id", [note])).rows[0].id;
const overdue = async () => Number((await staff.query(
  "SELECT public.grainline_support_request_overdue_count() AS n")).rows[0].n);
const queue = async (db, size) => (await db.query(
  "SELECT public.grainline_support_request_staff_state(1, $1, 0) AS value", [size])).rows[0].value;
const record = async (id) => (await owner.query(
  `SELECT to_jsonb(r) AS value FROM public."SupportRequest" r WHERE id = $1`, [id])).rows[0].value;
const submit = async (topic) => (await app.query(
  `SELECT id FROM public.grainline_support_request_submit('data_request', NULL,
    'owner@example.test', $1, NULL, NULL, 'Please remove my personal information.')`, [topic])).rows[0].id;
async function agedRequest(status) {
  const id = await submit("delete");
  await owner.query(`UPDATE public."SupportRequest" SET status = $2::public."SupportRequestStatus",
    "createdAt" = "createdAt" - interval '46 days', "slaDueAt" = "slaDueAt" - interval '46 days'
    WHERE id = $1`, [id, status]);
  return record(id);
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: runtime.href }) });
await owner.connect();
try {
  const [info] = (await owner.query(`SELECT current_user, current_database(),
    current_setting('server_version') AS version, current_setting('grainline.disposable_lab') AS marker`)).rows;
  assert.equal(info.current_user, "ci");
  assert.equal(info.current_database, "grainline_ci");
  assertDisposablePostgresTarget(url.href, info.version, { expectedMajor: "17" });
  assert.equal(info.marker, "support_deadline_proof");
  assert.equal((await owner.query('SELECT count(*) AS n FROM public."SupportRequest"')).rows[0].n, "0");
  await owner.query(`ALTER ROLE grainline_app_runtime LOGIN PASSWORD '${runtime.password}'`);
  await owner.query(`INSERT INTO public."User" (id, "clerkId", email, role, "createdAt", "updatedAt")
    SELECT u, 'clerk_' || u, u || '@example.test',
      (CASE WHEN u = 'staff' THEN 'ADMIN' ELSE 'USER' END)::public."Role", now(), now()
    FROM unnest(ARRAY['owner', 'other', 'staff']) u`);
  for (const db of [app, retry, staff]) {
    await db.connect();
    assert.equal((await db.query("SELECT session_user")).rows[0].session_user, runtime.username);
  }
  await actor(app, "owner");
  await actor(staff, "staff");
  // Pin the baseline before testing the independent draft. Roll the synthetic
  // damage back, so the candidate runs against exactly the same request.
  const original = await agedRequest("IN_PROGRESS");
  const privileges = async () => (await owner.query(`
    SELECT p.oid, p.proacl, p.proowner, p.proconfig, p.prosecdef,
      t.relacl, t.relrowsecurity, t.relforcerowsecurity
    FROM pg_proc p JOIN pg_class t ON t.oid = 'public."SupportRequest"'::regclass
    WHERE p.oid = 'public.grainline_support_request_provider_deletion_upsert(text)'::regprocedure`)).rows[0];
  const before = await privileges();
  await app.query("BEGIN");
  const first = "Provider deletion blocked by a pending obligation.";
  assert.equal(await overdue(), 1);
  const providerId = await send(app, first);
  const after = (await app.query(
    `SELECT message, to_jsonb("slaDueAt") AS due FROM public.grainline_support_request_owner_export() WHERE id = $1`,
    [original.id])).rows[0];
  const overdueAfter = (await app.query("SELECT public.grainline_support_request_overdue_count() AS n")).rows[0].n;
  console.log("Predecessor", { sameRecord: providerId === original.id, replaced: after.message === first,
    deadlineMoved: after.due > original.slaDueAt, overdueAfter });
  assert.equal(providerId, original.id);
  assert.equal(after.message, first);
  assert.ok(after.due > original.slaDueAt);
  assert.equal(overdueAfter, "0");
  await app.query("ROLLBACK");
  assert.deepEqual(await record(original.id), original);

  const draft = readFileSync("docs/rls-drafts/support-provider-deletion-deadline.sql", "utf8");
  // A legacy record with the proposed reserved topic needs manual review.
  await owner.query(`UPDATE public."SupportRequest" SET topic = 'provider-deletion' WHERE id = $1`, [original.id]);
  await assert.rejects(owner.query(draft), /Reserved provider deletion topic already in use/);
  await owner.query("ROLLBACK");
  await owner.query(`UPDATE public."SupportRequest" SET topic = 'delete' WHERE id = $1`, [original.id]);
  await owner.query(draft);
  assert.deepEqual(await privileges(), before);
  await assert.rejects(app.query('SELECT id FROM public."SupportRequest"'), { code: "42501" });
  await assert.rejects(queue(app, 0), { code: "42501" });
  await assert.rejects(send(retry, first), { code: "22023" });
  await assert.rejects(send(app, "short"), { code: "22023" });
  await assert.rejects(submit("provider-deletion"), { code: "22023" });
  const pending = await agedRequest("OPEN");
  await actor(retry, "owner");
  const [id, duplicate] = await Promise.all([send(app, first), send(retry, first)]);
  assert.equal(id, duplicate);
  await owner.query(draft); // a replay after an actual event must still work
  const created = await record(id);
  assert.equal(created.topic, "provider-deletion");
  assert.equal(created.message, first);
  assert.equal(created.userId, "owner");
  assert.equal(created.status, "OPEN");
  assert.equal(Date.parse(created.slaDueAt + "Z") - Date.parse(created.createdAt + "Z"), 45 * 86400000);
  assert.equal(await send(app, first), id);
  assert.deepEqual(await record(id), created);
  assert.deepEqual(await record(original.id), original);
  assert.deepEqual(await record(pending.id), pending);
  assert.equal(await overdue(), 2);
  assert.deepEqual(await queue(staff, 0), { activeCount: 3, active: [], recent: [] });
  const transition = async (status, evidence = null) => (await staff.query(
    "SELECT public.grainline_support_request_staff_transition($1, $2, $3) AS result",
    [id, status, evidence])).rows[0].result;
  await transition("IN_PROGRESS");
  await owner.query(`UPDATE public."SupportRequest" SET "createdAt" = "createdAt" - interval '46 days',
    "slaDueAt" = "slaDueAt" - interval '46 days' WHERE id = $1`, [id]);
  const started = await record(id);
  assert.equal(started.status, "IN_PROGRESS");
  const next = "Provider deletion now blocked by a different obligation.";
  assert.equal(await send(app, next), id);
  const updated = await record(id);
  assert.deepEqual(updated, { ...started, updatedAt: updated.updatedAt, message: next });
  assert.equal(await overdue(), 3);
  await actor(retry, "other");
  const other = await send(retry, first);
  assert.notEqual(other, id);
  assert.equal((await record(other)).userId, "other");
  const exported = (await app.query("SELECT id FROM public.grainline_support_request_owner_export()")).rows;
  assert.deepEqual(exported.map(row => row.id).sort(), [original.id, pending.id, id].sort());
  assert.equal(await transition("CLOSED"), "missing_closure_evidence");
  await transition("CLOSED", "Confirmed the existing obligations cleared and completed the manual review.");
  const closed = await record(id);
  assert.equal(closed.status, "CLOSED");
  assert.notEqual(await send(app, first), id);
  assert.deepEqual(await record(id), closed);
  assert.equal(await overdue(), 2);
  assert.deepEqual(await record(original.id), original);
  assert.deepEqual(await record(pending.id), pending);
  console.log("Candidate passed: unchanged authority, independent requests, concurrent retries, deadlines, closure and export.");

  // Use the actual TS transaction helpers and readers through a separate runtime pool.
  const db = { prisma };
  const context = loadWithStubs("src/lib/dbUserContext.ts", {
    "@/lib/db": db, "@/lib/dbUserContextState": loadWithStubs("src/lib/dbUserContextState.ts"),
  });
  const support = loadWithStubs("src/lib/supportRequestAccess.ts", {
    "@/lib/db": db, "@/lib/dbUserContext": context,
  });
  const { supportDeadlinesForRequest } = loadWithStubs("src/lib/adminQueueCounts.ts", {
    "@/lib/supportRequestAccess": support,
  });
  const { deferProviderDeletedUserAccount } = loadWithStubs("src/lib/userAccountDeletionAccess.ts");
  const { pauseSellerForAccountDeletion } = loadWithStubs("src/lib/sellerAccountDeletionPrivateAccess.ts");
  const provider = await context.withDbUserContext("owner", async tx => {
    await deferProviderDeletedUserAccount(tx, { clerkId: "clerk_owner", expectedUserId: "owner" });
    await pauseSellerForAccountDeletion(tx, { userId: "owner" });
    return support.upsertProviderDeletionSupportRequest(tx, next);
  });
  await assert.rejects(supportDeadlinesForRequest("owner"), /42501|staff context is invalid/);
  assert.deepEqual(await supportDeadlinesForRequest("staff"), { active: 4, overdue: 2 });
  const list = await support.readSupportRequestStaffState("staff", 1, 50, 20);
  assert.deepEqual(list.active.slice(0, 2).map(row => row.id).sort(), [original.id, pending.id].sort());
  assert.equal(list.active.find(row => row.id === provider).message, next);
  const mine = await support.exportOwnerSupportRequests("owner");
  assert.equal(mine.length, 4);
  assert.equal(mine.find(row => row.id === original.id).message, original.message);
  assert.ok(mine.every(row => row.id !== other));
  const untouched = await record(other);
  await context.withDbUserContext("owner", tx =>
    support.redactSupportRequestsForAccountDeletion(tx, ["owner@example.test"], ["owner@example.test"]));
  for (const row of mine) {
    const redacted = await record(row.id);
    assert.equal(redacted.userId, null);
    assert.equal(redacted.message, "[Support request removed after account deletion]");
    assert.equal(redacted.status, row.status);
    assert.equal(new Date(redacted.slaDueAt + "Z").getTime(), row.slaDueAt.getTime());
  }
  assert.deepEqual(await record(other), untouched);
  // At both Unicode boundaries compare the real request reader, runtime
  // writer and staff transition. Keep these out of the queue count fixtures.
  for (const size of [10, 4000]) {
    const message = "📦".repeat(size);
    const input = normalizeSupportRequest("data_request", { email: "other@example.test", topic: "access", message });
    assert.ok(input.ok);
    const { id } = await support.submitSupportRequest(input.request, size === 10 ? null : "other");
    const evidence = "📦".repeat(size === 10 ? 40 : 4000);
    const normalized = normalizeSupportRequestClosureEvidence(evidence);
    assert.ok(normalized.ok);
    const close = closureEvidence => support.transitionSupportRequest({
      actorUserId: "staff", requestId: id, status: "CLOSED", closureEvidence,
    });
    assert.equal(await close("📦".repeat(39)), "missing_closure_evidence");
    assert.equal(await close(normalized.evidence), "updated");
    const saved = await record(id);
    assert.equal(saved.message, message);
    assert.equal(saved.closureEvidence, evidence);
    assert.equal(saved.closureEvidenceById, "staff");
  }
  console.log("Prisma stored complete support messages and staff evidence at both Unicode limits");
  console.log("Prisma passed: provider transaction, actor checks, deadline counts, staff queue, export and redaction.");
} finally {
  await prisma.$disconnect();
  await Promise.all([app, retry, staff, owner].map(db => db.end()));
}
