-- Make the seller-facing delivery-ready state match the shipping quote path,
-- and enforce that same state before onboarding can be completed. The new
-- helper remains owner-only; the runtime receives no new table authority.

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

SELECT pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtextextended('grainline.seller-delivery-readiness', 0)
);

DO $grainline_seller_delivery_readiness_preflight$
BEGIN
  IF pg_catalog.to_regprocedure(
       'public.grainline_seller_owner_shop_settings_state(text)'
     ) IS NULL
     OR pg_catalog.to_regprocedure(
       'public.grainline_seller_owner_onboarding_complete(text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION 'Seller delivery-readiness predecessors are missing';
  END IF;
END
$grainline_seller_delivery_readiness_preflight$;

CREATE OR REPLACE FUNCTION public.grainline_seller_delivery_ready(
  p_user_id text,
  p_seller_profile_id text
)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_seller_delivery_ready$
  SELECT COALESCE((
    SELECT CASE
      WHEN seller."allowLocalPickup" = true
        OR (
          seller_private."useCalculatedShipping" = false
          AND seller."shippingFlatRateCents" BETWEEN 0 AND 500000
        )
        THEN true
      WHEN NULLIF(pg_catalog.btrim(seller_private."shipFromLine1"), '') IS NULL
        OR NULLIF(pg_catalog.btrim(seller_private."shipFromCity"), '') IS NULL
        OR NULLIF(pg_catalog.btrim(seller_private."shipFromState"), '') IS NULL
        OR NULLIF(pg_catalog.btrim(seller_private."shipFromPostal"), '') IS NULL
        OR NULLIF(pg_catalog.btrim(seller_private."shipFromCountry"), '') IS NULL
        THEN false
      WHEN seller_private."defaultPkgWeightGrams" > 0
        AND seller_private."defaultPkgLengthCm" > 0
        AND seller_private."defaultPkgWidthCm" > 0
        AND seller_private."defaultPkgHeightCm" > 0
        THEN true
      ELSE
        EXISTS (
          SELECT 1
            FROM public."Listing" AS active_listing
           WHERE active_listing."sellerId" = seller.id
             AND active_listing.status::text = 'ACTIVE'
             AND active_listing."archivedAt" IS NULL
        )
        AND NOT EXISTS (
          SELECT 1
            FROM public."Listing" AS active_listing
           WHERE active_listing."sellerId" = seller.id
             AND active_listing.status::text = 'ACTIVE'
             AND active_listing."archivedAt" IS NULL
             AND (
               COALESCE(
                 active_listing."packagedWeightGrams",
                 seller_private."defaultPkgWeightGrams",
                 0
               ) <= 0
               OR COALESCE(
                 active_listing."packagedLengthCm",
                 seller_private."defaultPkgLengthCm",
                 0
               ) <= 0
               OR COALESCE(
                 active_listing."packagedWidthCm",
                 seller_private."defaultPkgWidthCm",
                 0
               ) <= 0
               OR COALESCE(
                 active_listing."packagedHeightCm",
                 seller_private."defaultPkgHeightCm",
                 0
               ) <= 0
             )
        )
    END
      FROM public."User" AS account_user
      JOIN public."SellerProfile" AS seller
        ON seller."userId" = account_user.id
      JOIN public."SellerProfilePrivate" AS seller_private
        ON seller_private."sellerProfileId" = seller.id
     WHERE account_user.id = p_user_id
       AND account_user.banned = false
       AND account_user."deletedAt" IS NULL
       AND seller.id = p_seller_profile_id
  ), false)
$grainline_seller_delivery_ready$;

REVOKE ALL ON FUNCTION public.grainline_seller_delivery_ready(text,text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

DROP FUNCTION public.grainline_seller_owner_shop_settings_state(text);

CREATE FUNCTION public.grainline_seller_owner_shop_settings_state(
  p_seller_profile_id text
)
RETURNS TABLE (
  "sellerProfileId" text,
  "chargesEnabled" boolean,
  "vacationMode" boolean,
  "vacationReturnDate" timestamp with time zone,
  "vacationMessage" text,
  city text,
  state text,
  lat double precision,
  lng double precision,
  "radiusMeters" integer,
  "publicMapOptIn" boolean,
  "shippingFlatRateCents" integer,
  "freeShippingOverCents" integer,
  "allowLocalPickup" boolean,
  "deliveryReady" boolean
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_seller_owner_shop_settings_state$
DECLARE
  request_user_id text := NULLIF(
    pg_catalog.current_setting('app.user_id', true),
    ''
  );
BEGIN
  IF request_user_id IS NULL
     OR request_user_id !~ '^[A-Za-z0-9._:-]{1,191}$' THEN
    RAISE EXCEPTION 'Seller owner Shop Settings context is invalid'
      USING ERRCODE = '42501';
  END IF;
  IF p_seller_profile_id IS NULL
     OR p_seller_profile_id !~ '^[A-Za-z0-9._:-]{1,191}$' THEN
    RAISE EXCEPTION 'Seller owner Shop Settings input is invalid'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT seller.id,
         seller."chargesEnabled",
         seller."vacationMode",
         seller."vacationReturnDate" AT TIME ZONE 'UTC',
         seller."vacationMessage"::text,
         seller.city::text,
         seller.state::text,
         seller.lat,
         seller.lng,
         seller."radiusMeters",
         seller."publicMapOptIn",
         seller."shippingFlatRateCents",
         seller."freeShippingOverCents",
         seller."allowLocalPickup",
         public.grainline_seller_delivery_ready(request_user_id, seller.id)
    FROM public."User" AS actor
    JOIN public."SellerProfile" AS seller
      ON seller."userId" = actor.id
   WHERE actor.id = request_user_id
     AND actor.banned = false
     AND actor."deletedAt" IS NULL
     AND seller.id = p_seller_profile_id;
END
$grainline_seller_owner_shop_settings_state$;

REVOKE ALL ON FUNCTION public.grainline_seller_owner_shop_settings_state(text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_seller_owner_shop_settings_state(text)
  TO grainline_app_runtime;

CREATE OR REPLACE FUNCTION public.grainline_seller_owner_onboarding_complete(
  p_user_id text,
  p_seller_profile_id text
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_seller_owner_onboarding_complete$
DECLARE
  private_step integer;
  changed_at timestamp(3);
BEGIN
  IF p_user_id IS NULL OR p_user_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_seller_profile_id IS NULL OR p_seller_profile_id !~ '^[A-Za-z0-9._:-]{1,191}$' THEN
    RAISE EXCEPTION 'Seller owner onboarding-complete input is invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT seller_private."onboardingStep"
    INTO private_step
    FROM public."User" AS account_user
    JOIN public."SellerProfile" AS seller
      ON seller."userId" = account_user.id
    JOIN public."SellerProfilePrivate" AS seller_private
      ON seller_private."sellerProfileId" = seller.id
   WHERE account_user.id = p_user_id
     AND account_user.banned = false
     AND account_user."deletedAt" IS NULL
     AND seller.id = p_seller_profile_id
     AND seller."chargesEnabled" = true
     AND EXISTS (
       SELECT 1
         FROM public."Listing" AS listing
        WHERE listing."sellerId" = seller.id
     )
   FOR UPDATE OF seller, seller_private;

  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF private_step < 5
     OR NOT public.grainline_seller_delivery_ready(
       p_user_id,
       p_seller_profile_id
     ) THEN
    RETURN false;
  END IF;

  changed_at := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';
  UPDATE public."SellerProfilePrivate"
     SET "onboardingComplete" = true,
         "updatedAt" = changed_at
   WHERE "sellerProfileId" = p_seller_profile_id;
  UPDATE public."SellerProfile"
     SET "updatedAt" = changed_at
   WHERE id = p_seller_profile_id
     AND "userId" = p_user_id;
  RETURN true;
END
$grainline_seller_owner_onboarding_complete$;

REVOKE ALL ON FUNCTION
  public.grainline_seller_owner_onboarding_complete(text,text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;
GRANT EXECUTE ON FUNCTION
  public.grainline_seller_owner_onboarding_complete(text,text)
  TO grainline_app_runtime;

COMMIT;
