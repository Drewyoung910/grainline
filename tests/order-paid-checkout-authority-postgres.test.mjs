import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import * as webhook from "../src/lib/stripeWebhookState.ts";
import { PGlite } from "@electric-sql/pglite";
import { sourceSnapshot, provider, paidCheckoutFixtureSql } from "./helpers/order-paid-checkout-fixture.mjs";

function migrationSource(candidates, label) {
  const sourcePath = candidates.find((candidatePath) => candidatePath && fs.existsSync(candidatePath));
  assert.ok(sourcePath, `${label} migration source must be available`);
  return fs.readFileSync(sourcePath, "utf8");
}

const candidate = fs.readFileSync(
  "docs/rls-drafts/order-paid-checkout-authority.sql",
  "utf8",
);
const boundReservationCorrection = fs.readFileSync(
  "prisma/migrations/20260926011000_correct_order_paid_checkout_bound_reservation/migration.sql",
  "utf8",
);
const privateCustomPaidStateCorrection = migrationSource([
  process.env.ORDER_PRIVATE_CUSTOM_PAID_STATE_MIGRATION_PATH,
  "prisma/migrations/20260930031000_mark_paid_private_listing_sold/migration.sql",
  process.env.RUNNER_TEMP
    ? `${process.env.RUNNER_TEMP}/order-private-custom-paid-state/migration.sql`
    : null,
], "private custom-listing successor");
const blockedCheckoutRefundWitness = fs.readFileSync(
  process.env.BLOCKED_CHECKOUT_REFUND_WITNESS_MIGRATION_PATH ||
  "prisma/migrations/20261015030000_preserve_blocked_checkout_refund_witness/migration.sql",
  "utf8",
);
const rows = (result) => result.rows;
let db;
let dataDirectory;
let paidAt;

function functionDefinition(source, name) {
  const start = source.search(
    new RegExp(`CREATE OR REPLACE FUNCTION\\s+public\\.${name}\\(`, "u"),
  );
  assert.ok(start >= 0, `${name} definition must exist`);
  const marker = `$${name}$;`;
  const end = source.indexOf(marker, start);
  assert.ok(end > start, `${name} definition must be complete`);
  return source.slice(start, end + marker.length);
}


async function apply(eventId, generation, projection = provider(), paidAtInput = paidAt) {
  return rows(await db.query(`
    SELECT * FROM public.grainline_stripe_checkout_order_create(
      $1, $2, 'reservation-1', 'cs_test_proof',
      $3::timestamp,
      $4::jsonb
    )
  `, [eventId, generation, paidAtInput, JSON.stringify(projection)]));
}

describe("Order paid-checkout authority", () => {
  before(async () => {
    dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "grainline-paid-order-"));
    db = new PGlite({ dataDir: dataDirectory });
    await db.exec(paidCheckoutFixtureSql()).catch((error) => {
      error.message = `proof schema setup failed: ${error.message}`;
      throw error;
    });
    await db.exec(candidate).catch((error) => {
      error.message = `paid-checkout candidate failed to install: ${error.message}; position=${error.position ?? "unknown"}; where=${error.where ?? "unknown"}`;
      throw error;
    });
    paidAt = rows(await db.query(`
      SELECT (CURRENT_TIMESTAMP - interval '1 minute')::timestamp AS paid_at
    `))[0].paid_at;
    await db.exec("BEGIN");
    try {
      await db.exec("SET LOCAL ROLE grainline_app_runtime");
      await assert.rejects(
        apply("evt_paid_order", 1n),
        /Paid checkout reservation authority is invalid/,
      );
    } finally {
      await db.exec("ROLLBACK").catch(() => {});
    }
    await db.exec(boundReservationCorrection).catch((error) => {
      error.message = `bound-reservation correction failed to install: ${error.message}`;
      throw error;
    });
    await db.exec(privateCustomPaidStateCorrection).catch((error) => {
      error.message = `private custom paid-state correction failed to install: ${error.message}`;
      throw error;
    });
    await db.exec(`
      ALTER TABLE public."SellerProfile"
        ADD COLUMN "stripeAccountSupported" boolean NOT NULL DEFAULT true;
      ALTER TABLE public."Order"
        ADD COLUMN "blockedCheckoutRefundRequiredAt" timestamp(3) without time zone,
        ADD COLUMN "blockedCheckoutRefundRecordedAt" timestamp(3) without time zone;
      CREATE TABLE public."SellerProfilePrivate" (
        "sellerProfileId" text PRIMARY KEY REFERENCES public."SellerProfile"(id),
        "stripeAccountId" text,
        "stripeAccountVersion" text,
        "consecutiveMetricFailures" integer NOT NULL DEFAULT 0,
        "metricWarningSentAt" timestamp(3) without time zone
      );
      CREATE TABLE public."Block" (
        id text PRIMARY KEY,
        "blockerId" text NOT NULL REFERENCES public."User"(id),
        "blockedId" text NOT NULL REFERENCES public."User"(id),
        UNIQUE ("blockerId", "blockedId")
      );
      INSERT INTO public."SellerProfilePrivate" (
        "sellerProfileId", "stripeAccountId", "stripeAccountVersion"
      ) VALUES ('seller-1', 'acct_proof', 'v2');
      UPDATE public."SellerProfile"
         SET "stripeAccountId" = 'acct_stale_predecessor',
             "stripeAccountVersion" = 'legacy';
    `);
    await db.exec(functionDefinition(
      blockedCheckoutRefundWitness,
      "grainline_stripe_checkout_order_create",
    ));
  });

  after(async () => {
    await db?.close();
    if (dataDirectory) fs.rmSync(dataDirectory, { recursive: true, force: true });
  });

  it("rejects forged provider and retained-source projections before writing", async () => {
    await db.exec("SET ROLE grainline_app_runtime");
    try {
      await assert.rejects(
        apply("evt_paid_order", 1n, { ...provider(), unexpected: true }),
        /provider projection is invalid/,
      );
      await assert.rejects(
        apply("evt_paid_order", 1n, provider({ chargedTotalCents: 651 })),
        /amount projection is invalid/,
      );
      await assert.rejects(
        apply("evt_paid_order", 1n, provider({
          paidItems: [{
            ...provider().paidItems[0],
            unitAmountCents: 499,
          }],
        })),
        /provider price is invalid/,
      );
      await assert.rejects(
        apply("evt_paid_order", 1n, provider({ currency: "cad" })),
        /retained item is invalid/,
      );
      await assert.rejects(
        apply("evt_paid_order", 1n, provider({ shipToLine1: null })),
        /fulfillment projection is invalid/,
      );
    } finally {
      await db.exec("RESET ROLE").catch(() => {});
    }
    assert.equal(Number(rows(await db.query(`
      SELECT pg_catalog.count(*) AS count FROM public."Order"
    `))[0].count), 0);

    await db.exec("BEGIN");
    try {
      await db.exec(`
        UPDATE public."CheckoutStockReservation"
           SET "sourceSnapshot" = pg_catalog.jsonb_set(
             "sourceSnapshot", '{item,listing,sellerId}', '"other-seller"'::jsonb
           )
         WHERE id = 'reservation-1';
        SET LOCAL ROLE grainline_app_runtime;
      `);
      await assert.rejects(
        apply("evt_paid_order", 1n),
        /retained item is invalid/,
      );
    } finally {
      await db.exec("ROLLBACK").catch(() => {});
    }
  });

  it("rejects the raw predecessor rate overflow and carrier title that SQL interprets as pickup", async () => {
    await db.exec("SET ROLE grainline_app_runtime");
    try {
      await assert.rejects(apply("evt_paid_order", 1n, provider({
        shippoRateObjectId: "quote-only:" + "x".repeat(245),
      })), /provider string is invalid/);
      await assert.rejects(apply("evt_paid_order", 1n, provider({
        shippingTitle: "Parcel Pickup Point", shippoRateObjectId: "quote-only:ground",
      })), /fulfillment projection is invalid/);
    } finally {
      await db.exec("RESET ROLE");
    }
  });

  for (const [name, id, title, expectedId] of [
    ["longest supported ID", "quote-only:" + "x".repeat(244), "Ground", "quote-only:" + "x".repeat(244)],
    ["old oversized quote", "quote-only:" + "x".repeat(245), "Ground", null],
    ["carrier collection", "quote-only:ground", "Parcel Pickup Point", "quote-only:ground"],
  ]) {
    it(`records and replays a paid ${name} as shipping without changing the charge`, async () => {
      const projection = provider({
        shippoRateObjectId: webhook.normalizeShippoRateObjectId(id),
        shippingTitle: webhook.paidCheckoutShippingTitle(id, title),
      });
      await db.exec("BEGIN");
      try {
        await db.exec("SET LOCAL ROLE grainline_app_runtime");
        const result = await apply("evt_paid_order", 1n, projection);
        assert.equal(result[0].outcome, "created");
        const replay = await apply("evt_paid_order", 1n, projection);
        assert.equal(replay[0].outcome, "replayed");
        assert.equal(replay[0].order_id, result[0].order_id);
        await db.exec("RESET ROLE");
        const orders = rows(await db.query(`
          SELECT "fulfillmentMethod", "shippoRateObjectId", "chargedTotalCents", "shippingAmountCents"
          FROM public."Order" WHERE "stripeSessionId" = 'cs_test_proof'
        `));
        assert.deepEqual(orders, [{ fulfillmentMethod: "SHIPPING", shippoRateObjectId: expectedId,
          chargedTotalCents: 650, shippingAmountCents: 100 }]);
      } finally {
        await db.exec("ROLLBACK");
      }
    });
  }

  it("keeps explicit local pickup when the paid session omits the display name", async () => {
    await db.exec("BEGIN");
    try {
      const snapshot = sourceSnapshot();
      snapshot.seller.allowLocalPickup = true;
      await db.query(`UPDATE public."CheckoutStockReservation" SET "sourceSnapshot" = $1::jsonb
        WHERE id = 'reservation-1'`, [JSON.stringify(snapshot)]);
      await db.exec("SET LOCAL ROLE grainline_app_runtime");
      const result = await apply("evt_paid_order", 1n, provider({
        shippingTitle: webhook.paidCheckoutShippingTitle("pickup", undefined),
        shippoRateObjectId: webhook.normalizeShippoRateObjectId("pickup"),
        shippingAmountCents: 0, quotedShippingAmountCents: 0, chargedTotalCents: 550,
      }));
      assert.equal(result[0].outcome, "created");
      await db.exec("RESET ROLE");
      assert.deepEqual(rows(await db.query(`
        SELECT "fulfillmentMethod", "shippoRateObjectId", "shippingAmountCents"
        FROM public."Order" WHERE "stripeSessionId" = 'cs_test_proof'
      `)), [{ fulfillmentMethod: "PICKUP", shippoRateObjectId: null, shippingAmountCents: 0 }]);
    } finally {
      await db.exec("ROLLBACK");
    }
  });

  it("preserves the route window plus its bounded execution allowance", async () => {
    const boundaries = rows(await db.query(`
      SELECT
        to_char(
          (statement_timestamp() AT TIME ZONE 'UTC') - interval '30 days 90 seconds',
          'YYYY-MM-DD HH24:MI:SS.MS'
        ) AS accepted_old,
        to_char(
          (statement_timestamp() AT TIME ZONE 'UTC') - interval '30 days 150 seconds',
          'YYYY-MM-DD HH24:MI:SS.MS'
        ) AS rejected_old,
        to_char(
          (statement_timestamp() AT TIME ZONE 'UTC') + interval '9 minutes',
          'YYYY-MM-DD HH24:MI:SS.MS'
        ) AS accepted_future,
        to_char(
          (statement_timestamp() AT TIME ZONE 'UTC') + interval '11 minutes',
          'YYYY-MM-DD HH24:MI:SS.MS'
        ) AS rejected_future
    `))[0];

    for (const [label, timestamp] of [
      ["accepted old", boundaries.accepted_old],
      ["accepted future", boundaries.accepted_future],
    ]) {
      await db.exec("BEGIN");
      try {
        await db.exec("SET LOCAL ROLE grainline_app_runtime");
        const result = await apply("evt_paid_order", 1n, provider(), timestamp);
        assert.equal(result[0].outcome, "created", label);
      } finally {
        await db.exec("ROLLBACK");
      }
    }

    for (const [label, timestamp] of [
      ["rejected old", boundaries.rejected_old],
      ["rejected future", boundaries.rejected_future],
    ]) {
      await db.exec("BEGIN");
      try {
        await db.exec("SET LOCAL ROLE grainline_app_runtime");
        await assert.rejects(
          apply("evt_paid_order", 1n, provider(), timestamp),
          /Paid checkout authority input is invalid/,
          label,
        );
      } finally {
        await db.exec("ROLLBACK");
      }
    }
  });

  it("preserves two paid reservations after the first payment marks their listing sold out", async () => {
    await db.exec("BEGIN");
    try {
      const snapshot = sourceSnapshot();
      snapshot.item.listing.id = "listing-two-reservations";
      await db.exec(`
        INSERT INTO public."User" (id) VALUES ('buyer-two-reservations');
        INSERT INTO public."Listing" (
          id, "sellerId", status, "listingType", "stockQuantity", "isPrivate"
        ) VALUES ('listing-two-reservations', 'seller-1', 'ACTIVE', 'IN_STOCK', 0, false);
      `);
      // Both units are already reserved before either payment completes.
      // The reservation service decrements inventory during Session creation.
      for (const [suffix, buyerId] of [["first", "buyer-1"], ["second", "buyer-two-reservations"]]) {
        await db.query(`
          INSERT INTO public."StripeWebhookEvent" (
            id, type, "sourceObjectId", "claimGeneration", "processingStartedAt"
          ) VALUES ($1, 'checkout.session.completed', $2, 1, CURRENT_TIMESTAMP)
        `, [`evt_reserved_${suffix}`, `cs_reserved_${suffix}`]);
        await db.query(`
          INSERT INTO public."CheckoutStockReservation" (
            id, "stripeSessionId", status, "buyerId", "sellerId", "sourceSnapshot"
          ) VALUES ($1, $2, 'SESSION_CREATED', $3, 'seller-1', $4::jsonb)
        `, [`reserved-${suffix}`, `cs_reserved_${suffix}`, buyerId, JSON.stringify(snapshot)]);
      }
      for (const suffix of ["first", "second"]) {
        const projection = provider({
          stripePaymentIntentId: `pi_reserved_${suffix}`,
          stripeChargeId: `ch_reserved_${suffix}`,
          stripeTransferId: `tr_reserved_${suffix}`,
          paidItems: [{
            sourceKey: "single:listing-two-reservations",
            listingId: "listing-two-reservations", variantKey: "",
            quantity: 1, unitAmountCents: 500,
          }],
        });
        await db.exec("SET LOCAL ROLE grainline_app_runtime");
        let result;
        try {
          result = await db.query(`
            SELECT * FROM public.grainline_stripe_checkout_order_create(
              $1, 1, $2, $3, $4::timestamp, $5::jsonb
            )
          `, [`evt_reserved_${suffix}`, `reserved-${suffix}`, `cs_reserved_${suffix}`,
            paidAt, JSON.stringify(projection)]);
        } finally {
          await db.exec("RESET ROLE");
        }
        assert.equal(result.rows[0].invalid_reason, null, `${suffix} reserved payment`);
        assert.equal(result.rows[0].listing_visibility_changed, suffix === "first");
      }
      assert.deepEqual((await db.query(`
        SELECT status::text, "stockQuantity" AS stock
          FROM public."Listing" WHERE id = 'listing-two-reservations'
      `)).rows, [{ status: "SOLD_OUT", stock: 0 }]);
      assert.equal(Number((await db.query(`
        SELECT count(*) AS count FROM public."Order"
         WHERE "stripeSessionId" IN ('cs_reserved_first', 'cs_reserved_second')
      `)).rows[0].count), 2);
    } finally {
      await db.exec("ROLLBACK");
    }
  });

  it("sells one paid private custom listing and rejects a second paid session", async () => {
    await db.exec("BEGIN");
    try {
      const snapshot = sourceSnapshot();
      snapshot.item.listing.id = "listing-private-custom";
      snapshot.item.listing.listingType = "MADE_TO_ORDER";
      snapshot.item.listing.shipsWithinDays = null;
      snapshot.item.listing.processingTimeMinDays = 3;
      snapshot.item.listing.processingTimeMaxDays = 7;
      snapshot.item.listing.isPrivate = true;
      snapshot.item.listing.reservedForUserId = "buyer-1";
      await db.exec(`
        INSERT INTO public."Listing" (
          id, "sellerId", status, "listingType", "stockQuantity",
          "isPrivate", "reservedForUserId"
        ) VALUES (
          'listing-private-custom', 'seller-1', 'ACTIVE', 'MADE_TO_ORDER',
          NULL, true, 'buyer-1'
        );
      `);
      for (const suffix of ["first", "second"]) {
        await db.query(`
          INSERT INTO public."StripeWebhookEvent" (
            id, type, "sourceObjectId", "claimGeneration", "processingStartedAt"
          ) VALUES ($1, 'checkout.session.completed', $2, 1, CURRENT_TIMESTAMP)
        `, [`evt_private_${suffix}`, `cs_private_${suffix}`]);
        await db.query(`
          INSERT INTO public."CheckoutStockReservation" (
            id, "stripeSessionId", status, "buyerId", "sellerId", "sourceSnapshot"
          ) VALUES ($1, $2, 'SESSION_CREATED', 'buyer-1', 'seller-1', $3::jsonb)
        `, [`private-${suffix}`, `cs_private_${suffix}`, JSON.stringify(snapshot)]);
      }

      const paidProjection = (suffix) => provider({
        stripePaymentIntentId: `pi_private_${suffix}`,
        stripeChargeId: `ch_private_${suffix}`,
        stripeTransferId: `tr_private_${suffix}`,
        paidItems: [{
          sourceKey: "single:listing-private-custom",
          listingId: "listing-private-custom",
          variantKey: "",
          quantity: 1,
          unitAmountCents: 500,
        }],
      });
      await db.exec("SET LOCAL ROLE grainline_app_runtime");
      let first;
      let second;
      try {
        first = rows(await db.query(`
          SELECT * FROM public.grainline_stripe_checkout_order_create(
            'evt_private_first', 1, 'private-first', 'cs_private_first',
            $1::timestamp, $2::jsonb
          )
        `, [paidAt, JSON.stringify(paidProjection("first"))]));
        second = rows(await db.query(`
          SELECT * FROM public.grainline_stripe_checkout_order_create(
            'evt_private_second', 1, 'private-second', 'cs_private_second',
            $1::timestamp, $2::jsonb
          )
        `, [paidAt, JSON.stringify(paidProjection("second"))]));
      } finally {
        await db.exec("RESET ROLE");
      }

      assert.equal(first[0].invalid_reason, null);
      assert.equal(first[0].listing_visibility_changed, true);
      assert.match(second[0].invalid_reason, /no longer active/i);
      assert.equal(second[0].listing_visibility_changed, false);
      assert.deepEqual(rows(await db.query(`
        SELECT status::text FROM public."Listing"
         WHERE id = 'listing-private-custom'
      `)), [{ status: "SOLD" }]);
    } finally {
      await db.exec("ROLLBACK");
    }
  });

  it("does not let a sold-out reservation bypass current listing or actor restrictions", async () => {
    const controls = [
      ...["DRAFT", "SOLD", "HIDDEN", "PENDING_REVIEW", "REJECTED"].map((status) => ({ status })),
      { status: "SOLD_OUT", stock: 1 },
      { status: "SOLD_OUT", stock: null },
      { status: "SOLD_OUT", listingType: "MADE_TO_ORDER" },
      { status: "SOLD_OUT", sourceType: "MADE_TO_ORDER" },
      { status: "SOLD_OUT", sourceStatus: null },
      { status: "SOLD_OUT", privateRecipient: "someone-else", reason: /reservation changed/ },
      { status: "SOLD_OUT", sellerBanned: true, reason: /Seller account was suspended/ },
    ];
    for (const control of controls) {
      await db.exec("BEGIN");
      try {
        await db.query(`
          UPDATE public."Listing" SET status = $1::public."ListingStatus",
                 "stockQuantity" = $2, "listingType" = $3::public."ListingType",
                 "isPrivate" = $4, "reservedForUserId" = $5
           WHERE id = 'listing-1'
        `, [control.status, Object.hasOwn(control, "stock") ? control.stock : 0,
          control.listingType ?? "IN_STOCK", Boolean(control.privateRecipient),
          control.privateRecipient ?? null]);
        const snapshot = sourceSnapshot();
        if (control.sourceType) snapshot.item.listing.listingType = control.sourceType;
        if (Object.hasOwn(control, "sourceStatus")) snapshot.item.listing.status = control.sourceStatus;
        await db.query(`UPDATE public."CheckoutStockReservation" SET "sourceSnapshot" = $1::jsonb
          WHERE id = 'reservation-1'`, [JSON.stringify(snapshot)]);
        if (control.sellerBanned) await db.exec(`UPDATE public."User" SET banned = true WHERE id = 'seller-user'`);
        await db.exec("SET LOCAL ROLE grainline_app_runtime");
        const result = await apply("evt_paid_order", 1n);
        assert.match(result[0].invalid_reason, control.reason ?? /Listing was no longer active/,
          JSON.stringify(control));
      } finally {
        await db.exec("RESET ROLE");
        await db.exec("ROLLBACK");
      }
    }
  });

  it("rejects a released reservation even when the listing is sold out", async () => {
    await db.exec("BEGIN");
    try {
      await db.exec(`
        UPDATE public."Listing" SET status = 'SOLD_OUT' WHERE id = 'listing-1';
        UPDATE public."CheckoutStockReservation" SET status = 'RELEASED' WHERE id = 'reservation-1';
        SET LOCAL ROLE grainline_app_runtime;
      `);
      await assert.rejects(apply("evt_paid_order", 1n), /reservation authority is invalid/);
    } finally {
      await db.exec("ROLLBACK");
      await db.exec("RESET ROLE");
    }
  });

  it("creates a durable refund witness when a paid checkout becomes ineligible", async () => {
    await db.exec("BEGIN");
    try {
      await db.exec(`UPDATE public."User" SET banned = true WHERE id = 'seller-user'`);
      await db.exec("SET LOCAL ROLE grainline_app_runtime");
      const created = await apply("evt_paid_order", 1n);
      assert.equal(created[0].outcome, "created");
      assert.match(created[0].invalid_reason, /Seller account was suspended/);
      await db.exec("RESET ROLE");

      const witness = rows(await db.query(`
        SELECT
          "blockedCheckoutRefundRequiredAt" IS NOT NULL AS required,
          "blockedCheckoutRefundRecordedAt" IS NULL AS unrecorded,
          "reviewNeeded" AS review_needed,
          "reviewNote" AS review_note
        FROM public."Order"
        WHERE id = $1
      `, [created[0].order_id]))[0];
      assert.deepEqual(witness, {
        required: true,
        unrecorded: true,
        review_needed: true,
        review_note:
          "Seller account was suspended before payment completion. Order was held for staff review.",
      });
    } finally {
      await db.exec("ROLLBACK").catch(() => {});
    }
  });

  it("creates one source-derived Order and item as restricted runtime", async () => {
    let created;
    await db.exec("SET ROLE grainline_app_runtime");
    try {
      created = await apply("evt_paid_order", 1n);
    } finally {
      await db.exec("RESET ROLE");
    }
    assert.equal(created.length, 1);
    assert.equal(created[0].outcome, "created");
    assert.equal(created[0].invalid_reason, null);
    assert.equal(created[0].listing_visibility_changed, true);

    const order = rows(await db.query(`
      SELECT "buyerId" AS buyer_id, "sellerProfileId" AS seller_id,
             "quotedToLine1" AS quoted_line_1, "reviewNeeded" AS review_needed,
             "stripeTransferId" AS transfer_id
        FROM public."Order"
    `))[0];
    assert.deepEqual(order, {
      buyer_id: "buyer-1",
      seller_id: "seller-1",
      quoted_line_1: "1 Main St",
      review_needed: false,
      transfer_id: "tr_proof",
    });
    const item = rows(await db.query(`
      SELECT "priceCents" AS price_cents,
             "listingSnapshot"->>'description' AS description,
             "listingSnapshot"->'imageUrls' AS image_urls,
             "listingSnapshot"->'tags' AS tags,
             "listingSnapshot"->>'capturedAt' AS captured_at
        FROM public."OrderItem"
    `))[0];
    assert.equal(item.price_cents, 500);
    assert.equal(item.description, "Checkout description");
    assert.deepEqual(item.image_urls, ["https://cdn.example/proof.jpg"]);
    assert.deepEqual(item.tags, ["proof"]);
    assert.match(item.captured_at, /Z$/);
    assert.equal(rows(await db.query(`
      SELECT status FROM public."CheckoutStockReservation"
    `))[0].status, "COMPLETED");
    assert.equal(rows(await db.query(`SELECT status FROM public."Listing"`))[0].status, "SOLD_OUT");
  });

  it("replays the exact tuple and rejects drift without duplicate rows", async () => {
    await db.exec("SET ROLE grainline_app_runtime");
    try {
      const replay = await apply("evt_paid_order", 1n);
      assert.equal(replay[0].outcome, "replayed");
      await assert.rejects(
        apply("evt_paid_order", 1n, provider({
          chargedTotalCents: 651,
          taxAmountCents: 51,
        })),
        /Paid checkout replay drifted|Paid checkout source subtotal is invalid/,
      );
    } finally {
      await db.exec("RESET ROLE").catch(() => {});
    }
    assert.equal(Number(rows(await db.query(`SELECT pg_catalog.count(*) AS count FROM public."Order"`))[0].count), 1);
    assert.equal(Number(rows(await db.query(`SELECT pg_catalog.count(*) AS count FROM public."OrderItem"`))[0].count), 1);
  });

  it("keeps direct tables closed and rejects a forged event generation", async () => {
    const privileges = rows(await db.query(`
      SELECT pg_catalog.has_table_privilege('grainline_app_runtime', 'public."Order"', 'INSERT') AS can_insert,
             pg_catalog.has_function_privilege(
               'grainline_app_runtime',
               'public.grainline_stripe_checkout_order_create(text,bigint,text,text,timestamp without time zone,jsonb)',
               'EXECUTE'
             ) AS can_execute
    `))[0];
    assert.deepEqual(privileges, { can_insert: false, can_execute: true });
    await db.exec("SET ROLE grainline_app_runtime");
    try {
      await assert.rejects(apply("evt_paid_order", 2n), /event authority is invalid/);
    } finally {
      await db.exec("RESET ROLE").catch(() => {});
    }
  });

  it("rolls every derived write back when reservation completion fails", async () => {
    const snapshot = structuredClone(sourceSnapshot());
    snapshot.item.listing.id = "listing-rollback";
    await db.exec(`
      INSERT INTO public."Listing" (
        id, "sellerId", status, "listingType", "stockQuantity", "isPrivate"
      ) VALUES ('listing-rollback', 'seller-1', 'ACTIVE', 'IN_STOCK', 0, false);
      INSERT INTO public."StripeWebhookEvent" (
        id, type, "sourceObjectId", "claimGeneration", "processingStartedAt"
      ) VALUES (
        'evt_paid_rollback', 'checkout.session.completed', 'cs_test_rollback', 1,
        CURRENT_TIMESTAMP
      )
    `);
    await db.query(`
      INSERT INTO public."CheckoutStockReservation" (
        id, "stripeSessionId", status, "buyerId", "sellerId", "sourceSnapshot"
      ) VALUES (
        'reservation-rollback', 'cs_test_rollback', 'SESSION_CREATED',
        'buyer-1', 'seller-1', $1::jsonb
      )
    `, [JSON.stringify(snapshot)]);
    const rollbackProvider = provider({
      paidItems: [{
        ...provider().paidItems[0],
        sourceKey: "single:listing-rollback",
        listingId: "listing-rollback",
      }],
    });
    await db.exec("SET ROLE grainline_app_runtime");
    try {
      await assert.rejects(db.query(`
        SELECT * FROM public.grainline_stripe_checkout_order_create(
          'evt_paid_rollback', 1, 'reservation-rollback', 'cs_test_rollback',
          $1::timestamp, $2::jsonb
        )
      `, [paidAt, JSON.stringify(rollbackProvider)]), /reservation completion failed/);
    } finally {
      await db.exec("RESET ROLE").catch(() => {});
    }
    assert.equal(Number(rows(await db.query(`
      SELECT pg_catalog.count(*) AS count
        FROM public."Order" WHERE "stripeSessionId" = 'cs_test_rollback'
    `))[0].count), 0);
    assert.equal(rows(await db.query(`
      SELECT status FROM public."CheckoutStockReservation"
       WHERE id = 'reservation-rollback'
    `))[0].status, "SESSION_CREATED");
    assert.equal(rows(await db.query(`
      SELECT status FROM public."Listing" WHERE id = 'listing-rollback'
    `))[0].status, "ACTIVE");
  });

  it("creates a complete cart order and deletes only retained source cart items", async () => {
    const first = structuredClone(sourceSnapshot().item);
    const second = structuredClone(sourceSnapshot().item);
    first.listing.id = "listing-cart-a";
    second.listing.id = "listing-cart-b";
    const snapshot = {
      seller: sourceSnapshot().seller,
      items: [
        {
          cartItemId: "cart-item-a",
          listingId: "listing-cart-a",
          storedPriceCents: 500,
          storedPriceVersion: 1,
          ...first,
        },
        {
          cartItemId: "cart-item-b",
          listingId: "listing-cart-b",
          storedPriceCents: 500,
          storedPriceVersion: 1,
          ...second,
        },
      ],
    };
    await db.exec(`
      INSERT INTO public."Listing" (
        id, "sellerId", status, "listingType", "stockQuantity", "isPrivate"
      ) VALUES
        ('listing-cart-a', 'seller-1', 'ACTIVE', 'IN_STOCK', 0, false),
        ('listing-cart-b', 'seller-1', 'ACTIVE', 'IN_STOCK', 0, false);
      INSERT INTO public."CartItem" (id) VALUES ('cart-item-a'), ('cart-item-b');
      INSERT INTO public."StripeWebhookEvent" (
        id, type, "sourceObjectId", "claimGeneration", "processingStartedAt"
      ) VALUES (
        'evt_paid_cart', 'checkout.session.async_payment_succeeded',
        'cs_test_cart', 4, CURRENT_TIMESTAMP
      )
    `);
    await db.query(`
      INSERT INTO public."CheckoutStockReservation" (
        id, "stripeSessionId", status, "buyerId", "sellerId", "sourceSnapshot"
      ) VALUES (
        'reservation-cart', 'cs_test_cart', 'SESSION_CREATED',
        'buyer-1', 'seller-1', $1::jsonb
      )
    `, [JSON.stringify(snapshot)]);
    const cartProvider = provider({
      chargedTotalCents: 1150,
      itemsSubtotalCents: 1000,
      paidItems: [
        {
          sourceKey: "cart-item-a", listingId: "listing-cart-a",
          variantKey: "", quantity: 1, unitAmountCents: 500,
        },
        {
          sourceKey: "cart-item-b", listingId: "listing-cart-b",
          variantKey: "", quantity: 1, unitAmountCents: 500,
        },
      ],
    });
    let created;
    await db.exec("SET ROLE grainline_app_runtime");
    try {
      created = rows(await db.query(`
        SELECT * FROM public.grainline_stripe_checkout_order_create(
          'evt_paid_cart', 4, 'reservation-cart', 'cs_test_cart',
          $1::timestamp, $2::jsonb
        )
      `, [paidAt, JSON.stringify(cartProvider)]));
    } finally {
      await db.exec("RESET ROLE").catch(() => {});
    }
    assert.equal(created[0].outcome, "created");
    assert.equal(Number(rows(await db.query(`
      SELECT pg_catalog.count(*) AS count FROM public."OrderItem"
       WHERE "orderId" = $1
    `, [created[0].order_id]))[0].count), 2);
    assert.deepEqual(rows(await db.query(`
      SELECT id FROM public."CartItem" ORDER BY id
    `)), [{ id: "unrelated-cart-item" }]);
  });
});
