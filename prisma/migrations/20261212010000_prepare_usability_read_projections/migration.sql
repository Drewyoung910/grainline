-- Compatible usability read projections.
--
-- 1. The staff Case queue labels the seller by shop name, falling back to the
--    account name and email as before. Same function signature and row shape,
--    so the deployed application accepts either body.
-- 2. Seller sales tabs: additive grouped page and grouped counts that also
--    return the ship-by deadline. Predecessor seller list functions remain.
-- 3. Notification filters: an additive filtered sibling of the recipient page.
--    It is SECURITY INVOKER under the existing owner policy, like its sibling.
-- No RLS posture, table grant, row data, or predecessor function changes
-- beyond the Case queue seller label.

BEGIN;

CREATE OR REPLACE FUNCTION public.grainline_case_staff_queue(
  p_actor_user_id text,
  p_status_filter text,
  p_requested_page integer,
  p_page_size integer
)
RETURNS TABLE (
  "totalCount" bigint,
  "safePage" integer,
  cases jsonb
)
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_case_staff_queue$
DECLARE
  actor_role public."Role";
  actor_banned boolean;
  actor_deleted_at timestamp(3);
BEGIN
  IF p_actor_user_id IS NULL
     OR p_actor_user_id !~ '^[A-Za-z0-9._:-]{1,128}$'
     OR (
       p_status_filter IS NOT NULL
       AND p_status_filter NOT IN (
         'OPEN',
         'IN_DISCUSSION',
         'PENDING_CLOSE',
         'UNDER_REVIEW',
         'RESOLVED',
         'CLOSED'
       )
     )
     OR p_requested_page IS NULL
     OR p_requested_page < 1
     OR p_requested_page > 1000
     OR p_page_size IS NULL
     OR p_page_size < 1
     OR p_page_size > 50 THEN
    RAISE EXCEPTION 'Case staff queue input is invalid'
      USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.set_config(
       'app.user_id',
       p_actor_user_id,
       true
     ) <> p_actor_user_id THEN
    RAISE EXCEPTION 'Case staff queue actor context was not set'
      USING ERRCODE = '55000';
  END IF;

  SELECT actor.role, actor.banned, actor."deletedAt"
    INTO actor_role, actor_banned, actor_deleted_at
    FROM public."User" AS actor
   WHERE actor.id = p_actor_user_id;
  IF NOT FOUND
     OR actor_banned
     OR actor_deleted_at IS NOT NULL
     OR actor_role NOT IN (
       'EMPLOYEE'::public."Role",
       'ADMIN'::public."Role"
     ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH filtered_rows AS NOT MATERIALIZED (
    SELECT
      case_row.id,
      case_row."orderId",
      case_row."buyerId",
      case_row."sellerId",
      case_row.reason,
      case_row.status,
      case_row."resolvedAt",
      case_row."createdAt"
      FROM public."Case" AS case_row
     WHERE p_status_filter IS NULL
        OR case_row.status = p_status_filter::public."CaseStatus"
  ),
  pagination AS (
    SELECT
      pg_catalog.count(*)::bigint AS total_count,
      LEAST(
        p_requested_page,
        GREATEST(
          1,
          pg_catalog.ceil(
            pg_catalog.count(*)::numeric / p_page_size::numeric
          )::integer
        )
      ) AS safe_page
      FROM filtered_rows
  ),
  page_rows AS (
    SELECT filtered_row.*
      FROM filtered_rows AS filtered_row
     ORDER BY
       filtered_row."resolvedAt" ASC NULLS FIRST,
       filtered_row."createdAt" DESC,
       filtered_row.id DESC
     OFFSET (
       (SELECT pagination.safe_page FROM pagination) - 1
     ) * p_page_size
     LIMIT p_page_size
  ),
  projected_rows AS (
    SELECT
      page_row.id,
      page_row."orderId",
      page_row.reason,
      page_row.status,
      page_row."resolvedAt",
      page_row."createdAt",
      COALESCE(
        NULLIF(buyer.name, ''),
        buyer.email,
        'Deleted buyer'
      )::text AS buyer_label,
      CASE
        WHEN NULLIF(buyer.name, '') IS NOT NULL THEN buyer.email
        ELSE NULL
      END::text AS buyer_secondary_email,
      COALESCE(
        NULLIF(pg_catalog.btrim(seller_profile."displayName"), ''),
        NULLIF(seller.name, ''),
        seller.email
      )::text AS seller_label,
      (
        SELECT pg_catalog.count(*)::bigint
          FROM public."CaseMessage" AS case_message
         WHERE case_message."caseId" = page_row.id
      ) AS message_count
      FROM page_rows AS page_row
      LEFT JOIN public."User" AS buyer
        ON buyer.id = page_row."buyerId"
      INNER JOIN public."User" AS seller
        ON seller.id = page_row."sellerId"
      LEFT JOIN public."SellerProfile" AS seller_profile
        ON seller_profile."userId" = page_row."sellerId"
  )
  SELECT
    pagination.total_count,
    pagination.safe_page,
    COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', projected_row.id::text,
          'orderId', projected_row."orderId"::text,
          'buyerLabel', projected_row.buyer_label,
          'buyerSecondaryEmail', projected_row.buyer_secondary_email,
          'sellerLabel', projected_row.seller_label,
          'reason', projected_row.reason::text,
          'status', projected_row.status::text,
          'messageCount', projected_row.message_count,
          'createdAt',
            pg_catalog.to_char(
              projected_row."createdAt" AT TIME ZONE 'UTC',
              'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
            )
        )
        ORDER BY
          projected_row."resolvedAt" ASC NULLS FIRST,
          projected_row."createdAt" DESC,
          projected_row.id DESC
      ) FILTER (WHERE projected_row.id IS NOT NULL),
      '[]'::jsonb
    )
    FROM pagination
    LEFT JOIN projected_rows AS projected_row
      ON true
   GROUP BY pagination.total_count, pagination.safe_page;
END
$grainline_case_staff_queue$;

-- Owner-only: which seller sales tab an Order belongs to. An Order is fully
-- refunded only when one recorded refund covers its whole total, so partial
-- refunds still appear under To ship.
CREATE FUNCTION public.grainline_order_seller_list_group(
  p_order_id text
)
RETURNS text
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_seller_list_group$
  SELECT
    CASE
      WHEN totals.order_total > 0 AND (
        COALESCE(totals."sellerRefundAmountCents", 0) >= totals.order_total
        OR EXISTS (
          SELECT 1
            FROM public."OrderPaymentEvent" AS refund_event
           WHERE refund_event."orderId" = totals.id
             AND refund_event."eventType" = 'REFUND'
             AND refund_event."amountCents" >= totals.order_total
             AND pg_catalog.lower(COALESCE(refund_event.status, ''))
               NOT IN ('failed', 'canceled', 'cancelled')
        )
      ) THEN 'DONE'
      WHEN totals."fulfillmentStatus" = 'PENDING'::public."FulfillmentStatus"
        THEN 'TO_SHIP'
      WHEN totals."fulfillmentStatus" IN (
        'SHIPPED'::public."FulfillmentStatus",
        'READY_FOR_PICKUP'::public."FulfillmentStatus"
      ) THEN 'SENT'
      ELSE 'DONE'
    END
    FROM (
      SELECT
        source_order.id,
        source_order."fulfillmentStatus",
        source_order."sellerRefundAmountCents",
        (
          source_order."itemsSubtotalCents"::bigint
          + source_order."shippingAmountCents"::bigint
          + COALESCE(source_order."giftWrappingPriceCents", 0)::bigint
          + source_order."taxAmountCents"::bigint
        ) AS order_total
        FROM public."Order" AS source_order
       WHERE source_order.id = p_order_id
    ) AS totals;
$grainline_order_seller_list_group$;

CREATE FUNCTION public.grainline_order_seller_group_counts(
  p_actor_user_id text
)
RETURNS TABLE(
  all_count bigint,
  to_ship_count bigint,
  sent_count bigint,
  done_count bigint
)
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_seller_group_counts$
BEGIN
  IF p_actor_user_id IS NULL
     OR pg_catalog.char_length(pg_catalog.btrim(p_actor_user_id)) NOT BETWEEN 1 AND 191 THEN
    RAISE EXCEPTION 'Seller Order group-count actor is invalid'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN QUERY
  SELECT
    pg_catalog.count(*)::bigint,
    pg_catalog.count(*) FILTER (WHERE grouped.list_group = 'TO_SHIP')::bigint,
    pg_catalog.count(*) FILTER (WHERE grouped.list_group = 'SENT')::bigint,
    pg_catalog.count(*) FILTER (WHERE grouped.list_group = 'DONE')::bigint
    FROM (
      SELECT public.grainline_order_seller_list_group(source_order.id) AS list_group
        FROM public."Order" AS source_order
        JOIN public."SellerProfile" AS seller
          ON seller.id = source_order."sellerProfileId"
         AND seller."userId" = p_actor_user_id
    ) AS grouped;
END
$grainline_order_seller_group_counts$;

CREATE FUNCTION public.grainline_order_seller_group_page(
  p_actor_user_id text,
  p_list_group text,
  p_limit integer,
  p_cursor_created_at_epoch_millis bigint,
  p_cursor_order_id text,
  p_newer boolean
)
RETURNS TABLE(
  order_id text,
  created_at_epoch_millis bigint,
  paid_at_epoch_millis bigint,
  currency text,
  items_subtotal_cents integer,
  shipping_title text,
  shipping_amount_cents integer,
  tax_amount_cents integer,
  gift_wrapping_price_cents integer,
  seller_refund_amount_cents integer,
  fulfillment_status text,
  seller_notes_present boolean,
  buyer_name text,
  buyer_email text,
  buyer_data_purged_at_epoch_millis bigint,
  buyer_deleted_at_epoch_millis bigint,
  item_count integer,
  items jsonb,
  processing_deadline_epoch_millis bigint,
  list_group text
)
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_seller_group_page$
DECLARE
  cursor_created_at timestamp(3) without time zone;
BEGIN
  IF p_actor_user_id IS NULL
     OR pg_catalog.char_length(pg_catalog.btrim(p_actor_user_id)) NOT BETWEEN 1 AND 191
     OR p_list_group IS NULL
     OR p_list_group NOT IN ('ALL', 'TO_SHIP', 'SENT', 'DONE')
     OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
     OR p_newer IS NULL
     OR (p_cursor_created_at_epoch_millis IS NULL) <> (p_cursor_order_id IS NULL)
     OR (p_newer AND p_cursor_order_id IS NULL)
     OR (
       p_cursor_created_at_epoch_millis IS NOT NULL
       AND p_cursor_created_at_epoch_millis NOT BETWEEN 0 AND 253402300799999
     )
     OR (
       p_cursor_order_id IS NOT NULL
       AND pg_catalog.char_length(pg_catalog.btrim(p_cursor_order_id)) NOT BETWEEN 1 AND 191
     ) THEN
    RAISE EXCEPTION 'Seller Order group-page input is invalid'
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_cursor_created_at_epoch_millis IS NOT NULL THEN
    cursor_created_at := (
      pg_catalog.to_timestamp(p_cursor_created_at_epoch_millis::double precision / 1000.0)
      AT TIME ZONE 'UTC'
    )::timestamp(3) without time zone;
  END IF;

  RETURN QUERY
  SELECT page_row.*
    FROM (
      SELECT
        source_order.id AS order_id,
        pg_catalog.floor(
          EXTRACT(EPOCH FROM (source_order."createdAt" AT TIME ZONE 'UTC')) * 1000
        )::bigint AS created_at_epoch_millis,
        CASE WHEN source_order."paidAt" IS NULL THEN NULL ELSE pg_catalog.floor(
          EXTRACT(EPOCH FROM (source_order."paidAt" AT TIME ZONE 'UTC')) * 1000
        )::bigint END AS paid_at_epoch_millis,
        source_order.currency::text AS currency,
        source_order."itemsSubtotalCents" AS items_subtotal_cents,
        source_order."shippingTitle"::text AS shipping_title,
        source_order."shippingAmountCents" AS shipping_amount_cents,
        source_order."taxAmountCents" AS tax_amount_cents,
        source_order."giftWrappingPriceCents" AS gift_wrapping_price_cents,
        source_order."sellerRefundAmountCents" AS seller_refund_amount_cents,
        source_order."fulfillmentStatus"::text AS fulfillment_status,
        source_order."sellerNotes" IS NOT NULL
          AND pg_catalog.char_length(source_order."sellerNotes") > 0 AS seller_notes_present,
        CASE
          WHEN source_order."buyerDataPurgedAt" IS NOT NULL OR buyer."deletedAt" IS NOT NULL
            THEN NULL
          ELSE source_order."buyerName"::text
        END AS buyer_name,
        CASE
          WHEN source_order."buyerDataPurgedAt" IS NOT NULL OR buyer."deletedAt" IS NOT NULL
            THEN NULL
          ELSE source_order."buyerEmail"::text
        END AS buyer_email,
        CASE WHEN source_order."buyerDataPurgedAt" IS NULL THEN NULL ELSE pg_catalog.floor(
          EXTRACT(EPOCH FROM (source_order."buyerDataPurgedAt" AT TIME ZONE 'UTC')) * 1000
        )::bigint END AS buyer_data_purged_at_epoch_millis,
        CASE WHEN buyer."deletedAt" IS NULL THEN NULL ELSE pg_catalog.floor(
          EXTRACT(EPOCH FROM (buyer."deletedAt" AT TIME ZONE 'UTC')) * 1000
        )::bigint END AS buyer_deleted_at_epoch_millis,
        summary_items.item_count AS item_count,
        summary_items.items AS items,
        CASE WHEN source_order."processingDeadline" IS NULL THEN NULL ELSE pg_catalog.floor(
          EXTRACT(EPOCH FROM (source_order."processingDeadline" AT TIME ZONE 'UTC')) * 1000
        )::bigint END AS processing_deadline_epoch_millis,
        grouped.list_group AS list_group
      FROM public."Order" AS source_order
      JOIN public."SellerProfile" AS seller
        ON seller.id = source_order."sellerProfileId"
       AND seller."userId" = p_actor_user_id
      LEFT JOIN public."User" AS buyer
        ON buyer.id = source_order."buyerId"
      CROSS JOIN LATERAL (
        SELECT public.grainline_order_seller_list_group(source_order.id) AS list_group
      ) AS grouped
      CROSS JOIN LATERAL public.grainline_order_summary_items(source_order.id) AS summary_items
      WHERE (p_list_group = 'ALL' OR grouped.list_group = p_list_group)
        AND (
          cursor_created_at IS NULL
          OR (
            p_newer
            AND (source_order."createdAt", source_order.id) > (cursor_created_at, p_cursor_order_id)
          )
          OR (
            NOT p_newer
            AND (source_order."createdAt", source_order.id) < (cursor_created_at, p_cursor_order_id)
          )
        )
      ORDER BY
        CASE WHEN p_newer THEN source_order."createdAt" END ASC,
        CASE WHEN p_newer THEN source_order.id END ASC,
        CASE WHEN NOT p_newer THEN source_order."createdAt" END DESC,
        CASE WHEN NOT p_newer THEN source_order.id END DESC
      LIMIT p_limit
    ) AS page_row
   ORDER BY page_row.created_at_epoch_millis DESC, page_row.order_id DESC;
END
$grainline_order_seller_group_page$;

CREATE FUNCTION public.grainline_notification_filtered_page(
  p_user_id text,
  p_filter text,
  p_requested_page integer,
  p_page_size integer
)
RETURNS TABLE (
  id text,
  type public."NotificationType",
  title text,
  body text,
  link text,
  read boolean,
  "createdAt" timestamp(3),
  page integer,
  total bigint,
  "totalPages" integer,
  "unreadCount" bigint
)
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = pg_catalog
AS $grainline_notification_filtered_page$
DECLARE
  bounded_requested_page integer;
  bounded_page_size integer;
  order_types public."NotificationType"[] := ARRAY[
    'NEW_ORDER', 'ORDER_SHIPPED', 'ORDER_DELIVERED', 'CASE_OPENED',
    'CASE_RESOLVED', 'REFUND_ISSUED', 'PAYMENT_DISPUTE', 'PAYOUT_FAILED',
    'LOW_STOCK'
  ]::public."NotificationType"[];
  message_types public."NotificationType"[] := ARRAY[
    'NEW_MESSAGE', 'CASE_MESSAGE', 'CUSTOM_ORDER_REQUEST',
    'CUSTOM_ORDER_LINK', 'COMMISSION_INTEREST'
  ]::public."NotificationType"[];
BEGIN
  IF p_user_id IS NULL OR p_user_id = '' OR pg_catalog.char_length(p_user_id) > 191 THEN
    RAISE EXCEPTION 'notification recipient is invalid' USING ERRCODE = '22023';
  END IF;
  IF p_filter IS NULL OR p_filter NOT IN ('UNREAD', 'ORDERS', 'MESSAGES', 'ACTIVITY') THEN
    RAISE EXCEPTION 'notification filter is invalid' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.set_config('app.user_id', p_user_id, true) <> p_user_id THEN
    RAISE EXCEPTION 'notification recipient context was not set' USING ERRCODE = '55000';
  END IF;
  bounded_requested_page := GREATEST(
    1,
    LEAST(COALESCE(p_requested_page, 1), 1000)
  );
  bounded_page_size := GREATEST(1, LEAST(COALESCE(p_page_size, 20), 100));

  RETURN QUERY
  WITH matching AS NOT MATERIALIZED (
    SELECT notification.*
      FROM public."Notification" AS notification
     WHERE notification."userId" = p_user_id
       AND CASE p_filter
         WHEN 'UNREAD' THEN notification.read = false
         WHEN 'ORDERS' THEN notification.type = ANY (order_types)
         WHEN 'MESSAGES' THEN notification.type = ANY (message_types)
         ELSE NOT (notification.type = ANY (order_types || message_types))
       END
  ), summary AS MATERIALIZED (
    SELECT
      (SELECT pg_catalog.count(*) FROM matching) AS total,
      (
        SELECT pg_catalog.count(*)
          FROM public."Notification" AS notification
         WHERE notification."userId" = p_user_id
           AND notification.read = false
      ) AS unread_count
  ), bounds AS MATERIALIZED (
    SELECT
      LEAST(
        bounded_requested_page,
        GREATEST(
          1,
          ((summary.total + bounded_page_size - 1) / bounded_page_size)::integer
        )
      ) AS page,
      summary.total,
      GREATEST(
        1,
        ((summary.total + bounded_page_size - 1) / bounded_page_size)::integer
      ) AS total_pages,
      summary.unread_count
      FROM summary
  ), page_rows AS MATERIALIZED (
    SELECT
      matching.id,
      matching.type,
      matching.title::text,
      matching.body::text,
      matching.link::text,
      matching.read,
      matching."createdAt"
      FROM matching
     ORDER BY matching."createdAt" DESC, matching.id DESC
     LIMIT bounded_page_size
     OFFSET ((SELECT bounds.page FROM bounds) - 1) * bounded_page_size
  )
  SELECT
    page_rows.id,
    page_rows.type,
    page_rows.title,
    page_rows.body,
    page_rows.link,
    page_rows.read,
    page_rows."createdAt",
    bounds.page,
    bounds.total,
    bounds.total_pages,
    bounds.unread_count
    FROM bounds
    LEFT JOIN page_rows ON true
   ORDER BY page_rows."createdAt" DESC NULLS LAST, page_rows.id DESC NULLS LAST;
END;
$grainline_notification_filtered_page$;

REVOKE ALL ON FUNCTION public.grainline_order_seller_list_group(text)
  FROM PUBLIC, grainline_app_runtime;
REVOKE ALL ON FUNCTION public.grainline_order_seller_group_counts(text)
  FROM PUBLIC, grainline_app_runtime;
REVOKE ALL ON FUNCTION public.grainline_order_seller_group_page(text, text, integer, bigint, text, boolean)
  FROM PUBLIC, grainline_app_runtime;
REVOKE ALL ON FUNCTION public.grainline_notification_filtered_page(text, text, integer, integer)
  FROM PUBLIC, grainline_app_runtime;

GRANT EXECUTE ON FUNCTION public.grainline_order_seller_group_counts(text)
  TO grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_seller_group_page(text, text, integer, bigint, text, boolean)
  TO grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_notification_filtered_page(text, text, integer, integer)
  TO grainline_app_runtime;

COMMIT;
