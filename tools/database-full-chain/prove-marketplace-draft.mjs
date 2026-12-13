// Run manually on an expendable PG17 instance after the standard chain, then
// destroy it. This draft must never be part of the normal migration sequence.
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
const signature = "public.grainline_staff_marketplace_summary(text)";
const sql = "SELECT * FROM public.grainline_staff_marketplace_summary($1)";
const staffUrl = new URL(url);
const appUrl = new URL(url);
staffUrl.username = "grainline_staff_read_runtime";
appUrl.username = "grainline_app_runtime";
staffUrl.password = randomUUID();
appUrl.password = randomUUID();
const staff = new pg.Client({ connectionString: staffUrl.href });
const app = new pg.Client({ connectionString: appUrl.href });
const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: staffUrl.href }) });
await owner.connect();
try {
  const [info] = (await owner.query(`SELECT current_user, current_database(),
    current_setting('server_version') AS version, to_regprocedure($1) AS existing`,
  [signature])).rows;
  assert.equal(info.current_user, "ci");
  assert.equal(info.current_database, "grainline_ci");
  assertDisposablePostgresTarget(url.href, info.version, { expectedMajor: "17" });
  assert.equal(info.existing, null);
  // An explicit marker generated at container creation prevents reuse of a developer DB.
  assert.equal((await owner.query("SHOW grainline.disposable_lab")).rows[0]["grainline.disposable_lab"],
    "marketplace_proof");
  assert.equal((await owner.query('SELECT count(*) AS n FROM public."SellerProfile"')).rows[0].n,
    "0", "Apply migrations only, without the separate full-chain test fixtures");
  await owner.query(`ALTER ROLE grainline_staff_read_runtime LOGIN PASSWORD '${staffUrl.password}';
    ALTER ROLE grainline_app_runtime LOGIN PASSWORD '${appUrl.password}'`);
  await owner.query(readFileSync("docs/rls-drafts/admin-marketplace-summary.sql", "utf8"));
  await staff.connect();
  await app.connect();
  for (const [conn, role, allowed] of [[app, appUrl.username, false], [staff, staffUrl.username, true]]) {
    const [row] = (await conn.query(`SELECT session_user, has_function_privilege($1,'EXECUTE') AS permitted,
      has_table_privilege('public."SellerProfile"', 'SELECT') AS direct`,
    [signature])).rows;
    assert.deepEqual(row, { session_user: role, permitted: allowed, direct: false });
  }
  await owner.query(`
    BEGIN;
    SET LOCAL TIME ZONE 'UTC';
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"deletedAt","createdAt","updatedAt")
      SELECT label,label,label||'@example.test','Proof',kind::public."Role",label='mx_banned',
        CASE WHEN label='mx_deleted' THEN now() END,now(),now()
      FROM (VALUES ('mx_admin','ADMIN'),('mx_employee','EMPLOYEE'),('mx_buyer','USER'),
                   ('mx_banned','ADMIN'),('mx_deleted','ADMIN')) v(label,kind);
    CREATE TEMP TABLE sample AS
      SELECT 'mx_'||w||'_'||i AS k, w, i,
        date_trunc('week',now() AT TIME ZONE 'UTC') - w*interval '7 days' + interval '4 hours' AS started,
        paid
      FROM (VALUES (1,22,11),(6,20,10),(7,19,10),(8,21,9),(9,9,3),(12,23,12),(13,25,12))
          v(w,size,paid) CROSS JOIN LATERAL generate_series(1,size) i;
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
      SELECT k,k,k||'@example.test','Maker','USER',false,started,started FROM sample;
    INSERT INTO public."SellerProfile" (id,"userId","ownerAccountActive","displayName",
      "displayNameNormalized","createdAt","updatedAt","chargesEnabled","stripeAccountSupported","vacationMode")
      SELECT k,k,true,k,k,started,started,true,true,false FROM sample;
    INSERT INTO public."Listing" (id,"sellerId",title,description,"priceCents",currency,status,
      "listingType","stockQuantity","isPrivate","createdAt","updatedAt")
      SELECT k,k,'Proof','Example',1000,'usd','ACTIVE','IN_STOCK',5,false,started,started FROM sample;
    INSERT INTO public."Order" (id,"buyerId","sellerProfileId","createdAt","paidAt","stripeSessionId",
      currency,"chargedTotalCents","itemsSubtotalCents","shippingAmountCents","taxAmountCents",
      "fulfillmentMethod","fulfillmentStatus")
      SELECT k||'_'||attempt,'mx_buyer',k,started,
        CASE WHEN i <= paid THEN started + (attempt-1) * interval '1 day'
          WHEN i = paid + 1 THEN started + interval '30 days' END,
        'cs_'||k||'_'||attempt,'usd',1200,1000,200,0,'SHIPPING','PENDING'
        FROM sample CROSS JOIN generate_series(1,2) attempt
        WHERE w > 1 OR i <= paid;
    INSERT INTO public."OrderItem" (id,"orderId","listingId","sellerProfileId",quantity,"priceCents","createdAt")
      SELECT o.id,o.id,s.k,s.k,1,1000,s.started FROM sample s JOIN public."Order" o ON o."sellerProfileId"=s.k;
    COMMIT;`);
  await assert.rejects(app.query(sql, ["mx_admin"]), { code: "42501" });
  await assert.rejects(owner.query(sql, ["mx_admin"]), { code: "42501" });
  for (const actor of [null, "", "mx_deleted", "mx_employee", "mx_banned", "mx_buyer", "mx_missing"]) {
    await assert.rejects(staff.query(sql, [actor]), { code: "42501" });
  }
  await staff.query("SET TIME ZONE 'America/Los_Angeles'");
  const rows = (await staff.query(sql, ["mx_admin"])).rows;
  assert.equal(rows.length, 12);
  const at = (week) => {
    const { mature, shops_started, paid_in_30_days } = rows[week-1];
    return [mature, shops_started, paid_in_30_days];
  };
  assert.deepEqual(at(1), [false,22,null]);
  assert.deepEqual(at(6), [true,20,10]);
  assert.deepEqual(at(7), [true,19,null]);
  assert.deepEqual(at(8), [true,21,null]);
  assert.deepEqual(at(9), [true,null,null]);
  assert.deepEqual(at(12), [true,23,12]);
  process.env.ADMIN_MARKETPLACE_COHORT_ENABLED = "true";
  const { readShopCohorts } = loadWithStubs("src/lib/adminMarketplaceSummary.ts", {
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => client },
  });
  assert.deepEqual(await readShopCohorts("mx_admin"), { state: "available", rows });
  assert.deepEqual(await readShopCohorts("mx_buyer"), { state: "unavailable" });
  console.log("PG17 marketplace draft passed: session and role isolation, UTC, mature weeks, duplicate and late payments, both suppressed groups, real Prisma read");
} finally {
  await Promise.allSettled([client.$disconnect(), staff.end(), app.end(), owner.end()]);
}
