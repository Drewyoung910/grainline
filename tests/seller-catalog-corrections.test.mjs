import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import {
  listingAvailabilityAfterShipsChange,
  normalizeListingAvailability,
} from "../src/lib/listingAvailabilityFilter.ts";

const source = (path) => readFileSync(path, "utf8");
const featuredListingMigration = source(
  process.env.SELLER_FEATURED_LISTING_ELIGIBILITY_MIGRATION_PATH
    ?? "prisma/migrations/20261201010000_correct_seller_featured_listing_eligibility/migration.sql",
);

test("shipping availability has one shared, deterministic invariant", () => {
  assert.deepEqual(normalizeListingAvailability(null, null), {
    listingType: null,
    shipsWithinDays: null,
  });
  assert.deepEqual(normalizeListingAvailability(null, 7), {
    listingType: "IN_STOCK",
    shipsWithinDays: 7,
  });
  assert.deepEqual(normalizeListingAvailability("IN_STOCK", 14), {
    listingType: "IN_STOCK",
    shipsWithinDays: 14,
  });
  assert.deepEqual(normalizeListingAvailability("MADE_TO_ORDER", 30), {
    listingType: "MADE_TO_ORDER",
    shipsWithinDays: null,
  });
  assert.deepEqual(listingAvailabilityAfterShipsChange("MADE_TO_ORDER", "3"), {
    listingType: "IN_STOCK",
    shipsWithinDays: "3",
  });
});

test("browse and saved-search boundaries cannot preserve contradictory availability", () => {
  const browse = source("src/app/browse/page.tsx");
  const desktop = source("src/components/FilterSidebar.tsx");
  const mobile = source("src/components/MobileFilterBar.tsx");
  const saveButton = source("src/components/SaveSearchButton.tsx");
  const savedRoute = source("src/app/api/search/saved/route.ts");
  const savedPage = source("src/app/account/saved-searches/page.tsx");
  const accountOverview = source("src/app/account/page.tsx");

  assert.match(browse, /normalizeListingAvailability\(requestedTypeFilter, requestedShipsFilter\)/u);
  assert.match(desktop, /normalizeListingAvailability\(listingType, pendingShips \|\| null\)/u);
  assert.match(desktop, /listingAvailabilityAfterShipsChange/u);
  assert.match(mobile, /value=\{draftType\}/u);
  assert.match(mobile, /setDraftShips\(""\)/u);
  assert.match(mobile, /listingAvailabilityAfterShipsChange/u);
  assert.match(saveButton, /type: availability\.listingType/u);
  assert.match(savedRoute, /listingType: availability\.listingType/u);
  // Both lists use the shared link/label builders, which normalize twice.
  const savedPresentation = source("src/lib/savedSearchPresentation.ts");
  assert.equal((savedPresentation.match(/normalizeListingAvailability\(/gu) ?? []).length, 2);
  assert.match(savedPage, /from "@\/lib\/savedSearchPresentation"/u);
  assert.match(accountOverview, /from "@\/lib\/savedSearchPresentation"/u);
});

test("local commission scope is capability-bound without making the homepage personalized", () => {
  const form = source("src/components/CommissionRequestForm.tsx");
  const button = source("src/components/CommissionPostButton.tsx");
  const room = source("src/app/commission/page.tsx");
  const directPage = source("src/app/commission/new/page.tsx");
  const directForm = source("src/app/commission/new/CommissionRequestPageForm.tsx");
  const home = source("src/components/HomeCommissionBand.tsx");
  const route = source("src/app/api/commission/route.ts");

  assert.match(form, /canPostLocal: boolean/u);
  // Buyers without a seller location name a city instead of being sent to
  // Shop settings (which would create a seller profile).
  assert.match(form, /isNational: scope !== "local",/u);
  assert.match(form, /scope === "local" && !canPostLocal\s*\?\s*\{ localCity: localCity\.trim\(\), localState \}/u);
  assert.doesNotMatch(form, /Add one in Shop settings/u);
  assert.match(route, /geocodePublicLocality\(city, state\)/u);
  assert.match(button, /<CommissionRequestForm\s+canPostLocal=\{canPostLocal\}/u);
  assert.equal((room.match(/<CommissionPostButton canPostLocal=\{canPostLocal\}/gu) ?? []).length, 2);
  assert.doesNotMatch(directPage, /"use client"/u);
  assert.match(directPage, /userClerkCommissionContext\(prisma, userId\)/u);
  assert.match(directPage, /<CommissionRequestPageForm canPostLocal=\{canPostLocal\}/u);
  assert.match(directForm, /<CommissionRequestForm\s+canPostLocal=\{canPostLocal\}/u);
  assert.match(home, /<Link\s+href="\/commission\/new"/u);
  assert.doesNotMatch(home, /CommissionPostButton/u);
  assert.match(route, /if \(sellerLat != null && sellerLng != null\)/u);
});

test("featured-listing slots retain temporarily unavailable choices and accept only public orderable additions", () => {
  const migration = featuredListingMigration;
  const profile = source("src/app/dashboard/profile/page.tsx");

  assert.ok(
    migration.indexOf("source_is_featured :=") < migration.indexOf("INTO retained_featured_ids"),
    "stored membership must be captured before invalid rows are pruned",
  );
  assert.match(migration, /WITH ORDINALITY/u);
  assert.match(migration, /min\(stored\.ordinality\) AS first_ordinality/u);
  assert.match(migration, /array_agg\([\s\S]*ORDER BY eligible\.first_ordinality/u);
  assert.equal((migration.match(/listing\.status::text = 'ACTIVE'/gu) ?? []).length, 1);
  assert.equal((migration.match(/listing\."isPrivate" = false/gu) ?? []).length, 1);
  assert.equal((migration.match(/listing\."archivedAt" IS NULL/gu) ?? []).length, 2);
  assert.equal((migration.match(/listing\."sellerPubliclyOrderable" = true/gu) ?? []).length, 1);
  assert.match(migration, /array_remove\([\s\S]*retained_featured_ids,[\s\S]*p_listing_id/u);
  assert.match(migration, /cardinality\(retained_featured_ids\) >= 6/u);
  assert.match(migration, /array_append\([\s\S]*retained_featured_ids,[\s\S]*p_listing_id/u);

  assert.match(profile, /includeArchived: false/u);
  assert.match(profile, /listingOwnerSummaryRows\(me\.id,[\s\S]*?status: ListingStatus\.ACTIVE/u);
  assert.match(profile, /unavailableFeaturedIds[\s\S]*listingOwnerActionState\(me\.id, listingId\)/u);
  assert.match(profile, /unavailableFeaturedStates\[index\]\?\.title \?\? "Unavailable listing"/u);
  assert.match(profile, /canSelect: false/u);
  assert.match(profile, /Currently unavailable — uncheck to remove/u);
  assert.match(source("src/components/ListingPicker.tsx"), /!selected && \(full \|\| listing\.canSelect === false\)/u);
  assert.match(profile, /sellerPublicListingCards\(me\.id, listingIds\)/u);
  assert.match(profile, /const eligibleListings = activeListings\.filter/u);
  assert.match(profile, /storedFeaturedIds\.filter\(\(listingId\) => editableFeaturedIds\.has\(listingId\)\)/u);
  assert.match(source("src/components/FeaturedListingEditor.tsx"), /max=\{SELLER_FEATURED_LISTING_LIMIT\}/u);
  assert.match(source("src/components/ListingPicker.tsx"), /const blocked = disabled \|\| \(!selected/u);
});

test("featured-listing correction preserves temporary choices while pruning invalid rows atomically", async () => {
  const database = new PGlite();
  try {
    await database.exec(`
      CREATE ROLE grainline_app_runtime LOGIN NOINHERIT;
      CREATE ROLE grainline_staff_read_runtime LOGIN NOINHERIT;
      CREATE TABLE public."User" (
        id text PRIMARY KEY,
        banned boolean NOT NULL DEFAULT false,
        "deletedAt" timestamp
      );
      CREATE TABLE public."SellerProfile" (
        id text PRIMARY KEY,
        "userId" text NOT NULL UNIQUE REFERENCES public."User"(id),
        "featuredListingIds" text[] NOT NULL DEFAULT ARRAY[]::text[],
        "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE public."Listing" (
        id text PRIMARY KEY,
        "sellerId" text NOT NULL REFERENCES public."SellerProfile"(id),
        status text NOT NULL,
        "isPrivate" boolean NOT NULL DEFAULT false,
        "archivedAt" timestamp,
        "sellerPubliclyOrderable" boolean NOT NULL DEFAULT true
      );
      INSERT INTO public."User" (id) VALUES ('owner-user');
      INSERT INTO public."SellerProfile" (id, "userId", "featuredListingIds")
      VALUES (
        'seller',
        'owner-user',
        ARRAY['eligible-a', 'hidden', 'eligible-a', 'missing', 'archived']::text[]
      );
      INSERT INTO public."Listing"
        (id, "sellerId", status, "isPrivate", "archivedAt", "sellerPubliclyOrderable")
      VALUES
        ('eligible-a', 'seller', 'ACTIVE', false, NULL, true),
        ('eligible-b', 'seller', 'ACTIVE', false, NULL, true),
        ('hidden', 'seller', 'HIDDEN', false, NULL, false),
        ('archived', 'seller', 'ACTIVE', false, CURRENT_TIMESTAMP, true),
        ('sold', 'seller', 'SOLD', false, NULL, true),
        ('private', 'seller', 'ACTIVE', true, NULL, true),
        ('not-orderable', 'seller', 'ACTIVE', false, NULL, false);
    `);
    await database.exec(featuredListingMigration);
    await database.exec(`SELECT pg_catalog.set_config('app.user_id', 'owner-user', false);`);

    assert.deepEqual((await database.query(`
      SELECT * FROM public.grainline_seller_owner_featured_listing_toggle(
        'seller', 'missing'
      )
    `)).rows, [{ applied: true, featured: false }]);
    assert.deepEqual((await database.query(`
      SELECT "featuredListingIds" AS ids FROM public."SellerProfile" WHERE id = 'seller'
    `)).rows, [{ ids: ["eligible-a", "hidden"] }]);

    assert.deepEqual((await database.query(`
      SELECT * FROM public.grainline_seller_owner_featured_listing_toggle(
        'seller', 'eligible-b'
      )
    `)).rows, [{ applied: true, featured: true }]);
    assert.deepEqual((await database.query(`
      SELECT "featuredListingIds" AS ids FROM public."SellerProfile" WHERE id = 'seller'
    `)).rows, [{ ids: ["eligible-a", "hidden", "eligible-b"] }]);

    for (const ineligibleId of ["sold", "private", "not-orderable", "archived"]) {
      assert.deepEqual((await database.query(`
        SELECT * FROM public.grainline_seller_owner_featured_listing_toggle(
          'seller', $1
        )
      `, [ineligibleId])).rows, [{ applied: false, featured: false }]);
    }
    assert.deepEqual((await database.query(`
      SELECT "featuredListingIds" AS ids FROM public."SellerProfile" WHERE id = 'seller'
    `)).rows, [{ ids: ["eligible-a", "hidden", "eligible-b"] }]);
  } finally {
    await database.close();
  }
});
