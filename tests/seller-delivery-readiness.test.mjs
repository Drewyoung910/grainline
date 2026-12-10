import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { workshopAttentionRows, workshopShopStatus } from "../src/lib/workshopQueue.ts";

const migrationPath =
  process.env.SELLER_DELIVERY_READINESS_MIGRATION_PATH?.trim()
  || "prisma/migrations/20261208010000_correct_seller_delivery_readiness/migration.sql";
const migration = readFileSync(migrationPath, "utf8");

async function createDatabase() {
  const database = new PGlite();
  await database.exec(`
    CREATE ROLE grainline_app_runtime LOGIN NOINHERIT;
    CREATE ROLE grainline_staff_read_runtime LOGIN NOINHERIT;
    CREATE TABLE public."User" (
      id text PRIMARY KEY,
      banned boolean NOT NULL DEFAULT false,
      "deletedAt" timestamp(3) without time zone
    );
    CREATE TABLE public."SellerProfile" (
      id text PRIMARY KEY,
      "userId" text NOT NULL UNIQUE REFERENCES public."User"(id),
      "chargesEnabled" boolean NOT NULL DEFAULT false,
      "vacationMode" boolean NOT NULL DEFAULT false,
      "vacationReturnDate" timestamp(3) without time zone,
      "vacationMessage" text,
      city text,
      state text,
      lat double precision,
      lng double precision,
      "radiusMeters" integer,
      "publicMapOptIn" boolean NOT NULL DEFAULT false,
      "shippingFlatRateCents" integer,
      "freeShippingOverCents" integer,
      "allowLocalPickup" boolean NOT NULL DEFAULT false,
      "updatedAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE public."SellerProfilePrivate" (
      "sellerProfileId" text PRIMARY KEY REFERENCES public."SellerProfile"(id),
      "shipFromLine1" text,
      "shipFromCity" text,
      "shipFromState" text,
      "shipFromPostal" text,
      "shipFromCountry" text,
      "defaultPkgWeightGrams" integer,
      "defaultPkgLengthCm" double precision,
      "defaultPkgWidthCm" double precision,
      "defaultPkgHeightCm" double precision,
      "useCalculatedShipping" boolean NOT NULL DEFAULT false,
      "onboardingStep" integer NOT NULL DEFAULT 0,
      "onboardingComplete" boolean NOT NULL DEFAULT false,
      "updatedAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE public."Listing" (
      id text PRIMARY KEY,
      "sellerId" text NOT NULL REFERENCES public."SellerProfile"(id),
      status text NOT NULL DEFAULT 'DRAFT',
      "archivedAt" timestamp(3) without time zone,
      "packagedWeightGrams" integer,
      "packagedLengthCm" double precision,
      "packagedWidthCm" double precision,
      "packagedHeightCm" double precision
    );
    CREATE FUNCTION public.grainline_seller_owner_shop_settings_state(text)
    RETURNS TABLE (placeholder boolean)
    LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
    AS 'SELECT false';
    CREATE FUNCTION public.grainline_seller_owner_onboarding_complete(text,text)
    RETURNS boolean
    LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
    AS 'SELECT false';
    INSERT INTO public."User" (id) VALUES ('owner'), ('other');
    INSERT INTO public."SellerProfile" (
      id, "userId", "chargesEnabled"
    ) VALUES ('seller', 'owner', true);
    INSERT INTO public."SellerProfilePrivate" (
      "sellerProfileId", "onboardingStep"
    ) VALUES ('seller', 5);
    INSERT INTO public."Listing" (id, "sellerId", status)
    VALUES ('listing-a', 'seller', 'ACTIVE');
  `);
  await database.exec(migration);
  return database;
}

async function readDeliveryReady(database) {
  await database.exec("SET ROLE grainline_app_runtime");
  await database.query("SELECT pg_catalog.set_config('app.user_id', 'owner', false)");
  const result = await database.query(`
    SELECT "deliveryReady"
      FROM public.grainline_seller_owner_shop_settings_state('seller')
  `);
  await database.exec("RESET ROLE");
  return result.rows[0]?.deliveryReady;
}

test("delivery readiness follows the effective checkout package path", async () => {
  const database = await createDatabase();
  try {
    assert.equal(await readDeliveryReady(database), false);

    await database.exec(`
      UPDATE public."SellerProfilePrivate"
         SET "shipFromLine1" = '1 Mill St',
             "shipFromCity" = 'Austin',
             "shipFromState" = 'TX',
             "shipFromPostal" = '78701',
             "shipFromCountry" = 'US';
    `);
    assert.equal(await readDeliveryReady(database), false, "an address alone is insufficient");

    await database.exec(`
      UPDATE public."Listing"
         SET "packagedWeightGrams" = 900,
             "packagedLengthCm" = 30,
             "packagedWidthCm" = 20,
             "packagedHeightCm" = 10
       WHERE id = 'listing-a';
    `);
    assert.equal(await readDeliveryReady(database), true);

    await database.exec(`
      INSERT INTO public."Listing" (id, "sellerId", status)
      VALUES ('listing-b', 'seller', 'ACTIVE');
    `);
    assert.equal(await readDeliveryReady(database), false, "every active listing needs an effective package");

    await database.exec(`
      UPDATE public."SellerProfilePrivate"
         SET "defaultPkgWeightGrams" = 800,
             "defaultPkgLengthCm" = 25,
             "defaultPkgWidthCm" = 15,
             "defaultPkgHeightCm" = 8;
    `);
    assert.equal(await readDeliveryReady(database), true, "shop defaults fill missing listing values");

    await database.exec(`
      UPDATE public."SellerProfilePrivate"
         SET "shipFromLine1" = NULL,
             "shipFromCity" = NULL,
             "shipFromState" = NULL,
             "shipFromPostal" = NULL,
             "shipFromCountry" = NULL,
             "defaultPkgWeightGrams" = NULL,
             "defaultPkgLengthCm" = NULL,
             "defaultPkgWidthCm" = NULL,
             "defaultPkgHeightCm" = NULL,
             "useCalculatedShipping" = true;
      UPDATE public."SellerProfile" SET "shippingFlatRateCents" = 0;
    `);
    assert.equal(
      await readDeliveryReady(database),
      false,
      "calculated shipping ignores a stored flat rate",
    );

    await database.exec(`
      UPDATE public."SellerProfilePrivate" SET "useCalculatedShipping" = false;
    `);
    assert.equal(await readDeliveryReady(database), true, "a free flat rate is a delivery option");

    await database.exec(`
      UPDATE public."SellerProfile"
         SET "shippingFlatRateCents" = NULL,
             "allowLocalPickup" = true;
    `);
    assert.equal(await readDeliveryReady(database), true, "local pickup is a delivery option");
  } finally {
    await database.close();
  }
});

test("onboarding completion rejects a shop without a usable delivery option", async () => {
  const database = await createDatabase();
  try {
    let result = await database.query(`
      SELECT public.grainline_seller_owner_onboarding_complete(
        'other', 'seller'
      ) AS completed
    `);
    assert.equal(result.rows[0].completed, false, "a different user cannot complete this shop");

    result = await database.query(`
      SELECT public.grainline_seller_owner_onboarding_complete(
        'owner', 'seller'
      ) AS completed
    `);
    assert.equal(result.rows[0].completed, false);

    await database.exec(`
      UPDATE public."SellerProfile" SET "allowLocalPickup" = true;
    `);
    result = await database.query(`
      SELECT public.grainline_seller_owner_onboarding_complete(
        'owner', 'seller'
      ) AS completed
    `);
    assert.equal(result.rows[0].completed, true);

    const stored = await database.query(`
      SELECT "onboardingComplete"
        FROM public."SellerProfilePrivate"
       WHERE "sellerProfileId" = 'seller'
    `);
    assert.equal(stored.rows[0].onboardingComplete, true);
  } finally {
    await database.close();
  }
});

test("the readiness helper stays private while the owner projection remains executable", async () => {
  const database = await createDatabase();
  try {
    const grants = await database.query(`
      SELECT
        pg_catalog.has_function_privilege(
          'grainline_app_runtime',
          'public.grainline_seller_delivery_ready(text,text)',
          'EXECUTE'
        ) AS helper_execute,
        pg_catalog.has_function_privilege(
          'grainline_app_runtime',
          'public.grainline_seller_owner_shop_settings_state(text)',
          'EXECUTE'
        ) AS owner_execute
    `);
    assert.deepEqual(grants.rows, [{ helper_execute: false, owner_execute: true }]);

    await database.exec("SET ROLE grainline_app_runtime");
    await database.query("SELECT pg_catalog.set_config('app.user_id', 'other', false)");
    const crossOwner = await database.query(`
      SELECT "sellerProfileId"
        FROM public.grainline_seller_owner_shop_settings_state('seller')
    `);
    await database.exec("RESET ROLE");
    assert.deepEqual(crossOwner.rows, [], "the owner projection does not expose another user's shop");
  } finally {
    await database.close();
  }
});

test("the Workshop flags a missing delivery option but not an unknown one", () => {
  const base = {
    ordersToShip: 0, ordersToShipCapped: false, orderNames: [], unreadMessages: 0,
    underReview: 0, underReviewTitle: null, rejected: 0, lowStock: [],
    chargesEnabled: true, liveListingCount: 2,
  };
  assert.ok(workshopAttentionRows({ ...base, deliveryReady: false }).some((row) => row.key === "delivery"));
  assert.ok(!workshopAttentionRows({ ...base, deliveryReady: null }).some((row) => row.key === "delivery"));
  const status = { vacationMode: false, chargesEnabled: true, acceptingNewOrders: true, liveListingCount: 2 };
  assert.deepEqual(workshopShopStatus({ ...status, deliveryReady: false }), { label: "No delivery option", open: false });
  assert.deepEqual(workshopShopStatus({ ...status, deliveryReady: null }), { label: "Status unavailable", open: false, unknown: true });
});
