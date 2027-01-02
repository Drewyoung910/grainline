import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { catalogSearchText } from "../src/lib/catalogSearchText.ts";
import { parseSmartSearch } from "../src/lib/smartSearch.ts";

test("punctuation around a word never reaches the catalog", () => {
  for (const [typed, sent] of [
    ['"walnut table"', "walnut table"], ["“walnut table”", "walnut table"], ["walnut, table", "walnut table"],
    ["walnut/maple board", "walnut maple board"], ["(oak) chair!", "oak chair"],
    [".5 inch", ".5 inch"], ['24", walnut', '24" walnut'], ['1/2" shelf', '1/2" shelf'],
    ['1-1/2" bench', '1-1/2" bench'], ['(.75") board', '.75" board'],
    // Part of the word, or a size.
    ['24" shelf', '24" shelf'], ["hand-carved spoon", "hand-carved spoon"], ["men's ring", "men's ring"],
    ["Oak & Iron Goods", "Oak & Iron Goods"], ["8x10 frame", "8x10 frame"], ["🎁 gift", "🎁 gift"],
  ]) assert.equal(catalogSearchText(typed), sent);
  // Nothing left to search: keep the request valid and let it find nothing.
  assert.equal(catalogSearchText('"!"'), '"!"');
});

test("only known products lose a plural s, so unrelated words can't match", () => {
  for (const [typed, sent] of [
    ["dining tables", "dining table"], ["handmade wooden bowls", "handmade wooden bowl"], ["Benches", "Bench"],
    // "sign" is inside "design", "tray" inside "portray", and "shelv" is no word.
    ["signs", "signs"], ["trays", "trays"], ["racks", "racks"], ["shelves", "shelves"], ["glass", "glass"], ["canvas", "canvas"],
  ]) assert.equal(catalogSearchText(typed), sent);
});

test("a full title stays exactly as written", () => {
  for (const title of ["Chess Board, Walnut and Maple", "Set of 4 Walnut Dining Chairs"]) {
    assert.equal(catalogSearchText(title), title);
    assert.equal(catalogSearchText(`"${title}"`), title);
  }
});

test("max with a dollar amount is a price, and a bare number or size is not", () => {
  for (const words of ["desk max $500", "desk maximum $500", "desk at most $500"]) {
    assert.equal(parseSmartSearch(words).enterHref, "/browse?max=500&q=desk");
  }
  for (const words of ["max 500 desk", "stool max height 30"]) assert.notEqual(parseSmartSearch(words)?.explicitFilter, true);
});

test("the live catalog function finds and orders pieces by the prepared words", async () => {
  const sql = readFileSync(
    process.env.CATALOG_IN_STOCK_MIGRATION_PATH ||
      "prisma/migrations/20261228010000_correct_catalog_in_stock_availability/migration.sql",
    "utf8",
  );
  const end = "$grainline_listing_public_catalog_page$;";
  const start = sql.indexOf("CREATE OR REPLACE FUNCTION public.grainline_listing_public_catalog_page");
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TYPE public."ListingStatus" AS ENUM ('ACTIVE');
      CREATE TYPE public."ListingType" AS ENUM ('IN_STOCK', 'MADE_TO_ORDER');
      CREATE TABLE public."SellerProfile" (id text, "userId" text);
      CREATE TABLE public."Block" ("blockerId" text, "blockedId" text);
      CREATE TABLE public."Photo" (id text, "listingId" text, url text, "altText" text, "sortOrder" int);
      CREATE TABLE public."ListingVariantGroup" (id text, "listingId" text);
      CREATE TABLE public."ListingVariantOption" (id text, "groupId" text, "inStock" boolean);
      CREATE FUNCTION public.grainline_seller_public_browse_nearby(double precision, double precision, double precision)
        RETURNS TABLE ("sellerProfileId" text) LANGUAGE sql AS 'SELECT NULL::text';
      CREATE TABLE public."Listing" (
        id text, title text, description text, tags text[], "sellerId" text DEFAULT 'shop', "priceCents" int DEFAULT 1000,
        currency text DEFAULT 'usd', status public."ListingStatus" DEFAULT 'ACTIVE',
        "listingType" public."ListingType" DEFAULT 'MADE_TO_ORDER', "stockQuantity" int, "shipsWithinDays" int,
        "processingTimeMinDays" int, "processingTimeMaxDays" int, category text, "createdAt" timestamp DEFAULT now(),
        "qualityScore" float8 DEFAULT 0.5, "favoriteCount" int DEFAULT 0, "isPrivate" boolean DEFAULT false,
        "archivedAt" timestamp, "sellerPubliclyOrderable" boolean DEFAULT true, "metroId" text, "cityMetroId" text,
        "sellerAverageRating" float8, "sellerReviewCount" int, "sellerDisplayName" text DEFAULT 'Shop',
        "sellerDisplayNameNormalized" text DEFAULT 'shop');
      INSERT INTO public."SellerProfile" VALUES ('shop', 'maker');
      INSERT INTO public."Listing" (id, title, description, tags) VALUES
        ('coasters', 'Wooden Coasters', 'Set of four.', '{coasters}'),
        ('bowl', 'Olive Wood Salad Bowl', 'Turned by hand from one wooden blank.', '{salad-bowl}'),
        ('chairs', 'Walnut Dining Chairs', 'For dining tables of any height.', '{chair}'),
        ('table', 'Walnut Dining Table', 'Seats six.', '{table}');
      ${sql.slice(start, sql.indexOf(end, start) + end.length)}`);
    const search = async query => {
      const { rows: [row] } = await db.query(
        "SELECT listings FROM public.grainline_listing_public_catalog_page($1::jsonb, 0, 24)",
        [JSON.stringify({ query, sort: "relevant" })]);
      return row.listings.map(listing => listing.id);
    };
    for (const [typed, before, after] of [
      ["handmade wooden bowls", "coasters", "bowl"],
      ["dining tables", "chairs", "table"],
      ['"walnut table"', undefined, "table"],
    ]) {
      assert.equal((await search(typed))[0], before, `${typed} as typed`);
      assert.equal((await search(catalogSearchText(typed)))[0], after, `${typed} as sent`);
    }
  } finally {
    await db.close();
  }
});
