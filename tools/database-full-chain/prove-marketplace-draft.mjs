// Run manually on an expendable PG17 instance after the standard chain, then
// destroy it. This draft must never be part of the normal migration sequence.
import assert from "node:assert/strict";
import * as analyticsState from "../../src/lib/orderSellerAnalyticsState.ts";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { checkoutShippingPackageSnapshot } from "../../src/lib/orderItemSnapshot.ts";
import { calculateCheckoutAmounts } from "../../src/lib/checkoutAmounts.ts";
import { resolveListingVariantSelection } from "../../src/lib/listingVariants.ts";
import { resolveSellerCheckoutShippingPolicy } from "../../src/lib/shippingQuoteState.ts";
import { Prisma, PrismaClient } from "@prisma/client";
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
const publicClient = new PrismaClient({ adapter: new PrismaPg({ connectionString: appUrl.href }) });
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
  process.env.ADMIN_MARKETPLACE_COHORT_ENABLED = "true";
  const { readShopCohorts } = loadWithStubs("src/lib/adminMarketplaceSummary.ts", {
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => client },
  });

  for (const [conn, role, allowed] of [[app, appUrl.username, false], [staff, staffUrl.username, true]]) {
    const [row] = (await conn.query(`SELECT session_user, has_function_privilege($1,'EXECUTE') AS permitted,
      has_table_privilege('public."SellerProfile"', 'SELECT') AS direct`,
    [signature])).rows;
    assert.deepEqual(row, { session_user: role, permitted: allowed, direct: false });
    await assert.rejects(conn.query('SELECT "orderId" FROM public."CaseOpenApplication" LIMIT 0'), { code: "42501" });
    for (const table of ["CommissionRequest", "CommissionInterest"]) {
      await assert.rejects(conn.query(`SELECT id FROM public."${table}" LIMIT 0`), { code: "42501" });
    }
  }
  {
    // Exercise the fixed periods before unrelated order fixtures can enter
    // either denominator. Makers and buyers predate the registration windows.
    await owner.query(`
      BEGIN;
      CREATE TEMP TABLE periods AS
        SELECT date_bin(interval '28 days', now() AT TIME ZONE 'UTC', timestamp '1970-01-05') AS finish;
      INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
        SELECT k,k,k||'@example.test','Proof',CASE WHEN i=0 THEN 'ADMIN'::public."Role" ELSE 'USER' END,
          false,now() - interval '180 days',now()
        FROM generate_series(0,82) i CROSS JOIN LATERAL (SELECT 'period_'||i AS k) label;
      INSERT INTO public."SellerProfile" (id,"userId","ownerAccountActive","displayName",
        "displayNameNormalized","createdAt","updatedAt","chargesEnabled","stripeAccountSupported","vacationMode")
        SELECT id,id,true,id,id,"createdAt",now(),true,true,false FROM public."User" WHERE id LIKE 'period!_%' ESCAPE '!';
      INSERT INTO public."Listing" (id,"sellerId",title,description,"priceCents",currency,status,
        "listingType","stockQuantity","isPrivate","createdAt","updatedAt")
        SELECT id,id,'Proof','Sample',1000,'usd','DRAFT','IN_STOCK',5,false,"createdAt",now()
        FROM public."SellerProfile";
      INSERT INTO public."Order" (id,"buyerId","sellerProfileId","createdAt","paidAt","stripeSessionId",
        currency,"chargedTotalCents","itemsSubtotalCents","shippingAmountCents","taxAmountCents",
        "fulfillmentMethod","fulfillmentStatus")
        SELECT k,'period_'||(i+41),'period_'||i,paid,paid,'cs_'||k,'usd',1200,1000,200,0,'SHIPPING','PENDING'
        FROM periods CROSS JOIN generate_series(1,41) i CROSS JOIN generate_series(0,4) n
        CROSS JOIN LATERAL (SELECT 'period_'||i||'_'||n AS k,finish +
          CASE WHEN n=0 AND i<=20 THEN interval '-56 days'
               WHEN n=0 AND i<=40 THEN interval '-84 days'
               WHEN n=0 THEN interval '-84 days' - interval '1 millisecond'
               WHEN n=1 THEN interval '-28 days'
               WHEN n=2 THEN interval '-1 millisecond'
               WHEN n=3 THEN interval '0'
               ELSE interval '-70 days' END AS paid) d
        WHERE n IN (0,3) OR (n=4 AND i<=20) OR (n IN (1,2) AND (i<=10 OR i BETWEEN 21 AND 30 OR i=41));
      INSERT INTO public."OrderItem" (id,"orderId","listingId","sellerProfileId",quantity,"priceCents","createdAt")
        SELECT id,id,"sellerProfileId","sellerProfileId",1,1000,"createdAt" FROM public."Order";
      COMMIT;
    `);
    const end = (await owner.query("SELECT to_char(finish - interval '7 days','YYYY-MM-DD') AS week FROM periods")).rows[0].week;
    const latestSales = async () => {
      const weeks = (await staff.query(sql, ["period_0"])).rows;
      assert.ok(weeks.every(w => w.week_start === end || w.shop_sales === null));
      return weeks.find(w => w.week_start === end).shop_sales;
    };
    const latestBuyers = async () => {
      const weeks = (await staff.query(sql, ["period_0"])).rows;
      assert.ok(weeks.every(w => w.week_start === end || w.buyer_purchases === null));
      return weeks.find(w => w.week_start === end).buyer_purchases;
    };
    const buyers = { bought: 10, quiet: 10 };
    const both = { continued: buyers, returned: buyers };
    assert.deepEqual(await latestBuyers(), both);
    const pair = { sold: 10, quiet: 10 };
    const complete = { continued: pair, returned: pair };
    assert.deepEqual(await latestSales(), complete);
    const observedSales = await readShopCohorts("period_0");
    assert.equal(observedSales.state, "available");
    assert.deepEqual(observedSales.rows.filter(w => w.shop_sales).map(w => w.shop_sales), [complete]);
    assert.ok(!JSON.stringify(observedSales).includes("period_"));
    assert.deepEqual(observedSales.rows.filter(w => w.buyer_purchases).map(w => w.buyer_purchases), [both]);
    // Move one of the two latest orders to a quiet buyer. That gives eleven continuing
    // buyers but only nine quiet ones. The shop counts do not change.
    await owner.query(`UPDATE public."Order" SET "buyerId"='period_52' WHERE id='period_1_2'`);
    assert.deepEqual(await latestBuyers(), { returned: buyers });
    assert.deepEqual(await latestSales(), complete);
    await owner.query(`UPDATE public."Order" SET "buyerId"='period_42' WHERE id='period_1_2'`);
    // A later refund does not erase an observed payment.
    await owner.query(`UPDATE public."Order" SET "sellerRefundId"='re_periodfirst' WHERE id='period_1_0'`);
    assert.deepEqual(await latestBuyers(), both);
    const periodChange = async (change, undo, expected, expectedBuyers) => {
      await owner.query(change);
      assert.deepEqual(await latestSales(), expected);
      assert.deepEqual(await latestBuyers(), expectedBuyers);
      await owner.query(undo);
      assert.deepEqual(await latestBuyers(), both);
      assert.deepEqual(await latestSales(), complete);
    };
    await periodChange(`UPDATE public."Order" SET "buyerId"='period_43' WHERE id IN ('period_1_1','period_1_2')`,
      `UPDATE public."Order" SET "buyerId"='period_42' WHERE id IN ('period_1_1','period_1_2')`, { returned: pair }, { returned: buyers });
    // Buyer 43 still paid in the oldest and latest periods, so now returns after a gap.
    await periodChange(`UPDATE public."Order" SET "buyerId"='period_42' WHERE id='period_2_0'`,
      `UPDATE public."Order" SET "buyerId"='period_43' WHERE id='period_2_0'`, { returned: pair },
      { returned: { bought: 11, quiet: 10 } });
    await periodChange(`UPDATE public."Order" SET "buyerDataPurgedAt"=now() WHERE id='period_40_0'`,
      `UPDATE public."Order" SET "buyerDataPurgedAt"=NULL WHERE id='period_40_0'`, { continued: pair }, { continued: buyers });
    await periodChange(`UPDATE public."User" SET "deletedAt"=now() WHERE id IN ('period_1','period_62')`,
      `UPDATE public."User" SET "deletedAt"=NULL WHERE id IN ('period_1','period_62')`, null, null);
    await periodChange(`UPDATE public."Order" SET "chargedTotalCents"=NULL WHERE id IN ('period_21_1','period_21_2')`,
      `UPDATE public."Order" SET "chargedTotalCents"=1200 WHERE id IN ('period_21_1','period_21_2')`, { continued: pair }, { continued: buyers });
    // Two sales at shop 10: losing just one order still counts the shop once.
    await owner.query(`UPDATE public."Order" SET "buyerDataPurgedAt"=now() WHERE id='period_10_1'`);
    assert.deepEqual(await latestSales(), complete);
    await owner.query(`UPDATE public."Order" SET "buyerDataPurgedAt"=now() WHERE id LIKE 'period!_%' ESCAPE '!'`);
    assert.equal(await latestSales(), null);
    assert.equal(await latestBuyers(), null);
    console.log("Shop sale periods, repeated orders, independent buyers and withheld outcomes passed");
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
      FROM (VALUES (1,22,11),(6,30,10),(7,19,10),(8,21,9),(9,9,3),(11,30,20),(12,32,12),(13,25,12))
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
        CASE WHEN w=11 AND i <= paid THEN started +
          CASE WHEN attempt=2 THEN interval '29 days'
               WHEN i <= 10 THEN interval '7 days' - interval '1 millisecond'
               ELSE interval '7 days' END
          WHEN i <= paid THEN started + (attempt-1) * interval '1 day'
          WHEN w=6 AND i <= paid + 10 THEN started + interval '30 days'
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
  {
    await owner.query(readFileSync("docs/rls-drafts/admin-seller-milestones.sql", "utf8"));
    const read = "SELECT * FROM public.grainline_staff_seller_milestones($1,$2)";
    const args = ["mx_admin", "mx_6_1"];
    for (const conn of [owner, app]) await assert.rejects(conn.query(read, args), { code: "42501" });
    for (const actor of [null, "mx_employee", "mx_buyer", "mx_deleted", "mx_banned"]) {
      await assert.rejects(staff.query(read, [actor, args[1]]), { code: "42501" });
    }
    for (const target of ["mx_admin", "mx_buyer", "mx_missing", "period_0"]) {
      assert.deepEqual((await staff.query(read, [args[0], target])).rows, []);
    }
    const { sellerMilestones } = loadWithStubs("src/app/admin/users/milestones.ts", {
      "@clerk/nextjs/server": { auth: async () => ({ userId: "staff" }) },
      "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
      "@/lib/adminPageAccess": { requireAdminPageAccess: async () => ({ id: args[0] }) },
      "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => client },
    });
    process.env.ADMIN_SELLER_MILESTONES_ENABLED = "true";
    const expected = (await owner.query(`SELECT to_char(started,'YYYY-MM-DD') AS shop_started,
      to_char(started,'YYYY-MM-DD') AS listing_created,
      to_char(started + interval '1 day','YYYY-MM-DD') AS payment_recorded,
      NULL AS marked_shipped, NULL AS pickup_ready FROM sample WHERE k=$1`, [args[1]])).rows[0];
    assert.deepEqual(await sellerMilestones(args[1]), expected);
    assert.equal((await sellerMilestones("mx_6_30")).payment_recorded, null);
    await staff.query("SET TIME ZONE 'Pacific/Kiritimati'");
    assert.deepEqual((await staff.query(read, args)).rows, [expected]);
    await owner.query(`UPDATE public."Order" SET "shippedAt"="paidAt" WHERE id='mx_6_1_1';
      UPDATE public."Order" SET "fulfillmentMethod"='PICKUP', "pickupReadyAt"="paidAt",
        "shippingAmountCents"=0, "chargedTotalCents"=1000 WHERE id='mx_6_1_2'`);
    assert.deepEqual(await sellerMilestones(args[1]), { ...expected,
      marked_shipped: expected.shop_started, pickup_ready: expected.payment_recorded });
    await owner.query(`UPDATE public."Order" SET "shippedAt"=NULL WHERE id='mx_6_1_1';
      UPDATE public."Order" SET "fulfillmentMethod"='SHIPPING', "pickupReadyAt"=NULL,
        "shippingAmountCents"=200, "chargedTotalCents"=1200 WHERE id='mx_6_1_2';
      UPDATE public."User" SET banned=true WHERE id='mx_6_1'`);
    assert.equal(await sellerMilestones(args[1]), null);
    await owner.query(`UPDATE public."User" SET banned=false, "deletedAt"=now() WHERE id='mx_6_1'`);
    assert.equal(await sellerMilestones(args[1]), null);
    await owner.query(`UPDATE public."User" SET "deletedAt"=NULL WHERE id='mx_6_1'`);
    await staff.query("SET TIME ZONE 'America/Los_Angeles'");
    delete process.env.ADMIN_SELLER_MILESTONES_ENABLED;
    console.log("Seller milestone staff role, UTC and Prisma date projection passed");
  }
  const settings = "SELECT current_setting('jit') AS jit, current_setting('plan_cache_mode') AS mode";
  const before = (await staff.query(settings)).rows;
  const rows = (await staff.query(sql, ["mx_admin"])).rows;
  assert.deepEqual((await staff.query(settings)).rows, before);
  assert.equal(rows.length, 12);
  const at = (week) => {
    const { mature, shops_started, paid_in_30_days } = rows[week-1];
    return [mature, shops_started, paid_in_30_days];
  };
  assert.deepEqual(at(1), [false,22,null]);
  assert.deepEqual(at(6), [true,30,10]);
  assert.deepEqual(at(7), [true,19,null]);
  assert.deepEqual(at(8), [true,21,null]);
  assert.deepEqual(at(9), [true,null,null]);
  assert.deepEqual(at(12), [true,32,12]);
  assert.ok(rows.every((row) => row.setup_now === null), "A single setup group stays private");
  // One repeat buyer across many sellers must not disclose a delivery cell.
  assert.ok(rows.every((row) => row.shipping_bands === null && row.reservation_outcomes === null));
  // No account totals for empty or tiny weeks. A staff session in a different
  // time zone still gets UTC dates, including the first and last millisecond.
  assert.deepEqual(rows.map(r => r.accounts_created), [22,null,null,null,null,30,19,21,null,null,30,32]);
  await owner.query(`
    INSERT INTO public."User" (id,"clerkId",email,role,banned,"deletedAt","createdAt","updatedAt")
      SELECT k,k,k||'@example.test',
        (CASE i WHEN 11 THEN 'EMPLOYEE' WHEN 12 THEN 'ADMIN' ELSE 'USER' END)::public."Role",
        i=9,CASE WHEN i=13 THEN now() END,
        date_trunc('week',now() AT TIME ZONE 'UTC') - interval '21 days' +
        CASE WHEN i=10 THEN interval '7 days' - interval '1 millisecond'
             WHEN i=14 THEN interval '7 days' ELSE interval '0' END,now()
      FROM generate_series(1,14) i CROSS JOIN LATERAL (SELECT 'acct_test_'||i AS k) n`);
  const accountWeek = async () => (await staff.query(sql, ["mx_admin"])).rows[2];
  assert.equal((await accountWeek()).accounts_created, 10);
  assert.equal((await accountWeek()).shops_started, null);
  await owner.query(`UPDATE public."User" SET "deletedAt"=now() WHERE id='acct_test_10'`);
  assert.equal((await accountWeek()).accounts_created, null);
  // A blank reference cannot turn the ninth shop into a reportable tenth.
  // A nonblank payment intent is enough even if the Session field is blank.
  const checkWeek = async (n) => (await staff.query(sql, ["mx_admin"])).rows[n - 1];
  assert.ok(rows.every(row => row.shop_opens === null));
  // Starts are at 04:00 UTC. Include midnight on days 1, 7, 8 and 30.
  // Exclude creation day, day 31, click-only counts and mismatched ownership.
  await owner.query(`
    INSERT INTO public."ListingViewDaily" (id,"listingId","sellerProfileId",date,views,clicks)
    SELECT 'opens_'||k,k,CASE WHEN i=24 THEN 'mx_6_25' ELSE k END,
      date_trunc('day',started) + interval '1 day' * CASE
        WHEN i<=5 THEN 1 WHEN i<=10 THEN 7 WHEN i<=15 THEN 8 WHEN i<=20 THEN 30
        WHEN i=21 THEN 0 WHEN i=22 THEN 31 ELSE 2 END,
      CASE WHEN i=23 THEN 0 ELSE 15 END,3
    FROM sample WHERE w IN (1,6) AND i<=24;
    INSERT INTO public."ListingViewDaily" (id,"listingId","sellerProfileId",date,views)
    SELECT 'repeat_'||k,k,k,date_trunc('day',started) + interval '9 days',100
    FROM sample WHERE w=6 AND i<=5`);
  const opens = async () => (await checkWeek(6)).shop_opens;
  assert.equal((await checkWeek(1)).shop_opens, null);
  assert.deepEqual(await opens(), { days7: 10, days30: 20 });
  // Only the seven-day window is complete for the cohort two weeks ago.
  await owner.query(`
    BEGIN;
    SET LOCAL TIME ZONE 'UTC';
    UPDATE public."SellerProfile" SET "createdAt"="createdAt" + interval '28 days'
      WHERE id IN (SELECT k FROM sample WHERE w=6);
    UPDATE public."ListingViewDaily" SET date=date + interval '28 days'
      WHERE "listingId" IN (SELECT k FROM sample WHERE w=6);
    COMMIT`);
  assert.deepEqual((await checkWeek(2)).shop_opens, { days7: 10, days30: null });
  await owner.query(`
    BEGIN;
    UPDATE public."SellerProfile" SET "createdAt"="createdAt" - interval '28 days'
      WHERE id IN (SELECT k FROM sample WHERE w=6);
    UPDATE public."ListingViewDaily" SET date=date - interval '28 days'
      WHERE "listingId" IN (SELECT k FROM sample WHERE w=6);
    COMMIT`);
  const change = (i, views) => owner.query(
    'UPDATE public."ListingViewDaily" SET views=$1 WHERE id=$2', [views, "opens_mx_6_" + i]);
  await change(20, 0);
  assert.deepEqual(await opens(), { days7: 10, days30: null }, "Nine new shops by subtraction");
  await change(20, 1);
  await change(1, 0);
  assert.deepEqual(await opens(), { days7: null, days30: 20 }, "Repeated later open remains");
  await change(1, 1);
  await change(23, 1);
  assert.deepEqual(await opens(), { days7: 11, days30: null }, "Nine without an open");
  await change(23, 0);
  console.log("Shop opens passed UTC, ownership, distinct-shop and suppression checks");
  await owner.query(`UPDATE public."Order" SET "stripeSessionId"=' ', "stripePaymentIntentId"='',
    "stripeChargeId"='  ' WHERE id='mx_6_10_1';
    UPDATE public."Order" SET "stripeSessionId"=NULL WHERE id='mx_6_10_2'`);
  assert.equal((await checkWeek(6)).paid_in_30_days, null, "No usable reference for the tenth shop");
  await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_mx_valid' WHERE id='mx_6_10_1'`);
  assert.equal((await checkWeek(6)).paid_in_30_days, 10);
  await owner.query(`UPDATE public."Order" SET "stripeSessionId"='cs_'||id,
    "stripePaymentIntentId"=NULL,"stripeChargeId"=NULL WHERE "sellerProfileId"='mx_6_10'`);
  // 10 paid just before day seven, 10 exactly at day seven and 10
  // had no qualifying payment. An order exactly at day 30 is too late.
  assert.deepEqual(at(11), [true,30,20]);
  assert.equal(rows[10].paid_in_7_days, 10);
  assert.ok(rows.every((row, i) => i === 10 || row.paid_in_7_days === null));
  // Move one shop across each boundary. No small difference may escape.
  for (const [shop, amount, expected] of [
    [10, "7 days", 20], [11, "1 day", 20], [21, "9 days", null],
  ]) {
    const id = "mx_11_" + shop + "_1";
    await owner.query(`UPDATE public."Order" SET "paidAt"="createdAt"+$1::interval WHERE id=$2`, [amount,id]);
    const changed = await checkWeek(11);
    assert.equal(changed.paid_in_30_days, expected);
    assert.equal(changed.paid_in_7_days, null);
    const original = shop === 10 ? "7 days -1 millisecond" : shop === 11 ? "7 days" : "30 days";
    await owner.query(`UPDATE public."Order" SET "paidAt"="createdAt"+$1::interval WHERE id=$2`, [original,id]);
    assert.equal((await checkWeek(11)).paid_in_7_days, 10);
  }
  // Week 6 has enough in all three groups but follow-up is incomplete.
  // Week 12 below has 12 early payers, 10 first sales in the next 30 days
  // and 10 still without a sale.
  // Duplicate orders must not count twice. A payment at exactly 60 days is too late.
  assert.ok(rows.every(row => row.first_paid_days_30_to_60 === null));
  await owner.query(`UPDATE public."Order" o SET "paidAt"=s.started + CASE
    WHEN i=12 THEN interval '41 days'
    WHEN i=13 THEN interval '30 days'
    WHEN i=22 THEN interval '60 days' - interval '1 millisecond'
    WHEN i=23 THEN interval '60 days'
    ELSE interval '38 days' END
    FROM sample s WHERE s.k=o."sellerProfileId" AND w=12 AND i BETWEEN 12 AND 23
      AND (i<>12 OR o.id='mx_12_12_2')`);
  const secondMonth = async () => {
    const row = await checkWeek(12);
    assert.equal(row.paid_in_30_days, 12);
    return row.first_paid_days_30_to_60;
  };
  assert.equal(await secondMonth(), 10);
  // Keep session keys unique while containing only whitespace.
  await owner.query(`UPDATE public."Order" SET "stripeSessionId"=repeat(' ', length(id)+right(id,1)::int)
    WHERE "sellerProfileId"='mx_12_22'`);
  assert.equal(await secondMonth(), null);
  await owner.query(`UPDATE public."Order" SET "stripeSessionId"='cs_'||id WHERE "sellerProfileId"='mx_12_22'`);
  assert.equal(await secondMonth(), 10);
  for (const [shop, offset, original] of [[22, "60 days", "60 days -1 millisecond"], [23, "35 days", "60 days"]]) {
    const update = delay => owner.query(`UPDATE public."Order" SET "paidAt"="createdAt"+$1::interval
      WHERE "sellerProfileId"=$2`, [delay, "mx_12_" + shop]);
    await update(offset);
    assert.equal(await secondMonth(), null);
    await update(original);
    assert.equal(await secondMonth(), 10);
  }
  // Nine early payers, ten later and thirteen waiting. Preserve the
  // first-month suppression even though the other two cells are large.
  // Commit the fixture before reading it through the distinct staff login.
  const shiftEarly = delay => owner.query(`UPDATE public."Order"
    SET "paidAt"="createdAt"+(right(id,1)::int-1+$1::int)*interval '1 day'
    WHERE "sellerProfileId" IN ('mx_12_1','mx_12_2','mx_12_3')`, [delay]);
  await shiftEarly(60);
  const smallEarly = await checkWeek(12);
  assert.equal(smallEarly.paid_in_30_days, null);
  assert.equal(smallEarly.first_paid_days_30_to_60, null);
  await shiftEarly(0);
  assert.equal(await secondMonth(), 10);
  // A second, mature week with no orders. Keep it independent of the sale sample.
  await owner.query(`
    BEGIN;
    SET LOCAL TIME ZONE 'UTC';
    CREATE TEMP TABLE setup_sample AS
      SELECT 'setup_' || n AS k, n, date_trunc('week',now() AT TIME ZONE 'UTC') - interval '70 days' AS started
      FROM generate_series(1,80) n;
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
      SELECT k,k,k||'@example.test','Maker','USER',false,started,started FROM setup_sample;
    INSERT INTO public."SellerProfile" (id,"userId","displayName","displayNameNormalized",
      "createdAt","updatedAt","chargesEnabled","allowLocalPickup","shippingFlatRateCents","acceptingNewOrders")
      SELECT k,k,k,k,started,started,n > 10,n BETWEEN 41 AND 50,
        CASE WHEN n >= 51 THEN 0 END,n <= 70 FROM setup_sample;
    UPDATE public."SellerProfilePrivate" p SET "stripeAccountId"='acct_'||s.k
      FROM setup_sample s WHERE p."sellerProfileId" = s.k AND s.n > 10;
    INSERT INTO public."Listing" (id,"sellerId",title,description,"priceCents",currency,status,
      "listingType","stockQuantity","isPrivate","createdAt","updatedAt")
      SELECT k,k,'Proof','Example',1000,'usd','ACTIVE','IN_STOCK',
        CASE WHEN n BETWEEN 21 AND 30 THEN 0 ELSE 1 END,n BETWEEN 11 AND 20,started,started
      FROM setup_sample;
    COMMIT;`);
  const snapshot = async () => (await staff.query(sql, ["mx_admin"])).rows[9];
  const breakdown = async () => (await snapshot()).setup_now;
  const initial = await snapshot();
  assert.equal(initial.shops_started, 80);
  assert.equal(initial.paid_in_30_days, null);
  const expected = { inventory: 10, listing: 10, payment: 10, delivery: 10, pickup: 10, shipping: 20 };
  assert.deepEqual(initial.setup_now, expected);
  // When one shop moves, hiding only the pickup count would leave nine
  // visible by subtraction. Keep an extra group out of this response.
  await owner.query('UPDATE public."SellerProfile" SET "allowLocalPickup"=false WHERE id=$1', ["setup_41"]);
  assert.deepEqual(await breakdown(), { inventory: 10, listing: 10, payment: 10, delivery: 11, shipping: 20 });
  await owner.query('UPDATE public."SellerProfile" SET "allowLocalPickup"=true WHERE id=$1', ["setup_41"]);
  assert.deepEqual(await breakdown(), expected);
  // Use the ordinary app connection for checkout, never the database owner.
  async function checkoutEligible(id) {
    return (await app.query(`SELECT 1 FROM public.grainline_seller_checkout_private_state(
      'mx_buyer', $1, NULL, $1)`, [id])).rowCount;
  }
  assert.equal(await checkoutEligible("setup_51"), 1);
  assert.equal(await checkoutEligible("setup_71"), 0);
  assert.equal(await checkoutEligible("setup_11"), 0);

  const withOwnerSetup = (await owner.query(
    "SELECT to_regprocedure('public.grainline_seller_owner_delivery_state(text)') IS NOT NULL AS present"
  )).rows[0].present;
  async function verifyShift(change, group, ready) {
    await owner.query(change);
    const counts = await breakdown();
    if (group === "shipping") assert.deepEqual(counts, expected);
    else {
      assert.equal(counts.shipping, 19, change);
      assert.equal(counts[group], 11, change);
    }
    if (withOwnerSetup && ready !== undefined) {
      await app.query("BEGIN");
      try {
        await app.query("SELECT set_config('app.user_id', 'setup_51', true)");
        const result = await app.query("SELECT * FROM public.grainline_seller_owner_delivery_state('setup_51')");
        assert.equal(result.rows[0]?.deliveryReady, ready, change);
      } finally {
        await app.query("ROLLBACK");
      }
    }
  }

  assert.equal(resolveSellerCheckoutShippingPolicy({
    useCalculatedShipping: false, flatRateCents: null, freeShippingOverCents: 100, itemsSubtotalCents: 1000,
  }).ignoredStandaloneFreeThreshold, true);
  await verifyShift(`
    UPDATE public."SellerProfilePrivate" SET "shipFromLine1"='1 Example St', "shipFromCity"='Austin',
      "shipFromState"='TX', "shipFromPostal"='78701', "shipFromCountry"=NULL WHERE "sellerProfileId"='setup_51';
    UPDATE public."SellerProfile" SET "shippingFlatRateCents"=NULL, "freeShippingOverCents"=100 WHERE id='setup_51'
  `, "delivery", false);
  await verifyShift(`UPDATE public."SellerProfilePrivate" SET "defaultPkgWeightGrams"=500,
    "defaultPkgLengthCm"=20, "defaultPkgWidthCm"=20, "defaultPkgHeightCm"=10
    WHERE "sellerProfileId"='setup_51'`, "shipping", true);
  // Compare the reporting draft with the actual one-unit checkout boundary.
  const limit = { shippingWeightGrams: 500000, shippingLengthCm: 1000,
    shippingWidthCm: 1000, shippingHeightCm: 1000 };
  for (const parcel of [limit, { ...limit, shippingWeightGrams: 500001 },
    { ...limit, shippingLengthCm: 1000.01 }, { ...limit, shippingWidthCm: 1000.01 },
    { ...limit, shippingHeightCm: 1000.01 }]) {
    const fits = checkoutShippingPackageSnapshot(parcel).shippingPackageComplete;
    await owner.query(`UPDATE public."Listing" SET "packagedWeightGrams"=$1,
      "packagedLengthCm"=$2, "packagedWidthCm"=$3, "packagedHeightCm"=$4 WHERE id='setup_51'`,
      [parcel.shippingWeightGrams, parcel.shippingLengthCm, parcel.shippingWidthCm, parcel.shippingHeightCm]);
    const counts = await breakdown();
    assert.equal(counts.shipping, fits ? 20 : 19, JSON.stringify(parcel));
    assert.equal(counts.delivery, fits ? 10 : 11, JSON.stringify(parcel));
  }
  // Oversize calculated shipping cannot erase an explicit delivery option.
  await verifyShift(`UPDATE public."SellerProfile" SET "allowLocalPickup"=true WHERE id='setup_51'`, "pickup", true);
  await verifyShift(`UPDATE public."SellerProfile" SET "shippingFlatRateCents"=0 WHERE id='setup_51'`, "shipping", true);
  await verifyShift(`UPDATE public."SellerProfile" SET "allowLocalPickup"=false, "shippingFlatRateCents"=NULL
    WHERE id='setup_51'`, "delivery");
  await verifyShift(`UPDATE public."Listing" SET "packagedWeightGrams"=NULL, "packagedLengthCm"=NULL,
    "packagedWidthCm"=NULL, "packagedHeightCm"=NULL WHERE id='setup_51';
    UPDATE public."SellerProfilePrivate" SET "defaultPkgWidthCm"=1001 WHERE "sellerProfileId"='setup_51'`, "delivery");
  await verifyShift(`UPDATE public."SellerProfilePrivate" SET "defaultPkgWidthCm"=20 WHERE "sellerProfileId"='setup_51'`, "shipping");
  await verifyShift(`UPDATE public."Listing" SET "packagedWeightGrams"=0 WHERE id='setup_51'`, "delivery", false);
  // A different, sold-out piece cannot supply the missing dimensions.
  await verifyShift(`INSERT INTO public."Listing" (id,"sellerId",title,description,"priceCents",currency,status,
      "listingType","stockQuantity","updatedAt")
    VALUES ('s_second','setup_51','Other','Proof',1200,'usd','ACTIVE','IN_STOCK',0,now())`, "delivery", false);
  // One shippable item suffices for this report. Owner setup requires coverage of all active pieces.
  await verifyShift(`UPDATE public."Listing" SET "stockQuantity"=5 WHERE id='s_second'`, "shipping", false);
  await verifyShift(`UPDATE public."Listing" SET "archivedAt"=now() WHERE id='s_second'`, "delivery", false);
  await verifyShift(`UPDATE public."SellerProfile" SET "allowLocalPickup"=true WHERE id='setup_51'`, "pickup", true);
  await verifyShift(`UPDATE public."SellerProfile" SET "allowLocalPickup"=false, "shippingFlatRateCents"=0
    WHERE id='setup_51'`, "shipping", true);
  await verifyShift(`UPDATE public."SellerProfile" SET "vacationMode"=true WHERE id='setup_51'`, "inactive");
  assert.equal(await checkoutEligible("setup_51"), 0);
  await verifyShift(`UPDATE public."SellerProfile" SET "vacationMode"=false WHERE id='setup_51';
    UPDATE public."SellerProfilePrivate" SET "stripeAccountId"=NULL WHERE "sellerProfileId"='setup_51'`, "payment");
  assert.equal(await checkoutEligible("setup_51"), 0);
  await verifyShift(`UPDATE public."SellerProfilePrivate" SET "stripeAccountId"='acct_setup_51'
    WHERE "sellerProfileId"='setup_51'`, "shipping");
  const belowMinimum = (itemsSubtotalCents) => calculateCheckoutAmounts({
    itemsSubtotalCents, shippingAmountCents: 0, giftWrapCents: 0,
  }).belowMinimumSellerTransfer;
  assert.ok(belowMinimum(104));
  await verifyShift(`UPDATE public."Listing" SET "priceCents"=104 WHERE id='setup_51'`, "inventory");
  await verifyShift(`
    INSERT INTO public."ListingVariantGroup" (id,"listingId",name,"sortOrder")
      VALUES ('g1','setup_51','Size',0), ('g2','setup_51','Finish',1);
    INSERT INTO public."ListingVariantOption" (id,"groupId",label,"priceAdjustCents","sortOrder","inStock")
      VALUES ('o1','g1','Large',1,0,true), ('o2','g2','Oil',0,0,false), ('o3','g1','Small',0,1,true)
  `, "inventory");
  const selection = (inStock) => resolveListingVariantSelection([
    { id: "g1", name: "Size", options: [
      { id: "o1", label: "Large", priceAdjustCents: 1, inStock: true },
      { id: "o3", label: "Small", priceAdjustCents: 0, inStock: true },
    ] },
    { id: "g2", name: "Finish", options: [{ id: "o2", label: "Oil", priceAdjustCents: 0, inStock }] },
  ], ["o1", "o2"]);
  assert.equal(selection(false).ok, false);
  assert.equal(selection(true).ok, true);
  assert.equal(belowMinimum(104 + selection(true).variantAdjustCents), false);
  await verifyShift(`UPDATE public."ListingVariantOption" SET "inStock"=true WHERE id='o2'`, "shipping");
  await verifyShift(`UPDATE public."Listing" SET "listingType"='MADE_TO_ORDER', "stockQuantity"=0
    WHERE id='setup_51'`, "shipping");

  // Separate orders per shop, even when two sessions share a cart group.
  // Keep the existing shop starts, maturity and first-sale checks independent.
  await owner.query(`
    BEGIN;
    SET LOCAL TIME ZONE 'UTC';
    CREATE TEMP TABLE checkout_sample AS
      SELECT 'journey_'||kind||'_'||i AS k, kind, n, i, shipping,
        CASE WHEN n >= 10 THEN 'mx_13_'||(1 + (i - 1) % sellers)
             ELSE 'setup_'||(51 + (i - 1) % sellers) END AS shop,
        'mx_'||((i - 1) % buyers + 1)||'_buyer' AS buyer,
        date_trunc('week',now() AT TIME ZONE 'UTC') - n * interval '7 days' + interval '5 hours' AS started
      FROM (VALUES
        ('pickup',1,10,10,10,0), ('free',1,11,10,10,0),
        ('low',1,12,10,10,999), ('medium',1,13,10,10,1000), ('high',1,14,10,10,2500),
        ('invalid',1,10,10,10,1000), ('bad_total',1,10,10,10,3000), ('missing',1,10,10,10,1000),
        ('open',2,12,10,10,0), ('released',2,10,10,10,0),
        ('thin_sellers',2,40,9,10,600), ('thin_buyers',2,40,10,9,3000),
        ('older',3,10,10,10,2499), ('last',12,10,10,10,800),
        ('this_week',0,10,10,10,1000), ('expired',13,10,10,10,1000)
      ) v(kind,n,size,sellers,buyers,shipping) CROSS JOIN LATERAL generate_series(1,size) i;
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
      SELECT DISTINCT buyer,buyer,buyer||'@example.test','Buyer','USER'::public."Role",false,
        now()-interval '100 days',now() FROM checkout_sample;
    INSERT INTO public."Order" (id,"buyerId","sellerProfileId","createdAt","paidAt","stripeSessionId",
      currency,"chargedTotalCents","itemsSubtotalCents","shippingAmountCents","taxAmountCents",
      "giftWrapping","giftWrappingPriceCents","fulfillmentMethod","fulfillmentStatus")
      SELECT k,buyer,shop,started + interval '1 hour',started + interval '15 minutes','cs_'||k,
        'usd',CASE WHEN kind='invalid' THEN NULL WHEN kind='bad_total' THEN 12001+shipping ELSE 12000+shipping END,10000,shipping,1500,
        true,500,(CASE WHEN kind='pickup' THEN 'PICKUP' ELSE 'SHIPPING' END)::public."FulfillmentMethod",'PENDING'
      FROM checkout_sample WHERE kind NOT IN ('released','open','missing');
    INSERT INTO public."OrderItem" (id,"orderId","listingId","sellerProfileId",quantity,"priceCents","createdAt")
      SELECT k,k,shop,shop,1,10000,started FROM checkout_sample WHERE kind NOT IN ('released','open','missing');
    INSERT INTO public."CheckoutStockReservation" (id,"checkoutLockKey","payloadHash","buyerId",
      "sellerId","stripeSessionId","checkoutGroupId",status,"expiresAt","createdAt","updatedAt",
      "restoredAt","restoreReason")
      -- A bad total also has the wrong reservation owner. Neither measure should count it.
      SELECT k,'test:'||k,repeat('9',32),buyer,CASE WHEN kind='bad_total' THEN 'setup_70' ELSE shop END,
        CASE WHEN kind='open' AND i<=6 THEN NULL ELSE 'cs_'||k END,
        'group_'||buyer,
        CASE WHEN kind='open' THEN CASE WHEN i<=6 THEN 'RESERVED' ELSE 'SESSION_CREATED' END
          WHEN kind='released' THEN 'RESTORED' ELSE 'COMPLETED' END,
        started + interval '31 minutes',started,started + interval '1 hour',
        CASE WHEN kind='released' THEN started + interval '31 minutes' END,
        CASE WHEN kind='released' THEN 'synthetic' END
      FROM checkout_sample WHERE kind NOT IN ('thin_sellers','invalid');
    COMMIT;`);
  const report = async () => (await staff.query(sql, ["mx_admin"])).rows;
  const purchases = await report();
  assert.deepEqual(purchases[0].reservation_outcomes, { recorded: 60 });
  assert.deepEqual(purchases[1].reservation_outcomes, { other_release: 10, open: 12 });
  assert.ok(purchases.slice(2).every((row) => row.reservation_outcomes === null));
  // The first fixture also has 22 paid shipments at 20% by one buyer.
  assert.deepEqual(purchases[0].shipping_bands, { pickup: 10, free: 11, low: 12, medium: 35, high: 14 });
  assert.equal(purchases[1].shipping_bands, null);
  // Two sales exactly 30 days after week-seven shops opened are excluded
  // from their first-sale window but count in the week they were paid.
  assert.deepEqual(purchases[2].shipping_bands, { medium: 12 });
  assert.deepEqual(purchases[11].shipping_bands, { low: 10 });
  assert.equal(JSON.stringify(purchases).includes("journey_"), false);
  // Removing a contributor must also withdraw the previously visible count.
  await owner.query(`UPDATE public."CheckoutStockReservation"
    SET "buyerId"=NULL, "sellerId"=NULL, "payloadHash"='deleted', "checkoutLockKey"='deleted:'||id
    WHERE id='journey_released_1'`);
  assert.deepEqual((await report())[1].reservation_outcomes, { open: 12 });

  // Drive the real reservation transitions. Replayed receipts must never
  // increment a second counter or turn an expired session into a failed one.
  await owner.query(`
    INSERT INTO public."CheckoutStockReservation" (id,"checkoutLockKey","payloadHash","buyerId",
      "sellerId","stripeSessionId",status,"expiresAt","createdAt","updatedAt")
    SELECT a.kind||i,'proof:'||a.kind||i,repeat('a',32),buyer,shop,
      CASE WHEN a.kind <> 'abort' THEN 'cs_'||a.kind||i END,
      CASE WHEN a.kind='abort' THEN 'RESERVED' ELSE 'SESSION_CREATED' END,
      started + interval '31 minutes', started, started
    FROM checkout_sample CROSS JOIN (VALUES ('abort'), ('expired'), ('delayed')) a(kind)
    WHERE checkout_sample.kind='released'`);
  for (let i = 1; i <= 10; i++) {
    const abort = () => app.query("SELECT result FROM public.grainline_checkout_reservation_checkout_abort($1,$2,$3)",
      ["abort" + i, "mx_" + i + "_buyer", "a".repeat(32)]);
    assert.equal((await abort()).rows[0].result, "restored");
    assert.equal((await abort()).rows[0].result, "terminal");
    for (const [kind, event] of [["expired", "expired"], ["delayed", "async_payment_failed"]]) {
      const session = "cs_" + kind + i;
      const id = "evt_" + kind + i;
      const { rows: [lease] } = await app.query("SELECT * FROM public.grainline_stripe_webhook_begin($1,$2,$3)",
        [id, "checkout.session." + event, session]);
      assert.equal(lease.action, "process");
      const restore = () => app.query("SELECT result FROM public.grainline_checkout_reservation_webhook_restore($1,$2,$3)",
        [id, lease.claim_generation, session]);
      assert.equal((await restore()).rows[0].result, "restored");
      assert.equal((await restore()).rows[0].result, "terminal");
      await app.query("SELECT public.grainline_stripe_webhook_complete($1,$2)", [id, lease.claim_generation]);
    }
  }
  const released = async () => (await report())[1].reservation_outcomes;
  const distinct = { open: 12, unbound: 10, expired: 10, delayed_failure: 10 };
  assert.deepEqual(await released(), distinct);
  // Nine legacy releases remain hidden. Neither the total nor a raw reason
  // is available to recover the missing group. Test each contributor floor.
  for (const [column, replacement, original] of [
    ["buyerId", "mx_1_buyer", "mx_10_buyer"], ["sellerId", "setup_51", "setup_60"],
  ]) {
    const change = value => owner.query(`UPDATE public."CheckoutStockReservation" SET "${column}"=$1
      WHERE id='delayed10'`, [value]);
    await change(replacement);
    assert.deepEqual(await released(), { open: 12, unbound: 10, expired: 10 });
    await change(original);
    assert.deepEqual(await released(), distinct);
  }

  // Two groups of ten at ten shops each. Buyers 11-20 have several
  // payments but none inside the qualifying elapsed-time window.
  await owner.query(`
    BEGIN;
    SET LOCAL TIME ZONE 'UTC';
    CREATE TEMP TABLE repeat_sample AS
      SELECT 'repeat_'||i AS k, i,
        date_trunc('week', now() AT TIME ZONE 'UTC') - interval '77 days' + interval '2 hours' AS joined
        FROM generate_series(1,24) i;
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
      SELECT k,k,k||'@example.test','Buyer','USER',false,joined,joined FROM repeat_sample;
    CREATE TEMP TABLE repeat_orders AS
      SELECT k||'_'||n AS id, k, i, n, 'mx_13_'||(1+(i-1+n)%10) AS shop,
        joined + CASE WHEN i=21 THEN interval '30 days' ELSE interval '1 day' END
        + CASE
          WHEN n=0 THEN interval '0'
          WHEN n=1 AND i=10 THEN interval '30 days' - interval '1 millisecond'
          WHEN n=1 AND (i<=9 OR i>20) THEN interval '24 hours'
          WHEN n=1 THEN interval '24 hours' - interval '1 millisecond'
          WHEN n=2 AND i<=9 THEN interval '2 days'
          WHEN n=2 THEN interval '30 days'
          ELSE interval '5 minutes'
        END AS paid
      FROM repeat_sample CROSS JOIN generate_series(0,3) n;
    INSERT INTO public."Order" (id,"buyerId","sellerProfileId","createdAt","paidAt","stripeSessionId",
      currency,"chargedTotalCents","itemsSubtotalCents","shippingAmountCents","taxAmountCents",
      "buyerDataPurgedAt","fulfillmentMethod","fulfillmentStatus")
      SELECT id,k,shop,paid,paid,'cs_'||id,'usd',1200,1000,200,0,
        CASE WHEN i=22 AND n=0 THEN now() END,'SHIPPING','PENDING' FROM repeat_orders;
    INSERT INTO public."OrderItem" (id,"orderId","listingId","sellerProfileId",quantity,"priceCents","createdAt")
      SELECT id,id,shop,shop,1,1000,paid FROM repeat_orders;
    UPDATE public."User" SET "deletedAt"=now() WHERE id='repeat_23';
    UPDATE public."User" SET role='EMPLOYEE' WHERE id='repeat_24';
    COMMIT;`);
  const repeat = async () => (await report())[10].early_buyers;
  assert.deepEqual(await repeat(), { paid: 20, again: 10 });
  // Shift the same signup week and all its payments together. Six weeks
  // leaves a complete first window but never a complete second window.
  const shiftSample = async days => owner.query(`WITH moved AS (
    UPDATE public."User" SET "createdAt"="createdAt"+$1*interval '1 day'
    WHERE id IN (SELECT k FROM repeat_sample) RETURNING id
  ) UPDATE public."Order" SET "paidAt"="paidAt"+$1*interval '1 day',
      "createdAt"="createdAt"+$1*interval '1 day' WHERE "buyerId" IN (SELECT id FROM moved)`, [days]);
  await shiftSample(35);
  assert.deepEqual((await report())[5].early_buyers, { paid: 20, again: null });
  assert.equal((await readShopCohorts("mx_admin")).state, "available");
  await shiftSample(21);
  assert.equal((await report())[2].early_buyers, null);
  await shiftSample(-56);
  assert.deepEqual(await repeat(), { paid: 20, again: 10 });
  // Removing one first shop from both groups must hide even the total.
  await owner.query(`UPDATE public."Order" SET "buyerDataPurgedAt"=now()
    WHERE id IN ('repeat_1_0','repeat_11_0')`);
  assert.equal(await repeat(), null);
  await owner.query(`UPDATE public."Order" SET "buyerDataPurgedAt"=NULL
    WHERE id IN ('repeat_1_0','repeat_11_0')`);
  // A scrubbed payment on day 31 is inside this buyer's follow-up.
  // It cannot change the first 30 days or be classified as no repeat.
  await owner.query(`UPDATE public."Order" SET "buyerDataPurgedAt"=now() WHERE id='repeat_10_1'`);
  assert.deepEqual(await repeat(), { paid: 20, again: null });
  await owner.query(`UPDATE public."Order" SET "buyerDataPurgedAt"=NULL WHERE id='repeat_10_1'`);
  // At ten accounts outside the reported payer group the pair can be shown.
  // At nine we still show registrations but withhold both payment counts.
  const moveCohort = async n => owner.query(`UPDATE public."User"
    SET "createdAt"=date_trunc('week',now() AT TIME ZONE 'UTC') - interval '100 days'
    WHERE id IN (SELECT k FROM sample WHERE w=11 AND i <= $1)`, [n]);
  await moveCohort(22);
  assert.equal((await report())[10].accounts_created, 30);
  assert.deepEqual(await repeat(), { paid: 20, again: 10 });
  await moveCohort(23);
  assert.equal((await report())[10].accounts_created, 29);
  assert.equal(await repeat(), null);
  await owner.query(`UPDATE public."User" u SET "createdAt"=s.started FROM sample s WHERE u.id=s.k AND s.w=11`);
  // Move the first payment a few minutes, making a different shop the
  // first for this account. Buyer counts stay fixed but there are nine
  // distinct first shops on the non-returning side.
  await owner.query(`UPDATE public."Order" SET "paidAt"="paidAt"+interval '6 minutes'
    WHERE id='repeat_11_0'`);
  assert.deepEqual(await repeat(), { paid: 20, again: null });
  await owner.query(`UPDATE public."Order" SET "paidAt"="paidAt"-interval '6 minutes'
    WHERE id='repeat_11_0'`);
  assert.deepEqual(await repeat(), { paid: 20, again: 10 });
  // Reclassifying a scrubbed order as absent could shift the first payment.
  // Withhold the split if either group loses its tenth buyer or first shop.
  await owner.query(`UPDATE public."Order" SET "buyerDataPurgedAt"=now() WHERE id='repeat_1_0'`);
  assert.deepEqual(await repeat(), { paid: 19, again: null });
  await owner.query(`UPDATE public."Order" SET "buyerDataPurgedAt"=NULL WHERE id='repeat_1_0';
    UPDATE public."User" SET "deletedAt"=now() WHERE id='repeat_11'`);
  assert.deepEqual(await repeat(), { paid: 19, again: null });
  await owner.query(`UPDATE public."User" SET "deletedAt"=NULL WHERE id='repeat_11'`);
  assert.deepEqual(await repeat(), { paid: 20, again: 10 });

  assert.deepEqual(await readShopCohorts("mx_admin"), { state: "available", rows: (await staff.query(sql, ["mx_admin"])).rows });
  assert.deepEqual(await readShopCohorts("mx_buyer"), { state: "unavailable" });
  // Deadlines group by the promised processing week, independent of the
  // payment week. Keep this fixture separate from shop activation.
  await owner.query(`
    BEGIN;
    SET LOCAL TIME ZONE 'UTC';
    CREATE TEMP TABLE deadline_sample AS
      SELECT 'due_'||kind||'_'||i AS k, kind, i,
        'setup_'||(50+i) AS shop, 'mx_'||i||'_buyer' AS buyer,
        date_trunc('week',now() AT TIME ZONE 'UTC') - interval '28 days' AS due
        FROM (VALUES ('sent'), ('late'), ('ready'), ('waiting')) v(kind)
        CROSS JOIN generate_series(1,10) i;
    INSERT INTO public."Order" (id,"buyerId","sellerProfileId","createdAt","paidAt","stripeSessionId",
      currency,"chargedTotalCents","itemsSubtotalCents","shippingAmountCents","taxAmountCents",
      "processingDeadline","fulfillmentMethod","fulfillmentStatus","shippedAt","pickupReadyAt","pickedUpAt")
      SELECT k,buyer,shop,due - interval '10 days',due - interval '10 days','cs_'||k,
        'usd',1000,1000,0,0,due,
        (CASE WHEN kind IN ('ready','waiting') THEN 'PICKUP' ELSE 'SHIPPING' END)::public."FulfillmentMethod",
        (CASE WHEN kind='ready' THEN 'PICKED_UP' WHEN kind='waiting' THEN 'PENDING' ELSE 'SHIPPED' END)::public."FulfillmentStatus",
        CASE WHEN kind='sent' THEN due WHEN kind='late' THEN due + interval '1 millisecond' END,
        CASE WHEN kind='ready' THEN due - interval '1 hour' END,
        CASE WHEN kind='ready' THEN due + interval '1 day' END FROM deadline_sample;
    INSERT INTO public."OrderItem" (id,"orderId","listingId","sellerProfileId",quantity,"priceCents","createdAt")
      SELECT k,k,shop,shop,1,1000,due - interval '10 days' FROM deadline_sample;
    COMMIT;`);
  const deadlines = async () => (await report())[3].deadline_results;
  const pair = { met: 10, missed: 10 };
  const both = { shipping: pair, pickup: pair };
  const waiting = (await app.query(`SELECT list_group,processing_deadline_epoch_millis
    FROM public.grainline_order_seller_group_page('setup_51','TO_SHIP',100,NULL,NULL,false)
    WHERE order_id='due_waiting_1'`)).rows;
  assert.equal(waiting[0]?.list_group, "TO_SHIP");
  assert.ok(Number(waiting[0].processing_deadline_epoch_millis) > 0);
  assert.deepEqual(await deadlines(), both);
  assert.ok((await report()).every((r,i) => i === 3 || r.deadline_results === null));
  // The other method remains visible if just one of the two sides falls to nine.
  for (const [field, changed, original] of [
    ['"buyerId"', "'mx_2_buyer'", "'mx_1_buyer'"],
    ['"buyerDataPurgedAt"', "now()", "NULL"],
    ['"sellerRefundAmountCents"', "500", "NULL"],
    ['"stripeSessionId"', "'  '", "'cs_due_late_1'"],
    ['"processingDeadline"', "NULL", "d.due"],
    ['"processingDeadline"', "d.due - interval '1 millisecond'", "d.due"],
    ['"paidAt"', "d.due - interval '366 days'", "d.due - interval '10 days'"],
    ['"processingDeadline"', "d.due + interval '28 days'", "d.due"],
    ['"shippedAt"', "NULL", "d.due + interval '1 millisecond'"],
    ['"shippedAt"', "d.due - interval '11 days'", "d.due + interval '1 millisecond'"],
    ['"shippedAt"', "d.due", "d.due + interval '1 millisecond'"],
  ]) {
    const change = value => owner.query(`UPDATE public."Order" o SET ${field}=${value}
      FROM deadline_sample d WHERE o.id=d.k AND d.k='due_late_1'`);
    await change(changed);
    assert.deepEqual(await deadlines(), { pickup: pair }, field + " " + changed);
    await change(original);
    assert.deepEqual(await deadlines(), both);
  }
  // Keep all ten buyers but only nine shops on one side without moving
  // any order away from its original shop or its attached item.
  await owner.query(`UPDATE public."Order" SET "processingDeadline"=NULL WHERE id='due_late_1';
    INSERT INTO public."Order" (id,"buyerId","sellerProfileId","createdAt","paidAt","stripeSessionId",
      currency,"chargedTotalCents","itemsSubtotalCents","processingDeadline",
      "fulfillmentMethod","fulfillmentStatus","shippedAt")
      SELECT 'due_extra','mx_1_buyer',shop,due-interval '2 days',due-interval '2 days','cs_due_extra',
        'usd',1000,1000,due,'SHIPPING','SHIPPED',due+interval '1 day'
      FROM deadline_sample WHERE k='due_late_2';
    INSERT INTO public."OrderItem" (id,"orderId","listingId","sellerProfileId",quantity,"priceCents","createdAt")
      SELECT 'due_extra','due_extra',shop,shop,1,1000,due-interval '2 days'
      FROM deadline_sample WHERE k='due_late_2'`);
  assert.deepEqual(await deadlines(), { pickup: pair });
  await owner.query(`UPDATE public."Order" SET "processingDeadline"=NULL WHERE id='due_extra';
    UPDATE public."Order" SET "processingDeadline"="paidAt"+interval '10 days' WHERE id='due_late_1';
    UPDATE public."Order" SET "pickupReadyAt"=NULL WHERE id='due_ready_1'`);
  assert.deepEqual(await deadlines(), { shipping: pair });
  await owner.query(`UPDATE public."Order" SET "pickupReadyAt"="processingDeadline" WHERE id='due_ready_1'`);
  assert.deepEqual(await deadlines(), both);
  // Exactly 365 days remains eligible, including across a calendar year.
  await owner.query(`UPDATE public."Order" SET "paidAt"="processingDeadline"-interval '365 days'
    WHERE id='due_late_1'`);
  assert.deepEqual(await deadlines(), both);
  await owner.query(`UPDATE public."Order" SET "paidAt"="processingDeadline"-interval '10 days'
    WHERE id='due_late_1'`);
  // Ten first shops and ten different buyers per side. Include a closed
  // request, a second maker, a late reply and invalid or detached activity.
  await owner.query(`
    INSERT INTO public."CommissionRequest" (id,"buyerId",title,description,"createdAt","updatedAt",status)
      SELECT 'brief_'||i,'mx_6_'||CASE i WHEN 21 THEN 3 WHEN 22 THEN 17 ELSE i END,'Example','Fixture',
        date_trunc('week',now() AT TIME ZONE 'UTC') - interval '21 days 1 millisecond',now(),
        CASE WHEN i=1 THEN 'CLOSED' ELSE 'OPEN' END::public."CommissionStatus"
      FROM generate_series(1,22) i;
    INSERT INTO public."CommissionInterest" (id,"commissionRequestId","sellerProfileId","createdAt")
      SELECT 'reply_'||i,r.id,'mx_7_'||i,r."createdAt"+interval '48 hours'
        - CASE WHEN i=11 THEN interval '0' ELSE interval '1 millisecond' END
      FROM generate_series(1,11) i JOIN public."CommissionRequest" r ON r.id='brief_'||i;
    INSERT INTO public."CommissionInterest" (id,"commissionRequestId","sellerProfileId","createdAt")
      SELECT 'extra_'||i,r.id,shop,r."createdAt"+delay
      FROM (VALUES (1,'mx_7_12',interval '47 hours 59 minutes 59.999 seconds'),
                   (21,'mx_7_3',interval '1 hour'),
                   (12,'mx_7_12',interval '-1 millisecond'),
                   (13,'mx_6_13',interval '2 hours'),
                   (14,'mx_7_14',interval '3 hours')) v(i,shop,delay)
      JOIN public."CommissionRequest" r ON r.id='brief_'||i;
    UPDATE public."CommissionRequest" SET "expiresAt"="createdAt"+interval '3 hours' WHERE id='brief_14';
  `);
  const interest = async () => (await report())[3].commission_interest;
  const reported = { requests: 22, with_interest: 11 };
  assert.deepEqual(await interest(), reported);
  assert.ok((await report()).every((r,i) => i === 3 || r.commission_interest === null));
  // The staff session sees committed changes. Restore each field before
  // testing the next threshold, including public account projection triggers.
  async function suppress(change, restore) {
    assert.equal((await owner.query(change)).rowCount, 1);
    assert.equal(await interest(), null, change);
    assert.equal((await owner.query(restore)).rowCount, 1);
    assert.deepEqual(await interest(), reported);
  }
  await suppress(
    `UPDATE public."User" SET banned=true WHERE id='mx_6_2'`,
    `UPDATE public."User" SET banned=false WHERE id='mx_6_2'`);
  // Make the second request's first responder the same as the third.
  // Eleven responses remain, but only nine different first shops.
  await suppress(
    `INSERT INTO public."CommissionInterest" (id,"commissionRequestId","sellerProfileId","createdAt")
       SELECT 'earlier',id,'mx_7_3',"createdAt" FROM public."CommissionRequest" WHERE id='brief_2'`,
    `DELETE FROM public."CommissionInterest" WHERE id='earlier'`);
  await suppress(
    `UPDATE public."User" SET "deletedAt"=now() WHERE id='mx_6_16'`,
    `UPDATE public."User" SET "deletedAt"=NULL WHERE id='mx_6_16'`);
  await suppress(
    `UPDATE public."User" SET banned=true WHERE id='mx_7_2'`,
    `UPDATE public."User" SET banned=false WHERE id='mx_7_2'`);
  await suppress(
    `UPDATE public."User" SET role='EMPLOYEE' WHERE id='mx_6_2'`,
    `UPDATE public."User" SET role='USER' WHERE id='mx_6_2'`);
  await suppress(
    `DELETE FROM public."CommissionInterest" WHERE id='reply_2'`,
    `INSERT INTO public."CommissionInterest" (id,"commissionRequestId","sellerProfileId","createdAt")
       SELECT 'reply_2',id,'mx_7_2',"createdAt" FROM public."CommissionRequest" WHERE id='brief_2'`);
  console.log("Commission UTC window, distinct participants and suppression passed");

  // Optional local cost check. Time the actual Prisma read through a reused
  // connection. Let the app deadline apply instead of baking in laptop timings.
  if (process.argv.includes("--scale")) {
    const beginLoad = performance.now();
    await owner.query(/*SQL*/ `
      BEGIN;
      SET LOCAL statement_timeout = '60s';
      SET LOCAL TIME ZONE 'UTC';
      -- Account history competes with recent cohorts. Old accounts must
      -- neither inflate recent totals nor require another staff round trip.
      INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
        SELECT 'old_'||n,'old_'||n,'old_'||n||'@example.test','Proof','USER',false,
               now() - interval '400 days', now() FROM generate_series(1,50000) n;
      CREATE TEMP TABLE scale_sample AS
        SELECT 'scale_' || n AS k, n, date_trunc('week',now() AT TIME ZONE 'UTC') - (6 + n % 6)* interval '7 days' AS started
        FROM generate_series(1,3000) n;
      INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
        SELECT k,k,k||'@example.test','Maker','USER',false,started,started FROM scale_sample;
      -- A mix of distinct and heavy repeat buyers. Use separate account
      -- IDs and two possible follow-up outcomes in the mature signup week.
      INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
        SELECT 'cust_'||k,'cust_'||k,'cust_'||k||'@example.test','Buyer','USER',false,started,started
        FROM scale_sample WHERE n%6 = 4 AND (n/6)%2=0;
      INSERT INTO public."SellerProfile" (id,"userId","displayName","displayNameNormalized",
        "createdAt","updatedAt","chargesEnabled","allowLocalPickup","shippingFlatRateCents","acceptingNewOrders")
        SELECT k,k,k,k,started,started,true,(n/6)%4=2,
          CASE WHEN (n/6)%4 IN (0,1) THEN 0 END,true FROM scale_sample;
      UPDATE public."SellerProfilePrivate" p SET "stripeAccountId"='acct_'||s.k
        FROM scale_sample s WHERE p."sellerProfileId" = s.k;
      INSERT INTO public."Listing" (id,"sellerId",title,description,"priceCents",currency,status,
        "listingType","stockQuantity","isPrivate","createdAt","updatedAt")
        SELECT k||'_'||i,k,'Example','Fixture',1000,'usd','ACTIVE','IN_STOCK',1,false,started,started
          FROM scale_sample CROSS JOIN generate_series(1,4) AS i;
      -- 120,000 daily rows. Four listings per shop and ten days per listing.
      INSERT INTO public."ListingViewDaily" (id,"listingId","sellerProfileId",date,views,clicks)
        SELECT k||'_'||i||'_'||d,k||'_'||i,k,started+d*interval '1 day',
          CASE WHEN (n/6)%4=0 OR ((n/6)%4=1 AND d>=8) THEN 2 ELSE 0 END,1
        FROM scale_sample CROSS JOIN generate_series(1,4) i CROSS JOIN generate_series(1,10) d;
      INSERT INTO public."Order" (id,"buyerId","sellerProfileId","createdAt","paidAt","stripeSessionId",
        currency,"chargedTotalCents","itemsSubtotalCents","shippingAmountCents","taxAmountCents",
        "fulfillmentMethod","fulfillmentStatus")
        SELECT k||'_'||attempt,CASE WHEN n%6=4 THEN 'cust_'||k ELSE 'mx_buyer' END,k,started,
           started + attempt * CASE WHEN n%6=4 AND (n/6)%4=0 THEN interval '1 hour' ELSE interval '1 day' END,
           'cs_'||k||'_'||attempt,'usd',1200,1000,200,0,'SHIPPING','PENDING'
         FROM scale_sample CROSS JOIN generate_series(1,4) attempt WHERE (n/6)%2=0;
      UPDATE public."Order" SET "processingDeadline"="paidAt" + interval '3 days'
        WHERE id LIKE 'scale%';
      INSERT INTO public."OrderItem" (id,"orderId","listingId","sellerProfileId",quantity,"priceCents","createdAt")
        SELECT o.id,o.id,s.k||'_1',s.k,1,1000,s.started FROM scale_sample s JOIN public."Order" o ON o."sellerProfileId"=s.k;
      INSERT INTO public."CheckoutStockReservation" (id,"checkoutLockKey","payloadHash","buyerId",
        "sellerId",status,"expiresAt","createdAt","updatedAt","restoredAt","restoreReason")
        SELECT 'load_'||k||'_'||i,'test:'||k||'_'||i,repeat('7',32),'mx_'||(1+n%10)||'_buyer',
          k,'RESTORED',at_time+interval '31 minutes',at_time,at_time+interval '32 minutes',
          at_time+interval '32 minutes','synthetic'
          FROM scale_sample CROSS JOIN generate_series(1,2) AS i
          CROSS JOIN LATERAL (SELECT date_trunc('week',now() AT TIME ZONE 'UTC') - i * interval '7 days' AS at_time) t;
      ANALYZE public."CheckoutStockReservation";
      INSERT INTO public."CommissionRequest" (id,"buyerId",title,description,"createdAt","updatedAt")
        SELECT 'old_brief_'||n,'mx_buyer','Example','Fixture',now()-interval '400 days',now()
        FROM generate_series(1,20000) n;
      INSERT INTO public."CommissionRequest" (id,"buyerId",title,description,"createdAt","updatedAt")
        SELECT 'scale_brief_'||n,k,'Example','Fixture',started,started FROM scale_sample;
      INSERT INTO public."CommissionInterest" (id,"commissionRequestId","sellerProfileId","createdAt")
        SELECT 'scale_reply_'||n,'scale_brief_'||n,'scale_'||(n%3000+1),started+interval '1 hour'
        FROM scale_sample WHERE (n/6)%2=0;
      ANALYZE public."CommissionRequest"; ANALYZE public."CommissionInterest";
      UPDATE public."Order" SET "fulfillmentStatus"='DELIVERED', "shippedAt"="paidAt",
        "deliveredAt"="paidAt"+interval '1 day' WHERE id LIKE 'scale%' AND "paidAt" < now()-interval '2 days';
      ANALYZE public."ListingViewDaily";
      ANALYZE public."Listing"; ANALYZE public."Order"; ANALYZE public."SellerProfilePrivate";
      ANALYZE public."SellerProfile"; ANALYZE public."User";
      COMMIT;
    `);
    console.log("Seeded scale sample in ms", Math.round(performance.now() - beginLoad));
    const reference = (await staff.query(sql, ["mx_admin"])).rows;
    for (let i = 0; i < 12; i += 1) {
      const started = performance.now();
      const scaled = await readShopCohorts("mx_admin");
      console.log("Read", i + 1, Math.round(performance.now() - started), "ms", scaled.state);
      assert.equal(scaled.state, "available");
      assert.deepEqual(scaled.rows, reference);
      assert.deepEqual(scaled.rows[9].commission_interest, { requests: 500, with_interest: 250 });
      assert.equal(scaled.rows[9].accounts_created, 830);
      assert.equal(scaled.rows[9].shops_started, 580);
      assert.deepEqual(scaled.rows[9].shop_opens, { days7: 125, days30: 250 });
      assert.equal(scaled.rows[9].paid_in_30_days, 250);
      assert.equal(scaled.rows[9].paid_in_7_days, null);
      assert.equal(scaled.rows[10].paid_in_7_days, 260);
      assert.equal(scaled.rows[11].first_paid_days_30_to_60, 10);
      assert.deepEqual(scaled.rows[9].early_buyers, { paid: 250, again: 125 });
      assert.equal(scaled.rows[0].reservation_outcomes.other_release, 3000);
      assert.deepEqual(scaled.rows[1].reservation_outcomes, { ...distinct, other_release: 3009 });
    }
    const results = await Promise.all(Array.from({ length: 4 }, () => readShopCohorts("mx_admin")));
    for (const result of results) assert.deepEqual(result, { state: "available", rows: reference });
    console.log("Four concurrent reads matched");

    // Use the application login for all order and traffic reads. Substitute
    // the signed-in shop and unrelated presentation services only.
    const seller = "scale_24";
    const db = { "@/lib/db": { prisma: publicClient }, "@prisma/client": { Prisma } };
    const authority = loadWithStubs("src/lib/orderSellerAnalyticsAuthority.ts", {
      ...db, "@/lib/orderSellerAnalyticsState": analyticsState,
      "@/lib/dbUserContextState": loadWithStubs("src/lib/dbUserContextState.ts", db),
    });
    const route = loadWithStubs("src/app/api/seller/analytics/route.ts", {
      ...db, "@/lib/orderSellerAnalyticsAuthority": authority,
      "@clerk/nextjs/server": { auth: async () => ({ userId: seller }) },
      "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: seller }) },
      "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
      "@/lib/privateResponse": { privateJson: (body, init) => ({ status: init?.status ?? 200, body }) },
      "@/lib/serverErrorLogger": { logServerError: error => { throw error; } },
      "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async () => ({ sellerProfileId: seller, chargesEnabled: true }) },
      "@/lib/sellerOwnerPrivateAccess": { sellerOwnerPrivateState: async () => ({ onboardingComplete: true }) },
      "@/lib/favoriteAccess": { sellerFavoriteRangeCount: async () => 0 },
      "@/lib/listingOwnerAccess": {
        listingOwnerCounts: async () => ({ activeCount: 4 }), listingOwnerRatingBuckets: async () => [],
        listingOwnerActionState: async () => null,
      },
      "@/lib/metrics": {
        getFreshSellerMetrics: async () => ({}), meetsGuildMasterRequirements: () => ({ allMet: false }),
      },
      "@/lib/metricsState": { floorMetric: () => 0 },
    });
    async function compareSales(orders) {
      for (const query of ["last90", "last365", "last90&view=workshop"]) {
        const { status, body } = await route.GET(new Request(`https://example.test/?range=${query}`));
        assert.equal(status, 200);
        assert.equal(body.overview.totalOrders, orders);
        assert.equal(body.overview.totalRevenueCents, orders * 1000);
        assert.equal(body.engagement.totalViews, 80);
        if (query.includes("workshop")) {
          assert.equal(body.chartData, undefined);
          continue;
        }
        const sum = (rows, field) => rows.reduce((n, row) => n + row[field], 0);
        assert.equal(sum(body.chartData, "orders"), orders);
        assert.equal(sum(body.chartData, "revenue"), orders * 1000);
        assert.equal(sum(body.topListings, "totalRevenueCents"), orders * 1000);
        assert.equal(sum(body.chartData, "views"), 80);
        assert.equal(sum(body.chartData, "clicks"), 40);
      }
    }
    await compareSales(4);
    await owner.query(`UPDATE public."Order" SET "sellerRefundId"='re_marketproof' WHERE id='scale_24_1'`);
    await compareSales(3);
    console.log("Workshop and detailed analytics matched before and after a refund flag");

  }
  // Scrubbing an order keeps its foreign keys. The scrubbed pickup takes
  // this group below the disclosure threshold even while the account exists.
  await owner.query(`UPDATE public."Order" SET "buyerDataPurgedAt"=now()
    WHERE id='journey_pickup_4'`);
  const scrubbed = (await report())[0];
  assert.equal(scrubbed.shipping_bands.pickup, undefined);
  assert.equal(scrubbed.reservation_outcomes.recorded, 59);
  // Soft deletion can precede reservation cleanup. Check each side
  // independently, without nulling any of the stored participant IDs.
  for (const actor of ["mx_2_buyer", "setup_52"]) {
    await owner.query(`UPDATE public."User" SET "deletedAt"=now() WHERE id=$1`, [actor]);
    const left = await report();
    assert.equal(left[0].shipping_bands.free, undefined);
    assert.equal(left[0].reservation_outcomes?.recorded, undefined);
    assert.equal(left[3].deadline_results, null);
    const outcomes = left[1].reservation_outcomes;
    for (const bucket of ["open", "expired", "delayed_failure", "unbound"]) {
      assert.equal(outcomes?.[bucket], undefined, actor + " " + bucket);
    }
    // The scale sample adds 3,000 unrelated releases at separate shops.
    // Removing setup_52 leaves 8 legacy releases and all 3,000 scale rows.
    const remaining = process.argv.includes("--scale") && actor === "setup_52" ? { other_release: 3008 } : null;
    assert.deepEqual(outcomes, remaining);
    await owner.query(`UPDATE public."User" SET "deletedAt"=NULL WHERE id=$1`, [actor]);
  }
  // Open real buyer cases with the app login, then age synthetic deliveries in the lab.
  // Include Monday 00:00 and Sunday's last millisecond, exclude the next Monday.
  await owner.query(`
    CREATE TEMP TABLE delivered_sample AS
      SELECT 'arrival_'||i AS k, i,
        'mx_11_'||CASE WHEN i=21 THEN 11 ELSE i END AS buyer,
        'mx_12_'||CASE WHEN i=22 THEN 11 ELSE i END AS shop,
        date_trunc('week',now() AT TIME ZONE 'UTC') - interval '56 days' +
          CASE WHEN i=20 THEN interval '7 days' - interval '1 millisecond'
               WHEN i>20 THEN interval '7 days' ELSE interval '0' END AS arrived
      FROM generate_series(1,22) i;
    INSERT INTO public."Order" (id,"buyerId","sellerProfileId","createdAt","paidAt","stripeSessionId",
      currency,"chargedTotalCents","itemsSubtotalCents","shippingAmountCents","taxAmountCents",
      "fulfillmentMethod","fulfillmentStatus","shippedAt","deliveredAt")
      SELECT k,buyer,shop,arrived-interval '2 days',arrived-interval '2 days','cs_'||k,
        'usd',1000,1000,0,0,'SHIPPING','DELIVERED',arrived-interval '1 day',now() AT TIME ZONE 'UTC'
      FROM delivered_sample;
    INSERT INTO public."OrderItem" (id,"orderId","listingId","sellerProfileId",quantity,"priceCents","createdAt")
      SELECT k,k,shop,shop,1,1000,arrived-interval '2 days' FROM delivered_sample;
  `);
  for (let i = 1; i <= 10; i++) {
    const open = () => app.query(`SELECT public.grainline_case_open($1,$2,'DAMAGED',
      'A visible crack runs across the top of this piece.') AS result`, ["mx_11_" + i, "arrival_" + i]);
    const created = (await open()).rows[0].result;
    assert.equal((await open()).rows[0].result.caseId, created.caseId);
  }
  // Keep unrelated scale deliveries outside the exact boundary fixture below.
  if (process.argv.includes("--scale")) {
    await owner.query(`UPDATE public."Order" SET "buyerDataPurgedAt"=now() WHERE id LIKE 'scale%'`);
  }
  const deliveries = async () => (await report())[7].delivery_cases;
  await owner.query(`
    UPDATE public."Order" o SET "deliveredAt"=d.arrived FROM delivered_sample d WHERE d.k=o.id;
    UPDATE public."CaseOpenApplication" a SET "createdAt"=d.arrived +
      CASE WHEN d.i=1 THEN interval '-1 hour' ELSE interval '30 days' END
      FROM delivered_sample d WHERE a."orderId"=d.k;
    UPDATE public."Order" SET "sellerRefundAmountCents"=500 WHERE id='arrival_2';
    UPDATE public."Order" SET "stripeChargeId"='ch_mxarrival11' WHERE id='arrival_11';
    INSERT INTO public."OrderPaymentEvent" (id,"orderId","stripeEventId","stripeObjectId","stripeObjectType",
      "eventType","amountCents",currency,status,metadata,"stripeEventCreatedSeconds")
      SELECT 'mx_dispute',k,'evt_mxarrival11','du_mxarrival11','dispute','DISPUTE',500,'usd','needs_response',
        jsonb_build_object('chargeId','ch_mxarrival11','disputeId','du_mxarrival11',
          'stripeEventType','charge.dispute.created','stripeEventCreated',extract(epoch FROM arrived)::bigint,
          'orderingAction','applied'),extract(epoch FROM arrived)::bigint
      FROM delivered_sample WHERE i=11;
  `);
  // A webhook-only dispute creates a real case but no buyer opening.
  const dispute = await owner.query("SELECT action FROM public.grainline_case_stripe_dispute_apply('mx_dispute')");
  assert.equal(dispute.rows[0].action, "create");
  const visibleCases = { opened: 10, without_opening: 10 };
  assert.deepEqual((await readShopCohorts("mx_admin")).rows[7].delivery_cases, visibleCases);
  assert.ok((await report()).every((r,i) => i===7 || r.delivery_cases===null));
  await owner.query(`UPDATE public."CaseOpenApplication" SET "createdAt"="createdAt"+interval '1 millisecond'
    WHERE "orderId"='arrival_10'`);
  assert.equal(await deliveries(), null);
  await owner.query(`UPDATE public."CaseOpenApplication" SET "createdAt"="createdAt"-interval '1 millisecond'
    WHERE "orderId"='arrival_10'`);
  // Replace Sunday's last delivery with a repeat buyer, then a repeat shop.
  // The number of orders stays at 20 but the distinct population drops.
  for (const replacement of ["arrival_21", "arrival_22"]) {
    await owner.query(`UPDATE public."Order" o SET "deliveredAt"=d.arrived +
      CASE WHEN o.id='arrival_20' THEN interval '1 millisecond' ELSE interval '-1 millisecond' END
      FROM delivered_sample d WHERE d.k=o.id AND o.id IN ('arrival_20',$1)`, [replacement]);
    assert.equal(await deliveries(), null, replacement);
    await owner.query(`UPDATE public."Order" o SET "deliveredAt"=d.arrived
      FROM delivered_sample d WHERE d.k=o.id AND o.id IN ('arrival_20',$1)`, [replacement]);
  }
  for (const [column, excluded, original] of [
    ['"buyerDataPurgedAt"', 'now()', 'NULL'], ['"stripeSessionId"', "' '", "'cs_arrival_20'"],
  ]) {
    await owner.query(`UPDATE public."Order" SET ${column}=${excluded} WHERE id='arrival_20'`);
    assert.equal(await deliveries(), null, column);
    await owner.query(`UPDATE public."Order" SET ${column}=${original} WHERE id='arrival_20'`);
  }
  for (const actor of ["mx_11_1", "mx_12_1"]) {
    await owner.query(`UPDATE public."User" SET "deletedAt"=now() WHERE id=$1`, [actor]);
    assert.equal(await deliveries(), null, actor);
    await owner.query(`UPDATE public."User" SET "deletedAt"=NULL WHERE id=$1`, [actor]);
  }
  assert.deepEqual(await deliveries(), visibleCases);
  // Every delivery has already happened. The common week is still too young.
  await owner.query(`UPDATE public."Order" o SET "deliveredAt"=d.arrived+interval '35 days'
    FROM delivered_sample d WHERE d.k=o.id`);
  assert.ok((await report()).every(r => r.delivery_cases === null));
  console.log("Delivery week, buyer replay, dispute, late opening, repeated participants and deletion passed");
  {
    // Exercise the daily worker with all three transitions. The app login calls
    // the real batch function. External notifications and schedule are isolated.
    await owner.query(`
      BEGIN;
      SET LOCAL TIME ZONE 'UTC';
      INSERT INTO public."Case" (id,"orderId","buyerId","sellerId",reason,description,status,
        "sellerRespondBy","discussionStartedAt","escalateUnlocksAt","buyerMarkedResolved","createdAt","updatedAt")
        SELECT 'aged_'||i,k,buyer,shop,'OTHER','Synthetic case for the daily job',
          (CASE i WHEN 12 THEN 'PENDING_CLOSE' WHEN 15 THEN 'IN_DISCUSSION' ELSE 'OPEN' END)::public."CaseStatus",
          now()-interval '38 days', CASE WHEN i IN (12,15) THEN now()-interval '39 days' END,
          CASE WHEN i IN (12,15) THEN now()-interval '37 days' END, i=12, now()-interval '40 days',
          now()-interval '31 days' FROM delivered_sample WHERE i BETWEEN 12 AND 15;
      INSERT INTO public."CaseMessage" (id,"caseId","authorId","authorKind",body,"createdAt")
        SELECT 'msg_'||i,'aged_'||i,buyer,'BUYER','Opening evidence for the daily job.',now()-interval '40 days'
          FROM delivered_sample WHERE i BETWEEN 12 AND 15;
      COMMIT;
    `);
    const runtimeDb = { "@/lib/db": { prisma: publicClient } };
    let reads = 0;
    const { readScheduledReports } = loadWithStubs("src/lib/adminScheduledRuns.ts", {
      "@/lib/db": { prisma: { $queryRaw: (...args) => {
        reads++;
        return publicClient.$queryRaw(...args);
      } } },
    });
    const before = (await readScheduledReports()).caseBatches;
    assert.equal(before.missing, 7);
    const startedAt = new Date(before.latest + (8 * 60 + 10) * 60000);
    const bucket = startedAt.toISOString().slice(0, 13);
    const job = loadWithStubs("src/app/api/cron/case-auto-close/route.ts", {
      "next/server": { NextResponse: Response },
      "@/lib/cronAuth": { verifyCronRequest: () => true },
      "@/lib/cronMonitor": { withSentryCronMonitor: (_, __, run) => run() },
      "@/lib/caseCronTransitionAuthority": loadWithStubs("src/lib/caseCronTransitionAuthority.ts", runtimeDb),
      "@/lib/concurrency": loadWithStubs("src/lib/concurrency.ts"),
      "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { CASE_SYSTEM_ACTION: "case_system_action" } },
      "@/lib/notifications": { createNotification: async () => null },
      "@/lib/caseEmail": { sendCaseUpdateEmail: async () => null },
      "@/lib/cronRun": {
        beginCronRun: jobName => ({ acquired: true, jobName }),
        completeCronRun: ({ jobName }, result) => publicClient.cronRun.create({ data: {
          id: jobName + ":" + bucket, jobName, bucket, startedAt, completedAt: new Date(+startedAt + 1000),
          status: "COMPLETED", result,
        } }),
        failCronRun: (_, error) => { throw error; },
      },
    });
    const summary = await (await job.GET({})).json();
    assert.equal(summary.closed, 1);
    assert.equal(summary.partialIssueCount, 0);
    const afterCases = await readScheduledReports();
    assert.equal(afterCases.caseBatches.noticeIssues, 0);
    assert.equal(afterCases.caseBatches.noticeRuns, 1);
    assert.deepEqual(afterCases.caseBatches.totals, { resolved: 1, responseDue: 2, inactive: 1 });
    const statuses = await owner.query(`SELECT status FROM public."Case"
      WHERE "orderId" IN ('arrival_12','arrival_13','arrival_14','arrival_15') ORDER BY "orderId"`);
    assert.deepEqual(statuses.rows.map(r => r.status), ["RESOLVED", "UNDER_REVIEW", "UNDER_REVIEW", "UNDER_REVIEW"]);
    console.log("Daily case transitions and scheduled summary matched with the app login");

    assert.equal(afterCases.batches.missing, 12);
    const checkout = afterCases.checks;
    assert.equal(checkout.missing, 96);
    const flaggedAt = checkout.end - 4 * 900000;
    const jobName = "checkout-stock-reservations";
    for (const [offset, result] of [
      [0, { scanned: 3, paidWithoutOrder: 2, manualReview: 2, completedUnpaid: 0, failed: 1, repairFailed: 1, paidCheckFailed: 1 }],
      [900000, { scanned: 1, skipped: 1, errors: ["legacy"] }],
    ]) {
      const at = new Date(flaggedAt + offset);
      const key = at.toISOString().slice(0, 16);
      await publicClient.cronRun.create({ data: {
        id: jobName + ":" + key, jobName, bucket: key, startedAt: at, completedAt: new Date(+at + 1000),
        status: "COMPLETED", result,
      } });
    }
    const retryAt = new Date(afterCases.retries.end - 3600000);
    const retryBucket = retryAt.toISOString().slice(0, 16);
    await publicClient.cronRun.create({ data: {
      id: "label-clawback-retry:" + retryBucket, jobName: "label-clawback-retry", bucket: retryBucket,
      startedAt: retryAt, completedAt: new Date(+retryAt + 500), status: "COMPLETED",
      result: { scanned: 4, attempted: 4, reversed: 1, failed: 2, manualReview: 1, skipped: 1, extra: "private" },
    } });
    const disputeKey = new Date(+retryAt + 300000).toISOString().slice(0, 16);
    await publicClient.cronRun.create({ data: {
      id: "order-dispute-recovery:" + disputeKey, jobName: "order-dispute-recovery", bucket: disputeKey,
      startedAt: new Date(+retryAt + 300000), completedAt: new Date(+retryAt + 300500), status: "COMPLETED",
      result: { scanned: 5, finalized: 3, failed: 1, manualReview: 0, skipped: 1, extra: "private" },
    } });
    const connectAt = new Date(afterCases.connect.start + 17 * 60000);
    const connectKey = connectAt.toISOString().slice(0, 13);
    const connectCounts = { scanned: 6, refreshed: 3, disabled: 1, changed: 2, skippedUnsupported: 1, failed: 2 };
    await publicClient.cronRun.create({ data: {
      id: "stripe-connect-reconcile:" + connectKey, jobName: "stripe-connect-reconcile", bucket: connectKey,
      startedAt: connectAt, completedAt: new Date(+connectAt + 500), status: "COMPLETED",
      result: { ...connectCounts, extra: "private" },
    } });
    reads = 0;
    const reports = await readScheduledReports();
    assert.deepEqual(reports.connect.counts, connectCounts);
    assert.equal(reads, 1);
    assert.deepEqual(reports.caseBatches.totals, afterCases.caseBatches.totals);
    assert.equal(reports.batches.missing, 12);
    assert.equal(reports.checks.latestPaid, flaggedAt);
    assert.deepEqual(reports.checks.paidChecks, { covered: 1, unverified: 1, latestUnverified: flaggedAt });
    assert.equal(reports.checks.paid, 1);
    assert.equal(reports.checks.unusable, 1);
    assert.equal(reports.checks.missing, 94);
    assert.deepEqual(reports.retries.totals,
      { attempted: 4, finalized: 1, failed: 2, manualReview: 1, skipped: 1 });
    assert.deepEqual(reports.disputes.totals,
      { attempted: 5, finalized: 3, failed: 1, manualReview: 0, skipped: 1 });
    const { recentCronRunsWithPartialIssues, cronRunPartialIssueSummary } = loadWithStubs("src/lib/cronRunPartialIssues.ts");
    const flagged = await recentCronRunsWithPartialIssues(publicClient, new Date(flaggedAt - 86400000), 50);
    const legacy = flagged.find(row => row.id === jobName + ":" + new Date(flaggedAt + 900000).toISOString().slice(0, 16));
    assert.deepEqual(legacy.legacyLengths, { errors: 1 });
    assert.deepEqual(legacy.result, {});
    const retry = flagged.find(row => row.jobName === "label-clawback-retry");
    assert.deepEqual(retry.result, { failed: 2, manualReview: 1 });
    assert.equal(cronRunPartialIssueSummary(retry.result, retry.jobName, retry.legacyLengths).count, 2);
    console.log("Connect status, checkout warnings, dispute recovery, postage retries, legacy coverage and email schedule matched with the app login");
  }
  await owner.query(`UPDATE public."User" SET role='EMPLOYEE' WHERE id='mx_admin'`);
  assert.deepEqual(await readShopCohorts("mx_admin"), { state: "unavailable" });
  // The on-demand public counts use the app login, even with cohorts disabled.
  // Exercise the actual reader above the relevance limit and alongside excluded rows.
  const { readCatalogCoverage } = loadWithStubs("src/lib/adminCatalogCoverage.ts", {
    "@/lib/db": { prisma: publicClient },
    "@/lib/categories": loadWithStubs("src/lib/categories.ts"),
  });
  assert.equal((await publicClient.$queryRaw`SELECT session_user AS role`)[0].role, appUrl.username);
  const baseline = await readCatalogCoverage();
  assert.ok(baseline?.length);
  await owner.query(`
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
      VALUES ('coverage','coverage','coverage@example.test','Maker','USER',false,now(),now());
    INSERT INTO public."SellerProfile" (id,"userId","ownerAccountActive","displayName",
      "displayNameNormalized","createdAt","updatedAt","chargesEnabled","stripeAccountSupported","vacationMode")
      VALUES ('coverage','coverage',true,'Coverage','coverage',now(),now(),true,true,false);
    INSERT INTO public."Listing" (id,"sellerId",title,description,"priceCents",currency,status,
      "listingType","stockQuantity","isPrivate","createdAt","updatedAt",category,"archivedAt")
      SELECT 'coverage_'||n,'coverage','Proof','Example',1000,'usd',
        CASE WHEN n=205 THEN 'DRAFT' ELSE 'ACTIVE' END::public."ListingStatus",
        'IN_STOCK',5,n=203,now(),now(),CASE WHEN n=202 THEN NULL ELSE 'ART' END::public."Category",
        CASE WHEN n=204 THEN now() END FROM generate_series(1,205) n;
    INSERT INTO public."CommissionRequest" (id,"buyerId","buyerAccountActive",title,description,category,"expiresAt","updatedAt",status)
      SELECT 'coverage_'||n,'mx_buyer',true,'Proof','Example',
        CASE WHEN n=1 THEN NULL ELSE 'TOOLS' END::public."Category",
        CASE WHEN n=3 THEN now()-interval '1 day' END,now(),
        CASE WHEN n=4 THEN 'CLOSED' ELSE 'OPEN' END::public."CommissionStatus" FROM generate_series(1,4) n;
  `);
  const boardOnly = baseline.map(row => row.key === "TOOLS" ? { ...row, requests: row.requests + 1 } : row);
  assert.deepEqual(await readCatalogCoverage(),
    boardOnly.map(row => row.key === "ART" ? { ...row, listings: row.listings + 201 } : row));
  await owner.query(`UPDATE public."SellerProfile" SET "vacationMode"=true WHERE id='coverage'`);
  assert.deepEqual(await readCatalogCoverage(), boardOnly);
  console.log("Public category counts passed with the app login");
  // Shared pins, mixed state labels and ineligible shops sorting before the
  // first eligible row. All fixtures run only in this disposable lab.
  const mapReader = (prisma) => loadWithStubs("src/lib/adminMapCoverage.ts", {
    "@/lib/db": { prisma },
    "@/lib/usStates": loadWithStubs("src/lib/usStates.ts"),
  }).readMapCoverage;
  const readMapCoverage = mapReader(publicClient);
  const emptyMap = { shops: 0, states: 0, singleShopStates: 0, unmatched: 0 };
  assert.deepEqual(await readMapCoverage(), { home: emptyMap, full: emptyMap });
  await owner.query(`
    CREATE TEMP TABLE map_seed AS
      SELECT n, 'map_' || lpad((n+4)::text,3,'0') AS id FROM generate_series(-3,501) n;
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
      SELECT id,id,id||'@example.test','Maker','USER',false,now(),now() FROM map_seed;
    INSERT INTO public."SellerProfile" (id,"userId","ownerAccountActive","displayName",
      "displayNameNormalized","createdAt","updatedAt","chargesEnabled","stripeAccountSupported",
      "vacationMode",lat,lng,"radiusMeters","publicMapOptIn",state)
      SELECT id,id,true,id,id,now(),now(),true,true,n=-3,
        CASE WHEN n<>-2 THEN 30.2 END,-97.7,CASE WHEN n=-1 THEN 8047 ELSE 0 END,
        n BETWEEN -3 AND 200 AND n<>0,
        CASE WHEN n<1 THEN 'AK' WHEN n=1 THEN ' Texas ' WHEN n<200 THEN 'tx'
             WHEN n=200 THEN 'Unknown' WHEN n=201 THEN 'WI' WHEN n=501 THEN 'FL' ELSE 'OR' END
      FROM map_seed;
  `);
  const atHomeLimit = { shops: 200, states: 1, singleShopStates: 0, unmatched: 1 };
  assert.deepEqual(await readMapCoverage(), { home: atHomeLimit, full: atHomeLimit });
  await owner.query(`UPDATE public."SellerProfile" SET "publicMapOptIn"=true
    WHERE id IN (SELECT id FROM map_seed WHERE n>200)`);
  assert.deepEqual(await readMapCoverage(), {
    home: atHomeLimit, full: { shops: 500, states: 3, singleShopStates: 1, unmatched: 1 },
  });
  const homepage = await publicClient.$queryRaw`
    SELECT count(*)::int AS shops, count(*) FILTER (WHERE state='Unknown')::int AS unmatched
    FROM public.grainline_seller_public_map_points(200)
  `;
  assert.deepEqual(homepage, [{ shops: 200, unmatched: 1 }]);
  await publicClient.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_catalog.set_config('app.user_id', 'coverage', true)`;
    assert.equal(await mapReader({ $transaction: (fn) => fn(tx) })(), null);
  });
  console.log("Public map coverage passed with the app login at 0, 200 and 501 eligible shops");
  console.log("Owner delivery comparison enabled", withOwnerSetup);
  console.log("PG17 marketplace draft passed: session and role isolation, UTC, mature weeks, duplicate and late payments, both suppressed groups, real Prisma read");
} finally {
  await Promise.allSettled([publicClient.$disconnect(), client.$disconnect(), staff.end(), app.end(), owner.end()]);
}
