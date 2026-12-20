import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migrationPath =
  process.env.PRIVATE_COMMISSION_SOURCE_INVARIANT_MIGRATION_PATH?.trim() ||
  "prisma/migrations/20261220010000_enforce_private_commission_source_limit/migration.sql";
const migration = readFileSync(migrationPath, "utf8");

function listing({
  id,
  isPrivate = true,
  listingType = "MADE_TO_ORDER",
}) {
  return { id, isPrivate, listingType };
}

function cartSource(items) {
  return {
    seller: { id: "seller-1" },
    items: items.map(({ cartItemId, listingId, listing: sourceListing }) => ({
      cartItemId,
      listingId,
      quantity: 1,
      listing: sourceListing,
    })),
  };
}

async function prepareDatabase() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE grainline_app_runtime NOLOGIN;
    CREATE TABLE public."CheckoutStockReservation" (
      id text PRIMARY KEY,
      "sourceSnapshot" jsonb
    );
  `);
  return db;
}

async function insertSource(db, id, source) {
  await db.query(
    `INSERT INTO public."CheckoutStockReservation" (id, "sourceSnapshot")
     VALUES ($1, $2::jsonb)`,
    [id, JSON.stringify(source)],
  );
}

describe("private commission checkout source invariant PostgreSQL proof", () => {
  it("rejects duplicate option lines for one private commission", async () => {
    const db = await prepareDatabase();
    try {
      await db.exec(migration);
      const duplicate = cartSource([
        {
          cartItemId: "line-a",
          listingId: "listing-private",
          listing: listing({ id: "listing-private" }),
        },
        {
          cartItemId: "line-b",
          listingId: "listing-private",
          listing: listing({ id: "listing-private" }),
        },
      ]);
      await assert.rejects(
        insertSource(db, "reservation-duplicate", duplicate),
        /CheckoutStockReservation_privateCommissionSource_check/,
      );
    } finally {
      await db.close();
    }
  });

  it("rejects ambiguous modes and mismatched retained listing identities", async () => {
    const db = await prepareDatabase();
    try {
      await db.exec(migration);
      await assert.rejects(
        insertSource(db, "missing-mode", {}),
        /CheckoutStockReservation_privateCommissionSource_check/,
      );
      await assert.rejects(
        insertSource(db, "hybrid", {
          seller: { id: "seller-1" },
          item: { listing: listing({ id: "single-private" }) },
          items: [{
            cartItemId: "line-a",
            listingId: "cart-private",
            listing: listing({ id: "cart-private" }),
          }],
        }),
        /CheckoutStockReservation_privateCommissionSource_check/,
      );
      await assert.rejects(
        insertSource(db, "identity-mismatch", cartSource([{
          cartItemId: "line-b",
          listingId: "outer-id",
          listing: listing({ id: "retained-id" }),
        }])),
        /CheckoutStockReservation_privateCommissionSource_check/,
      );
    } finally {
      await db.close();
    }
  });

  it("preserves every non-vulnerable checkout shape", async () => {
    const db = await prepareDatabase();
    try {
      await db.exec(migration);
      await insertSource(db, "single", {
        seller: { id: "seller-1" },
        item: {
          quantity: 1,
          listing: listing({ id: "single-private" }),
        },
      });
      await insertSource(db, "different-private-listings", cartSource([
        {
          cartItemId: "line-a",
          listingId: "private-a",
          listing: listing({ id: "private-a" }),
        },
        {
          cartItemId: "line-b",
          listingId: "private-b",
          listing: listing({ id: "private-b" }),
        },
      ]));
      await insertSource(db, "public-made-to-order", cartSource([
        {
          cartItemId: "line-c",
          listingId: "public-mto",
          listing: listing({ id: "public-mto", isPrivate: false }),
        },
        {
          cartItemId: "line-d",
          listingId: "public-mto",
          listing: listing({ id: "public-mto", isPrivate: false }),
        },
      ]));
      await insertSource(db, "private-in-stock", cartSource([
        {
          cartItemId: "line-e",
          listingId: "private-stock",
          listing: listing({ id: "private-stock", listingType: "IN_STOCK" }),
        },
        {
          cartItemId: "line-f",
          listingId: "private-stock",
          listing: listing({ id: "private-stock", listingType: "IN_STOCK" }),
        },
      ]));
      const result = await db.query(
        `SELECT pg_catalog.count(*)::integer AS count
           FROM public."CheckoutStockReservation"`,
      );
      assert.equal(result.rows[0].count, 4);
    } finally {
      await db.close();
    }
  });

  it("validates historical rows and rolls the whole migration back on conflict", async () => {
    const db = await prepareDatabase();
    try {
      await insertSource(db, "historical-duplicate", cartSource([
        {
          cartItemId: "line-a",
          listingId: "listing-private",
          listing: listing({ id: "listing-private" }),
        },
        {
          cartItemId: "line-b",
          listingId: "listing-private",
          listing: listing({ id: "listing-private" }),
        },
      ]));
      await assert.rejects(
        db.exec(migration),
        /CheckoutStockReservation_privateCommissionSource_check/,
      );
      await db.exec("ROLLBACK");
      const state = await db.query(`
        SELECT
          pg_catalog.to_regprocedure(
            'public.grainline_checkout_reservation_private_commission_source_valid(jsonb)'
          ) IS NULL AS function_absent,
          NOT EXISTS (
            SELECT 1 FROM pg_catalog.pg_constraint
             WHERE conrelid = 'public."CheckoutStockReservation"'::regclass
               AND conname = 'CheckoutStockReservation_privateCommissionSource_check'
          ) AS constraint_absent
      `);
      assert.deepEqual(state.rows[0], {
        function_absent: true,
        constraint_absent: true,
      });
    } finally {
      await db.close();
    }
  });

  it("seals the helper and leaves a validated constraint", async () => {
    const db = await prepareDatabase();
    try {
      await db.exec(migration);
      const functionState = await db.query(`
        SELECT
          proc.provolatile,
          proc.proparallel,
          proc.prosecdef,
          proc.proconfig,
          pg_catalog.has_function_privilege(
            'grainline_app_runtime',
            proc.oid,
            'EXECUTE'
          ) AS runtime_execute,
          pg_catalog.has_function_privilege('public', proc.oid, 'EXECUTE')
            AS public_execute
        FROM pg_catalog.pg_proc AS proc
        WHERE proc.oid =
          'public.grainline_checkout_reservation_private_commission_source_valid(jsonb)'::regprocedure
      `);
      assert.deepEqual(functionState.rows[0], {
        provolatile: "i",
        proparallel: "s",
        prosecdef: false,
        proconfig: ["search_path=pg_catalog"],
        runtime_execute: false,
        public_execute: false,
      });
      const constraintState = await db.query(`
        SELECT convalidated
          FROM pg_catalog.pg_constraint
         WHERE conrelid = 'public."CheckoutStockReservation"'::regclass
           AND conname = 'CheckoutStockReservation_privateCommissionSource_check'
      `);
      assert.deepEqual(constraintState.rows, [{ convalidated: true }]);
    } finally {
      await db.close();
    }
  });
});
