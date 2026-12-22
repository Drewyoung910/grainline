import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migrationPath = process.env.ORDER_SELLER_LIST_PRIVACY_MIGRATION_PATH?.trim()
  || "prisma/migrations/20261222030000_prepare_seller_list_buyer_email_removal/migration.sql";
const migration = readFileSync(migrationPath, "utf8");

const SUMMARY_COLUMNS = `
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
  items jsonb
`;

async function createDatabase() {
  const database = new PGlite();
  await database.exec(`
    CREATE ROLE grainline_app_runtime LOGIN NOINHERIT;

    CREATE FUNCTION public.grainline_order_seller_page(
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
      buyer_email text,
      buyer_data_purged_at_epoch_millis bigint,
      buyer_deleted_at_epoch_millis bigint
    )
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
    AS $old_seller_page$
      SELECT
        'order-1'::text, 1000::bigint, 1100::bigint, 'usd'::text,
        1000, 'Ground'::text, 100, 50, NULL::integer, NULL::integer,
        'PENDING'::text, false, 'Buyer One'::text, 'private@example.test'::text,
        NULL::bigint, NULL::bigint
      WHERE p_actor_user_id = 'seller-1' AND p_limit > 0;
    $old_seller_page$;

    CREATE FUNCTION public.grainline_order_seller_summary_page(
      p_actor_user_id text,
      p_limit integer,
      p_before_created_at_epoch_millis bigint,
      p_before_order_id text
    )
    RETURNS TABLE(${SUMMARY_COLUMNS})
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
    AS $old_seller_summary_page$
      SELECT
        'order-1'::text, 1000::bigint, 1100::bigint, 'usd'::text,
        1000, 'Ground'::text, 100, 50, NULL::integer, NULL::integer,
        'PENDING'::text, false, 'Buyer One'::text, 'private@example.test'::text,
        NULL::bigint, NULL::bigint, 1, '[]'::jsonb
      WHERE p_actor_user_id = 'seller-1' AND p_limit > 0;
    $old_seller_summary_page$;

    CREATE FUNCTION public.grainline_order_seller_summary_after_page(
      p_actor_user_id text,
      p_limit integer,
      p_after_created_at_epoch_millis bigint,
      p_after_order_id text
    )
    RETURNS TABLE(${SUMMARY_COLUMNS})
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
    AS $old_seller_summary_after_page$
      SELECT * FROM public.grainline_order_seller_summary_page(
        p_actor_user_id, p_limit, p_after_created_at_epoch_millis, p_after_order_id
      );
    $old_seller_summary_after_page$;

    CREATE FUNCTION public.grainline_order_seller_group_page(
      p_actor_user_id text,
      p_list_group text,
      p_limit integer,
      p_cursor_created_at_epoch_millis bigint,
      p_cursor_order_id text,
      p_newer boolean
    )
    RETURNS TABLE(
      ${SUMMARY_COLUMNS},
      processing_deadline_epoch_millis bigint,
      list_group text
    )
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
    AS $old_seller_group_page$
      SELECT summary.*, 1200::bigint, 'TO_SHIP'::text
      FROM public.grainline_order_seller_summary_page(
        p_actor_user_id, p_limit, p_cursor_created_at_epoch_millis, p_cursor_order_id
      ) AS summary
      WHERE p_list_group IN ('ALL', 'TO_SHIP') AND p_newer IS NOT NULL;
    $old_seller_group_page$;

    REVOKE ALL ON FUNCTION public.grainline_order_seller_page(text, integer, bigint, text)
      FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.grainline_order_seller_summary_page(text, integer, bigint, text)
      FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.grainline_order_seller_summary_after_page(text, integer, bigint, text)
      FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.grainline_order_seller_group_page(text, text, integer, bigint, text, boolean)
      FROM PUBLIC;

    GRANT EXECUTE ON FUNCTION public.grainline_order_seller_page(text, integer, bigint, text)
      TO grainline_app_runtime;
    GRANT EXECUTE ON FUNCTION public.grainline_order_seller_summary_page(text, integer, bigint, text)
      TO grainline_app_runtime;
    GRANT EXECUTE ON FUNCTION public.grainline_order_seller_summary_after_page(text, integer, bigint, text)
      TO grainline_app_runtime;
    GRANT EXECUTE ON FUNCTION public.grainline_order_seller_group_page(text, text, integer, bigint, text, boolean)
      TO grainline_app_runtime;
  `);
  await database.exec(migration);
  return database;
}

describe("seller Order list privacy projection", () => {
  it("omits buyer email from every callable seller list surface", async () => {
    const database = await createDatabase();
    try {
      for (const query of [
        "SELECT * FROM public.grainline_order_seller_summary_page_v2('seller-1', 10, NULL, NULL)",
        "SELECT * FROM public.grainline_order_seller_summary_after_page_v2('seller-1', 10, 999, 'order-0')",
        "SELECT * FROM public.grainline_order_seller_group_page_v2('seller-1', 'ALL', 10, NULL, NULL, false)",
      ]) {
        const result = await database.query(query);
        assert.equal(result.rows.length, 1);
        assert.equal(result.rows[0].buyer_name, "Buyer One");
        assert.equal("buyer_email" in result.rows[0], false);
      }
    } finally {
      await database.close();
    }
  });

  it("keeps the compatible predecessors during overlap and grants the successors", async () => {
    const database = await createDatabase();
    try {
      const expected = new Map([
        ["grainline_order_seller_page(text,integer,bigint,text)", true],
        ["grainline_order_seller_summary_page(text,integer,bigint,text)", true],
        ["grainline_order_seller_summary_after_page(text,integer,bigint,text)", true],
        ["grainline_order_seller_group_page(text,text,integer,bigint,text,boolean)", true],
        ["grainline_order_seller_summary_page_v2(text,integer,bigint,text)", true],
        ["grainline_order_seller_summary_after_page_v2(text,integer,bigint,text)", true],
        ["grainline_order_seller_group_page_v2(text,text,integer,bigint,text,boolean)", true],
      ]);

      for (const [identity, runtimeExecute] of expected) {
        const privileges = await database.query(`
          SELECT
            pg_catalog.has_function_privilege(
              'grainline_app_runtime', '${identity}', 'EXECUTE'
            ) AS runtime_execute,
            pg_catalog.has_function_privilege('public', '${identity}', 'EXECUTE')
              AS public_execute
        `);
        assert.equal(privileges.rows[0].runtime_execute, runtimeExecute, identity);
        assert.equal(privileges.rows[0].public_execute, false, identity);
      }
    } finally {
      await database.close();
    }
  });

  it("preserves predecessor actor isolation through the successors", async () => {
    const database = await createDatabase();
    try {
      const foreign = await database.query(`
        SELECT * FROM public.grainline_order_seller_summary_page_v2(
          'seller-2', 10, NULL, NULL
        )
      `);
      assert.equal(foreign.rows.length, 0);
    } finally {
      await database.close();
    }
  });
});
