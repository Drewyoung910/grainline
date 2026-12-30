import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "prisma/migrations/20260901010000_prepare_order_participant_detail_authority/migration.sql",
  "utf8",
);
const projectionMigration = readFileSync(
  "prisma/migrations/20260901100000_prepare_order_participant_detail_projection/migration.sql",
  "utf8",
);
const snapshotCorrectionMigration = readFileSync(
  "prisma/migrations/20260901105000_correct_order_participant_snapshot_projection/migration.sql",
  "utf8",
);
const receiptMigration = readFileSync(
  "prisma/migrations/20260901110000_prepare_order_checkout_receipt_authority/migration.sql",
  "utf8",
);
const deauthorizationProjectionCorrection = readFileSync(
  "prisma/migrations/20260926012200_correct_order_seller_deauthorization_projection/migration.sql",
  "utf8",
);
const deauthorizedCaseAccessCorrection = readFileSync(
  process.env.ORDER_DEAUTHORIZED_CASE_ACCESS_MIGRATION_PATH
    ?? "prisma/migrations/20260928010000_correct_order_deauthorized_case_access/migration.sql",
  "utf8",
);
const labelAuthorityMigration = readFileSync(
  "prisma/migrations/20260901140000_prepare_order_label_authority/migration.sql",
  "utf8",
);
const sellerBuyerEmailProjectionMigration = readFileSync(
  process.env.ORDER_SELLER_BUYER_EMAIL_PROJECTION_MIGRATION_PATH
    ?? "prisma/migrations/20260928213000_remove_seller_buyer_email_projection/migration.sql",
  "utf8",
);
const sellerBuyerEmailProjectionRetirement = readFileSync(
  process.env.ORDER_SELLER_EMAIL_PROJECTION_RETIREMENT_MIGRATION_PATH
    ?? "prisma/migrations/20260928220000_retire_seller_buyer_email_projection_predecessors/migration.sql",
  "utf8",
);

function migrationFunction(source, functionName, createMarker = "CREATE FUNCTION") {
  const marker = `${createMarker} public.${functionName}(`;
  const start = source.indexOf(marker);
  const closing = `$${functionName}$;`;
  const end = source.indexOf(closing, start);
  assert.ok(start >= 0 && end > start, `missing ${functionName}`);
  return source.slice(start, end + closing.length);
}

function correctionFunction(functionName, createMarker) {
  return migrationFunction(deauthorizedCaseAccessCorrection, functionName, createMarker);
}

async function createDatabase() {
  const database = new PGlite();
  await database.exec(`
    CREATE ROLE grainline_app_runtime LOGIN NOINHERIT;
    CREATE TABLE public."User" (
      id text PRIMARY KEY,
      banned boolean NOT NULL DEFAULT false,
      "deletedAt" timestamp(3) without time zone
    );
    CREATE TABLE public."SellerProfile" (
      id text PRIMARY KEY,
      "userId" text NOT NULL UNIQUE REFERENCES public."User"(id),
      "chargesEnabled" boolean NOT NULL DEFAULT true,
      "stripeAccountVersion" text,
      "vacationMode" boolean NOT NULL DEFAULT false
    );
    CREATE TABLE public."Listing" (
      id text PRIMARY KEY,
      status text NOT NULL,
      "sellerId" text NOT NULL REFERENCES public."SellerProfile"(id),
      "isPrivate" boolean NOT NULL DEFAULT false,
      "reservedForUserId" text REFERENCES public."User"(id)
    );
    CREATE TABLE public."Order" (
      id text PRIMARY KEY,
      "buyerId" text REFERENCES public."User"(id),
      "sellerProfileId" text REFERENCES public."SellerProfile"(id),
      "stripeSessionId" text UNIQUE,
      "createdAt" timestamp(3) without time zone NOT NULL,
      "paidAt" timestamp(3) without time zone,
      currency varchar(3) NOT NULL DEFAULT 'usd',
      "itemsSubtotalCents" integer NOT NULL DEFAULT 0,
      "shippingTitle" varchar(200),
      "shippingAmountCents" integer NOT NULL DEFAULT 0,
      "taxAmountCents" integer NOT NULL DEFAULT 0,
      "fulfillmentMethod" text,
      "fulfillmentStatus" text NOT NULL DEFAULT 'PENDING',
      "trackingCarrier" varchar(100),
      "trackingNumber" varchar(100),
      "pickupReadyAt" timestamp(3) without time zone,
      "pickedUpAt" timestamp(3) without time zone,
      "shippedAt" timestamp(3) without time zone,
      "deliveredAt" timestamp(3) without time zone,
      "estimatedDeliveryDate" timestamp(3) without time zone,
      "processingDeadline" timestamp(3) without time zone,
      "shippingCarrier" varchar(100),
      "shippingService" varchar(100),
      "reviewNeeded" boolean NOT NULL DEFAULT false,
      "reviewNote" text,
      "sellerDeauthorizedAt" timestamp(3) without time zone,
      "giftNote" varchar(500),
      "giftWrapping" boolean NOT NULL DEFAULT false,
      "giftWrappingPriceCents" integer,
      "buyerDataPurgedAt" timestamp(3) without time zone,
      "shipToLine1" varchar(200),
      "shipToLine2" varchar(200),
      "shipToCity" varchar(100),
      "shipToState" varchar(50),
      "shipToPostalCode" varchar(20),
      "shipToCountry" varchar(2),
      "buyerName" varchar(200),
      "buyerEmail" varchar(254),
      "sellerNotes" varchar(2000),
      "sellerRefundId" varchar(255),
      "sellerRefundAmountCents" integer,
      "labelStatus" text,
      "labelUrl" varchar(2048),
      "labelCarrier" varchar(100),
      "labelTrackingNumber" varchar(100),
      "labelPurchasedAt" timestamp(3) without time zone
    );
    CREATE TABLE public."OrderItem" (
      id text PRIMARY KEY,
      "orderId" text NOT NULL REFERENCES public."Order"(id),
      "listingId" text NOT NULL REFERENCES public."Listing"(id),
      "priceCents" integer NOT NULL,
      quantity integer NOT NULL,
      "listingSnapshot" jsonb,
      "selectedVariants" jsonb,
      "createdAt" timestamp(3) without time zone NOT NULL
    );
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."Order", public."OrderItem"
      TO grainline_app_runtime;
    GRANT SELECT ON TABLE public."User", public."SellerProfile", public."Listing"
      TO grainline_app_runtime;

    INSERT INTO public."User" (id, "deletedAt") VALUES
      ('buyer-1', NULL), ('buyer-2', NULL), ('buyer-deleted', '2026-08-31 12:00:00'),
      ('seller-user-1', NULL), ('seller-user-2', NULL);
    INSERT INTO public."SellerProfile" (id, "userId") VALUES
      ('seller-1', 'seller-user-1'), ('seller-2', 'seller-user-2');
    INSERT INTO public."Listing" (
      id, status, "sellerId", "isPrivate", "reservedForUserId"
    ) VALUES
      ('listing-active', 'ACTIVE', 'seller-1', false, NULL),
      ('listing-hidden', 'HIDDEN', 'seller-1', false, NULL),
      ('listing-sold-out', 'SOLD_OUT', 'seller-1', false, NULL),
      ('listing-private-reserved', 'ACTIVE', 'seller-1', true, 'buyer-1'),
      ('listing-private-other', 'ACTIVE', 'seller-1', true, 'buyer-2');
    INSERT INTO public."Order" (
      id, "buyerId", "sellerProfileId", "stripeSessionId", "createdAt", "paidAt", currency,
      "itemsSubtotalCents", "shippingTitle", "shippingAmountCents", "taxAmountCents",
      "fulfillmentMethod", "fulfillmentStatus", "trackingCarrier", "trackingNumber",
      "shippedAt", "estimatedDeliveryDate", "processingDeadline", "shippingCarrier",
      "shippingService", "reviewNeeded", "reviewNote", "giftNote", "giftWrapping",
      "giftWrappingPriceCents", "shipToLine1", "shipToCity", "shipToState",
      "shipToPostalCode", "shipToCountry", "buyerName", "buyerEmail", "sellerNotes",
      "sellerRefundId", "sellerRefundAmountCents", "labelStatus", "labelUrl",
      "labelCarrier", "labelTrackingNumber", "labelPurchasedAt"
    ) VALUES (
      'order-1', 'buyer-1', 'seller-1', 'cs_paid_order_1',
      '2026-08-31 10:00:00', '2026-08-31 10:01:00', 'usd',
      500, 'Ground', 100, 50, 'SHIPPING', 'SHIPPED', 'UPS', 'track-1',
      '2026-08-31 11:00:00', '2026-09-04 11:00:00', '2026-09-02 11:00:00', 'UPS',
      'Ground', true, 'Seller Stripe account was deauthorized after payment. Staff only details',
      'Private gift note', true, 25, '1 Main', 'Austin', 'TX', '78701', 'US',
      'Buyer One', 'buyer1@example.test', 'Seller-only note', 're_secret_provider_id', 500,
      'PURCHASED', 'https://labels.example.test/label.pdf', 'UPS', 'label-track',
      '2026-08-31 11:05:00'
    ), (
      'order-2', 'buyer-deleted', 'seller-1', 'cs_unpaid_order_2',
      '2026-08-31 09:00:00', NULL, 'usd',
      200, NULL, 0, 0, 'PICKUP', 'PENDING', NULL, NULL,
      NULL, NULL, NULL, NULL, NULL, false, NULL,
      'Should disappear', false, NULL, 'Old address', 'Austin', 'TX', '78701', 'US',
      'Deleted Buyer', 'deleted@example.test', 'Legacy note must disappear', 'pending', 200,
      'EXPIRED', 'https://labels.example.test/stale.pdf', 'UPS', 'stale-track',
      '2026-08-31 08:00:00'
    ), (
      'order-3', 'buyer-1', 'seller-1', 'cs_paid_order_3',
      '2026-08-31 08:00:00', '2026-08-31 08:01:00', 'usd',
      300, NULL, 0, 0, 'PICKUP', 'PICKED_UP', NULL, NULL,
      NULL, NULL, NULL, NULL, NULL, false, NULL,
      NULL, false, NULL, NULL, NULL, NULL, NULL, NULL,
      'Checkout Buyer Snapshot', 'snapshot@example.test', NULL, NULL, NULL,
      NULL, NULL, NULL, NULL, NULL
    );
    UPDATE public."Order"
       SET "buyerDataPurgedAt" = '2026-08-31 13:00:00'
     WHERE id = 'order-2';
    UPDATE public."Order"
       SET "sellerDeauthorizedAt" = '2026-08-31 12:30:00',
           "reviewNeeded" = false,
           "reviewNote" = 'Staff replaced the original deauthorization note'
     WHERE id = 'order-1';
    INSERT INTO public."OrderItem" (
      id, "orderId", "listingId", "priceCents", quantity,
      "listingSnapshot", "selectedVariants", "createdAt"
    ) VALUES (
      'item-1', 'order-1', 'listing-active', 500, 1,
      '{"title":"Table","description":"Snapshot","priceCents":500,"imageUrls":["https://img.example.test/a.jpg"],"category":"FURNITURE","tags":["oak"],"sellerName":"Maker One","capturedAt":"2026-08-31T10:00:00.000Z","listingType":"MADE_TO_ORDER","processingTimeMinDays":2,"processingTimeMaxDays":4,"shipsWithinDays":null,"unexpectedSecret":"must not escape"}',
      '[{"groupName":"Finish","optionLabel":"Natural","priceAdjustCents":0,"unexpectedSecret":"must not escape"}]',
      '2026-08-31 10:00:01'
    ), (
      'item-2', 'order-1', 'listing-hidden', 100, 2, NULL, NULL,
      '2026-08-31 10:00:02'
    ), (
      'item-3', 'order-1', 'listing-sold-out', 100, 1, NULL, NULL,
      '2026-08-31 10:00:03'
    ), (
      'item-4', 'order-1', 'listing-private-reserved', 100, 1, NULL, NULL,
      '2026-08-31 10:00:04'
    ), (
      'item-5', 'order-1', 'listing-private-other', 100, 1, NULL, NULL,
      '2026-08-31 10:00:05'
    ), (
      'item-6', 'order-3', 'listing-sold-out', 300, 1,
      '{"title":"Sold chair","priceCents":300,"imageUrls":[],"sellerName":"Maker One","listingType":"IN_STOCK","processingTimeMinDays":null,"processingTimeMaxDays":null,"shipsWithinDays":2}',
      NULL, '2026-08-31 08:00:01'
    );
  `);
  await database.exec(migration);
  await database.exec(deauthorizationProjectionCorrection);
  await database.exec(projectionMigration);
  await database.exec(snapshotCorrectionMigration);
  await database.exec(correctionFunction(
    "grainline_order_buyer_detail_v4",
    "CREATE FUNCTION",
  ));
  await database.exec(`
    REVOKE ALL ON FUNCTION public.grainline_order_buyer_detail_v4(text, text)
      FROM PUBLIC, grainline_app_runtime;
    GRANT EXECUTE ON FUNCTION public.grainline_order_buyer_detail_v4(text, text)
      TO grainline_app_runtime;
  `);
  await database.exec(receiptMigration);
  await database.exec(migrationFunction(
    labelAuthorityMigration,
    "grainline_order_seller_detail_v4",
  ));
  await database.exec(`
    REVOKE ALL ON FUNCTION public.grainline_order_seller_detail_v4(text, text)
      FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.grainline_order_seller_detail_v4(text, text)
      TO grainline_app_runtime;
  `);
  await database.exec(migrationFunction(
    sellerBuyerEmailProjectionMigration,
    "grainline_order_seller_detail_v5",
  ));
  await database.exec(`
    REVOKE ALL ON FUNCTION public.grainline_order_seller_detail_v5(text, text)
      FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.grainline_order_seller_detail_v5(text, text)
      TO grainline_app_runtime;
  `);
  for (const identity of [
    "grainline_order_seller_detail_v2(text, text)",
    "grainline_order_seller_detail_v3(text, text)",
    "grainline_order_seller_detail_v4(text, text)",
  ]) {
    assert.match(
      sellerBuyerEmailProjectionRetirement,
      new RegExp(`REVOKE EXECUTE ON FUNCTION public\\.${identity.replace(/[()]/g, "\\$&")}\\s+FROM grainline_app_runtime`),
    );
    await database.exec(`REVOKE EXECUTE ON FUNCTION public.${identity}
      FROM grainline_app_runtime`);
  }
  return database;
}

describe("Order participant detail authority", () => {
  it("classifies only this seller's candidate orders once for Sales counts and filtered pages", async () => {
    const history = readFileSync(
      process.env.ORDER_REFUND_HISTORY_MIGRATION_PATH ??
        "prisma/migrations/20261230123000_prepare_order_refund_history_readers/migration.sql", "utf8",
    );
    const summary = readFileSync(
      "prisma/migrations/20260901080000_prepare_order_participant_summary_authority/migration.sql", "utf8",
    );
    const database = await createDatabase();
    try {
      // Measure calls at the refund classification boundary, independent of timings or planner text.
      await database.exec(`
        INSERT INTO public."Order" (id, "sellerProfileId", "createdAt")
        SELECT 'other-' || n, 'seller-2', timestamp '2026-09-01' FROM generate_series(1, 7) AS n;
        CREATE SEQUENCE public.classifications;
        CREATE FUNCTION public.grainline_order_seller_list_group_v2(oid text)
        RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $test$
        BEGIN
          IF oid NOT IN ('order-1', 'order-2', 'order-3') THEN
            RAISE EXCEPTION 'An unrelated order was classified';
          END IF;
          PERFORM pg_catalog.nextval('public.classifications');
          RETURN CASE oid WHEN 'order-1' THEN 'TO_SHIP' WHEN 'order-2' THEN 'ON_HOLD' ELSE 'DONE' END;
        END
        $test$;
        ${migrationFunction(summary, "grainline_order_summary_items")}
        ${migrationFunction(history, "grainline_order_seller_group_counts_v2")}
        ${migrationFunction(history, "grainline_order_seller_group_page_v3")}
      `);
      const calls = async () => (await database.query(
        "SELECT CASE WHEN is_called THEN last_value ELSE 0 END::integer AS n FROM public.classifications",
      )).rows[0].n;
      const totals = await database.query(
        "SELECT * FROM public.grainline_order_seller_group_counts_v2('seller-user-1')",
      );
      assert.deepEqual(Object.values(totals.rows[0]).map(Number), [3, 1, 0, 1, 1]);
      assert.equal(await calls(), 3);
      const read = async (group, limit, cursor = null) => {
        await database.query("SELECT setval('public.classifications', 1, false)");
        const page = await database.query(
          "SELECT order_id FROM public.grainline_order_seller_group_page_v3('seller-user-1', $1, $2, $3, $4, false)",
          [group, limit, cursor ? Date.parse("2026-08-31T09:00:00Z") : null, cursor],
        );
        return page.rows.map(row => row.order_id);
      };
      assert.deepEqual(await read("ALL", 1), ["order-1"]);
      assert.equal(await calls(), 1);
      assert.deepEqual(await read("ON_HOLD", 25), ["order-2"]);
      assert.equal(await calls(), 3);
      assert.deepEqual(await read("DONE", 25, "order-2"), ["order-3"]);
      assert.equal(await calls(), 1);
    } finally {
      await database.close();
    }
  });

  it("returns one actor-bound buyer projection without provider identifiers", async () => {
    const database = await createDatabase();
    try {
      const result = await database.query(
        "SELECT * FROM public.grainline_order_buyer_detail_v4($1, $2)",
        ["buyer-1", "order-1"],
      );
      assert.equal(result.rows.length, 1);
      const row = result.rows[0];
      assert.equal(row.seller_refund_state, "RECORDED");
      assert.equal(row.seller_refund_amount_cents, 500);
      assert.equal(row.seller_user_id, "seller-user-1");
      assert.equal(row.deauthorized_case_access, true);
      assert.equal(row.case_open_label_blocked, false);
      assert.equal(JSON.stringify(row).includes("re_secret_provider_id"), false);
      assert.equal(JSON.stringify(row).includes("unexpectedSecret"), false);
      assert.deepEqual(
        row.items.map((item) => item.listingLinkAvailable),
        [true, false, true, true, false],
      );
      assert.equal(row.items[0].listingSnapshot.title, "Table");
      assert.equal(row.items[0].listingSnapshot.description, "Snapshot");
      assert.equal(row.items[0].listingSnapshot.priceCents, 500);
      assert.equal(row.items[0].listingSnapshot.category, "FURNITURE");
      assert.deepEqual(row.items[0].listingSnapshot.tags, ["oak"]);
      assert.equal(row.items[0].listingSnapshot.capturedAt, "2026-08-31T10:00:00.000Z");
      await database.exec(`
        UPDATE public."Order"
           SET "fulfillmentStatus" = 'PENDING'
         WHERE id = 'order-1'
      `);
      const activeLabel = await database.query(
        "SELECT deauthorized_case_access, case_open_label_blocked FROM public.grainline_order_buyer_detail_v4($1, $2)",
        ["buyer-1", "order-1"],
      );
      assert.equal(activeLabel.rows[0].deauthorized_case_access, false);
      assert.equal(activeLabel.rows[0].case_open_label_blocked, true);
      await database.exec(`
        UPDATE public."Order"
           SET "labelStatus" = NULL
         WHERE id = 'order-1'
      `);
      const noLabel = await database.query(
        "SELECT deauthorized_case_access, case_open_label_blocked FROM public.grainline_order_buyer_detail_v4($1, $2)",
        ["buyer-1", "order-1"],
      );
      assert.equal(noLabel.rows[0].deauthorized_case_access, true);
      assert.equal(noLabel.rows[0].case_open_label_blocked, false);
      assert.deepEqual(row.items[0].selectedVariants, [{
        groupName: "Finish",
        optionLabel: "Natural",
        priceAdjustCents: 0,
      }]);

      const foreign = await database.query(
        "SELECT * FROM public.grainline_order_buyer_detail_v4($1, $2)",
        ["buyer-2", "order-1"],
      );
      assert.equal(foreign.rows.length, 0);
    } finally {
      await database.close();
    }
  });

  it("returns durable seller fields without buyer email, with derived holds and purged buyer data", async () => {
    const database = await createDatabase();
    try {
      const result = await database.query(
        "SELECT * FROM public.grainline_order_seller_detail_v5($1, $2)",
        ["seller-user-1", "order-1"],
      );
      assert.equal(result.rows.length, 1);
      const row = result.rows[0];
      assert.equal(row.deauthorized_review_hold, true);
      assert.equal(row.seller_notes, "Seller-only note");
      assert.equal(row.label_status, "PURCHASED");
      assert.deepEqual(
        row.items.map((item) => item.listingLinkAvailable),
        [true, true, true, true, true],
      );
      assert.equal(JSON.stringify(row).includes("Staff only details"), false);
      assert.equal(JSON.stringify(row).includes("re_secret_provider_id"), false);
      assert.equal("buyer_email" in row, false);

      const purged = await database.query(
        "SELECT * FROM public.grainline_order_seller_detail_v5($1, $2)",
        ["seller-user-1", "order-2"],
      );
      assert.equal(purged.rows[0].buyer_name, null);
      assert.equal("buyer_email" in purged.rows[0], false);
      assert.equal(purged.rows[0].buyer_id, null);
      assert.equal(purged.rows[0].gift_note, null);
      assert.equal(purged.rows[0].ship_to_line_1, null);
      assert.equal(purged.rows[0].seller_notes, null);
      assert.equal("label_url" in purged.rows[0], false);
      assert.equal(purged.rows[0].label_tracking_number, null);
      assert.equal(purged.rows[0].seller_refund_state, "PROCESSING");
      assert.equal(purged.rows[0].seller_refund_amount_cents, null);

      const foreign = await database.query(
        "SELECT * FROM public.grainline_order_seller_detail_v5($1, $2)",
        ["seller-user-2", "order-1"],
      );
      assert.equal(foreign.rows.length, 0);
    } finally {
      await database.close();
    }
  });

  it("suppresses unavailable contact targets and inactive actors", async () => {
    const database = await createDatabase();
    try {
      await database.exec(`UPDATE public."User" SET banned = true WHERE id = 'seller-user-1'`);
      const buyerView = await database.query(
        "SELECT * FROM public.grainline_order_buyer_detail_v4($1, $2)",
        ["buyer-1", "order-1"],
      );
      assert.equal(buyerView.rows[0].seller_user_id, null);
      const sellerView = await database.query(
        "SELECT * FROM public.grainline_order_seller_detail_v5($1, $2)",
        ["seller-user-1", "order-1"],
      );
      assert.equal(sellerView.rows.length, 0);

      await database.exec(`
        UPDATE public."User" SET banned = false WHERE id = 'seller-user-1';
        UPDATE public."User" SET banned = true WHERE id = 'buyer-1';
      `);
      const inactiveBuyer = await database.query(
        "SELECT * FROM public.grainline_order_buyer_detail_v4($1, $2)",
        ["buyer-1", "order-1"],
      );
      assert.equal(inactiveBuyer.rows.length, 0);
      const sellerWithUnavailableBuyer = await database.query(
        "SELECT * FROM public.grainline_order_seller_detail_v5($1, $2)",
        ["seller-user-1", "order-1"],
      );
      assert.equal(sellerWithUnavailableBuyer.rows[0].buyer_id, null);
      assert.equal(sellerWithUnavailableBuyer.rows[0].buyer_name, "Buyer One");
    } finally {
      await database.close();
    }
  });

  it("returns only paid buyer-owned checkout receipts from retained snapshots", async () => {
    const database = await createDatabase();
    try {
      const result = await database.query(`
        SELECT *
          FROM public.grainline_order_buyer_receipts_by_sessions(
            'buyer-1',
            ARRAY['cs_paid_order_3', 'cs_unpaid_order_2', 'cs_paid_order_1']::text[]
          )
      `);
      assert.deepEqual(result.rows.map((row) => row.order_id), ["order-1", "order-3"]);
      assert.deepEqual(
        result.rows.map((row) => row.buyer_label),
        ["Buyer One", "Checkout Buyer Snapshot"],
      );
      assert.equal(result.rows[0].paid_at_epoch_millis > 0, true);
      assert.equal(result.rows[1].items[0].listingSnapshot.title, "Sold chair");
      assert.equal(result.rows[1].items[0].listingLinkAvailable, true);
      assert.equal(JSON.stringify(result.rows).includes("cs_paid_order_1"), false);

      const foreign = await database.query(`
        SELECT *
          FROM public.grainline_order_buyer_receipts_by_sessions(
            'buyer-2',
            ARRAY['cs_paid_order_1']::text[]
          )
      `);
      assert.equal(foreign.rows.length, 0);

      await database.exec(`UPDATE public."User" SET banned = true WHERE id = 'buyer-1'`);
      const inactive = await database.query(`
        SELECT *
          FROM public.grainline_order_buyer_receipts_by_sessions(
            'buyer-1',
            ARRAY['cs_paid_order_1']::text[]
          )
      `);
      assert.equal(inactive.rows.length, 0);
    } finally {
      await database.close();
    }
  });

  it("renders verified receipts through the buyer projections without table privileges", async () => {
    const { receiptPage } = await import("./helpers/checkout-receipt-page.mjs");
    const database = await createDatabase();
    try {
      const payment = readFileSync(
        "prisma/migrations/20260829020000_prepare_order_payment_event_read_authority/migration.sql", "utf8",
      );
      const history = readFileSync(
        process.env.ORDER_REFUND_HISTORY_MIGRATION_PATH ??
          "prisma/migrations/20261230123000_prepare_order_refund_history_readers/migration.sql", "utf8",
      );
      const evidence = history.slice(
        history.indexOf("CREATE FUNCTION public.grainline_order_refund_evidence_v2("),
        history.indexOf("CREATE FUNCTION public.grainline_order_seller_list_group_v2("),
      );
      // Keep the fixture subtotal consistent with its five item lines.
      await database.exec(`
        UPDATE public."Order" SET "itemsSubtotalCents" = 1000 WHERE id = 'order-1';
        CREATE TABLE public."OrderPaymentEvent" (
          id text PRIMARY KEY, "orderId" text, "eventType" text, "amountCents" integer,
          currency text, status text, "createdAt" timestamp(3)
        );
        INSERT INTO public."OrderPaymentEvent"
          VALUES ('event', 'order-3', 'REFUND', 300, 'usd', 'pending', '2026-08-31 15:00:00');
        ${migrationFunction(payment, "grainline_order_payment_buyer_refund_outcomes")}
        REVOKE ALL ON FUNCTION public.grainline_order_payment_buyer_refund_outcomes(text,text[]) FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION public.grainline_order_payment_buyer_refund_outcomes(text,text[]) TO grainline_app_runtime;
        ALTER TABLE public."Order" ADD COLUMN "stripeChargeId" text, ADD COLUMN "chargedTotalCents" integer,
          ADD COLUMN "refundClaimId" text, ADD COLUMN "caseResolutionClaimId" text,
          ADD COLUMN "sellerRefundLockedAt" timestamp, ADD COLUMN "blockedCheckoutRefundRequiredAt" timestamp,
          ADD COLUMN "blockedCheckoutRefundRecordedAt" timestamp;
        UPDATE public."Order" SET "stripeChargeId"='ch_receipt1', "chargedTotalCents"=1175,
          "sellerRefundId"='re_secret' WHERE id='order-1';
        UPDATE public."Order" SET "stripeChargeId"='ch_receipt3', "chargedTotalCents"=300 WHERE id='order-3';
        CREATE TABLE public."SystemAuditLog" ("targetType" text, "targetId" text, action text, "actorId" text, metadata jsonb);
        CREATE TABLE public."StripeWebhookEvent" (id text, type text, "sourceObjectId" text, "processedAt" timestamp, "lastError" text);
        ALTER TABLE public."OrderPaymentEvent" ADD COLUMN "stripeObjectId" text, ADD COLUMN "stripeObjectType" text,
          ADD COLUMN "stripeEventId" text, ADD COLUMN "stripeEventCreatedSeconds" bigint,
          ADD COLUMN reason text, ADD COLUMN metadata jsonb;
        ${evidence}
        ${migrationFunction(history, "grainline_order_payment_buyer_refund_outcomes_v2")}
        REVOKE ALL ON FUNCTION public.grainline_order_refund_evidence_v2(text) FROM PUBLIC;
        REVOKE ALL ON FUNCTION public.grainline_order_payment_buyer_refund_outcomes_v2(text,text[]) FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION public.grainline_order_payment_buyer_refund_outcomes_v2(text,text[]) TO grainline_app_runtime;
        -- Saved amounts alone cannot confirm a refund. Exercise the original
        -- saved-only row before adding the corroborating records.
        DO $verify$
        BEGIN
          IF (SELECT evidence_state FROM public.grainline_order_payment_buyer_refund_outcomes_v2(
            'buyer-1', ARRAY['order-1'])) IS DISTINCT FROM 'REVIEW' THEN
            RAISE EXCEPTION 'Saved-only refund needs review';
          END IF;
        END
        $verify$;
        INSERT INTO public."OrderPaymentEvent" (id,"orderId","eventType","amountCents",currency,status,"createdAt")
          VALUES ('success','order-1','REFUND',500,'usd','succeeded','2026-08-31 15:00:00');
        UPDATE public."OrderPaymentEvent" e SET "stripeObjectType"='refund',
          "stripeObjectId"=coalesce(o."sellerRefundId",'re_pending'), "stripeEventId"='evt_'||e.id,
          "stripeEventCreatedSeconds"=extract(epoch FROM e."createdAt")::bigint,
          metadata=jsonb_build_object('stripeEventType','charge.refunded','chargeId',o."stripeChargeId",
            'orderTotalCents',o."chargedTotalCents",'localRefundEvidenceId',NULL,'localRefundEvidenceAction',NULL,
            'pendingLocalRefundLock',false,'totalRefundedCents',e."amountCents",
            'latestRefundId',coalesce(o."sellerRefundId",'re_pending'),'latestRefundAmountCents',e."amountCents")
          FROM public."Order" o WHERE o.id=e."orderId";
        INSERT INTO public."StripeWebhookEvent"
          SELECT "stripeEventId",'charge.refunded',metadata->>'chargeId',"createdAt",NULL FROM public."OrderPaymentEvent";
        INSERT INTO public."SystemAuditLog"
          SELECT 'ORDER',"orderId",'STRIPE_REFUND_RECORDED',"stripeEventId",
            jsonb_build_object('orderPaymentEventId',id,'stripeChargeId',metadata->>'chargeId',
              'stripeRefundId',"stripeObjectId",'amountCents',"amountCents",'currency',currency,'status',status)
          FROM public."OrderPaymentEvent";
        REVOKE ALL ON ALL TABLES IN SCHEMA public FROM grainline_app_runtime;
        SET SESSION AUTHORIZATION grainline_app_runtime;
      `);
      await assert.rejects(database.query('SELECT * FROM public."Order"'), { code: "42501" });
      const prior = await database.query(`SELECT order_id, amount_cents, status
        FROM public.grainline_order_payment_buyer_refund_outcomes('buyer-1', ARRAY['order-3','order-1'])`);
      assert.deepEqual(prior.rows, [
        { order_id: "order-3", amount_cents: 300, status: "pending" },
        { order_id: "order-1", amount_cents: 500, status: "succeeded" },
      ]);
      const current = await database.query(`SELECT order_id, amount_cents, status, evidence_state
        FROM public.grainline_order_payment_buyer_refund_outcomes_v2('buyer-1', ARRAY['order-3','order-1'])`);
      assert.deepEqual(current.rows, [
        { ...prior.rows[0], evidence_state: "PENDING" }, { ...prior.rows[1], evidence_state: "PARTIAL" },
      ]);
      await assert.rejects(database.query("SELECT * FROM public.grainline_order_refund_evidence_v2('order-1')"),
        { code: "42501" });
      const reader = receiptPage({
        $queryRaw: async sql => (await database.query(sql.text, sql.values)).rows,
      }, async id => ({
        id, mode: "payment", livemode: false, status: "complete", payment_status: "paid",
        currency: "usd", amount_total: id === "cs_paid_order_1" ? 1175 : 300,
        metadata: { buyerId: "buyer-1", checkoutGroupId: "legacy" },
      }));
      const ids = ["cs_paid_order_3", "cs_paid_order_1"];
      assert.deepEqual(await reader.read("buyer-2", ids), []);
      const rows = await reader.read("buyer-1", ids);
      assert.deepEqual(rows.map(r => [r.id, r.paymentIndex, r.notice]), [
        ["order-1", 1, "Refund recorded"], ["order-3", 0, "Refund processing"],
      ]);
      const html = await reader.render("buyer-1", ids);
      assert.match(html, /cents-1475/);
      assert.match(html, /Refund processing/);
      assert.doesNotMatch(html, /cs_paid|re_secret|unexpectedSecret|Staff only|Fully refunded|href="\/cart"/);
    } finally {
      await database.close();
    }
  });

  it("rejects malformed checkout receipt sets", async () => {
    const database = await createDatabase();
    try {
      await assert.rejects(
        database.query(`
          SELECT * FROM public.grainline_order_buyer_receipts_by_sessions(
            'buyer-1', ARRAY['cs_duplicate', 'cs_duplicate']::text[]
          )
        `),
        /input is invalid/i,
      );
      await assert.rejects(
        database.query(`
          SELECT * FROM public.grainline_order_buyer_receipts_by_sessions(
            'buyer-1', ARRAY['not-a-session']::text[]
          )
        `),
        /input is invalid/i,
      );
      await assert.rejects(
        database.query(`
          SELECT * FROM public.grainline_order_buyer_receipts_by_sessions(
            'buyer-1', ARRAY['cs_trailing-space ']::text[]
          )
        `),
        /input is invalid/i,
      );
      await assert.rejects(
        database.query(`
          SELECT * FROM public.grainline_order_buyer_receipts_by_sessions(
            'buyer-1', ARRAY(
              SELECT 'cs_' || value::text
                FROM pg_catalog.generate_series(1, 51) AS value
            )::text[]
          )
        `),
        /input is invalid/i,
      );
    } finally {
      await database.close();
    }
  });

  it("rejects malformed inputs and exposes only fixed runtime execute", async () => {
    const database = await createDatabase();
    try {
      await assert.rejects(
        database.query("SELECT * FROM public.grainline_order_buyer_detail_v4('', 'order-1')"),
        /input is invalid/i,
      );
      for (const identity of [
        "grainline_order_buyer_detail_v2(text,text)",
        "grainline_order_buyer_detail_v3(text,text)",
        "grainline_order_buyer_detail_v4(text,text)",
        "grainline_order_seller_detail_v5(text,text)",
        "grainline_order_buyer_receipts_by_sessions(text,text[])",
      ]) {
        const privileges = await database.query(`
          SELECT
            pg_catalog.has_function_privilege(
              'grainline_app_runtime', '${identity}', 'EXECUTE'
            ) AS runtime_execute,
            EXISTS (
              SELECT 1
                FROM pg_catalog.pg_proc AS procedure
                CROSS JOIN LATERAL pg_catalog.aclexplode(
                  COALESCE(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
                ) AS acl
               WHERE procedure.oid = pg_catalog.to_regprocedure('${identity}')
                 AND acl.grantee = 0
                 AND acl.privilege_type = 'EXECUTE'
            ) AS public_execute
        `);
        assert.equal(privileges.rows[0].runtime_execute, true, identity);
        assert.equal(privileges.rows[0].public_execute, false, identity);
      }
      for (const identity of [
        "grainline_order_buyer_detail(text,text)",
        "grainline_order_seller_detail(text,text)",
        "grainline_order_seller_detail_v2(text,text)",
        "grainline_order_seller_detail_v3(text,text)",
        "grainline_order_seller_detail_v4(text,text)",
      ]) {
        const privileges = await database.query(`
          SELECT pg_catalog.has_function_privilege(
            'grainline_app_runtime', '${identity}', 'EXECUTE'
          ) AS runtime_execute
        `);
        assert.equal(privileges.rows[0].runtime_execute, false, identity);
      }
    } finally {
      await database.close();
    }
  });
});
