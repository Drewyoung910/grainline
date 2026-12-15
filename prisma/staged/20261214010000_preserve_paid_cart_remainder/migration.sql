-- Staged after refund lifecycle. Preserve the reviewed order writer, ownership and grants.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
DO $patch$
DECLARE
  writer regprocedure := 'public.grainline_stripe_checkout_order_create(text,bigint,text,text,timestamp without time zone,jsonb)'::regprocedure;
  old_cleanup constant text := $before$  IF source_mode = 'cart' THEN
    DELETE FROM public."CartItem" AS cart_item
     WHERE cart_item.id IN (
       SELECT retained.item->>'cartItemId'
         FROM pg_catalog.jsonb_array_elements(source_items) AS retained(item)
     );
  END IF;$before$;
  new_cleanup constant text := $after$  IF source_mode = 'cart' THEN
    FOR source_item_key, source_quantity IN
      SELECT cart_item.id, cart_item.quantity - (retained.item->>'quantity')::integer
        FROM pg_catalog.jsonb_array_elements(source_items) AS retained(item)
        JOIN public."CartItem" AS cart_item
          ON cart_item.id = retained.item->>'cartItemId'
         AND cart_item."listingId" = retained.item#>>'{listing,id}'
         AND cart_item."variantKey" = COALESCE((
           SELECT pg_catalog.string_agg(option_id, ',' ORDER BY option_id COLLATE "C")
             FROM pg_catalog.jsonb_array_elements_text(
               retained.item->'selectedVariantOptionIds'
             ) AS selected(option_id)
         ), '')
        JOIN public."Cart" AS cart ON cart.id = cart_item."cartId"
       WHERE cart."userId" = source_buyer_id
       ORDER BY cart_item.id COLLATE "C"
       FOR UPDATE OF cart_item
    LOOP
      IF source_quantity > 0 THEN
        UPDATE public."CartItem"
           SET quantity = source_quantity
         WHERE id = source_item_key;
      ELSE
        DELETE FROM public."CartItem" WHERE id = source_item_key;
      END IF;
    END LOOP;
  END IF;$after$;
  -- An enabled legacy offer with an explicit JSON null meant free. Missing
  -- fields, disabled offers and provider prices that differ must still fail.
  old_wrap constant text := $old_wrap$         source_snapshot#>>'{seller,offersGiftWrapping}' <> 'true'
         OR source_snapshot#>>'{seller,giftWrappingPriceCents}' IS NULL
         OR (source_snapshot#>>'{seller,giftWrappingPriceCents}')::integer
            IS DISTINCT FROM source_gift_wrapping_price$old_wrap$;
  new_wrap constant text := $new_wrap$         source_snapshot#>'{seller,offersGiftWrapping}' IS DISTINCT FROM 'true'::jsonb
         OR (CASE
               WHEN source_snapshot#>'{seller,giftWrappingPriceCents}' = 'null'::jsonb
                 THEN '0'::jsonb
               ELSE source_snapshot#>'{seller,giftWrappingPriceCents}'
             END) IS DISTINCT FROM pg_catalog.to_jsonb(source_gift_wrapping_price)$new_wrap$;
  definition text;
  body text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(oid), prosrc INTO STRICT definition, body
    FROM pg_catalog.pg_proc
   WHERE oid = writer AND prosecdef AND proowner = CURRENT_USER::regrole
     AND proconfig = ARRAY['search_path=pg_catalog'];
  IF pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(body, 'UTF8')), 'hex')
       <> '10593d084718b4a5d33c12ce17c5d49bab65602d9ed547747c5a6c47e27add69'
     OR pg_catalog.strpos(body, old_cleanup) = 0
     OR pg_catalog.strpos(body, old_wrap) = 0 THEN
    RAISE EXCEPTION 'Paid checkout predecessor differs from reviewed source';
  END IF;
  EXECUTE pg_catalog.replace(pg_catalog.replace(definition, old_cleanup, new_cleanup), old_wrap, new_wrap);
  IF (SELECT prosrc FROM pg_catalog.pg_proc WHERE oid = writer)
       IS DISTINCT FROM pg_catalog.replace(pg_catalog.replace(body, old_cleanup, new_cleanup), old_wrap, new_wrap) THEN
    RAISE EXCEPTION 'Unexpected paid checkout replacement';
  END IF;
END;
$patch$;
COMMIT;
