-- Bounded, staff-only marketplace activity signals from existing records.
--
-- Traffic covers the current UTC date and previous 29 UTC dates. Checkout
-- reservations and paid seller orders use the same UTC start. Cart figures
-- are a current snapshot, not retained add-to-cart history. The result exposes
-- no buyer, provider, address, search, message, or order-content fields.

BEGIN;

CREATE FUNCTION public.grainline_staff_marketplace_activity(
  p_actor_id text
)
RETURNS TABLE (
  "windowStart" timestamp(3),
  "windowEnd" timestamp(3),
  "profileViews" bigint,
  "listingViews" bigint,
  "listingClicks" bigint,
  "currentCarts" bigint,
  "currentCartLines" bigint,
  "currentCartUnits" bigint,
  "currentCartLinesOlder24h" bigint,
  "checkoutAttempts" bigint,
  "checkoutOpen" bigint,
  "checkoutCompleted" bigint,
  "checkoutRestored" bigint,
  "paidSellerOrders" bigint,
  "paidShops" bigint
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_staff_marketplace_activity$
DECLARE
  source_end timestamp(3) without time zone :=
    (pg_catalog.statement_timestamp() AT TIME ZONE 'UTC')::timestamp(3);
  source_start timestamp(3) without time zone;
BEGIN
  IF SESSION_USER <> 'grainline_staff_read_runtime' THEN
    RAISE EXCEPTION 'Marketplace activity requires the isolated staff session'
      USING ERRCODE = '42501';
  END IF;
  IF p_actor_id IS NULL OR p_actor_id !~ '^[A-Za-z0-9._:-]{1,191}$' THEN
    RAISE EXCEPTION 'Marketplace activity actor input is invalid'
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
    RAISE EXCEPTION 'Marketplace activity actor is not authorized'
      USING ERRCODE = '42501';
  END IF;

  source_start := (
    pg_catalog.date_trunc('day', source_end) - INTERVAL '29 days'
  )::timestamp(3);

  RETURN QUERY
  SELECT
    source_start,
    source_end,
    profile_traffic.profile_views,
    listing_traffic.listing_views,
    listing_traffic.listing_clicks,
    cart_snapshot.current_carts,
    cart_snapshot.current_cart_lines,
    cart_snapshot.current_cart_units,
    cart_snapshot.current_cart_lines_older_24h,
    checkout_activity.checkout_attempts,
    checkout_activity.checkout_open,
    checkout_activity.checkout_completed,
    checkout_activity.checkout_restored,
    paid_activity.paid_seller_orders,
    paid_activity.paid_shops
  FROM (
    SELECT COALESCE(pg_catalog.sum(daily.views), 0)::bigint AS profile_views
      FROM public."SellerProfileViewDaily" AS daily
     WHERE daily.date >= source_start
       AND daily.date < source_end
  ) AS profile_traffic
  CROSS JOIN (
    SELECT
      COALESCE(pg_catalog.sum(daily.views), 0)::bigint AS listing_views,
      COALESCE(pg_catalog.sum(daily.clicks), 0)::bigint AS listing_clicks
      FROM public."ListingViewDaily" AS daily
     WHERE daily.date >= source_start
       AND daily.date < source_end
  ) AS listing_traffic
  CROSS JOIN (
    SELECT
      pg_catalog.count(DISTINCT item."cartId")::bigint AS current_carts,
      pg_catalog.count(*)::bigint AS current_cart_lines,
      COALESCE(pg_catalog.sum(item.quantity), 0)::bigint AS current_cart_units,
      pg_catalog.count(*) FILTER (
        WHERE item."createdAt" <= source_end - INTERVAL '24 hours'
      )::bigint AS current_cart_lines_older_24h
      FROM public."CartItem" AS item
  ) AS cart_snapshot
  CROSS JOIN (
    SELECT
      pg_catalog.count(*)::bigint AS checkout_attempts,
      pg_catalog.count(*) FILTER (
        WHERE reservation.status IN ('RESERVED', 'SESSION_CREATED')
      )::bigint AS checkout_open,
      pg_catalog.count(*) FILTER (
        WHERE reservation.status = 'COMPLETED'
      )::bigint AS checkout_completed,
      pg_catalog.count(*) FILTER (
        WHERE reservation.status = 'RESTORED'
      )::bigint AS checkout_restored
      FROM public."CheckoutStockReservation" AS reservation
     WHERE reservation."createdAt" >= source_start
       AND reservation."createdAt" < source_end
  ) AS checkout_activity
  CROSS JOIN (
    SELECT
      pg_catalog.count(*)::bigint AS paid_seller_orders,
      pg_catalog.count(DISTINCT order_row."sellerProfileId")::bigint AS paid_shops
      FROM public."Order" AS order_row
     WHERE order_row."paidAt" >= source_start
       AND order_row."paidAt" < source_end
       AND order_row."sellerProfileId" IS NOT NULL
  ) AS paid_activity;
END
$grainline_staff_marketplace_activity$;

REVOKE ALL ON FUNCTION public.grainline_staff_marketplace_activity(text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_staff_marketplace_activity(text)
  TO grainline_staff_read_runtime;

COMMIT;
