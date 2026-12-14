-- Synthetic rehearsal only. No deployment or provisioning by this draft.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

CREATE FUNCTION public.grainline_staff_seller_milestones(p_actor text, p_user text)
RETURNS TABLE (shop_started text, listing_created text, payment_recorded text, marked_shipped text, pickup_ready text)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER
SET search_path = pg_catalog
AS $milestones$
DECLARE
  cutoff timestamp := pg_catalog.statement_timestamp() AT TIME ZONE 'UTC';
BEGIN
  IF SESSION_USER <> 'grainline_staff_read_runtime'
     OR p_actor IS NULL OR p_actor !~ '^[A-Za-z0-9._:-]{1,191}$'
     OR NOT EXISTS (SELECT FROM public."User" a WHERE a.id = p_actor
          AND a.role = 'ADMIN' AND NOT a.banned AND a."deletedAt" IS NULL) THEN
    RAISE EXCEPTION 'Seller milestones require an active administrator' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT pg_catalog.to_char(s."createdAt", 'YYYY-MM-DD'),
         pg_catalog.to_char((SELECT pg_catalog.max(l."createdAt") FROM public."Listing" l
           WHERE l."sellerId" = s.id AND l."createdAt" BETWEEN s."createdAt" AND cutoff), 'YYYY-MM-DD'),
         pg_catalog.to_char(events.paid, 'YYYY-MM-DD'),
         pg_catalog.to_char(events.shipped, 'YYYY-MM-DD'),
         pg_catalog.to_char(events.ready, 'YYYY-MM-DD')
    FROM public."SellerProfile" s
    JOIN public."User" u ON u.id = s."userId"
    CROSS JOIN LATERAL (
      SELECT pg_catalog.max(o."paidAt") AS paid,
             pg_catalog.max(o."shippedAt") FILTER (WHERE o."fulfillmentMethod" = 'SHIPPING'
               AND o."shippedAt" BETWEEN o."paidAt" AND cutoff) AS shipped,
             pg_catalog.max(o."pickupReadyAt") FILTER (WHERE o."fulfillmentMethod" = 'PICKUP'
               AND o."pickupReadyAt" BETWEEN o."paidAt" AND cutoff) AS ready
        FROM public."Order" o
       WHERE o."sellerProfileId" = s.id AND o."paidAt" BETWEEN s."createdAt" AND cutoff
         AND (o."stripeSessionId" ~ '[^[:space:]]' OR o."stripePaymentIntentId" ~ '[^[:space:]]'
           OR o."stripeChargeId" ~ '[^[:space:]]')
    ) events
   WHERE u.id = p_user AND u.role = 'USER' AND NOT u.banned AND u."deletedAt" IS NULL
     AND s."ownerAccountActive" AND s."createdAt" <= cutoff;
END;
$milestones$;
REVOKE ALL ON FUNCTION public.grainline_staff_seller_milestones(text,text) FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_staff_seller_milestones(text,text) TO grainline_staff_read_runtime;
COMMIT;
