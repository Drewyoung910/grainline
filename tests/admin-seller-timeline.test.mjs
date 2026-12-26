import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migrationPath = process.env.ADMIN_SELLER_TIMELINE_MIGRATION_PATH?.trim() ||
  "prisma/migrations/20261222010000_prepare_admin_seller_timeline/migration.sql";
const migration = readFileSync(migrationPath, "utf8");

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
    CREATE ROLE grainline_app_runtime LOGIN NOINHERIT;
    CREATE ROLE grainline_staff_read_runtime LOGIN NOINHERIT;
    CREATE ROLE grainline_untrusted LOGIN NOINHERIT;
    CREATE TABLE public."User" (
      id text PRIMARY KEY,
      role text NOT NULL,
      banned boolean NOT NULL DEFAULT false,
      "deletedAt" timestamp(3),
      "createdAt" timestamp(3) NOT NULL
    );
    CREATE TABLE public."SellerProfile" (
      id text PRIMARY KEY,
      "userId" text NOT NULL UNIQUE REFERENCES public."User"(id),
      "displayName" text NOT NULL,
      "createdAt" timestamp(3) NOT NULL,
      "chargesEnabled" boolean NOT NULL DEFAULT false,
      "vacationMode" boolean NOT NULL DEFAULT false,
      "acceptingNewOrders" boolean NOT NULL DEFAULT true,
      "allowLocalPickup" boolean NOT NULL DEFAULT false,
      "shippingFlatRateCents" integer
    );
    CREATE TABLE public."Listing" (
      id text PRIMARY KEY,
      "sellerId" text NOT NULL REFERENCES public."SellerProfile"(id),
      status text NOT NULL,
      "isPrivate" boolean NOT NULL DEFAULT false,
      "archivedAt" timestamp(3),
      "createdAt" timestamp(3) NOT NULL
    );
    CREATE TABLE public."Order" (
      id text PRIMARY KEY,
      "sellerProfileId" text REFERENCES public."SellerProfile"(id),
      "paidAt" timestamp(3),
      "shippedAt" timestamp(3),
      "pickupReadyAt" timestamp(3)
    );
    CREATE TABLE public."SellerProfileViewDaily" (
      id text PRIMARY KEY,
      "sellerProfileId" text NOT NULL REFERENCES public."SellerProfile"(id),
      date timestamp(3) NOT NULL,
      views integer NOT NULL DEFAULT 0
    );
    INSERT INTO public."User" (id, role, banned, "deletedAt", "createdAt") VALUES
      ('admin', 'ADMIN', false, NULL, '2026-01-01'),
      ('employee', 'EMPLOYEE', false, NULL, '2026-01-02'),
      ('maker', 'USER', false, NULL, '2026-02-01'),
      ('other', 'USER', false, NULL, '2026-02-02');
    INSERT INTO public."SellerProfile" (
      id, "userId", "displayName", "createdAt", "chargesEnabled",
      "vacationMode", "acceptingNewOrders", "allowLocalPickup",
      "shippingFlatRateCents"
    ) VALUES (
      'shop', 'maker', 'Oak Shop', '2026-02-03', true,
      false, true, true, 1200
    );
    INSERT INTO public."Listing" (
      id, "sellerId", status, "isPrivate", "archivedAt", "createdAt"
    ) VALUES
      ('draft', 'shop', 'DRAFT', false, NULL, '2026-02-04'),
      ('public', 'shop', 'ACTIVE', false, NULL, '2026-02-05'),
      ('private', 'shop', 'ACTIVE', true, NULL, '2026-02-06'),
      ('archived', 'shop', 'ACTIVE', false, '2026-02-08', '2026-02-07');
    INSERT INTO public."Order" (
      id, "sellerProfileId", "paidAt", "shippedAt", "pickupReadyAt"
    ) VALUES
      ('first', 'shop', '2026-02-10', '2026-02-12', NULL),
      ('second', 'shop', '2026-03-10', NULL, '2026-03-11'),
      ('unpaid', 'shop', NULL, NULL, NULL);
    INSERT INTO public."SellerProfileViewDaily" (
      id, "sellerProfileId", date, views
    ) VALUES
      ('views-1', 'shop', '2026-02-05', 3),
      ('views-2', 'shop', '2026-03-05', 5);
    REVOKE ALL ON TABLE public."User", public."SellerProfile", public."Listing",
      public."Order", public."SellerProfileViewDaily"
      FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime, grainline_untrusted;
  `);
  await database.exec(migration);
  return database;
}

test("the isolated staff timeline returns bounded factual shop milestones", async () => {
  const database = await createDatabase();
  try {
    await asSession(database, "grainline_staff_read_runtime", async () => {
      const rows = (await database.query(`
        SELECT * FROM public.grainline_user_staff_seller_timeline('admin', 'maker')
      `)).rows;
      assert.equal(rows.length, 1);
      const [row] = rows;
      assert.deepEqual({
        sellerProfileId: row.sellerProfileId,
        displayName: row.displayName,
        listingCount: Number(row.listingCount),
        activePublicListingCount: Number(row.activePublicListingCount),
        paidOrderCount: Number(row.paidOrderCount),
        retainedProfileViews: Number(row.retainedProfileViews),
        chargesEnabled: row.chargesEnabled,
        vacationMode: row.vacationMode,
        acceptingNewOrders: row.acceptingNewOrders,
        allowLocalPickup: row.allowLocalPickup,
        hasFlatRateShipping: row.hasFlatRateShipping,
      }, {
        sellerProfileId: "shop",
        displayName: "Oak Shop",
        listingCount: 4,
        activePublicListingCount: 1,
        paidOrderCount: 2,
        retainedProfileViews: 8,
        chargesEnabled: true,
        vacationMode: false,
        acceptingNewOrders: true,
        allowLocalPickup: true,
        hasFlatRateShipping: true,
      });
      for (const [key, day] of [
        ["accountCreatedAt", "2026-02-01"],
        ["shopCreatedAt", "2026-02-03"],
        ["firstListingAt", "2026-02-04"],
        ["latestListingAt", "2026-02-07"],
        ["firstPaidAt", "2026-02-10"],
        ["latestPaidAt", "2026-03-10"],
        ["firstShippedAt", "2026-02-12"],
        ["firstPickupReadyAt", "2026-03-11"],
        ["firstRetainedViewDay", "2026-02-05"],
        ["latestRetainedViewDay", "2026-03-05"],
      ]) {
        assert.equal(row[key].toLocaleDateString("en-CA"), day, key);
      }
      assert.deepEqual((await database.query(`
        SELECT * FROM public.grainline_user_staff_seller_timeline('admin', 'other')
      `)).rows, []);
      await assert.rejects(
        database.query(`SELECT * FROM public.grainline_user_staff_seller_timeline('employee', 'maker')`),
        /not authorized/i,
      );
    });
    await asSession(database, "grainline_app_runtime", async () => {
      await assert.rejects(
        database.query(`SELECT * FROM public.grainline_user_staff_seller_timeline('admin', 'maker')`),
        /permission denied for function grainline_user_staff_seller_timeline/i,
      );
    });
  } finally {
    await database.close();
  }
});

test("the timeline surface excludes buyer identity and private shop fields", () => {
  assert.match(migration, /SESSION_USER <> 'grainline_staff_read_runtime'/u);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION[\s\S]*TO grainline_staff_read_runtime/u);
  assert.match(migration, /REVOKE ALL ON FUNCTION[\s\S]*grainline_app_runtime/u);
  assert.doesNotMatch(migration, /buyer(?:Id|Email|Name)|shipFrom|stripeAccountId/u);

  const page = readFileSync("src/app/admin/users/[id]/page.tsx", "utf8");
  const access = readFileSync("src/lib/userStaffAccess.ts", "utf8");
  const directory = readFileSync("src/app/admin/users/page.tsx", "utf8");
  assert.match(page, /userStaffSellerTimeline/u);
  assert.match(page, /requireAdminPageAccess\("ADMIN"\)/u);
  assert.match(page, /if \(!\/\^\[A-Za-z0-9\._:-\].*notFound\(\)/u);
  assert.match(page, /Flat-rate fallback configured/u);
  assert.match(page, /timeZone: "UTC"/u);
  assert.doesNotMatch(page, /<LocalDate date=\{timeline\.(?:first|latest)RetainedViewDay\} dateOnly/u);
  assert.match(access, /grainline_user_staff_seller_timeline/u);
  assert.match(directory, /\/admin\/users\/\$\{encodeURIComponent\(u\.id\)\}/u);
});
