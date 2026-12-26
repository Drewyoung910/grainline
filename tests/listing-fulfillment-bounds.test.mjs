import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import {
  MAX_LISTING_FULFILLMENT_DAYS,
  MIN_LISTING_FULFILLMENT_DAYS,
  listingProcessingWindowError,
  listingReadinessLabel,
  parseListingFulfillmentDays,
} from "../src/lib/listingFulfillmentDays.ts";

function source(path) {
  return readFileSync(path, "utf8");
}

function fulfillmentMigrationSource() {
  const candidates = [
    process.env.ORDER_LISTING_FULFILLMENT_BOUNDS_MIGRATION_PATH,
    "prisma/migrations/20260930030000_bound_listing_fulfillment_days/migration.sql",
    process.env.RUNNER_TEMP
      ? `${process.env.RUNNER_TEMP}/order-listing-fulfillment-bounds/migration.sql`
      : null,
  ];
  const path = candidates.find((candidate) => candidate && existsSync(candidate));
  assert.ok(path, "listing fulfillment bounds migration source must be available");
  return source(path);
}

test("listing fulfillment day parsing accepts only blank or bounded whole days", () => {
  assert.equal(MIN_LISTING_FULFILLMENT_DAYS, 1);
  assert.equal(MAX_LISTING_FULFILLMENT_DAYS, 365);
  assert.deepEqual(parseListingFulfillmentDays("", "Window"), { ok: true, value: null });
  assert.deepEqual(parseListingFulfillmentDays("1", "Window"), { ok: true, value: 1 });
  assert.deepEqual(parseListingFulfillmentDays("365", "Window"), { ok: true, value: 365 });
  for (const value of ["0", "366", "2.5", "3 days", "Infinity", 9_007_199_254_740_992]) {
    assert.equal(parseListingFulfillmentDays(value, "Window").ok, false, String(value));
  }
});

test("processing windows reject an inverted range", () => {
  assert.equal(listingProcessingWindowError(null, null), null);
  // A minimum alone would get the 3-day default deadline at payment.
  assert.match(listingProcessingWindowError(60, null) ?? "", /Add a maximum processing time/);
  assert.equal(listingProcessingWindowError(null, 10), null);
  assert.equal(listingProcessingWindowError(1, 365), null);
  assert.match(listingProcessingWindowError(8, 7), /minimum cannot exceed/u);
});

test("every listing mutation uses the shared server bounds and the form exposes the same maximum", () => {
  for (const path of [
    "src/app/dashboard/listings/new/page.tsx",
    "src/app/dashboard/listings/custom/page.tsx",
    "src/app/dashboard/listings/[id]/edit/page.tsx",
  ]) {
    const page = source(path);
    assert.match(page, /parseListingFulfillmentDays/iu, path);
    assert.match(page, /listingProcessingWindowError/iu, path);
  }

  const fields = source("src/components/ListingTypeFields.tsx");
  assert.equal((fields.match(/max=\{MAX_LISTING_FULFILLMENT_DAYS\}/gu) ?? []).length, 3);
});

test("database rejects new out-of-range ships-within values", () => {
  const migration = fulfillmentMigrationSource();
  assert.match(migration, /ADD CONSTRAINT "Listing_ships_within_days_valid_chk"/u);
  assert.match(migration, /"shipsWithinDays" >= 1 AND "shipsWithinDays" <= 365/u);
  assert.match(migration, /NOT VALID/u);
  assert.match(migration, /VALIDATE CONSTRAINT "Listing_ships_within_days_valid_chk"/u);
});

test("public readiness keeps upper bounds distinct from exact times and ranges", () => {
  const made = (min, max) => listingReadinessLabel({
    listingType: "MADE_TO_ORDER", processingTimeMinDays: min, processingTimeMaxDays: max, shipsWithinDays: 12,
  });
  assert.equal(made(null, 7), "Ready within 7 days");
  assert.equal(made(1, 1), "Ready in 1 day");
  assert.equal(made(2, 7), "Ready in 2–7 days");
  for (const [min, max] of [[1, null], [0, 7], [8, 7], [2, 366], [1.2, 3]]) {
    assert.equal(made(min, max), null);
  }
  assert.equal(listingReadinessLabel({
    listingType: "IN_STOCK", shipsWithinDays: 1, processingTimeMinDays: 2, processingTimeMaxDays: 5,
  }), "Ready within 1 day");
});

for (const page of ["seller-handbook", "help/shipping-and-returns"]) {
  test(`${page} describes both a preparation range and an upper bound using listing wording`, () => {
    const Page = loadWithStubs(`src/app/${page}/page.tsx`, { "next/link": { default: "a" } }).default;
    const text = renderToStaticMarkup(Page()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    for (const minimum of [14, null]) {
      const example = listingReadinessLabel({
        listingType: "MADE_TO_ORDER", shipsWithinDays: null,
        processingTimeMinDays: minimum, processingTimeMaxDays: 21,
      });
      assert.ok(example && text.includes(example), example);
    }
  });
}
