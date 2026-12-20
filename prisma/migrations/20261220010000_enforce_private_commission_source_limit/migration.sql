-- Prevent one private made-to-order listing from appearing more than once in
-- a retained cart checkout source. Different option selections create
-- distinct CartItem rows, but a private commission represents one sellable
-- listing and the paid-order writer may mark that listing SOLD only once.
--
-- This is deliberately additive. It does not rewrite the installed checkout
-- reservation or paid-order authorities, and it does not change public or
-- runtime table privileges.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $grainline_private_commission_source_preflight$
BEGIN
  IF pg_catalog.to_regclass('public."CheckoutStockReservation"') IS NULL
     OR pg_catalog.to_regprocedure(
          'public.grainline_checkout_reservation_private_commission_source_valid(jsonb)'
        ) IS NOT NULL
     OR EXISTS (
          SELECT 1
            FROM pg_catalog.pg_constraint AS constraint_state
           WHERE constraint_state.conrelid =
                 'public."CheckoutStockReservation"'::regclass
             AND constraint_state.conname =
                 'CheckoutStockReservation_privateCommissionSource_check'
        ) THEN
    RAISE EXCEPTION 'Private commission source invariant is not at the clean predecessor';
  END IF;
END
$grainline_private_commission_source_preflight$;

CREATE FUNCTION public.grainline_checkout_reservation_private_commission_source_valid(
  p_source_snapshot jsonb
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = pg_catalog
AS $grainline_checkout_reservation_private_commission_source_valid$
DECLARE
  source_item jsonb;
  source_listing_id text;
  private_listing_ids text[] := ARRAY[]::text[];
BEGIN
  IF p_source_snapshot IS NULL
     OR pg_catalog.jsonb_typeof(p_source_snapshot) <> 'object' THEN
    RETURN false;
  END IF;

  IF p_source_snapshot ? 'item' AND p_source_snapshot ? 'items' THEN
    RETURN false;
  END IF;

  IF NOT (p_source_snapshot ? 'item')
     AND NOT (p_source_snapshot ? 'items') THEN
    RETURN false;
  END IF;

  -- Buy Now retains one `item`, so it cannot contain duplicate option lines.
  IF p_source_snapshot ? 'item' THEN
    RETURN pg_catalog.jsonb_typeof(p_source_snapshot->'item') = 'object';
  END IF;

  IF pg_catalog.jsonb_typeof(p_source_snapshot->'items') <> 'array'
     OR pg_catalog.jsonb_array_length(p_source_snapshot->'items') < 1 THEN
    RETURN false;
  END IF;

  FOR source_item IN
    SELECT source.value
      FROM pg_catalog.jsonb_array_elements(
             p_source_snapshot->'items'
           ) AS source(value)
  LOOP
    IF pg_catalog.jsonb_typeof(source_item) <> 'object' THEN
      RETURN false;
    END IF;

    IF source_item#>'{listing,isPrivate}' = 'true'::jsonb
       AND source_item#>>'{listing,listingType}' = 'MADE_TO_ORDER' THEN
      source_listing_id := source_item#>>'{listing,id}';
      IF source_listing_id IS NULL
         OR pg_catalog.char_length(source_listing_id) NOT BETWEEN 1 AND 191
         OR source_item->>'listingId' IS DISTINCT FROM source_listing_id
         OR source_listing_id = ANY(private_listing_ids) THEN
        RETURN false;
      END IF;
      private_listing_ids := pg_catalog.array_append(
        private_listing_ids,
        source_listing_id
      );
    END IF;
  END LOOP;

  RETURN true;
EXCEPTION
  WHEN data_exception OR numeric_value_out_of_range THEN
    RETURN false;
END
$grainline_checkout_reservation_private_commission_source_valid$;

REVOKE ALL ON FUNCTION
  public.grainline_checkout_reservation_private_commission_source_valid(jsonb)
FROM PUBLIC, grainline_app_runtime;

COMMENT ON FUNCTION
  public.grainline_checkout_reservation_private_commission_source_valid(jsonb)
IS 'Validates that a retained checkout source has at most one cart line per private made-to-order listing.';

ALTER TABLE public."CheckoutStockReservation"
  ADD CONSTRAINT "CheckoutStockReservation_privateCommissionSource_check"
  CHECK (
    "sourceSnapshot" IS NULL
    OR public.grainline_checkout_reservation_private_commission_source_valid(
      "sourceSnapshot"
    )
  ) NOT VALID;

ALTER TABLE public."CheckoutStockReservation"
  VALIDATE CONSTRAINT
    "CheckoutStockReservation_privateCommissionSource_check";

COMMENT ON CONSTRAINT
  "CheckoutStockReservation_privateCommissionSource_check"
  ON public."CheckoutStockReservation"
IS 'Rejects duplicate option lines for one private made-to-order listing before payment.';

COMMIT;
