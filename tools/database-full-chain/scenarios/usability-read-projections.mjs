import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { loadWithStubs } from "../../../tests/helpers/load-with-stubs.mjs";
import { assertDisposablePostgresTarget } from "../postgres/adapter.mjs";

// Behavior proof for 20261212010000_prepare_usability_read_projections, run
// as the real non-owner runtime role against the fully migrated schema.
export async function proveUsabilityReadProjections({ connectionString, database }) {
  const version = (await database.query(
    "SELECT current_user,current_database(),current_setting('server_version') AS version",
  )).rows[0];
  assert.equal(version.current_user, "ci");
  assert.equal(version.current_database, "grainline_ci");
  assertDisposablePostgresTarget(connectionString, version.version, {
    expectedMajor: version.version.split(".")[0],
  });
  const runtimeUrl = new URL(connectionString);
  const runtimeProofPassword = randomUUID();
  runtimeUrl.username = "grainline_app_runtime";
  runtimeUrl.password = runtimeProofPassword;
  await database.query(`ALTER ROLE grainline_app_runtime PASSWORD '${runtimeProofPassword}'`);

  const prefix = `usab_${randomUUID().replaceAll("-", "")}`;
  const seller = `${prefix}_seller`, otherSeller = `${prefix}_other`;
  const buyer = `${prefix}_buyer`, staff = `${prefix}_staff`;
  const sellerProfile = `${prefix}_sp`, otherProfile = `${prefix}_osp`;
  const checks = [];
  const checked = async (label, run) => { await run(); checks.push(label); };

  async function runtime(who, sql, params = []) {
    const client = new pg.Client({ connectionString: runtimeUrl.toString() });
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout='8s'");
      if (who) await client.query("SELECT set_config('app.user_id',$1,true)", [who]);
      const result = await client.query(sql, params);
      await client.query("COMMIT");
      return result.rows;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      await client.end();
    }
  }

  await database.query(
    `INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt") VALUES
      ($1,$1||'_c',$1||'@example.test','Sam Account','USER',false,now(),now()),
      ($2,$2||'_c',$2||'@example.test','Other Account','USER',false,now(),now()),
      ($3,$3||'_c',$3||'@example.test','Bo Buyer','USER',false,now(),now()),
      ($4,$4||'_c',$4||'@example.test','Staff Person','EMPLOYEE',false,now(),now())`,
    [seller, otherSeller, buyer, staff],
  );
  await database.query(
    `INSERT INTO public."SellerProfile"
       (id,"userId","ownerAccountActive","displayName","displayNameNormalized",
        "createdAt","updatedAt","chargesEnabled","stripeAccountSupported","vacationMode")
     VALUES ($1,$2,true,'Oak & Iron Shop','oak & iron shop',now(),now(),true,true,false),
            ($3,$4,true,'Other Shop','other shop',now(),now(),true,true,false)`,
    [sellerProfile, seller, otherProfile, otherSeller],
  );
  const order = (suffix, profile, status, ageHours, deadlineHours = null) => ({
    id: `${prefix}_o_${suffix}`, profile, status, ageHours, deadlineHours,
  });
  const orders = [
    order("pending", sellerProfile, "PENDING", 10, 48),
    order("partial", sellerProfile, "PENDING", 9, 24),
    order("refunded", sellerProfile, "PENDING", 8),
    order("shipped", sellerProfile, "SHIPPED", 7),
    order("pickup", sellerProfile, "READY_FOR_PICKUP", 6),
    order("delivered", sellerProfile, "DELIVERED", 5),
    order("foreign", otherProfile, "PENDING", 4),
  ];
  const listings = { [sellerProfile]: `${prefix}_l`, [otherProfile]: `${prefix}_ol` };
  for (const [profile, listingId] of Object.entries(listings)) {
    await database.query(
      `INSERT INTO public."Listing"
         (id,"sellerId",title,description,"priceCents",currency,status,"listingType",
          "stockQuantity","isPrivate","createdAt","updatedAt")
       VALUES ($1,$2,'Usability fixture','Disposable fixture',1000,'usd','ACTIVE','IN_STOCK',5,false,now(),now())`,
      [listingId, profile],
    );
  }
  // An Order and its items must commit together (deferred seller-key check).
  await database.query("BEGIN");
  for (const [index, row] of orders.entries()) {
    await database.query(
      `INSERT INTO public."Order"
         (id,"buyerId","sellerProfileId","createdAt","paidAt","stripeSessionId",currency,
          "chargedTotalCents","itemsSubtotalCents","shippingAmountCents","taxAmountCents",
          "fulfillmentMethod","fulfillmentStatus","processingDeadline")
       VALUES ($1,$2,$3,now() - make_interval(hours => $4),now(),$5,'usd',1200,1000,200,0,
               $6::public."FulfillmentMethod",$7::public."FulfillmentStatus",
               CASE WHEN $8::integer IS NULL THEN NULL ELSE now() + make_interval(hours => $8::integer) END)`,
      [row.id, buyer, row.profile, row.ageHours, `cs_${prefix}_${index}`,
        row.status === "READY_FOR_PICKUP" ? "PICKUP" : "SHIPPING", row.status, row.deadlineHours],
    );
    await database.query(
      `INSERT INTO public."OrderItem" (id,"orderId","listingId","sellerProfileId",quantity,"priceCents","createdAt")
       VALUES ($1,$2,$3,$4,1,1000,now())`,
      [`${row.id}_item`, row.id, listings[row.profile], row.profile],
    );
  }
  await database.query("COMMIT");
  await database.query(
    `UPDATE public."Order" SET "sellerRefundId"='re_'||id,"sellerRefundAmountCents"=
       CASE WHEN id=$1 THEN 500 ELSE 1200 END WHERE id IN ($1,$2)`,
    [`${prefix}_o_partial`, `${prefix}_o_refunded`],
  );

  await checked("seller tab counts group by fulfillment and treat only a full refund as done", async () => {
    const rows = await runtime(seller, "SELECT * FROM public.grainline_order_seller_group_counts($1)", [seller]);
    assert.deepEqual(rows, [{ all_count: "6", to_ship_count: "2", sent_count: "2", done_count: "2" }]);
  });
  await checked("each tab page returns only its own orders, newest first, with the ship-by deadline", async () => {
    const page = async (group) => (await runtime(
      seller,
      "SELECT order_id,list_group,processing_deadline_epoch_millis FROM public.grainline_order_seller_group_page($1,$2,50,NULL,NULL,false)",
      [seller, group],
    ));
    const toShip = await page("TO_SHIP");
    assert.deepEqual(toShip.map((row) => row.order_id), [`${prefix}_o_partial`, `${prefix}_o_pending`]);
    assert.ok(toShip.every((row) => row.list_group === "TO_SHIP" && row.processing_deadline_epoch_millis !== null));
    assert.deepEqual((await page("SENT")).map((row) => row.order_id), [`${prefix}_o_pickup`, `${prefix}_o_shipped`]);
    assert.deepEqual((await page("DONE")).map((row) => row.order_id), [`${prefix}_o_delivered`, `${prefix}_o_refunded`]);
    const all = await page("ALL");
    assert.equal(all.length, 6);
    assert.ok(!all.some((row) => row.order_id === `${prefix}_o_foreign`));
  });
  await checked("keyset cursors page older and newer within one tab", async () => {
    const first = await runtime(seller,
      "SELECT order_id,created_at_epoch_millis FROM public.grainline_order_seller_group_page($1,'ALL',2,NULL,NULL,false)", [seller]);
    assert.deepEqual(first.map((row) => row.order_id), [`${prefix}_o_delivered`, `${prefix}_o_pickup`]);
    const last = first.at(-1);
    const older = await runtime(seller,
      "SELECT order_id,created_at_epoch_millis FROM public.grainline_order_seller_group_page($1,'ALL',2,$2,$3,false)",
      [seller, last.created_at_epoch_millis, last.order_id]);
    assert.deepEqual(older.map((row) => row.order_id), [`${prefix}_o_shipped`, `${prefix}_o_refunded`]);
    const newer = await runtime(seller,
      "SELECT order_id FROM public.grainline_order_seller_group_page($1,'ALL',2,$2,$3,true)",
      [seller, older[0].created_at_epoch_millis, older[0].order_id]);
    assert.deepEqual(newer.map((row) => row.order_id), [`${prefix}_o_delivered`, `${prefix}_o_pickup`]);
  });
  await checked("invalid tab, limit or cursor input is rejected and the helper is owner-only", async () => {
    for (const params of [
      [seller, "BOGUS", 10, null, null, false],
      [seller, "ALL", 0, null, null, false],
      [seller, "ALL", 10, 1, null, false],
      [seller, "ALL", 10, null, null, true],
    ]) {
      await assert.rejects(
        runtime(seller, "SELECT * FROM public.grainline_order_seller_group_page($1,$2,$3,$4,$5,$6)", params),
        (error) => error.code === "23514",
      );
    }
    await assert.rejects(
      runtime(seller, "SELECT public.grainline_order_seller_list_group($1)", [`${prefix}_o_pending`]),
      (error) => error.code === "42501",
    );
  });

  const caseId = `${prefix}_case`;
  // A human-opened Case and its opening message commit together.
  await database.query("BEGIN");
  await database.query(
    `INSERT INTO public."Case" (id,"orderId","buyerId","sellerId",reason,description,status,"sellerRespondBy","createdAt","updatedAt")
     VALUES ($1,$2,$3,$4,'DAMAGED','A synthetic damaged-item case description.','OPEN',now()+interval '2 day',now(),now())`,
    [caseId, `${prefix}_o_delivered`, buyer, seller],
  );
  await database.query(
    `INSERT INTO public."CaseMessage" (id,"caseId","authorId","authorKind",body,"createdAt")
     VALUES ($1,$2,$3,'BUYER','A synthetic damaged-item case description.',now())`,
    [`${caseId}_m`, caseId, buyer],
  );
  await database.query("COMMIT");
  await checked("staff Case queue labels the seller by shop name", async () => {
    const rows = await runtime(staff,
      "SELECT cases FROM public.grainline_case_staff_queue($1,'OPEN',1,50)", [staff]);
    const found = rows[0].cases.find((entry) => entry.id === caseId);
    assert.equal(found.sellerLabel, "Oak & Iron Shop");
    assert.deepEqual(Object.keys(found).sort(), [
      "buyerLabel", "buyerSecondaryEmail", "createdAt", "id", "messageCount",
      "orderId", "reason", "sellerLabel", "status",
    ]);
  });
  await checked("staff Case queue falls back to the account name when the shop name is blank", async () => {
    await database.query(`UPDATE public."SellerProfile" SET "displayName"='  ' WHERE id=$1`, [sellerProfile]);
    try {
      const rows = await runtime(staff,
        "SELECT cases FROM public.grainline_case_staff_queue($1,'OPEN',1,50)", [staff]);
      assert.equal(rows[0].cases.find((entry) => entry.id === caseId).sellerLabel, "Sam Account");
    } finally {
      await database.query(`UPDATE public."SellerProfile" SET "displayName"='Oak & Iron Shop' WHERE id=$1`, [sellerProfile]);
    }
  });
  await checked("non-staff callers get no Case queue rows", async () => {
    assert.deepEqual(await runtime(buyer,
      "SELECT * FROM public.grainline_case_staff_queue($1,NULL,1,50)", [buyer]), []);
  });

  const notifications = [
    ["NEW_ORDER", false], ["NEW_MESSAGE", false], ["NEW_FOLLOWER", true],
    ["REFUND_ISSUED", true], ["NEW_REVIEW", false],
  ];
  for (const [index, [type, read]] of notifications.entries()) {
    await database.query(
      `INSERT INTO public."Notification" (id,"userId",type,title,body,read,"createdAt")
       VALUES ($1,$2,$3::public."NotificationType",'Title','Body',$4,now() - make_interval(mins => $5))`,
      [`${prefix}_n${index}`, seller, type, read, index],
    );
  }
  await database.query(
    `INSERT INTO public."Notification" (id,"userId",type,title,body,read,"createdAt")
     VALUES ($1,$2,'NEW_ORDER','Title','Body',false,now())`,
    [`${prefix}_foreign_n`, buyer],
  );
  const filtered = (who, filter) => runtime(who,
    "SELECT id,type,total,\"unreadCount\" FROM public.grainline_notification_filtered_page($1,$2,1,20)",
    [who, filter]);
  await checked("notification filters select unread, orders, messages and everything else", async () => {
    const ids = async (filter) => (await filtered(seller, filter)).map((row) => row.id);
    assert.deepEqual(await ids("UNREAD"), [`${prefix}_n0`, `${prefix}_n1`, `${prefix}_n4`]);
    assert.deepEqual(await ids("ORDERS"), [`${prefix}_n0`, `${prefix}_n3`]);
    assert.deepEqual(await ids("MESSAGES"), [`${prefix}_n1`]);
    assert.deepEqual(await ids("ACTIVITY"), [`${prefix}_n2`, `${prefix}_n4`]);
    const orders = await filtered(seller, "ORDERS");
    assert.ok(orders.every((row) => row.total === "2" && row.unreadCount === "3"));
  });
  await checked("notification filters never return another user's rows and reject unknown filters", async () => {
    assert.deepEqual((await filtered(buyer, "ORDERS")).map((row) => row.id), [`${prefix}_foreign_n`]);
    await assert.rejects(filtered(seller, "ALL"), (error) => error.code === "22023");
  });
  await checked("an empty filter returns one summary row with no notification", async () => {
    await database.query(`DELETE FROM public."Notification" WHERE id=$1`, [`${prefix}_n1`]);
    const rows = await filtered(seller, "MESSAGES");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, null);
    assert.equal(rows[0].total, "0");
  });

  await checked("a full refund in flight stays visible until the provider confirms it", async () => {
    const orderId = prefix + "_o_pending";
    const suffix = prefix.replaceAll("_", "");
    await database.query(
      `UPDATE public."Order" SET "stripePaymentIntentId"=$2,"stripeChargeId"=$3,
         "stripeTransferId"=$4 WHERE id=$1`,
      [orderId, "pi_" + suffix, "ch_" + suffix, "tr_" + suffix],
    );
    // Exercise the application's actual transaction as the runtime login.
    // Simulate changes between the earlier preflight and the locked claim.
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: runtimeUrl.toString() }) });
    let claim;
    try {
      const { claimSellerOrderRefund, SellerRefundConfirmationChanged } = loadWithStubs(
        "src/lib/orderRefundClaimAuthority.ts", { "@/lib/db": { prisma } },
      );
      const request = { actorUserId: seller, orderId, amountCents: 1200, currency: "usd", intent: "START" };
      for (const change of [{ intent: "RETRY" }, { amountCents: 1199 }, { currency: "cad" }]) {
        await assert.rejects(claimSellerOrderRefund({ ...request, ...change }), SellerRefundConfirmationChanged);
        const row = (await database.query(
          'SELECT "refundClaimId", "sellerRefundId" FROM public."Order" WHERE id=$1', [orderId],
        )).rows[0];
        assert.deepEqual(row, { refundClaimId: null, sellerRefundId: null });
      }
      claim = await claimSellerOrderRefund(request);
      assert.equal(claim.action, "claimed");
      await assert.rejects(claimSellerOrderRefund(request), SellerRefundConfirmationChanged);
      const replay = await claimSellerOrderRefund({ ...request, intent: "RETRY" });
      assert.equal(replay.action, "replay");
      assert.equal(replay.claimId, claim.claimId);
      assert.equal(replay.claimGeneration, claim.claimGeneration);
      assert.equal(replay.idempotencyScope, claim.idempotencyScope);
    } finally {
      await prisma.$disconnect();
    }
    const [{ result }] = await runtime(seller,
      "SELECT public.grainline_seller_refund_record($1,$2,$3,'re_'||$4,'pending','trr_'||$4,1150) AS result",
      [seller, claim.claimId, claim.claimGeneration, suffix]);
    assert.equal(result.action, "recorded");
    assert.equal(result.refundAmountCents, 1200);
    const outcomes = (who) => runtime(who,
      "SELECT status FROM public.grainline_order_payment_seller_refund_outcomes($1,ARRAY[$2]::text[])",
      [who, orderId]);
    assert.deepEqual(await outcomes(seller), [{ status: "pending" }]);
    assert.deepEqual(await outcomes(otherSeller), []);
    const groups = await runtime(seller,
      "SELECT list_group FROM public.grainline_order_seller_group_page($1,'ALL',50,NULL,NULL,false) WHERE order_id=$2",
      [seller, orderId]);
    assert.deepEqual(groups, [{ list_group: "TO_SHIP" }]);
    assert.deepEqual(await runtime(seller, "SELECT * FROM public.grainline_order_seller_group_counts($1)", [seller]),
      [{ all_count: "6", to_ship_count: "2", sent_count: "2", done_count: "2" }]);
  });

  await checked("delivery readiness and completion agree for the same owner and package", async () => {
    const settings = async (assignments) => database.query(
      'UPDATE public."SellerProfilePrivate" SET ' + assignments + ' WHERE "sellerProfileId"=$1', [sellerProfile]);
    const shop = async (assignments) => database.query(
      'UPDATE public."SellerProfile" SET ' + assignments + ' WHERE id=$1', [sellerProfile]);
    const item = async (assignments) => database.query(
      'UPDATE public."Listing" SET ' + assignments + ' WHERE id=$1', [listings[sellerProfile]]);
    const read = (actor = seller) => runtime(actor,
      "SELECT * FROM public.grainline_seller_owner_delivery_state($1)", [sellerProfile]);
    const complete = async (actor = seller, user = seller) => (await runtime(actor,
      "SELECT public.grainline_seller_owner_onboarding_complete($1,$2) AS ok", [user, sellerProfile]))[0].ok;
    const ready = async (expected, hasListing = true, hasPublicStock = true) => {
      assert.deepEqual(await read(), [{ deliveryReady: expected, hasListing, hasPublicStock }]);
    };

    await settings(`"onboardingStep"=5, "stripeAccountId"='acct_' || $1, "shipFromCity"='Austin',
      "shipFromState"='TX', "shipFromPostal"='78701', "shipFromLine1"='1 Example St', "shipFromCountry"=NULL`);
    await shop('"shippingFlatRateCents"=NULL,"freeShippingOverCents"=100,"allowLocalPickup"=false');
    assert.equal(await complete(), false, "an address and standalone free threshold cannot price a parcel");
    await ready(false);
    await item('"packagedWeightGrams"=800, "packagedWidthCm"=20, "packagedLengthCm"=25');
    await ready(false);
    await settings('"defaultPkgHeightCm"=8');
    await ready(true);
    await settings(`"shipFromPostal"=' \t '`);
    await ready(false);
    await settings(`"shipFromPostal"='78701'`);
    await database.query(
      `INSERT INTO public."Listing"
        (id,"sellerId",title,description,"priceCents",status,"listingType","stockQuantity","updatedAt")
       VALUES ($1,$2,'Second piece','Fixture',1200,'ACTIVE','IN_STOCK',5,now())`, [prefix + "_second", sellerProfile]);
    await ready(false);
    await settings('"defaultPkgLengthCm"=25, "defaultPkgWidthCm"=20, "defaultPkgWeightGrams"=900');
    await ready(true);
    await item('"packagedWeightGrams"=500000, "packagedWidthCm"=1000');
    await ready(true);
    await item('"packagedWeightGrams"=500001');
    await ready(false);
    assert.equal(await complete(), false);
    await item('"packagedWeightGrams"=800, "packagedWidthCm"=1000.1');
    await ready(false);
    await item('"packagedWeightGrams"=0, "packagedWidthCm"=20');
    await ready(false);
    await settings('"useCalculatedShipping"=true');
    await shop('"shippingFlatRateCents"=0');
    await ready(true);
    await shop('"shippingFlatRateCents"=500000');
    await ready(true);
    await shop('"shippingFlatRateCents"=NULL, "allowLocalPickup"=true');
    await ready(true);
    assert.deepEqual(await read(otherSeller), []);
    assert.deepEqual(await read(null), []);
    assert.equal(await complete(otherSeller), false);
    assert.equal(await complete(null), false);
    assert.equal(await complete(seller, otherSeller), false);
    await shop('"chargesEnabled"=false');
    assert.equal(await complete(), false);
    await shop('"chargesEnabled"=true');
    await settings('"stripeAccountId"=NULL');
    assert.equal(await complete(), false);
    await settings(`"stripeAccountId"='acct_' || $1, "onboardingStep"=4`);
    assert.equal(await complete(), false);
    await settings('"onboardingStep"=5');
    await database.query(`UPDATE public."Listing" SET status='DRAFT' WHERE "sellerId"=$1`, [sellerProfile]);
    await ready(true, true, false);
    await shop('"allowLocalPickup"=false');
    await settings('"defaultPkgWeightGrams"=500001');
    await ready(false, true, false);
    await settings('"defaultPkgWeightGrams"=500000, "defaultPkgHeightCm"=1001');
    await ready(false, true, false);
    await settings('"defaultPkgHeightCm"=1000');
    await ready(true, true, false);
    await shop('"allowLocalPickup"=true');
    await database.query('UPDATE public."Listing" SET "archivedAt"=now() WHERE "sellerId"=$1', [sellerProfile]);
    await ready(true, false, false);
    assert.equal(await complete(), false);
    const summary = async () => (await runtime(seller,
      'SELECT "totalListingCount", "latestListingId" FROM public.grainline_seller_owner_onboarding_state($1)',
      [sellerProfile]))[0];
    assert.deepEqual(await summary(), { totalListingCount: "0", latestListingId: null });
    await item('"archivedAt"=NULL');
    await database.query('UPDATE public."Listing" SET "createdAt"=now()+interval \'1 day\' WHERE id=$1', [prefix + "_second"]);
    assert.deepEqual(await summary(), { totalListingCount: "1", latestListingId: listings[sellerProfile] });
    await database.query('UPDATE public."User" SET banned=true WHERE id=$1', [seller]);
    assert.deepEqual(await read(), []);
    assert.equal(await complete(), false);
    await database.query('UPDATE public."User" SET banned=false WHERE id=$1', [seller]);
    await shop('"ownerAccountActive"=true, "chargesEnabled"=true');
    const stored = async () => (await database.query(
      'SELECT "onboardingComplete" AS done FROM public."SellerProfilePrivate" WHERE "sellerProfileId"=$1',
      [sellerProfile])).rows[0].done;
    assert.equal(await stored(), false);
    assert.equal(await complete(), true, "setup can finish with a saved draft, without claiming it is public");
    assert.equal(await stored(), true);
  });

  return { checks };
}
