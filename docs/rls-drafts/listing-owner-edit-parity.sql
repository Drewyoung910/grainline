-- Candidate only. Preserve the owner, ACL and review fence of the existing function.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $guard$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_class t ON t.oid = 'public."Listing"'::regclass
    WHERE p.oid = 'public.grainline_listing_owner_content_update(text,timestamp without time zone,text,text,text,text,integer,boolean,text[],text,text[],double precision,double precision,double precision,double precision,double precision,double precision,integer,text,text,integer,integer,integer,integer,jsonb,jsonb)'::regprocedure
      AND p.proowner = t.relowner AND p.proowner = CURRENT_USER::regrole
      AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog']
      AND t.relrowsecurity AND t.relforcerowsecurity
      AND has_function_privilege('grainline_app_runtime', p.oid, 'EXECUTE')
      AND p.proacl IS NOT NULL
      AND NOT EXISTS (
        SELECT FROM aclexplode(p.proacl) a
        WHERE a.grantee NOT IN (p.proowner, 'grainline_app_runtime'::regrole)
          OR (a.grantee <> p.proowner AND a.is_grantable)
      )
      AND encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') IN (
        '76e3656b5721c2d6ea14d7265505635f7cbcb093539801b2de11de854128cd92',
        '19bd3163bd7f1c4fa91fb74693402984e30854e821c281b0461d043c2f2d5be1'
      )
  ) THEN
    RAISE EXCEPTION 'Unexpected listing edit authority or protection state';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.grainline_listing_owner_content_update(
  p_listing_id text,
  p_expected_updated_at timestamp without time zone,
  p_expected_status text,
  p_expected_listing_type text,
  p_title text,
  p_description text,
  p_price_cents integer,
  p_increment_price_version boolean,
  p_tags text[],
  p_meta_description text,
  p_materials text[],
  p_product_length_in double precision,
  p_product_width_in double precision,
  p_product_height_in double precision,
  p_packaged_length_cm double precision,
  p_packaged_width_cm double precision,
  p_packaged_height_cm double precision,
  p_packaged_weight_grams integer,
  p_category text,
  p_listing_type text,
  p_stock_quantity integer,
  p_ships_within_days integer,
  p_processing_time_min_days integer,
  p_processing_time_max_days integer,
  p_photos jsonb,
  p_variant_groups jsonb
)
RETURNS TABLE (
  applied boolean,
  title text,
  "updatedAt" timestamp without time zone,
  "requiresReview" boolean,
  "approvedStatus" text
)
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_listing_owner_content_update$
DECLARE
  actor_id text := NULLIF(
    pg_catalog.btrim(pg_catalog.current_setting('app.user_id', true)),
    ''
  );
  seller_id text;
  source_listing public."Listing"%ROWTYPE;
  source_now timestamp(3) without time zone;
  next_stock integer;
  requires_review boolean;
  approved_status text;
BEGIN
  IF actor_id IS NULL
     OR actor_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_listing_id IS NULL
     OR p_listing_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_expected_updated_at IS NULL
     OR p_expected_status IS NULL
     OR p_expected_status NOT IN ('DRAFT', 'ACTIVE', 'SOLD_OUT', 'HIDDEN', 'REJECTED')
     OR p_expected_listing_type IS NULL
     OR p_expected_listing_type NOT IN ('MADE_TO_ORDER', 'IN_STOCK')
     OR p_title IS NULL
     OR pg_catalog.char_length(p_title) < 1
     OR pg_catalog.char_length(p_title) > 150
     OR p_description IS NULL
     OR pg_catalog.char_length(p_description) > 5000
     OR p_price_cents IS NULL
     OR p_price_cents < 1
     OR p_price_cents > 10000000
     OR p_increment_price_version IS NULL
     OR p_tags IS NULL
     OR pg_catalog.cardinality(p_tags) > 10
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.unnest(p_tags) AS tag(value)
        WHERE tag.value IS NULL
           OR pg_catalog.char_length(tag.value) > 100
     )
     OR (
       p_meta_description IS NOT NULL
       AND pg_catalog.char_length(p_meta_description) > 160
     )
     OR p_materials IS NULL
     OR pg_catalog.cardinality(p_materials) > 20
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.unnest(p_materials) AS material(value)
        WHERE material.value IS NULL
           OR pg_catalog.char_length(material.value) < 1
           OR pg_catalog.char_length(material.value) > 100
     )
     OR p_product_length_in < 0
     OR p_product_length_in = 'NaN'::double precision
     OR p_product_length_in IN ('Infinity'::double precision, '-Infinity'::double precision)
     OR p_product_width_in < 0
     OR p_product_width_in = 'NaN'::double precision
     OR p_product_width_in IN ('Infinity'::double precision, '-Infinity'::double precision)
     OR p_product_height_in < 0
     OR p_product_height_in = 'NaN'::double precision
     OR p_product_height_in IN ('Infinity'::double precision, '-Infinity'::double precision)
     OR p_packaged_length_cm = 'NaN'::double precision
     OR p_packaged_length_cm < 0
     OR p_packaged_length_cm IN ('Infinity'::double precision, '-Infinity'::double precision)
     OR p_packaged_width_cm = 'NaN'::double precision
     OR p_packaged_width_cm < 0
     OR p_packaged_width_cm IN ('Infinity'::double precision, '-Infinity'::double precision)
     OR p_packaged_height_cm = 'NaN'::double precision
     OR p_packaged_height_cm < 0
     OR p_packaged_height_cm IN ('Infinity'::double precision, '-Infinity'::double precision)
     OR p_packaged_weight_grams < 0
     OR (
       p_category IS NOT NULL
       AND p_category NOT IN (
         'FURNITURE', 'KITCHEN', 'DECOR', 'TOOLS', 'TOYS',
         'JEWELRY', 'ART', 'OUTDOOR', 'STORAGE', 'OTHER'
       )
     )
     OR p_listing_type IS NULL
     OR p_listing_type NOT IN ('MADE_TO_ORDER', 'IN_STOCK')
     OR (
       p_expected_listing_type <> p_listing_type
       AND p_listing_type = 'IN_STOCK'
       AND (
         p_stock_quantity IS NULL
         OR p_stock_quantity < 1
         OR p_stock_quantity > 1000000
       )
     )
     OR (
       p_expected_listing_type <> p_listing_type
       AND p_listing_type = 'MADE_TO_ORDER'
       AND p_stock_quantity IS NOT NULL
     )
     OR (
       p_listing_type = 'IN_STOCK'
       AND (
         p_processing_time_min_days IS NOT NULL
         OR p_processing_time_max_days IS NOT NULL
         OR (
           p_ships_within_days IS NOT NULL
           AND (p_ships_within_days < 1 OR p_ships_within_days > 365)
         )
       )
     )
     OR (
       p_listing_type = 'MADE_TO_ORDER'
       AND (
         p_ships_within_days IS NOT NULL
         OR (
           p_processing_time_min_days IS NOT NULL
           AND (p_processing_time_min_days < 1 OR p_processing_time_min_days > 365)
         )
         OR (
           p_processing_time_max_days IS NOT NULL
           AND (p_processing_time_max_days < 1 OR p_processing_time_max_days > 365)
         )
         OR (
           p_processing_time_min_days IS NOT NULL
           AND p_processing_time_max_days IS NOT NULL
           AND p_processing_time_min_days > p_processing_time_max_days
         )
       )
     )
     OR pg_catalog.jsonb_typeof(p_photos) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Listing owner content-update input is invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT seller.id
    INTO seller_id
    FROM public."User" AS actor
    JOIN public."SellerProfile" AS seller
      ON seller."userId" = actor.id
   WHERE actor.id = actor_id
     AND actor.banned = false
     AND actor."deletedAt" IS NULL
     AND seller."ownerAccountActive" = true;
  IF NOT FOUND THEN
    RETURN QUERY SELECT
      false, NULL::text, NULL::timestamp without time zone,
      NULL::boolean, NULL::text;
    RETURN;
  END IF;

  SELECT listing.*
    INTO source_listing
    FROM public."Listing" AS listing
   WHERE listing.id = p_listing_id
     AND listing."sellerId" = seller_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT
      false, NULL::text, NULL::timestamp without time zone,
      NULL::boolean, NULL::text;
    RETURN;
  END IF;

  -- Only a buyer-bound custom order can be edited without a photograph.
  IF pg_catalog.jsonb_array_length(p_photos) = 0 AND NOT (
    source_listing."isPrivate" IS TRUE
    AND source_listing."reservedForUserId" IS NOT NULL
    AND source_listing."customOrderConversationId" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Listing owner content-update requires a photo'
      USING ERRCODE = '22023';
  END IF;

  IF source_listing."updatedAt" IS DISTINCT FROM p_expected_updated_at
     OR source_listing.status::text <> p_expected_status
     OR source_listing."listingType"::text <> p_expected_listing_type
     OR source_listing."archivedAt" IS NOT NULL
     OR source_listing.status::text = 'PENDING_REVIEW'
     OR source_listing.status::text = 'SOLD'
     OR (
       source_listing.status::text = 'REJECTED'
       AND pg_catalog.starts_with(source_listing."rejectionReason", 'Removed by Grainline staff.')
     ) THEN
    RETURN QUERY SELECT
      false, NULL::text, NULL::timestamp without time zone,
      NULL::boolean, NULL::text;
    RETURN;
  END IF;

  -- A same-millisecond save must still invalidate the open editor.
  source_now := GREATEST(
    (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3),
    source_listing."updatedAt" + interval '1 millisecond'
  );
  next_stock := CASE
    WHEN p_expected_listing_type <> p_listing_type THEN p_stock_quantity
    ELSE source_listing."stockQuantity"
  END;
  requires_review := source_listing.status::text IN ('ACTIVE', 'SOLD_OUT');
  approved_status := CASE
    WHEN source_listing.status::text = 'ACTIVE'
      AND p_listing_type = 'IN_STOCK'
      AND COALESCE(next_stock, 0) <= 0
    THEN 'SOLD_OUT'
    WHEN source_listing.status::text = 'SOLD_OUT'
      AND source_listing."isPrivate" IS FALSE
      AND (p_listing_type = 'MADE_TO_ORDER' OR COALESCE(next_stock, 0) > 0)
    THEN 'ACTIVE'
    ELSE source_listing.status::text
  END;

  UPDATE public."Listing" AS listing
     SET title = p_title,
         description = p_description,
         "priceCents" = p_price_cents,
         "priceVersion" = CASE
           WHEN p_increment_price_version
           THEN source_listing."priceVersion" + 1
           ELSE source_listing."priceVersion"
         END,
         tags = p_tags,
         "metaDescription" = p_meta_description,
         materials = p_materials,
         "productLengthIn" = p_product_length_in,
         "productWidthIn" = p_product_width_in,
         "productHeightIn" = p_product_height_in,
         "packagedLengthCm" = p_packaged_length_cm,
         "packagedWidthCm" = p_packaged_width_cm,
         "packagedHeightCm" = p_packaged_height_cm,
         "packagedWeightGrams" = p_packaged_weight_grams,
         category = p_category::public."Category",
         "listingType" = p_listing_type::public."ListingType",
         "stockQuantity" = next_stock,
         "shipsWithinDays" = p_ships_within_days,
         "processingTimeMinDays" = p_processing_time_min_days,
         "processingTimeMaxDays" = p_processing_time_max_days,
         status = CASE
           WHEN requires_review THEN 'PENDING_REVIEW'::public."ListingStatus"
           ELSE source_listing.status
         END,
         "updatedAt" = source_now
   WHERE listing.id = source_listing.id;

  PERFORM * FROM public.grainline_listing_children_replace_core(
    source_listing.id, p_price_cents, p_photos, p_variant_groups
  );

  RETURN QUERY SELECT
    true, p_title, source_now, requires_review, approved_status;
END
$grainline_listing_owner_content_update$;

COMMIT;
