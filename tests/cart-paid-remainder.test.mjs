import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const prior = readFileSync("prisma/migrations/20261015030000_preserve_blocked_checkout_refund_witness/migration.sql", "utf8");
const original = prior.match(/IF source_mode = 'cart' THEN\s+DELETE FROM public\."CartItem" AS cart_item[^;]+;\s+END IF;/)[0];
const candidate = readFileSync("prisma/staged/20261214010000_preserve_paid_cart_remainder/migration.sql", "utf8").split("$after$")[1];

test("paid cart cleanup consumes only the purchased units of matching buyer lines", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE "Cart" (id text PRIMARY KEY, "userId" text UNIQUE);
      CREATE TABLE "CartItem" (id text PRIMARY KEY, "cartId" text REFERENCES "Cart",
        "listingId" text, "variantKey" text, quantity integer CHECK (quantity BETWEEN 1 AND 99),
        "priceCents" integer DEFAULT 6000);
      INSERT INTO "Cart" VALUES ('cart','buyer'), ('other','other-buyer');
      INSERT INTO "CartItem" (id, "cartId", "listingId", "variantKey", quantity) VALUES
        ('added','cart','desk','a,b',3), ('same','cart','desk','',2),
        ('reduced','cart','lamp','',1), ('replaced','cart','lamp','',4),
        ('variant','cart','desk','c',2), ('listing','cart','table','',2),
        ('foreign','other','desk','',2);
    `);
    const line = (cartItemId, id = "desk", quantity = 2, selectedVariantOptionIds = []) =>
      ({ cartItemId, listing: { id }, quantity, selectedVariantOptionIds });
    const source = JSON.stringify([line("added", "desk", 1, ["b", "a"]), line("same"),
      line("reduced", "lamp"), line("removed", "lamp"), line("variant"), line("listing"), line("foreign")]);
    const rows = async () => (await db.query('SELECT id, quantity, "priceCents" FROM "CartItem" ORDER BY id')).rows;
    const before = await rows();
    for (const [name, body] of [["previous", original], ["candidate", candidate]]) {
      await db.exec(`CREATE FUNCTION ${name}(source_mode text, source_buyer_id text, source_items jsonb)
        RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        DECLARE source_item_key text; source_quantity integer;
        BEGIN ${body} END; $$;`);
    }
    await db.exec("BEGIN");
    await db.query("SELECT previous('cart','buyer',$1)", [source]);
    assert.deepEqual((await rows()).map(r => r.id), ["replaced"]);
    await db.exec("ROLLBACK");
    await db.query("SELECT candidate('single','buyer',$1)", [source]);
    assert.deepEqual(await rows(), before);
    await db.exec("BEGIN");
    await db.query("SELECT candidate('cart','buyer',$1)", [source]);
    assert.deepEqual(await rows(), before.filter(r => !["same", "reduced"].includes(r.id))
      .map(r => r.id === "added" ? { ...r, quantity: 2 } : r));
    await db.exec("ROLLBACK");
    assert.deepEqual(await rows(), before);
  } finally {
    await db.close();
  }
});
