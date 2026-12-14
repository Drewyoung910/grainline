// Run once after apply-ci-chain on an empty, marked PostgreSQL 17 lab.
// No Shippo or Stripe calls. Two independent app sessions use the real
// wrappers and Prisma SQL parameters on the same contested order.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { Prisma } from "@prisma/client";
import pg from "pg";
import { assertDisposablePostgresTarget } from "./postgres/adapter.mjs";
import { loadWithStubs } from "../../tests/helpers/load-with-stubs.mjs";
import * as context from "../../src/lib/dbUserContextState.ts";
import * as money from "../../src/lib/money.ts";
import * as length from "../../src/lib/textLength.ts";

const target = assertDisposablePostgresTarget(process.env.DATABASE_FULL_CHAIN_PROOF_DATABASE_URL,
  undefined, { expectedMajor: "17" });
assert.equal(target.host, "127.0.0.1:55191");
assert.equal(target.search, "?sslmode=disable");
const owner = new pg.Client({ connectionString: target.href });
const app = new URL(target);
app.username = "grainline_app_runtime";
app.password = randomUUID();
const imports = { "@prisma/client": { Prisma }, "@/lib/dbUserContextState": context,
  "@/lib/money": money, "@/lib/textLength": length };
const labels = loadWithStubs("src/lib/orderLabelAuthority.ts", imports);
const manual = loadWithStubs("src/lib/orderFulfillmentAuthority.ts", imports);
const connections = [];
async function connect() {
  const db = new pg.Client({ connectionString: app.href, statement_timeout: 10000 });
  await db.connect();
  connections.push(db);
  const [info] = (await db.query(`SELECT session_user,
    has_table_privilege(current_user,'public."Order"','SELECT') AS reads,
    has_table_privilege(current_user,'public."Order"','UPDATE') AS writes`)).rows;
  assert.deepEqual(info, { session_user: app.username, reads: false, writes: false });
  return { db, $queryRaw: async query => (await db.query(query.text, query.values)).rows };
}

async function race(first, second, labelFirst) {
  const orderId = labelFirst ? "label-first" : "manual-first";
  const input = { actorUserId: "maker", orderId };
  await owner.query("BEGIN");
  await owner.query(`INSERT INTO public."Order" (id,"buyerId","sellerProfileId","createdAt","paidAt",
    "stripeSessionId","stripeChargeId",currency,"chargedTotalCents","itemsSubtotalCents",
    "shippingAmountCents","quotedShippingAmountCents","shippoRateObjectId","taxAmountCents",
    "fulfillmentMethod","fulfillmentStatus") VALUES
    ($1,'buyer','shop',now(),now(),'cs_'||$1,'ch_'||$1,'usd',10900,10000,900,900,'rate-old',0,'SHIPPING','PENDING')`, [orderId]);
  await owner.query(`INSERT INTO public."OrderItem"
    (id,"orderId","listingId","sellerProfileId",quantity,"priceCents","createdAt")
    VALUES ($1,$1,'piece','shop',1,10000,now())`, [orderId]);
  await owner.query("COMMIT");
  const quote = await labels.replaceSellerLabelQuote({ ...input, shipmentId: orderId, rates: [
    { objectId: "rate-1", amountCents: 725, currency: "usd", carrier: "UPS", service: "Ground", label: "UPS Ground" },
  ] }, first);
  assert.equal(quote.outcome, "changed");
  const missing = await first.db.query(`SELECT public.grainline_order_seller_label_claim('maker',$1,NULL) AS result`, [orderId]);
  assert.equal(missing.rows[0].result.reason, "rate_required");
  const buy = client => labels.claimSellerLabelPurchase({ ...input, rateObjectId: "rate-1" }, client);
  const ship = client => manual.transitionSellerOrderFulfillment({ ...input,
    action: "shipped", trackingCarrier: "USPS", trackingNumber: "MANUAL123" }, client);
  await first.db.query("BEGIN");
  const winner = await (labelFirst ? buy : ship)(first);
  assert.equal(winner.outcome, labelFirst ? "claimed" : "changed");
  if (labelFirst) assert.equal(winner.amountCents, 725);
  const waiting = (labelFirst ? ship : buy)(second).catch(error => ({ error }));
  try {
    let blocked = false;
    for (let i = 0; i < 100 && !blocked; i++) {
      blocked = (await owner.query("SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked",
        [first.db.processID, second.db.processID])).rows[0].blocked;
      if (!blocked) await delay(20);
    }
    assert.ok(blocked, "second operation must actually wait on first");
    await first.db.query("COMMIT");
  } catch (error) {
    await first.db.query("ROLLBACK");
    await waiting;
    throw error;
  }
  const result = await waiting;
  if (result.error) throw result.error;
  assert.deepEqual(result, { outcome: "conflict", reason: labelFirst ? "label_claim_active" : "state_changed" });
  const row = (await owner.query(`SELECT "labelClaimStatus","trackingNumber","fulfillmentStatus","shippingAmountCents"
    FROM public."Order" WHERE id=$1`, [orderId])).rows[0];
  assert.deepEqual(row, { labelClaimStatus: labelFirst ? "PROVIDER_PENDING" : null,
    trackingNumber: labelFirst ? null : "MANUAL123", fulfillmentStatus: labelFirst ? "PENDING" : "SHIPPED",
    shippingAmountCents: 900 });
}

await owner.connect();
try {
  const [info] = (await owner.query(`SELECT current_user,current_database() AS db,
    current_setting('server_version') AS version, current_setting('grainline.disposable_lab',true) AS marker,
    EXISTS (SELECT FROM public."User") AS populated`)).rows;
  assertDisposablePostgresTarget(target.href, info.version, { expectedMajor: "17" });
  assert.equal(info.current_user, "ci");
  assert.equal(info.db, "grainline_ci");
  assert.equal(info.marker, "label_claims");
  assert.equal(info.populated, false);
  await owner.query(readFileSync("docs/rls-drafts/order-manual-tracking-label-claims.sql", "utf8"));
  await owner.query(`ALTER ROLE grainline_app_runtime LOGIN PASSWORD '${app.password}';
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
      SELECT k,k,k||'@example.test','Fixture','USER',false,now(),now() FROM (VALUES ('buyer'),('maker')) s(k);
    INSERT INTO public."SellerProfile" (id,"userId","displayName","displayNameNormalized","createdAt","updatedAt")
      VALUES ('shop','maker','Maker','maker',now(),now());
    INSERT INTO public."SellerProfilePrivate" ("sellerProfileId","updatedAt")
      VALUES ('shop',now()) ON CONFLICT DO NOTHING;
    INSERT INTO public."Listing" (id,"sellerId",title,description,"priceCents",currency,status,
      "listingType","stockQuantity","isPrivate","createdAt","updatedAt")
      VALUES ('piece','shop','Test','Fixture',10000,'usd','ACTIVE','IN_STOCK',1,false,now(),now())`);
  const a = await connect();
  const b = await connect();
  await race(a, b, true);
  await race(b, a, false);
  console.log("PG17 label claims passed with both lock orders and separate runtime sessions");
} finally {
  await Promise.all([...connections, owner].map(db => db.end()));
}
