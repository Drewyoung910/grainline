-- Bounded, staff-only operational timeline for one seller account.
--
-- This exposes aggregate dates, counts, and current public shop controls. It
-- intentionally excludes buyer identity, order contents, provider ids,
-- addresses, message data, and inferred activity/time-on-site.

BEGIN;

CREATE FUNCTION public.grainline_user_staff_seller_timeline(
  p_actor_id text,
  p_target_user_id text
)
RETURNS TABLE (
  "sellerProfileId" text,
  "displayName" text,
  "accountCreatedAt" timestamp(3),
  "shopCreatedAt" timestamp(3),
  "firstListingAt" timestamp(3),
  "latestListingAt" timestamp(3),
  "listingCount" bigint,
  "activePublicListingCount" bigint,
  "firstPaidAt" timestamp(3),
  "latestPaidAt" timestamp(3),
  "paidOrderCount" bigint,
  "firstShippedAt" timestamp(3),
  "firstPickupReadyAt" timestamp(3),
  "retainedProfileViews" bigint,
  "firstRetainedViewDay" timestamp(3),
  "latestRetainedViewDay" timestamp(3),
  "chargesEnabled" boolean,
  "vacationMode" boolean,
  "acceptingNewOrders" boolean,
  "allowLocalPickup" boolean,
  "hasFlatRateShipping" boolean
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_user_staff_seller_timeline$
BEGIN
  IF SESSION_USER <> 'grainline_staff_read_runtime' THEN
    RAISE EXCEPTION 'User staff seller timeline requires the isolated staff session'
      USING ERRCODE = '42501';
  END IF;
  IF p_actor_id IS NULL
     OR p_actor_id !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR p_target_user_id IS NULL
     OR p_target_user_id !~ '^[A-Za-z0-9._:-]{1,191}$' THEN
    RAISE EXCEPTION 'User staff seller timeline input is invalid'
      USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM public."User" AS actor
     WHERE actor.id = p_actor_id
       AND actor.role::text = 'ADMIN'
       AND actor.banned = false
       AND actor."deletedAt" IS NULL
  ) THEN
    RAISE EXCEPTION 'User staff actor is not authorized'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    seller.id::text,
    seller."displayName"::text,
    account_user."createdAt",
    seller."createdAt",
    listing_facts.first_listing_at,
    listing_facts.latest_listing_at,
    listing_facts.listing_count,
    listing_facts.active_public_listing_count,
    order_facts.first_paid_at,
    order_facts.latest_paid_at,
    order_facts.paid_order_count,
    order_facts.first_shipped_at,
    order_facts.first_pickup_ready_at,
    profile_view_facts.retained_profile_views,
    profile_view_facts.first_retained_view_day,
    profile_view_facts.latest_retained_view_day,
    seller."chargesEnabled",
    seller."vacationMode",
    seller."acceptingNewOrders",
    seller."allowLocalPickup",
    seller."shippingFlatRateCents" IS NOT NULL
      AND seller."shippingFlatRateCents" >= 0
  FROM public."SellerProfile" AS seller
  INNER JOIN public."User" AS account_user
    ON account_user.id = seller."userId"
  CROSS JOIN LATERAL (
    SELECT
      pg_catalog.min(listing."createdAt") AS first_listing_at,
      pg_catalog.max(listing."createdAt") AS latest_listing_at,
      pg_catalog.count(*)::bigint AS listing_count,
      pg_catalog.count(*) FILTER (
        WHERE listing.status::text = 'ACTIVE'
          AND listing."isPrivate" = false
          AND listing."archivedAt" IS NULL
      )::bigint AS active_public_listing_count
    FROM public."Listing" AS listing
    WHERE listing."sellerId" = seller.id
  ) AS listing_facts
  CROSS JOIN LATERAL (
    SELECT
      pg_catalog.min(order_row."paidAt") AS first_paid_at,
      pg_catalog.max(order_row."paidAt") AS latest_paid_at,
      pg_catalog.count(*) FILTER (
        WHERE order_row."paidAt" IS NOT NULL
      )::bigint AS paid_order_count,
      pg_catalog.min(order_row."shippedAt") FILTER (
        WHERE order_row."paidAt" IS NOT NULL
          AND order_row."shippedAt" IS NOT NULL
      ) AS first_shipped_at,
      pg_catalog.min(order_row."pickupReadyAt") FILTER (
        WHERE order_row."paidAt" IS NOT NULL
          AND order_row."pickupReadyAt" IS NOT NULL
      ) AS first_pickup_ready_at
    FROM public."Order" AS order_row
    WHERE order_row."sellerProfileId" = seller.id
  ) AS order_facts
  CROSS JOIN LATERAL (
    SELECT
      COALESCE(pg_catalog.sum(daily.views), 0)::bigint AS retained_profile_views,
      pg_catalog.min(daily.date) AS first_retained_view_day,
      pg_catalog.max(daily.date) AS latest_retained_view_day
    FROM public."SellerProfileViewDaily" AS daily
    WHERE daily."sellerProfileId" = seller.id
  ) AS profile_view_facts
  WHERE seller."userId" = p_target_user_id;
END
$grainline_user_staff_seller_timeline$;

REVOKE ALL ON FUNCTION public.grainline_user_staff_seller_timeline(text, text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_user_staff_seller_timeline(text, text)
  TO grainline_staff_read_runtime;

COMMIT;
