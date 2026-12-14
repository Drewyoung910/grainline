-- Review fragment only. Replace the terminal cart DELETE inside
-- grainline_stripe_checkout_order_create after the existing replay return.
-- No new grants or callable functions. Inputs are the validated reservation.
  IF source_mode = 'cart' THEN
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
  END IF;
