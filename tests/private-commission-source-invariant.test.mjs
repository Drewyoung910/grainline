import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const migrationPath =
  process.env.PRIVATE_COMMISSION_SOURCE_INVARIANT_MIGRATION_PATH?.trim() ||
  "prisma/migrations/20261220010000_enforce_private_commission_source_limit/migration.sql";
const migration = readFileSync(migrationPath, "utf8");
const ciWorkflow = readFileSync(".github/workflows/ci.yml", "utf8");

describe("private commission checkout source invariant", () => {
  it("adds one narrow immutable validator without rewriting checkout authorities", () => {
    assert.match(
      migration,
      /CREATE FUNCTION public\.grainline_checkout_reservation_private_commission_source_valid\(/,
    );
    assert.match(migration, /LANGUAGE plpgsql\s+IMMUTABLE\s+PARALLEL SAFE\s+SECURITY INVOKER/);
    assert.match(migration, /SET search_path = pg_catalog/);
    assert.match(migration, /FROM PUBLIC, grainline_app_runtime/);
    assert.match(
      migration,
      /ADD CONSTRAINT "CheckoutStockReservation_privateCommissionSource_check"[\s\S]*NOT VALID/,
    );
    assert.match(
      migration,
      /VALIDATE CONSTRAINT\s+"CheckoutStockReservation_privateCommissionSource_check"/,
    );
    assert.doesNotMatch(migration, /CREATE OR REPLACE FUNCTION/);
    assert.doesNotMatch(migration, /pg_get_functiondef|\bEXECUTE\b|regexp_replace|UPDATE public\."CheckoutStockReservation"/i);
    assert.doesNotMatch(migration, /grainline_stripe_checkout_order_create\s*\(/);
    assert.doesNotMatch(migration, /grainline_checkout_reservation_create_(?:cart|single)_snapshot\s*\(/);
  });

  it("targets only duplicate private made-to-order listing lines", () => {
    assert.match(migration, /source_item#>'\{listing,isPrivate\}' = 'true'::jsonb/);
    assert.match(migration, /source_item#>>'\{listing,listingType\}' = 'MADE_TO_ORDER'/);
    assert.match(migration, /source_item->>'listingId' IS DISTINCT FROM source_listing_id/);
    assert.match(migration, /source_listing_id = ANY\(private_listing_ids\)/);
    assert.match(migration, /pg_catalog\.array_append\(/);
    assert.match(migration, /p_source_snapshot \? 'item'/);
    assert.match(migration, /p_source_snapshot \? 'item' AND p_source_snapshot \? 'items'/);
    assert.match(
      migration,
      /NOT \(p_source_snapshot \? 'item'\)[\s\S]*NOT \(p_source_snapshot \? 'items'\)/,
    );
  });

  it("keeps the sealed source readable while historical guards isolate it", () => {
    assert.match(
      ciWorkflow,
      /PRIVATE_COMMISSION_SOURCE_INVARIANT_MIGRATION_PATH=\$RUNNER_TEMP\/private-commission-source-invariant\/migration\.sql/,
    );
    assert.match(
      ciWorkflow,
      /PRIVATE_COMMISSION_SOURCE_INVARIANT_MIGRATION_PATH=" >> "\$GITHUB_ENV"/,
    );
  });
});
