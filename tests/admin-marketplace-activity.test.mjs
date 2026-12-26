import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migrationPath = process.env.ADMIN_MARKETPLACE_ACTIVITY_MIGRATION_PATH?.trim() ||
  "prisma/migrations/20261222020000_prepare_admin_marketplace_activity/migration.sql";

async function asSession(database, role, callback) {
  await database.exec(`SET SESSION AUTHORIZATION ${role}`);
  try {
    return await callback();
  } finally {
    await database.exec("RESET SESSION AUTHORIZATION");
  }
}

async function createDatabase() {
  const database = new PGlite();
  await database.exec(`
    -- Seed CURRENT_DATE and timestamp columns on the report's UTC calendar.
    SET TIME ZONE 'UTC';
    CREATE ROLE grainline_app_runtime LOGIN NOINHERIT;
    CREATE ROLE grainline_staff_read_runtime LOGIN NOINHERIT;
    CREATE ROLE grainline_untrusted LOGIN NOINHERIT;
    CREATE TABLE public."User" (
      id text PRIMARY KEY,
      role text NOT NULL,
      banned boolean NOT NULL DEFAULT false,
      "deletedAt" timestamp(3)
    );
    CREATE TABLE public."SellerProfile" (id text PRIMARY KEY);
    CREATE TABLE public."ListingViewDaily" (
      id text PRIMARY KEY,
      "sellerProfileId" text NOT NULL,
      date timestamp(3) NOT NULL,
      views integer NOT NULL DEFAULT 0,
      clicks integer NOT NULL DEFAULT 0
    );
    CREATE TABLE public."SellerProfileViewDaily" (
      id text PRIMARY KEY,
      "sellerProfileId" text NOT NULL,
      date timestamp(3) NOT NULL,
      views integer NOT NULL DEFAULT 0
    );
    CREATE TABLE public."CartItem" (
      id text PRIMARY KEY,
      "cartId" text NOT NULL,
      quantity integer NOT NULL,
      "createdAt" timestamp(3) NOT NULL
    );
    CREATE TABLE public."CheckoutStockReservation" (
      id text PRIMARY KEY,
      status text NOT NULL,
      "createdAt" timestamp(3) NOT NULL
    );
    CREATE TABLE public."Order" (
      id text PRIMARY KEY,
      "sellerProfileId" text,
      "paidAt" timestamp(3)
    );
    INSERT INTO public."User" (id, role) VALUES
      ('admin', 'ADMIN'), ('employee', 'EMPLOYEE');
    INSERT INTO public."SellerProfile" (id) VALUES ('shop-a'), ('shop-b');
    INSERT INTO public."ListingViewDaily" (
      id, "sellerProfileId", date, views, clicks
    ) VALUES
      ('listing-current', 'shop-a', CURRENT_DATE, 12, 4),
      ('listing-edge', 'shop-b', CURRENT_DATE - INTERVAL '29 days', 8, 2),
      ('listing-old', 'shop-a', CURRENT_DATE - INTERVAL '30 days', 50, 25);
    INSERT INTO public."SellerProfileViewDaily" (
      id, "sellerProfileId", date, views
    ) VALUES
      ('profile-current', 'shop-a', CURRENT_DATE, 7),
      ('profile-edge', 'shop-b', CURRENT_DATE - INTERVAL '29 days', 3),
      ('profile-old', 'shop-a', CURRENT_DATE - INTERVAL '30 days', 40);
    INSERT INTO public."CartItem" (id, "cartId", quantity, "createdAt") VALUES
      ('cart-a-1', 'cart-a', 2, CURRENT_TIMESTAMP - INTERVAL '2 days'),
      ('cart-a-2', 'cart-a', 1, CURRENT_TIMESTAMP - INTERVAL '2 hours'),
      ('cart-b-1', 'cart-b', 4, CURRENT_TIMESTAMP - INTERVAL '40 days');
    INSERT INTO public."CheckoutStockReservation" (id, status, "createdAt") VALUES
      ('reserved', 'RESERVED', CURRENT_TIMESTAMP - INTERVAL '1 day'),
      ('session', 'SESSION_CREATED', CURRENT_TIMESTAMP - INTERVAL '2 days'),
      ('completed', 'COMPLETED', CURRENT_TIMESTAMP - INTERVAL '3 days'),
      ('restored', 'RESTORED', CURRENT_TIMESTAMP - INTERVAL '4 days'),
      ('old', 'COMPLETED', CURRENT_DATE - INTERVAL '30 days 1 second');
    INSERT INTO public."Order" (id, "sellerProfileId", "paidAt") VALUES
      ('paid-a', 'shop-a', CURRENT_TIMESTAMP - INTERVAL '1 day'),
      ('paid-b', 'shop-b', CURRENT_TIMESTAMP - INTERVAL '2 days'),
      ('unpaid', 'shop-a', NULL),
      ('old-paid', 'shop-a', CURRENT_DATE - INTERVAL '30 days 1 second');
    REVOKE ALL ON TABLE public."User", public."SellerProfile",
      public."ListingViewDaily", public."SellerProfileViewDaily",
      public."CartItem", public."CheckoutStockReservation", public."Order"
      FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime, grainline_untrusted;
  `);
  await database.exec(readFileSync(migrationPath, "utf8"));
  return database;
}

test("the isolated staff activity read returns factual aggregate signals", async () => {
  const database = await createDatabase();
  try {
    await asSession(database, "grainline_staff_read_runtime", async () => {
      const rows = (await database.query(`
        SELECT * FROM public.grainline_staff_marketplace_activity('admin')
      `)).rows;
      assert.equal(rows.length, 1);
      const [row] = rows;
      assert.deepEqual({
        profileViews: Number(row.profileViews),
        listingViews: Number(row.listingViews),
        listingClicks: Number(row.listingClicks),
        currentCarts: Number(row.currentCarts),
        currentCartLines: Number(row.currentCartLines),
        currentCartUnits: Number(row.currentCartUnits),
        currentCartLinesOlder24h: Number(row.currentCartLinesOlder24h),
        checkoutAttempts: Number(row.checkoutAttempts),
        checkoutOpen: Number(row.checkoutOpen),
        checkoutCompleted: Number(row.checkoutCompleted),
        checkoutRestored: Number(row.checkoutRestored),
        paidSellerOrders: Number(row.paidSellerOrders),
        paidShops: Number(row.paidShops),
      }, {
        profileViews: 10,
        listingViews: 20,
        listingClicks: 6,
        currentCarts: 2,
        currentCartLines: 3,
        currentCartUnits: 7,
        currentCartLinesOlder24h: 2,
        checkoutAttempts: 4,
        checkoutOpen: 2,
        checkoutCompleted: 1,
        checkoutRestored: 1,
        paidSellerOrders: 2,
        paidShops: 2,
      });
      const windowMs = row.windowEnd.getTime() - row.windowStart.getTime();
      assert.ok(windowMs >= 29 * 24 * 60 * 60 * 1000);
      assert.ok(windowMs < 30 * 24 * 60 * 60 * 1000);
      await assert.rejects(
        database.query(`SELECT * FROM public.grainline_staff_marketplace_activity('employee')`),
        /not authorized/i,
      );
    });
    await asSession(database, "grainline_app_runtime", async () => {
      await assert.rejects(
        database.query(`SELECT * FROM public.grainline_staff_marketplace_activity('admin')`),
        /permission denied for function grainline_staff_marketplace_activity/i,
      );
    });
  } finally {
    await database.close();
  }
});

test("the activity surface excludes identities and does not claim a cohort funnel", () => {
  const migration = readFileSync(migrationPath, "utf8");
  const access = readFileSync("src/lib/adminMarketplaceActivity.ts", "utf8");
  const page = readFileSync("src/app/admin/metrics/page.tsx", "utf8");
  assert.match(migration, /SESSION_USER <> 'grainline_staff_read_runtime'/u);
  assert.match(migration, /date_trunc\('day', source_end\) - INTERVAL '29 days'/u);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION[\s\S]*TO grainline_staff_read_runtime/u);
  assert.match(migration, /REVOKE ALL ON FUNCTION[\s\S]*grainline_app_runtime/u);
  assert.doesNotMatch(migration, /buyer(?:Id|Email|Name)|stripe(?:Session|Payment|Charge)|shipTo|searchQuery/u);
  assert.match(access, /grainline_staff_marketplace_activity/u);
  assert.match(access, /checkoutAttempts[\s\S]*checkoutOpen[\s\S]*checkoutCompleted[\s\S]*checkoutRestored/u);
  assert.match(page, /Marketplace activity signals/u);
  assert.match(page, /These are independent aggregate signals, not one shopper cohort/u);
  assert.doesNotMatch(page, /conversion rate/u);
});
