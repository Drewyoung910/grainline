BEGIN;

-- Seller order-detail projections already omit the buyer's account email.
-- Add compatible list successors on that same privacy boundary. The existing
-- projections remain callable during the application overlap; a later
-- retirement migration must revoke them only after the application uses these
-- successors.
CREATE FUNCTION public.grainline_order_seller_summary_page_v2(
  p_actor_user_id text,
  p_limit integer,
  p_before_created_at_epoch_millis bigint,
  p_before_order_id text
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
  buyer_data_purged_at_epoch_millis bigint,
  buyer_deleted_at_epoch_millis bigint,
  item_count integer,
  items jsonb
)
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_seller_summary_page_v2$
  SELECT
    summary.order_id,
    summary.created_at_epoch_millis,
    summary.paid_at_epoch_millis,
    summary.currency,
    summary.items_subtotal_cents,
    summary.shipping_title,
    summary.shipping_amount_cents,
    summary.tax_amount_cents,
    summary.gift_wrapping_price_cents,
    summary.seller_refund_amount_cents,
    summary.fulfillment_status,
    summary.seller_notes_present,
    summary.buyer_name,
    summary.buyer_data_purged_at_epoch_millis,
    summary.buyer_deleted_at_epoch_millis,
    summary.item_count,
    summary.items
  FROM public.grainline_order_seller_summary_page(
    p_actor_user_id,
    p_limit,
    p_before_created_at_epoch_millis,
    p_before_order_id
  ) AS summary;
$grainline_order_seller_summary_page_v2$;

CREATE FUNCTION public.grainline_order_seller_summary_after_page_v2(
  p_actor_user_id text,
  p_limit integer,
  p_after_created_at_epoch_millis bigint,
  p_after_order_id text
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
  buyer_data_purged_at_epoch_millis bigint,
  buyer_deleted_at_epoch_millis bigint,
  item_count integer,
  items jsonb
)
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_seller_summary_after_page_v2$
  SELECT
    summary.order_id,
    summary.created_at_epoch_millis,
    summary.paid_at_epoch_millis,
    summary.currency,
    summary.items_subtotal_cents,
    summary.shipping_title,
    summary.shipping_amount_cents,
    summary.tax_amount_cents,
    summary.gift_wrapping_price_cents,
    summary.seller_refund_amount_cents,
    summary.fulfillment_status,
    summary.seller_notes_present,
    summary.buyer_name,
    summary.buyer_data_purged_at_epoch_millis,
    summary.buyer_deleted_at_epoch_millis,
    summary.item_count,
    summary.items
  FROM public.grainline_order_seller_summary_after_page(
    p_actor_user_id,
    p_limit,
    p_after_created_at_epoch_millis,
    p_after_order_id
  ) AS summary;
$grainline_order_seller_summary_after_page_v2$;

CREATE FUNCTION public.grainline_order_seller_group_page_v2(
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
  buyer_data_purged_at_epoch_millis bigint,
  buyer_deleted_at_epoch_millis bigint,
  item_count integer,
  items jsonb,
  processing_deadline_epoch_millis bigint,
  list_group text
)
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_order_seller_group_page_v2$
  SELECT
    summary.order_id,
    summary.created_at_epoch_millis,
    summary.paid_at_epoch_millis,
    summary.currency,
    summary.items_subtotal_cents,
    summary.shipping_title,
    summary.shipping_amount_cents,
    summary.tax_amount_cents,
    summary.gift_wrapping_price_cents,
    summary.seller_refund_amount_cents,
    summary.fulfillment_status,
    summary.seller_notes_present,
    summary.buyer_name,
    summary.buyer_data_purged_at_epoch_millis,
    summary.buyer_deleted_at_epoch_millis,
    summary.item_count,
    summary.items,
    summary.processing_deadline_epoch_millis,
    summary.list_group
  FROM public.grainline_order_seller_group_page(
    p_actor_user_id,
    p_list_group,
    p_limit,
    p_cursor_created_at_epoch_millis,
    p_cursor_order_id,
    p_newer
  ) AS summary;
$grainline_order_seller_group_page_v2$;

REVOKE ALL ON FUNCTION public.grainline_order_seller_summary_page_v2(
  text, integer, bigint, text
) FROM PUBLIC, grainline_app_runtime;
REVOKE ALL ON FUNCTION public.grainline_order_seller_summary_after_page_v2(
  text, integer, bigint, text
) FROM PUBLIC, grainline_app_runtime;
REVOKE ALL ON FUNCTION public.grainline_order_seller_group_page_v2(
  text, text, integer, bigint, text, boolean
) FROM PUBLIC, grainline_app_runtime;

GRANT EXECUTE ON FUNCTION public.grainline_order_seller_summary_page_v2(
  text, integer, bigint, text
) TO grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_seller_summary_after_page_v2(
  text, integer, bigint, text
) TO grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_order_seller_group_page_v2(
  text, text, integer, bigint, text, boolean
) TO grainline_app_runtime;

COMMIT;
