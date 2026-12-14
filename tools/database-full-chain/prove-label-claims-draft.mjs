// Run once after apply-ci-chain on an empty, marked PostgreSQL 17 lab.
// No Shippo or Stripe calls. Two independent app sessions use the real
// wrappers and Prisma SQL parameters on the same contested order.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { z } from "zod";
import * as responses from "../../src/lib/privateResponse.ts";
import * as http from "../../src/lib/httpStatus.ts";
import * as body from "../../src/lib/requestBody.ts";
import * as shipping from "../../src/lib/shippingQuoteState.ts";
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

async function seedOrder(orderId) {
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
}

async function checkPrice(other, orderId) {
  await seedOrder(orderId);
  await owner.query(`UPDATE public."Order" SET "buyerName"='Fixture', "shipToLine1"='1 Example',
    "shipToCity"='Dallas',"shipToState"='TX',"shipToPostalCode"='75001',"shipToCountry"='US' WHERE id=$1`, [orderId]);
  await owner.query(`UPDATE public."OrderItem" SET quantity=2,"priceCents"=5000,
    "listingSnapshot"='{"shippingPackageComplete":true,"shippingWeightGrams":9000,"shippingLengthCm":70,"shippingWidthCm":50,"shippingHeightCm":30}'
    WHERE "orderId"=$1`, [orderId]);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: app.href }) });
  try {
    const db = { prisma };
    let buys = 0;
    const { POST } = loadWithStubs("src/app/api/orders/[id]/label/route.ts", {
      zod: { z }, "@/lib/db": db, "@/lib/httpStatus": http, "@/lib/privateResponse": responses,
      "@/lib/requestBody": body, "@/lib/shippingQuoteState": shipping,
      "@/lib/orderLabelAuthority": loadWithStubs("src/lib/orderLabelAuthority.ts", { ...imports, "@/lib/db": db }),
      "@clerk/nextjs/server": { auth: () => ({ userId: "maker" }) },
      "@/lib/ensureUser": { ensureUserByClerkId: () => ({ id: "maker" }), isAccountAccessError: () => false },
      "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
      "@/lib/serverErrorLogger": { logServerError: error => { throw error; } },
      "@/lib/shippo": {
        shippoRequest: () => { buys++; throw new Error("No purchases in this proof"); },
        normalizeShippoRateCurrency: value => value.toLowerCase(),
        shippoRatesMultiPiece: ({ parcels }) => {
          assert.deepEqual(parcels, [{ weight: { value: 18000, unit: "g" }, length: "70", width: "50", height: "30" }]);
          return { shipmentId: "first", rates: [
            { objectId: "same", amount: 6100, currency: "USD", provider: "UPS", servicelevel_name: "Ground" },
          ] };
        },
      },
    });
    const post = data => POST(new Request("https://example.test/label", {
      method: "POST", body: JSON.stringify(data),
    }), { params: Promise.resolve({ id: orderId }) });
    const response = await post({});
    assert.equal(response.status, 202, await response.clone().text());
    const quote = await response.json();
    assert.equal(quote.parcel.weightGrams, 18000);
    assert.equal(quote.parcel.source, "CHECKOUT_SNAPSHOT");
    const input = { actorUserId: "maker", orderId };
    const changed = await labels.replaceSellerLabelQuote({ ...input, shipmentId: "other", rates: [
      { ...quote.rates[0], amountCents: 27000 },
    ] }, other);
    assert.equal(changed.outcome, "changed");
    const stale = await post({ rateObjectId: "same", expectedAmountCents: quote.rates[0].amountCents });
    assert.equal(stale.status, 409, await stale.text());
    assert.equal(buys, 0);
    const row = (await owner.query(`SELECT "labelClaimStatus","labelClaimGeneration","shippoRateObjectId",
      "shippingAmountCents" FROM public."Order" WHERE id=$1`, [orderId])).rows[0];
    assert.deepEqual(row, { labelClaimStatus: null, labelClaimGeneration: "0",
      shippoRateObjectId: "rate-old", shippingAmountCents: 900 });
    assert.equal((await post({})).status, 202);
    console.log("PG17 price rollback and immediate re-quote passed", orderId);
  } finally {
    await prisma.$disconnect();
  }
}

async function race(first, second, labelFirst) {
  const orderId = labelFirst ? "label-first" : "manual-first";
  const input = { actorUserId: "maker", orderId };
  await seedOrder(orderId);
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
  await owner.query(`UPDATE public."SellerProfilePrivate" SET "shipFromLine1"='1 Origin',
    "shipFromCity"='Austin',"shipFromState"='TX',"shipFromPostal"='78701',
    "shipFromCountry"='US',"shipFromPhone"='+15125550123' WHERE "sellerProfileId"='shop'`);
  await checkPrice(b, "price-current");
  await owner.query(readFileSync("docs/rls-drafts/order-manual-tracking-label-claims.sql", "utf8"));
  await checkPrice(b, "price-draft");
  await race(a, b, true);
  await race(b, a, false);
  console.log("PG17 label claims passed with both lock orders and separate runtime sessions");
} finally {
  await Promise.all([...connections, owner].map(db => db.end()));
}
