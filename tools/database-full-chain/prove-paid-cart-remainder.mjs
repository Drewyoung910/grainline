// Disposable PostgreSQL 17 after apply-ci-chain.mjs. Mark the fresh grainline_ci
// database with COMMENT ON DATABASE grainline_ci IS 'paid-cart-remainder-ffc3bf021'.
// This proof consumes the lab. No live Stripe calls.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { loadWithStubs } from "../../tests/helpers/load-with-stubs.mjs";

import { assertDisposablePostgresTarget } from "./postgres/adapter.mjs";
import { seedSellerProfilePrivateFixture } from "./scenarios/seller-profile-private-fixture.mjs";
import { seedBlockedPair } from "./scenarios/paid-checkout-block-race.mjs";
import { auditLiveDatabase, deriveGrantInventory } from "../../scripts/audit-runtime-db-grants.mjs";

const { lockOwnerCart, lockOwnerCartItem } = loadWithStubs("src/lib/cartOwnerAccess.ts");
let prisma;
async function waitForLock(pid, blocker) {
  for (let n = 0; n < 100; n++) {
    if ((await owner.query("SELECT $1::int=ANY(pg_blocking_pids($2)) AS waiting", [blocker, pid])).rows[0].waiting) return true;
    await delay(20);
  }
  return false;
}

const target = assertDisposablePostgresTarget(process.env.DATABASE_FULL_CHAIN_PROOF_DATABASE_URL,
  undefined, { expectedMajor: "17" });
assert.equal(target.host, "127.0.0.1:55437");
assert.equal(target.search, "?sslmode=disable");
const owner = new pg.Client({ connectionString: target.href });
const clients = [owner];
const grantCheck = async () => {
  const issues = await auditLiveDatabase({ client: owner, inventory: deriveGrantInventory(),
    runtimeRole: "grainline_app_runtime", migrationRole: "ci", staffReadStage: "order-user-combined" });
  assert.deepEqual(issues, []);
};
const permissions = async () => (await owner.query(`SELECT oid, proacl, proowner, prosecdef, proconfig
  FROM pg_proc WHERE proname='grainline_stripe_checkout_order_create'`)).rows;
async function runtime() {
  const client = new pg.Client({ connectionString: target.href });
  clients.push(client);
  await client.connect();
  await client.query("SET statement_timeout='10s'");
  const identity = (await client.query("SELECT current_user, session_user, rolbypassrls, rolsuper FROM pg_roles WHERE rolname=current_user")).rows[0];
  assert.deepEqual(identity, { current_user: target.username, session_user: target.username, rolbypassrls: false, rolsuper: false });
  return client;
}

try {
  await owner.connect();
  const lab = (await owner.query(`SELECT current_user, current_setting('server_version') AS version,
    shobj_description(oid, 'pg_database') AS marker FROM pg_database WHERE datname=current_database()`)).rows[0];
  assert.equal(lab.current_user, "ci");
  assert.equal(lab.marker, "paid-cart-remainder-ffc3bf021");
  assertDisposablePostgresTarget(target, lab.version, { expectedMajor: "17" });
  await grantCheck();
  const grants = await permissions();
  assert.equal(grants.length, 1);
  const patch = readFileSync("docs/rls-drafts/paid-cart-remainder.sql", "utf8");
  const body = async () => (await owner.query("SELECT prosrc FROM pg_proc WHERE oid=$1", [grants[0].oid])).rows[0].prosrc;
  const prior = await body();
  assert.match(patch, /COMMIT;\s*$/);
  await owner.query(patch.replace(/COMMIT;\s*$/, "ROLLBACK;"));
  assert.equal(await body(), prior);
  await owner.query(patch);
  const patched = await body();
  assert.notEqual(patched, prior);
  await assert.rejects(owner.query(patch), /predecessor differs/);
  await owner.query("ROLLBACK");
  assert.equal(await body(), patched);
  assert.deepEqual(await permissions(), grants);
  await grantCheck();
  console.log("Grant audit and unchanged writer identity passed");
  target.username = "grainline_app_runtime";
  target.password = randomUUID();
  await owner.query(`ALTER ROLE grainline_app_runtime PASSWORD '${target.password}'`);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.href }) });
  const pay = await runtime();
  const edit = await runtime();
  const seller = await seedSellerProfilePrivateFixture(owner, { suffix: "remainder" });
  for (const blocked of [false, true]) {
    const line = "line_" + blocked;
    const f = await seedBlockedPair(owner, seller, blocked ? "buyer_blocks_seller" : "seller_blocks_buyer", { cartItemId: line });
    if (!blocked) await owner.query('DELETE FROM "Block" WHERE "blockerId"=$1 AND "blockedId"=$2', [seller.userId, f.buyerId]);
    await edit.query("SELECT set_config('app.user_id', $1, false)", [f.buyerId]);
    await edit.query('INSERT INTO "Cart" (id,"userId","updatedAt") VALUES ($1,$1,now())', [f.buyerId]);
    await edit.query('INSERT INTO "CartItem" (id,"cartId","listingId",quantity,"priceCents") VALUES ($1,$2,$3,1,500)', [line, f.buyerId, f.listingId]);
    assert.equal((await pay.query('SELECT id FROM "CartItem" WHERE id=$1', [line])).rowCount, 0);
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('app.user_id', ${seller.userId}, true)`;
      assert.equal(await lockOwnerCartItem(f.buyerId, f.buyerId, line, tx), null);
      await tx.$queryRaw`SELECT set_config('app.user_id', ${f.buyerId}, true)`;
      assert.equal(await lockOwnerCartItem(seller.userId, f.buyerId, line, tx), null);
    });
    const create = () => pay.query("SELECT * FROM public.grainline_stripe_checkout_order_create($1,1,$2,$3,$4::timestamp,$5::jsonb)",
      [f.eventId, f.reservationId, f.sessionId, f.paidAt, JSON.stringify(f.provider)]);
    let created;
    const setBuyer = async tx => {
      await tx.$queryRaw`SELECT set_config('app.user_id', ${f.buyerId}, true)`;
      await lockOwnerCart(f.buyerId, f.buyerId, tx);
      return (await tx.$queryRaw`SELECT pg_backend_pid() AS pid`)[0].pid;
    };
    if (!blocked) {
      let pending;
      await prisma.$transaction(async tx => {
        const pid = await setBuyer(tx);
        const initial = await lockOwnerCartItem(f.buyerId, f.buyerId, line, tx);
        assert.equal(initial.quantity, 1);
        pending = create().then(r => r.rows[0], e => e);
        assert.ok(await waitForLock(pay.processID, pid), "payment must wait before the quantity write");
        assert.equal((await tx.cartItem.updateMany({ where: { id: line }, data: { quantity: 3 } })).count, 1);
      });
      created = await pending;
    } else {
      await edit.query('UPDATE "CartItem" SET quantity=3 WHERE id=$1', [line]);
      await pay.query("BEGIN");
      created = (await create()).rows[0];
      let ready;
      const started = new Promise(resolve => { ready = resolve; });
      const pending = prisma.$transaction(async tx => {
        ready(await setBuyer(tx));
        return lockOwnerCartItem(f.buyerId, f.buyerId, line, tx);
      });
      const pid = await Promise.race([started, pending.then(() => assert.fail("missing edit session"))]);
      const waited = await waitForLock(pid, pay.processID);
      await pay.query("COMMIT");
      assert.equal((await pending).quantity, 2);
      assert.ok(waited, "stale editor must wait for payment commit");
    }
    if (created instanceof Error) throw created;
    assert.equal(created.outcome, "created");
    assert.equal(Boolean(created.invalid_reason), blocked);
    assert.equal((await create()).rows[0].outcome, "replayed");
    const existing = async () => (await pay.query("SELECT outcome FROM public.grainline_stripe_checkout_order_existing($1,1,$2)", [f.eventId, f.sessionId])).rows[0].outcome;
    assert.equal(await existing(), blocked ? "retry" : "complete");
    if (blocked) {
      const claim = async () => (await pay.query("SELECT public.grainline_blocked_checkout_refund_claim_resume($1,1,$2,$3,650) AS claim", [f.eventId, f.sessionId, created.order_id])).rows[0].claim;
      const first = await claim();
      assert.equal(first.action, "claimed");
      assert.equal(await existing(), "retry");
      const second = await claim();
      assert.equal(second.action, "replay");
      assert.equal(first.claimId, second.claimId);
    }
    assert.deepEqual((await owner.query('SELECT quantity FROM "OrderItem" WHERE "orderId"=$1', [created.order_id])).rows, [{ quantity: 1 }]);
    assert.deepEqual((await edit.query('SELECT quantity FROM "CartItem" WHERE id=$1', [line])).rows, [{ quantity: 2 }]);
    console.log(blocked ? "Blocked checkout and refund claim replay passed" : "Paid checkout and replay passed");
  }
} finally {
  await prisma?.$disconnect();
  await Promise.allSettled(clients.map(client => client.end()));
}
