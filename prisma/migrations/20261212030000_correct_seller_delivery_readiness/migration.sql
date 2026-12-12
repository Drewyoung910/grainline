-- Install only after completion calls carry the authenticated app.user_id.
-- No direct table privilege, policy or existing result shape changes.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $check$
BEGIN
  IF 2 <> (
    SELECT pg_catalog.count(*) FROM pg_catalog.pg_proc p
    JOIN (VALUES
      ('public.grainline_seller_owner_onboarding_complete(text,text)'::regprocedure,
       '2cf07adece998714e3d438154f686a6f39578e67a9153896fead2e435e9e28fb'),
      ('public.grainline_seller_owner_onboarding_state(text)'::regprocedure,
       '7a68359e11647ac11445947d7decfc795a618585b16e568d28a6788571202cdd')
    ) AS reviewed(oid, digest) ON reviewed.oid = p.oid
     WHERE p.proowner = CURRENT_USER::regrole
       AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog']
       AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc,'UTF8')),'hex')
           = reviewed.digest
       AND pg_catalog.has_function_privilege('grainline_app_runtime', p.oid, 'EXECUTE')
       AND NOT EXISTS (
         SELECT FROM pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
          WHERE a.grantee NOT IN (p.proowner, 'grainline_app_runtime'::regrole)
            AND a.privilege_type = 'EXECUTE'
       )
  ) THEN
    RAISE EXCEPTION 'Unexpected seller onboarding predecessor or privileges';
  END IF;
END
$check$;

-- Preserve the existing result and actor checks. Both the count and edit link
-- must exclude archived pieces because the editor refuses to open them.
CREATE OR REPLACE FUNCTION public.grainline_seller_owner_onboarding_state(
  p_expected_seller_profile_id text
)
RETURNS TABLE (
  "sellerProfileId" text,
  "userId" text,
  "displayName" text,
  bio text,
  tagline text,
  "avatarImageUrl" text,
  "yearsInBusiness" integer,
  city text,
  state text,
  "returnPolicy" text,
  "shippingPolicy" text,
  "acceptsCustomOrders" boolean,
  "chargesEnabled" boolean,
  "totalListingCount" bigint,
  "latestListingId" text,
  "latestListingTitle" text,
  "latestListingStatus" text
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_seller_owner_onboarding_state$
DECLARE
  request_user_id text := NULLIF(
    pg_catalog.current_setting('app.user_id', true),
    ''
  );
BEGIN
  IF request_user_id IS NULL
     OR request_user_id !~ '^[A-Za-z0-9._:-]{1,191}$' THEN
    RAISE EXCEPTION 'Seller owner onboarding context is invalid'
      USING ERRCODE = '42501';
  END IF;
  IF p_expected_seller_profile_id IS NOT NULL
     AND p_expected_seller_profile_id !~ '^[A-Za-z0-9._:-]{1,191}$' THEN
    RAISE EXCEPTION 'Seller owner onboarding input is invalid'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT seller.id,
         seller."userId",
         seller."displayName"::text,
         seller.bio::text,
         seller.tagline::text,
         seller."avatarImageUrl"::text,
         seller."yearsInBusiness",
         seller.city::text,
         seller.state::text,
         seller."returnPolicy"::text,
         seller."shippingPolicy"::text,
         seller."acceptsCustomOrders",
         seller."chargesEnabled",
         (
           SELECT pg_catalog.count(*)
             FROM public."Listing" AS counted_listing
            WHERE counted_listing."sellerId" = seller.id AND counted_listing."archivedAt" IS NULL
         ),
         latest_listing.id,
         latest_listing.title::text,
         latest_listing.status::text
    FROM public."User" AS actor
    JOIN public."SellerProfile" AS seller
      ON seller."userId" = actor.id
    LEFT JOIN LATERAL (
      SELECT listing.id, listing.title, listing.status
        FROM public."Listing" AS listing
       WHERE listing."sellerId" = seller.id AND listing."archivedAt" IS NULL
       ORDER BY listing."createdAt" DESC, listing.id DESC
       LIMIT 1
    ) AS latest_listing ON true
   WHERE actor.id = request_user_id
     AND actor.banned = false
     AND actor."deletedAt" IS NULL
     AND (
       p_expected_seller_profile_id IS NULL
       OR seller.id = p_expected_seller_profile_id
     );
END
$grainline_seller_owner_onboarding_state$;

-- A shop-wide configuration check, independent of live carrier responses.
-- Keep inventory separate. A saved draft can satisfy setup without being for sale.
CREATE FUNCTION public.grainline_seller_owner_delivery_state(p_seller_profile_id text)
RETURNS TABLE ("deliveryReady" boolean, "hasListing" boolean, "hasPublicStock" boolean)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_seller_owner_delivery_state$
  SELECT CASE
    -- The quote route can use a configured rate even when live rates are on.
    WHEN s."allowLocalPickup" OR s."shippingFlatRateCents" BETWEEN 0 AND 500000 THEN true
    WHEN COALESCE(p."shipFromLine1", '') !~ '[^[:space:]]'
      OR COALESCE(p."shipFromCity", '') !~ '[^[:space:]]'
      OR COALESCE(p."shipFromState", '') !~ '[^[:space:]]'
      OR COALESCE(p."shipFromPostal", '') !~ '[^[:space:]]'
      OR COALESCE(p."shipFromCountry", 'US') !~ '[^[:space:]]' THEN false
    -- An explicit zero on a listing overrides even a complete shop default.
    WHEN inventory.active > 0 THEN inventory.all_packaged
    ELSE COALESCE(p."defaultPkgWeightGrams", 0) > 0
      AND COALESCE(p."defaultPkgLengthCm", 0) > 0 AND p."defaultPkgLengthCm" < 'Infinity'::float8
      AND COALESCE(p."defaultPkgWidthCm", 0) > 0 AND p."defaultPkgWidthCm" < 'Infinity'::float8
      AND COALESCE(p."defaultPkgHeightCm", 0) > 0 AND p."defaultPkgHeightCm" < 'Infinity'::float8
    END,
    inventory.total > 0,
    inventory.public_stock > 0
  FROM public."User" u
  JOIN public."SellerProfile" s ON s."userId" = u.id
  JOIN public."SellerProfilePrivate" p ON p."sellerProfileId" = s.id
  CROSS JOIN LATERAL (
    SELECT pg_catalog.count(*) AS total,
      pg_catalog.count(*) FILTER (WHERE l.status = 'ACTIVE') AS active,
      pg_catalog.count(*) FILTER (WHERE l.status = 'ACTIVE' AND NOT l."isPrivate"
        AND (l."listingType" = 'MADE_TO_ORDER' OR l."stockQuantity" > 0)) AS public_stock,
      pg_catalog.bool_and(
        COALESCE(l."packagedWeightGrams", p."defaultPkgWeightGrams", 0) > 0
        AND dims.len > 0 AND dims.len < 'Infinity'::float8
        AND dims.wid > 0 AND dims.wid < 'Infinity'::float8
        AND dims.hgt > 0 AND dims.hgt < 'Infinity'::float8
      ) FILTER (WHERE l.status = 'ACTIVE') AS all_packaged
    FROM public."Listing" l
    CROSS JOIN LATERAL (VALUES (
      COALESCE(l."packagedLengthCm", p."defaultPkgLengthCm", 0),
      COALESCE(l."packagedWidthCm", p."defaultPkgWidthCm", 0),
      COALESCE(l."packagedHeightCm", p."defaultPkgHeightCm", 0)
    )) AS dims(len, wid, hgt)
    WHERE l."sellerId" = s.id AND l."archivedAt" IS NULL
  ) inventory
  WHERE u.id = NULLIF(pg_catalog.current_setting('app.user_id', true), '')
    AND u.id ~ '^[A-Za-z0-9._:-]{1,191}$'
    AND NOT u.banned AND u."deletedAt" IS NULL
    AND s.id = p_seller_profile_id AND s."ownerAccountActive"
$grainline_seller_owner_delivery_state$;

REVOKE ALL ON FUNCTION public.grainline_seller_owner_delivery_state(text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_seller_owner_delivery_state(text)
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
  changed_at timestamp(3);
BEGIN
  IF p_user_id IS NULL OR p_user_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_seller_profile_id IS NULL OR p_seller_profile_id !~ '^[A-Za-z0-9._:-]{1,191}$' THEN
    RAISE EXCEPTION 'Seller owner onboarding-complete input is invalid'
      USING ERRCODE = '22023';
  END IF;
  IF p_user_id IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.user_id', true), '') THEN
    RETURN false;
  END IF;
  PERFORM 1
    FROM public."User" u
    JOIN public."SellerProfile" s ON s."userId" = u.id
    JOIN public."SellerProfilePrivate" p ON p."sellerProfileId" = s.id
   WHERE u.id = p_user_id AND NOT u.banned AND u."deletedAt" IS NULL
     AND s.id = p_seller_profile_id AND s."chargesEnabled" AND s."stripeAccountSupported"
     AND COALESCE(p."stripeAccountId", '') ~ '[^[:space:]]'
     AND p."onboardingStep" >= 5
   FOR UPDATE OF s, p;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (
    SELECT FROM public.grainline_seller_owner_delivery_state(p_seller_profile_id) d
     WHERE d."hasListing" AND d."deliveryReady"
  ) THEN
    RETURN false;
  END IF;
  changed_at := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';
  UPDATE public."SellerProfilePrivate"
     SET "onboardingComplete" = true, "updatedAt" = changed_at
   WHERE "sellerProfileId" = p_seller_profile_id;
  UPDATE public."SellerProfile"
     SET "updatedAt" = changed_at
   WHERE id = p_seller_profile_id AND "userId" = p_user_id;
  RETURN true;
END
$grainline_seller_owner_onboarding_complete$;

COMMIT;
