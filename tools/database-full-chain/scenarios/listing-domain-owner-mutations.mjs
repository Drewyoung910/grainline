import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import pg from "pg";
import { assertDisposablePostgresTarget } from "../postgres/adapter.mjs";

function rowsOf(result) {
  return Array.isArray(result) ? result : (result?.rows ?? []);
}

async function runtimeQuery(database, actorId, sql, params = []) {
  await database.query("BEGIN");
  try {
    await database.query("SET LOCAL ROLE grainline_app_runtime");
    await database.query(
      "SELECT pg_catalog.set_config('app.user_id', $1, true)",
      [actorId ?? ""],
    );
    const result = await database.query(sql, params);
    await database.query("COMMIT");
    return result;
  } catch (error) {
    await database.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

async function beginRuntime(client, actorId) {
  await client.query("BEGIN");
  await client.query("SET LOCAL ROLE grainline_app_runtime");
  await client.query("SET LOCAL lock_timeout = '5s'");
  await client.query(
    "SELECT pg_catalog.set_config('app.user_id', $1, true)",
    [actorId ?? ""],
  );
}

async function waitForBackendLock(database, backendPid, label, blocker = null) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const state = rowsOf(await database.query(
      `SELECT wait_event_type AS "waitEventType"
         FROM pg_catalog.pg_stat_activity
        WHERE pid = $1 AND ($2::int IS NULL OR $2 = ANY(pg_catalog.pg_blocking_pids(pid)))`,
      [backendPid, blocker],
    ))[0];
    if (state?.waitEventType === "Lock") return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`${label} did not reach its expected database lock wait`);
}

async function insertCheckoutDeleteRaceListing(database, {
  listingId,
  sellerProfileId,
}) {
  const [listing] = rowsOf(await database.query(
    `INSERT INTO public."Listing" (
       id, "sellerId", title, description, "priceCents", status,
       "listingType", "stockQuantity", "isPrivate", "sellerPubliclyOrderable",
       "createdAt", "updatedAt"
     ) VALUES (
       $1, $2, 'Checkout/delete race proof', 'Executed two-session proof', 5000,
       'ACTIVE', 'MADE_TO_ORDER', NULL, false, true,
       pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp()
     )
     RETURNING "updatedAt" AS "updatedAt"`,
    [listingId, sellerProfileId],
  ));
  assert.ok(listing?.updatedAt instanceof Date);
  return listing.updatedAt;
}

async function checkoutSourceWitness(database, {
  listingId,
  sellerProfileId,
}) {
  const [source] = rowsOf(await database.query(
    `SELECT pg_catalog.jsonb_build_object(
       'seller', public.grainline_checkout_reservation_seller_witness($1),
       'item', pg_catalog.jsonb_build_object(
         'quantity', 1,
         'selectedVariantOptionIds', '[]'::jsonb,
         'listing', public.grainline_checkout_reservation_listing_snapshot_witness($2)
       )
     ) AS witness`,
    [sellerProfileId, listingId],
  ));
  assert.ok(source?.witness && typeof source.witness === "object");
  return source.witness;
}

const SINGLE_CHECKOUT_SNAPSHOT_SQL = `
  SELECT reservation_id, reserved_items, expires_at
    FROM public.grainline_checkout_reservation_create_single_snapshot(
      $1::text, $2::text, 1, ARRAY[]::text[], $3::text, $4::jsonb
    )
`;

const HARD_DELETE_SQL = `
  SELECT *
    FROM public.grainline_listing_owner_hard_delete(
      $1::text, $2::timestamp without time zone
    )
`;

async function proveCheckoutDeleteSerialization({
  connectionString,
  database,
  seller,
  buyerId,
  suffix,
}) {
  const checkoutFirstListingId = `listing-checkout-first-${suffix}`;
  const deleteFirstListingId = `listing-delete-first-${suffix}`;
  const checkoutFirstUpdatedAt = await insertCheckoutDeleteRaceListing(database, {
    listingId: checkoutFirstListingId,
    sellerProfileId: seller.sellerProfileId,
  });
  const deleteFirstUpdatedAt = await insertCheckoutDeleteRaceListing(database, {
    listingId: deleteFirstListingId,
    sellerProfileId: seller.sellerProfileId,
  });
  const checkoutFirstWitness = await checkoutSourceWitness(database, {
    listingId: checkoutFirstListingId,
    sellerProfileId: seller.sellerProfileId,
  });
  const deleteFirstWitness = await checkoutSourceWitness(database, {
    listingId: deleteFirstListingId,
    sellerProfileId: seller.sellerProfileId,
  });

  const checkout = new pg.Client({ connectionString });
  const deletion = new pg.Client({ connectionString });
  await Promise.all([checkout.connect(), deletion.connect()]);
  try {
    await beginRuntime(checkout, buyerId);
    const checkoutFirstRows = (await checkout.query(
      SINGLE_CHECKOUT_SNAPSHOT_SQL,
      [
        buyerId,
        checkoutFirstListingId,
        "c".repeat(32),
        JSON.stringify(checkoutFirstWitness),
      ],
    )).rows;
    assert.equal(checkoutFirstRows.length, 1);

    await beginRuntime(deletion, seller.userId);
    const [{ pid: deletionPid }] = (await deletion.query(
      "SELECT pg_catalog.pg_backend_pid() AS pid",
    )).rows;
    const blockedDeletion = deletion.query(
      HARD_DELETE_SQL,
      [checkoutFirstListingId, checkoutFirstUpdatedAt],
    ).then((result) => ({ result }), (error) => ({ error }));
    await waitForBackendLock(
      database,
      deletionPid,
      "Listing deletion behind checkout",
    );
    await checkout.query("COMMIT");
    const deletionOutcome = await blockedDeletion;
    assert.equal(deletionOutcome.error, undefined);
    assert.deepEqual(deletionOutcome.result.rows, [{
      applied: false,
      removedPhotos: 0,
    }], "checkout-first serialization must retain the listing");
    await deletion.query("COMMIT");

    assert.deepEqual(rowsOf(await database.query(
      `SELECT pg_catalog.count(*)::integer AS count
         FROM public."Listing"
        WHERE id = $1`,
      [checkoutFirstListingId],
    )), [{ count: 1 }]);

    await beginRuntime(deletion, seller.userId);
    const deleteFirstRows = (await deletion.query(
      HARD_DELETE_SQL,
      [deleteFirstListingId, deleteFirstUpdatedAt],
    )).rows;
    assert.deepEqual(deleteFirstRows, [{ applied: true, removedPhotos: 0 }]);

    await beginRuntime(checkout, buyerId);
    const [{ pid: checkoutPid }] = (await checkout.query(
      "SELECT pg_catalog.pg_backend_pid() AS pid",
    )).rows;
    const blockedCheckout = checkout.query(
      SINGLE_CHECKOUT_SNAPSHOT_SQL,
      [
        buyerId,
        deleteFirstListingId,
        "d".repeat(32),
        JSON.stringify(deleteFirstWitness),
      ],
    ).then((result) => ({ result }), (error) => ({ error }));
    await waitForBackendLock(
      database,
      checkoutPid,
      "Single checkout behind Listing deletion",
    );
    await deletion.query("COMMIT");
    const checkoutOutcome = await blockedCheckout;
    assert.equal(checkoutOutcome.result, undefined);
    assert.ok(
      ["23514", "40001"].includes(checkoutOutcome.error?.code),
      `delete-first checkout must fail closed, got ${checkoutOutcome.error?.code ?? "no error"}`,
    );
    await checkout.query("ROLLBACK");

    assert.deepEqual(rowsOf(await database.query(
      `SELECT pg_catalog.count(*)::integer AS count
         FROM public."Listing"
        WHERE id = $1`,
      [deleteFirstListingId],
    )), [{ count: 0 }]);
  } finally {
    await Promise.allSettled([
      checkout.query("ROLLBACK"),
      deletion.query("ROLLBACK"),
    ]);
    await Promise.allSettled([checkout.end(), deletion.end()]);
  }
}

const CREATE_SQL = `
  SELECT *
    FROM public.grainline_listing_owner_create(
      $1::text, $2::text, $3::boolean, $4::text, $5::text,
      $6::text, $7::text, $8::integer, $9::text[], $10::text,
      $11::text[], $12::double precision, $13::double precision,
      $14::double precision, $15::double precision, $16::double precision,
      $17::double precision, $18::integer, $19::text, $20::text,
      $21::integer, $22::integer, $23::integer, $24::integer,
      $25::jsonb, $26::jsonb
    )
`;

const UPDATE_SQL = `
  SELECT *
    FROM public.grainline_listing_owner_content_update(
      $1::text, $2::timestamp without time zone, $3::text, $4::text,
      $5::text, $6::text, $7::integer, $8::boolean, $9::text[],
      $10::text, $11::text[], $12::double precision,
      $13::double precision, $14::double precision, $15::double precision,
      $16::double precision, $17::double precision, $18::integer,
      $19::text, $20::text, $21::integer, $22::integer,
      $23::integer, $24::integer, $25::jsonb, $26::jsonb
    )
`;

const OWNER_REVIEW_TRANSITION_SQL = `
  SELECT *
    FROM public.grainline_listing_owner_review_transition(
      $1::text, $2::timestamp without time zone, $3::text,
      $4::text, $5::text[], $6::double precision
    )
`;

const ALT_TEXT_BACKFILL_SQL = `
  SELECT public.grainline_listing_owner_alt_text_backfill(
    $1::text, $2::text[], $3::text[]
  ) AS updated_count
`;

const AI_REVIEW_CONTEXT_SQL = `
  SELECT *
    FROM public.grainline_listing_owner_ai_review_context($1::text)
`;

const LISTING_TRANSACTION_SOURCE_SQL = `
  SELECT *
    FROM public.grainline_listing_actor_transaction_source($1::text)
`;

const LISTING_CART_TRANSACTION_SOURCES_SQL = `
  SELECT *
    FROM public.grainline_listing_actor_cart_transaction_sources($1::text)
`;

const LISTING_PUBLIC_ANALYTICS_INCREMENT_SQL = `
  SELECT public.grainline_listing_public_analytics_increment(
    $1::text, $2::text
  ) AS tracked
`;

const LISTING_ACCOUNT_DELETION_SQL = `
  SELECT *
    FROM public.grainline_listing_account_deletion_redact(
      $1::text, $2::text, $3::bigint, $4::uuid,
      $5::timestamp without time zone
    )
`;

const LISTING_OWNER_RATING_BUCKETS_SQL = `
  SELECT *
    FROM public.grainline_listing_owner_rating_buckets(
      $1::bigint, $2::bigint, $3::boolean
    )
`;

const LISTING_SELLER_RATING_SUMMARY_REFRESH_SQL = `
  SELECT *
    FROM public.grainline_listing_seller_rating_summary_refresh($1::text)
`;

const LISTING_REVIEWER_RATING_SELLER_IDS_SQL = `
  SELECT *
    FROM public.grainline_listing_reviewer_rating_seller_ids($1::text)
`;

const LISTING_OWNER_STOCK_LOCK_SQL = `
  SELECT *
    FROM public.grainline_listing_owner_stock_lock($1::text, $2::text)
`;

const LISTING_OWNER_STOCK_APPLY_SQL = `
  SELECT *
    FROM public.grainline_listing_owner_stock_apply(
      $1::text, $2::text, $3::boolean, $4::integer, $5::integer
    )
`;

function createArgs({
  listingId,
  status = "DRAFT",
  isPrivate = false,
  reservedForUserId = null,
  conversationId = null,
  title = "Full-chain listing authority proof",
  photos,
  variantGroups = [],
  listingType = "MADE_TO_ORDER",
  stockQuantity = null,
}) {
  return [
    listingId,
    status,
    isPrivate,
    reservedForUserId,
    conversationId,
    title,
    "Full-chain owner-create and atomic child replacement proof.",
    25_000,
    ["full-chain", "authority"],
    "Owner-create proof listing",
    ["walnut"],
    10,
    20,
    30,
    25.4,
    50.8,
    76.2,
    1_000,
    "FURNITURE",
    listingType,
    stockQuantity,
    listingType === "IN_STOCK" ? 7 : null,
    listingType === "IN_STOCK" ? null : 7,
    listingType === "IN_STOCK" ? null : 14,
    JSON.stringify(photos),
    JSON.stringify(variantGroups),
  ];
}

function updateArgs({ listingId, listing, title, photos, variantGroups }) {
  return [
    listingId,
    listing.updatedAt,
    listing.status,
    listing.listingType,
    title,
    "Atomic parent and child replacement proof.",
    26_000,
    true,
    ["full-chain", "updated"],
    "Updated owner-mutation proof",
    ["walnut", "oak"],
    11,
    21,
    31,
    26.4,
    51.8,
    77.2,
    1_100,
    "FURNITURE",
    "MADE_TO_ORDER",
    null,
    null,
    8,
    15,
    JSON.stringify(photos),
    JSON.stringify(variantGroups),
  ];
}

// Both stock models and both checkout sources must serialize against the
// editor. Keep the buyer isolated so other cart fixtures cannot mask a race.
async function proveCheckoutTypeChanges({ connectionString, database, seller }) {
  const { rows: [identity] } = await database.query(
    "SELECT current_user, current_database(), current_setting('server_version') AS version",
  );
  assert.equal(identity.current_user, "ci");
  assert.equal(identity.current_database, "grainline_ci");
  const url = assertDisposablePostgresTarget(connectionString, identity.version, {
    expectedMajor: identity.version.split(".")[0],
  });
  url.username = "grainline_app_runtime";
  url.password = randomUUID();
  const buyer = randomUUID(), cart = randomUUID(), shop = seller.sellerProfileId;
  await database.query(`INSERT INTO public."User" (id,"clerkId",email,"createdAt","updatedAt")
    VALUES ($1,$1::text,$1::text||'@example.test',now(),now())`, [buyer]);
  await database.query('INSERT INTO public."Cart" (id,"userId","updatedAt") VALUES ($1,$2,now())', [cart, buyer]);
  const checkout = new pg.Client({ connectionString: url.href });
  const editor = new pg.Client({ connectionString: url.href });
  await database.query(`ALTER ROLE grainline_app_runtime PASSWORD '${url.password}'`);
  try {
    for (const [client, actor] of [[checkout, buyer], [editor, seller.userId]]) {
      await client.connect();
      await client.query("SET lock_timeout = '5s'");
      const { rows: [role] } = await client.query("SELECT session_user, set_config('app.user_id',$1,false)", [actor]);
      assert.equal(role.session_user, "grainline_app_runtime");
    }
    for (const viaCart of [false, true]) {
      for (const stocked of [true, false]) {
        for (const first of ["checkout", "edit", "rollback"]) {
          const listingId = randomUUID(), hash = randomUUID().replaceAll("-", "");
          const fixture = { listingId, sellerProfileId: shop };
          await insertCheckoutDeleteRaceListing(database, fixture);
          if (stocked) await database.query(`UPDATE public."Listing" SET "listingType"='IN_STOCK',
            "stockQuantity"=3 WHERE id=$1`, [listingId]);
          const read = async () => (await database.query(`SELECT status, "stockQuantity", "priceVersion",
            "listingType", "updatedAt" FROM public."Listing" WHERE id=$1`, [listingId])).rows[0];
          const before = await read();
          const source = await checkoutSourceWitness(database, fixture);
          if (viaCart) {
            const cartItemId = randomUUID();
            await database.query('DELETE FROM public."CartItem" WHERE "cartId"=$1', [cart]);
            await database.query(`INSERT INTO public."CartItem" (id,"cartId","listingId","priceCents","priceVersion")
              VALUES ($1,$2,$3,5000,$4)`, [cartItemId, cart, listingId, before.priceVersion]);
            source.items = [{ ...source.item, cartItemId, listingId, storedPriceCents: 5000, storedPriceVersion: before.priceVersion }];
            delete source.item;
          }
          const reserve = () => viaCart
            ? checkout.query("SELECT * FROM public.grainline_checkout_reservation_create_cart_snapshot($1,$2,$3,$4,$5,$6)",
              [buyer, cart, shop, randomUUID(), hash, source])
            : checkout.query(SINGLE_CHECKOUT_SNAPSHOT_SQL, [buyer, listingId, hash, source]);
          const references = () => editor.query(
            'SELECT "hasCheckoutReservations" FROM public.grainline_listing_delete_reference_state($1,$2)',
            [seller.userId, listingId],
          );
          await editor.query("BEGIN");
          await checkout.query("BEGIN");
          let reservation;
          if (first === "checkout") {
            [reservation] = (await reserve()).rows;
            const waiting = editor.query(LISTING_OWNER_STOCK_LOCK_SQL, [listingId, shop]);
            await waitForBackendLock(database, editor.processID, "Type change behind checkout", checkout.processID);
            await checkout.query("COMMIT");
            assert.equal((await waiting).rowCount, 1);
            assert.deepEqual((await references()).rows, [{ hasCheckoutReservations: true }]);
            await editor.query("ROLLBACK");
          } else {
            assert.equal((await editor.query(LISTING_OWNER_STOCK_LOCK_SQL, [listingId, shop])).rowCount, 1);
            assert.deepEqual((await references()).rows, [{ hasCheckoutReservations: false }]);
            const pending = reserve().then(result => ({ result }), error => ({ error }));
            await waitForBackendLock(database, checkout.processID, "Checkout behind type change", editor.processID);
            const args = updateArgs({
              listingId, listing: before, title: "Updated table", variantGroups: [],
              photos: [{ id: randomUUID(), url: "desk", originalUrl: "desk", altText: null, sortOrder: 0 }],
            });
            if (!stocked) args.splice(19, 5, "IN_STOCK", 3, 7, null, null);
            assert.equal((await editor.query(UPDATE_SQL, args)).rows[0].applied, true);
            await editor.query(first === "edit" ? "COMMIT" : "ROLLBACK");
            const { result, error } = await pending;
            if (first === "edit") {
              assert.equal(error?.code, "23514");
              assert.equal(error.message, viaCart ? "Cart checkout contains an unavailable item" : "Single checkout listing is unavailable");
              await checkout.query("ROLLBACK");
              assert.equal((await read()).status, "PENDING_REVIEW");
              assert.equal((await database.query('SELECT id FROM public."CheckoutStockReservation" WHERE "payloadHash"=$1', [hash])).rowCount, 0);
              continue;
            }
            if (error) throw error;
            await checkout.query("COMMIT");
            [reservation] = result.rows;
          }
          assert.equal((await read()).stockQuantity, stocked ? 2 : null);
          for (const expected of ["restored", "terminal"]) {
            const abort = await checkout.query("SELECT * FROM public.grainline_checkout_reservation_checkout_abort($1,$2,$3)",
              [reservation.reservation_id, buyer, hash]);
            assert.equal(abort.rows[0].result, expected);
          }
          assert.equal((await read()).stockQuantity, before.stockQuantity);
          assert.deepEqual((await references()).rows, [{ hasCheckoutReservations: false }]);
        }
      }
    }
  } finally {
    await Promise.allSettled([checkout.end(), editor.end()]);
    await database.query("ALTER ROLE grainline_app_runtime PASSWORD NULL");
  }
}

export async function proveListingDomainOwnerMutations({
  connectionString,
  database,
  seller,
}) {
  const suffix = randomUUID();
  const listingId = `listing-owner-proof-${suffix}`;
  const buyerId = `listing-buyer-proof-${suffix}`;
  const inactiveReviewerId = `listing-inactive-reviewer-proof-${suffix}`;
  const conversationId = randomUUID();
  const initialPhotoId = `listing-photo-initial-${suffix}`;
  const removedPhotoId = `listing-photo-removed-${suffix}`;
  const replacementPhotoId = `listing-photo-replacement-${suffix}`;
  const initialGroupId = `listing-group-initial-${suffix}`;
  const initialOptionId = `listing-option-initial-${suffix}`;
  const replacementGroupId = `listing-group-replacement-${suffix}`;
  const replacementOptionId = `listing-option-replacement-${suffix}`;

  await database.query(
    `INSERT INTO public."User"
       (id, "clerkId", email, name, "createdAt", "updatedAt",
        "termsAcceptedAt", "termsVersion", "ageAttestedAt")
     VALUES (
       $1, $2, $3, 'Listing proof buyer',
       pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp(),
       pg_catalog.clock_timestamp(), '2026-01-01', pg_catalog.clock_timestamp()
     )`,
    [buyerId, `clerk_${buyerId}`, `${buyerId}@example.test`],
  );
  await database.query(
    `INSERT INTO public."User"
       (id, "clerkId", email, name, "createdAt", "updatedAt",
        "termsAcceptedAt", "termsVersion", "ageAttestedAt", banned)
     VALUES (
       $1, $2, $3, 'Inactive listing review proof',
       pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp(),
       pg_catalog.clock_timestamp(), '2026-01-01', pg_catalog.clock_timestamp(), true
     )`,
    [
      inactiveReviewerId,
      `clerk_${inactiveReviewerId}`,
      `${inactiveReviewerId}@example.test`,
    ],
  );
  const createResult = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    CREATE_SQL,
    createArgs({
      listingId,
      photos: [
        {
          id: initialPhotoId,
          url: "https://example.test/listing-initial.jpg",
          originalUrl: "https://example.test/listing-initial.jpg",
          altText: "Initial front view",
          sortOrder: 0,
        },
        {
          id: removedPhotoId,
          url: "https://example.test/listing-removed.jpg",
          originalUrl: "https://example.test/listing-removed.jpg",
          altText: null,
          sortOrder: 1,
        },
      ],
      variantGroups: [{
        id: initialGroupId,
        name: "Finish",
        sortOrder: 0,
        options: [{
          id: initialOptionId,
          label: "Natural",
          priceAdjustCents: 0,
          sortOrder: 0,
          inStock: true,
        }],
      }],
    }),
  ));
  assert.equal(createResult.length, 1);
  assert.equal(createResult[0]?.created, true);
  assert.equal(createResult[0]?.id, listingId);

  const invalidDimensionArgs = createArgs({
    listingId: `listing-negative-dimension-proof-${suffix}`,
    photos: [],
  });
  invalidDimensionArgs[11] = -1;
  await assert.rejects(
    runtimeQuery(database, seller.userId, CREATE_SQL, invalidDimensionArgs),
    (error) => error?.code === "22023",
    "owner create must reject a forged negative product dimension",
  );

  const invalidPackageArgs = createArgs({
    listingId: `listing-negative-package-proof-${suffix}`,
    photos: [],
  });
  invalidPackageArgs[14] = -1;
  await assert.rejects(
    runtimeQuery(database, seller.userId, CREATE_SQL, invalidPackageArgs),
    (error) => error?.code === "22023",
    "owner create must reject a forged negative package dimension",
  );

  let [listing] = rowsOf(await database.query(
    `SELECT id, title, status::text AS status,
            "listingType"::text AS "listingType", "updatedAt"
       FROM public."Listing"
      WHERE id = $1`,
    [listingId],
  ));
  assert.ok(listing);

  const vacationReviewListingId = `listing-vacation-review-proof-${suffix}`;
  const vacationReviewCreate = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    CREATE_SQL,
    createArgs({
      listingId: vacationReviewListingId,
      status: "PENDING_REVIEW",
      title: "Vacation review transition proof",
      photos: [{
        id: `listing-vacation-review-photo-${suffix}`,
        url: "https://example.test/listing-vacation-review.jpg",
        originalUrl: "https://example.test/listing-vacation-review.jpg",
        altText: "Vacation review proof",
        sortOrder: 0,
      }],
    }),
  ));
  assert.equal(vacationReviewCreate[0]?.created, true);
  await database.query(
    `UPDATE public."Listing"
        SET "sellerPubliclyOrderable" = false,
            "updatedAt" = pg_catalog.clock_timestamp()
      WHERE id = $1`,
    [vacationReviewListingId],
  );
  const [vacationReviewListing] = rowsOf(await database.query(
    `SELECT id, title, status::text AS status,
            "listingType"::text AS "listingType", "updatedAt"
       FROM public."Listing"
      WHERE id = $1`,
    [vacationReviewListingId],
  ));
  const vacationReviewResult = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    OWNER_REVIEW_TRANSITION_SQL,
    [
      vacationReviewListingId,
      vacationReviewListing.updatedAt,
      "PENDING_REVIEW",
      "ACTIVE",
      [],
      0.99,
    ],
  ));
  assert.equal(
    vacationReviewResult[0]?.applied,
    true,
    "an approved edit must leave PENDING_REVIEW even while vacation hides it",
  );
  await database.query(
    `UPDATE public."Listing"
        SET "sellerPubliclyOrderable" = true
      WHERE id = $1`,
    [vacationReviewListingId],
  );
  assert.deepEqual(rowsOf(await database.query(
    `SELECT status::text AS status
       FROM public."Listing"
      WHERE id = $1`,
    [vacationReviewListingId],
  )), [{ status: "ACTIVE" }]);
  assert.deepEqual(rowsOf(await database.query(
    `SELECT id, "sortOrder" AS "sortOrder"
       FROM public."Photo"
      WHERE "listingId" = $1
      ORDER BY "sortOrder"`,
    [listingId],
  )), [
    { id: initialPhotoId, sortOrder: 0 },
    { id: removedPhotoId, sortOrder: 1 },
  ]);

  const replacementPhotos = [
    {
      id: initialPhotoId,
      url: "https://example.test/listing-initial-cropped.jpg",
      originalUrl: "https://example.test/listing-initial.jpg",
      altText: "Updated front view",
      sortOrder: 0,
    },
    {
      id: replacementPhotoId,
      url: "https://example.test/listing-replacement.jpg",
      originalUrl: "https://example.test/listing-replacement.jpg",
      altText: null,
      sortOrder: 1,
    },
  ];
  const replacementGroups = [{
    id: replacementGroupId,
    name: "Wood",
    sortOrder: 0,
    options: [{
      id: replacementOptionId,
      label: "Walnut",
      priceAdjustCents: 1_000,
      sortOrder: 0,
      inStock: true,
    }],
  }];
  const updateResult = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    UPDATE_SQL,
    updateArgs({
      listingId,
      listing,
      title: "Updated full-chain listing authority proof",
      photos: replacementPhotos,
      variantGroups: replacementGroups,
    }),
  ));
  assert.equal(updateResult.length, 1);
  assert.equal(updateResult[0]?.applied, true);

  [listing] = rowsOf(await database.query(
    `SELECT id, title, status::text AS status,
            "listingType"::text AS "listingType", "updatedAt"
       FROM public."Listing"
      WHERE id = $1`,
    [listingId],
  ));
  assert.equal(listing.title, "Updated full-chain listing authority proof");
  assert.deepEqual(rowsOf(await database.query(
    `SELECT id, url, "sortOrder" AS "sortOrder"
       FROM public."Photo"
      WHERE "listingId" = $1
      ORDER BY "sortOrder"`,
    [listingId],
  )), [
    {
      id: initialPhotoId,
      url: "https://example.test/listing-initial-cropped.jpg",
      sortOrder: 0,
    },
    {
      id: replacementPhotoId,
      url: "https://example.test/listing-replacement.jpg",
      sortOrder: 1,
    },
  ]);
  assert.deepEqual(rowsOf(await database.query(
    `SELECT variant_group.id AS "groupId",
            variant_option.id AS "optionId"
       FROM public."ListingVariantGroup" AS variant_group
       JOIN public."ListingVariantOption" AS variant_option
         ON variant_option."groupId" = variant_group.id
      WHERE variant_group."listingId" = $1`,
    [listingId],
  )), [{ groupId: replacementGroupId, optionId: replacementOptionId }]);

  const aiReviewContext = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    AI_REVIEW_CONTEXT_SQL,
    [listingId],
  ));
  assert.equal(aiReviewContext.length, 1);
  assert.equal(aiReviewContext[0]?.sellerProfileId, seller.sellerProfileId);
  assert.equal(
    aiReviewContext[0]?.listingUpdatedAt?.getTime(),
    listing.updatedAt.getTime(),
  );
  assert.deepEqual(aiReviewContext[0]?.photoUrls, replacementPhotos.map((photo) => photo.url));
  assert.equal(Array.isArray(aiReviewContext[0]?.recentTitles), true);
  assert.equal(
    aiReviewContext[0]?.recentTitles.includes("Updated full-chain listing authority proof"),
    false,
    "AI-review duplicate titles must exclude the listing under review",
  );
  assert.deepEqual(rowsOf(await runtimeQuery(
    database,
    buyerId,
    AI_REVIEW_CONTEXT_SQL,
    [listingId],
  )), [], "AI-review context must reject a cross-owner actor");

  const exactBackfill = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    ALT_TEXT_BACKFILL_SQL,
    [
      listingId,
      ["AI must not replace seller text", "AI-generated replacement side view"],
      replacementPhotos.map((photo) => photo.url),
    ],
  ));
  assert.equal(exactBackfill[0]?.updated_count, 1);
  assert.deepEqual(rowsOf(await database.query(
    `SELECT "altText" AS "altText"
       FROM public."Photo"
      WHERE "listingId" = $1
      ORDER BY "sortOrder", id`,
    [listingId],
  )), [
    { altText: "Updated front view" },
    { altText: "AI-generated replacement side view" },
  ], "AI backfill must preserve seller-provided alt text");

  const staleBackfill = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    ALT_TEXT_BACKFILL_SQL,
    [
      listingId,
      ["stale first", "stale second"],
      [replacementPhotos[0].url, "https://example.test/stale-photo.jpg"],
    ],
  ));
  assert.equal(
    staleBackfill[0]?.updated_count,
    0,
    "AI backfill must reject a stale reviewed image sequence",
  );

  const crossOwnerBackfill = rowsOf(await runtimeQuery(
    database,
    buyerId,
    ALT_TEXT_BACKFILL_SQL,
    [
      listingId,
      ["cross-owner first", "cross-owner second"],
      replacementPhotos.map((photo) => photo.url),
    ],
  ));
  assert.equal(
    crossOwnerBackfill[0]?.updated_count,
    0,
    "AI backfill must reject a cross-owner actor",
  );

  const transactionListingId = `listing-transaction-source-proof-${suffix}`;
  const transactionPhotoId = `listing-transaction-source-photo-${suffix}`;
  const transactionGroupId = `listing-transaction-source-group-${suffix}`;
  const transactionOptionId = `listing-transaction-source-option-${suffix}`;
  const transactionCreate = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    CREATE_SQL,
    createArgs({
      listingId: transactionListingId,
      title: "Actor-bound transaction source proof",
      listingType: "IN_STOCK",
      stockQuantity: 2,
      photos: [{
        id: transactionPhotoId,
        url: "https://example.test/transaction-source.jpg",
        originalUrl: "https://example.test/transaction-source-original.jpg",
        altText: "Transaction source proof",
        sortOrder: 0,
      }],
      variantGroups: [{
        id: transactionGroupId,
        name: "Finish",
        sortOrder: 0,
        options: [{
          id: transactionOptionId,
          label: "Natural",
          priceAdjustCents: 500,
          sortOrder: 0,
          inStock: true,
        }],
      }],
    }),
  ));
  assert.equal(transactionCreate[0]?.created, true);
  await database.query(
    `UPDATE public."Listing"
        SET status = 'ACTIVE'
      WHERE id = $1`,
    [transactionListingId],
  );
  const stockPrivileges = rowsOf(await database.query(
    `SELECT
       pg_catalog.has_function_privilege(
         'grainline_app_runtime',
         'public.grainline_listing_owner_stock_lock(text,text)',
         'EXECUTE'
       ) AS runtime_lock,
       pg_catalog.has_function_privilege(
         'grainline_app_runtime',
         'public.grainline_listing_owner_stock_apply(text,text,boolean,integer,integer)',
         'EXECUTE'
       ) AS runtime_apply,
       pg_catalog.has_function_privilege(
         'grainline_staff_read_runtime',
         'public.grainline_listing_owner_stock_lock(text,text)',
         'EXECUTE'
       ) AS staff_lock,
       pg_catalog.has_function_privilege(
         'grainline_staff_read_runtime',
         'public.grainline_listing_owner_stock_apply(text,text,boolean,integer,integer)',
         'EXECUTE'
       ) AS staff_apply,
       pg_catalog.has_function_privilege(
         'public',
         'public.grainline_listing_owner_stock_lock(text,text)',
         'EXECUTE'
       ) AS public_lock,
       pg_catalog.has_function_privilege(
         'public',
         'public.grainline_listing_owner_stock_apply(text,text,boolean,integer,integer)',
         'EXECUTE'
       ) AS public_apply`,
  ))[0];
  assert.deepEqual(stockPrivileges, {
    runtime_lock: true,
    runtime_apply: true,
    staff_lock: false,
    staff_apply: false,
    public_lock: false,
    public_apply: false,
  });
  const lockedStock = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    LISTING_OWNER_STOCK_LOCK_SQL,
    [transactionListingId, seller.sellerProfileId],
  ));
  assert.equal(lockedStock.length, 1);
  assert.equal(lockedStock[0]?.stockQuantity, 2);
  assert.deepEqual(rowsOf(await runtimeQuery(
    database,
    buyerId,
    LISTING_OWNER_STOCK_LOCK_SQL,
    [transactionListingId, seller.sellerProfileId],
  )), [], "cross-owner stock lock is empty");
  await database.query(
    `UPDATE public."Listing"
        SET "stockQuantity" = "stockQuantity" - 1
      WHERE id = $1`,
    [transactionListingId],
  );
  const deltaStock = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    LISTING_OWNER_STOCK_APPLY_SQL,
    [transactionListingId, seller.sellerProfileId, true, 3, 5],
  ));
  assert.deepEqual(deltaStock.map((row) => ({
    stockQuantity: row.stockQuantity,
    previousStockQuantity: row.previousStockQuantity,
    status: row.status,
    previousStatus: row.previousStatus,
  })), [{
    stockQuantity: 4,
    previousStockQuantity: 1,
    status: "ACTIVE",
    previousStatus: "ACTIVE",
  }], "owner stock apply preserves checkout consumption");
  const soldOutStock = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    LISTING_OWNER_STOCK_APPLY_SQL,
    [transactionListingId, seller.sellerProfileId, false, 0, 0],
  ));
  assert.deepEqual(soldOutStock.map((row) => [
    row.previousStatus,
    row.status,
    row.stockQuantity,
  ]), [["ACTIVE", "SOLD_OUT", 0]],
  "owner stock apply performs the active sold-out transition");
  const restocked = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    LISTING_OWNER_STOCK_APPLY_SQL,
    [transactionListingId, seller.sellerProfileId, false, 0, 3],
  ));
  assert.deepEqual(restocked.map((row) => [
    row.previousStatus,
    row.status,
    row.stockQuantity,
  ]), [["SOLD_OUT", "ACTIVE", 3]]);
  const ratingPrivilege = rowsOf(await database.query(
    `SELECT
       pg_catalog.has_function_privilege(
         'grainline_app_runtime',
         'public.grainline_listing_owner_rating_buckets(bigint,bigint,boolean)',
         'EXECUTE'
       ) AS runtime_execute,
       pg_catalog.has_function_privilege(
         'grainline_staff_read_runtime',
         'public.grainline_listing_owner_rating_buckets(bigint,bigint,boolean)',
         'EXECUTE'
       ) AS staff_execute,
       pg_catalog.has_function_privilege(
         'public',
         'public.grainline_listing_owner_rating_buckets(bigint,bigint,boolean)',
         'EXECUTE'
       ) AS public_execute`,
  ))[0];
  assert.deepEqual(ratingPrivilege, {
    runtime_execute: true,
    staff_execute: false,
    public_execute: false,
  });
  const ratingRefreshPrivilege = rowsOf(await database.query(
    `SELECT
       pg_catalog.has_function_privilege(
         'grainline_app_runtime',
         'public.grainline_listing_seller_rating_summary_refresh(text)',
         'EXECUTE'
       ) AS runtime_execute,
       pg_catalog.has_function_privilege(
         'grainline_staff_read_runtime',
         'public.grainline_listing_seller_rating_summary_refresh(text)',
         'EXECUTE'
       ) AS staff_execute,
       pg_catalog.has_function_privilege(
         'public',
         'public.grainline_listing_seller_rating_summary_refresh(text)',
         'EXECUTE'
       ) AS public_execute`,
  ))[0];
  assert.deepEqual(ratingRefreshPrivilege, {
    runtime_execute: true,
    staff_execute: false,
    public_execute: false,
  });
  const ratingReviewIds = [
    `listing-rating-review-a-${suffix}`,
    `listing-rating-review-b-${suffix}`,
    `listing-rating-review-inactive-${suffix}`,
  ];
  await database.query(
    `INSERT INTO public."Review"
       (id, "listingId", "reviewerId", "reviewerAccountActive",
        "ratingX2", verified, "createdAt", "updatedAt")
     VALUES
       ($1, $3, $5, true, 10, true, $6, $6),
       ($2, $4, $5, true, 8, true, $7, $7),
       ($8, $4, $9, false, 2, true, $7, $7)`,
    [
      ratingReviewIds[0],
      ratingReviewIds[1],
      listingId,
      transactionListingId,
      buyerId,
      new Date("2026-01-15T12:00:00.000Z"),
      new Date("2026-02-10T12:00:00.000Z"),
      ratingReviewIds[2],
      inactiveReviewerId,
    ],
  );
  await database.query(
    `INSERT INTO public."SellerRatingSummary"
       ("sellerProfileId", "averageRating", "reviewCount", "updatedAt")
     VALUES ($1, 1.25, 99, pg_catalog.clock_timestamp())
     ON CONFLICT ("sellerProfileId") DO UPDATE
       SET "averageRating" = EXCLUDED."averageRating",
           "reviewCount" = EXCLUDED."reviewCount",
           "updatedAt" = EXCLUDED."updatedAt"`,
    [seller.sellerProfileId],
  );
  assert.deepEqual(
    rowsOf(await runtimeQuery(
      database,
      buyerId,
      LISTING_REVIEWER_RATING_SELLER_IDS_SQL,
      [buyerId],
    )),
    [{ sellerProfileId: seller.sellerProfileId }],
    "reviewer rating refresh resolves only affected sellers",
  );
  await assert.rejects(
    runtimeQuery(
      database,
      buyerId,
      LISTING_REVIEWER_RATING_SELLER_IDS_SQL,
      ["bad reviewer id with spaces"],
    ),
    /Listing reviewer id is invalid/u,
    "reviewer rating refresh rejects malformed reviewer ids",
  );
  const expectedRatingSummary = rowsOf(await database.query(
    `SELECT
       COALESCE(
         pg_catalog.avg(review."ratingX2")::double precision / 2.0,
         0.0
       ) AS "averageRating",
       pg_catalog.count(review.id)::integer AS "reviewCount"
       FROM public."Review" AS review
       JOIN public."Listing" AS listing
         ON listing.id = review."listingId"
      WHERE listing."sellerId" = $1
        AND review."reviewerAccountActive" = true`,
    [seller.sellerProfileId],
  ))[0];
  const refreshedRatingSummary = rowsOf(await runtimeQuery(
    database,
    buyerId,
    LISTING_SELLER_RATING_SUMMARY_REFRESH_SQL,
    [seller.sellerProfileId],
  ));
  assert.deepEqual(
    refreshedRatingSummary,
    [expectedRatingSummary],
    "seller rating refresh computes the exact aggregate",
  );
  const unfilteredRatingSummary = rowsOf(await database.query(
    `SELECT
       COALESCE(
         pg_catalog.avg(review."ratingX2")::double precision / 2.0,
         0.0
       ) AS "averageRating",
       pg_catalog.count(review.id)::integer AS "reviewCount"
       FROM public."Review" AS review
       JOIN public."Listing" AS listing
         ON listing.id = review."listingId"
      WHERE listing."sellerId" = $1`,
    [seller.sellerProfileId],
  ));
  assert.equal(
    unfilteredRatingSummary[0].reviewCount,
    expectedRatingSummary.reviewCount + 1,
    "the fixture includes exactly one inactive-reviewer row",
  );
  assert.notDeepEqual(
    refreshedRatingSummary,
    unfilteredRatingSummary,
    "seller rating refresh excludes inactive reviewers",
  );
  assert.notDeepEqual(
    refreshedRatingSummary,
    [{ averageRating: 1.25, reviewCount: 99 }],
    "seller rating refresh replaces stale summary values",
  );
  await assert.rejects(
    runtimeQuery(
      database,
      buyerId,
      LISTING_SELLER_RATING_SUMMARY_REFRESH_SQL,
      ["bad seller id with spaces"],
    ),
    /Listing seller rating-summary input is invalid/u,
    "seller rating refresh rejects malformed seller ids",
  );
  const ratingStart = Date.parse("2026-01-01T00:00:00.000Z");
  const ratingEnd = Date.parse("2026-03-01T00:00:00.000Z");
  const ratingBuckets = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    LISTING_OWNER_RATING_BUCKETS_SQL,
    [ratingStart, ratingEnd, true],
  )).map((row) => ({
    ...row,
    bucketEpochMillis: Number(row.bucketEpochMillis),
    reviewCount: Number(row.reviewCount),
  }));
  assert.deepEqual(ratingBuckets, [
    {
      bucketEpochMillis: Date.parse("2026-01-01T00:00:00.000Z"),
      averageRating: 5,
      reviewCount: 1,
    },
    {
      bucketEpochMillis: Date.parse("2026-02-01T00:00:00.000Z"),
      averageRating: 4,
      reviewCount: 1,
    },
  ], "owner rating buckets preserve monthly averages");
  assert.equal(
    ratingBuckets[1]?.reviewCount,
    1,
    "owner rating buckets exclude inactive reviewers",
  );
  assert.deepEqual(rowsOf(await runtimeQuery(
    database,
    buyerId,
    LISTING_OWNER_RATING_BUCKETS_SQL,
    [ratingStart, ratingEnd, true],
  )), [], "cross-owner rating buckets are empty");
  await assert.rejects(
    runtimeQuery(
      database,
      null,
      LISTING_OWNER_RATING_BUCKETS_SQL,
      [ratingStart, ratingEnd, true],
    ),
    /Listing owner rating-bucket input is invalid/u,
    "missing-actor rating buckets fail closed",
  );
  const publicTransactionSource = rowsOf(await runtimeQuery(
    database,
    buyerId,
    LISTING_TRANSACTION_SOURCE_SQL,
    [transactionListingId],
  ));
  assert.equal(publicTransactionSource.length, 1);
  assert.equal(publicTransactionSource[0]?.sellerId, seller.sellerProfileId);
  assert.deepEqual(publicTransactionSource[0]?.photos, [{
    url: "https://example.test/transaction-source.jpg",
  }]);
  assert.deepEqual(publicTransactionSource[0]?.variantGroups, [{
    id: transactionGroupId,
    name: "Finish",
    options: [{
      id: transactionOptionId,
      label: "Natural",
      priceAdjustCents: 500,
      inStock: true,
    }],
  }]);
  assert.equal(
    Object.hasOwn(publicTransactionSource[0]?.photos?.[0] ?? {}, "originalUrl"),
    false,
    "Transaction source must not expose pre-crop photo URLs",
  );
  assert.deepEqual(rowsOf(await runtimeQuery(
    database,
    seller.userId,
    LISTING_PUBLIC_ANALYTICS_INCREMENT_SQL,
    [transactionListingId, "view"],
  )), [{ tracked: false }], "seller self-traffic must not increment analytics");
  assert.deepEqual(rowsOf(await runtimeQuery(
    database,
    buyerId,
    LISTING_PUBLIC_ANALYTICS_INCREMENT_SQL,
    [transactionListingId, "view"],
  )), [{ tracked: true }], "signed-in public traffic must increment analytics");
  assert.deepEqual(rowsOf(await runtimeQuery(
    database,
    null,
    LISTING_PUBLIC_ANALYTICS_INCREMENT_SQL,
    [transactionListingId, "click"],
  )), [{ tracked: true }], "anonymous public traffic must increment analytics");
  assert.deepEqual(rowsOf(await database.query(
    `SELECT "viewCount" AS "viewCount", "clickCount" AS "clickCount"
       FROM public."Listing"
      WHERE id = $1`,
    [transactionListingId],
  )), [{ viewCount: 1, clickCount: 1 }]);
  assert.deepEqual(rowsOf(await database.query(
    `SELECT views, clicks
       FROM public."ListingViewDaily"
      WHERE "listingId" = $1
        AND date = (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::date`,
    [transactionListingId],
  )), [{ views: 1, clicks: 1 }]);
  await database.query(
    `UPDATE public."Listing"
        SET "isPrivate" = true, "reservedForUserId" = NULL
      WHERE id = $1`,
    [transactionListingId],
  );
  assert.deepEqual(rowsOf(await runtimeQuery(
    database,
    buyerId,
    LISTING_TRANSACTION_SOURCE_SQL,
    [transactionListingId],
  )), [], "Unreserved private listings must be absent from transaction source");
  await database.query(
    `UPDATE public."Listing"
        SET "reservedForUserId" = $2
      WHERE id = $1`,
    [transactionListingId, buyerId],
  );
  assert.equal(rowsOf(await runtimeQuery(
    database,
    buyerId,
    LISTING_TRANSACTION_SOURCE_SQL,
    [transactionListingId],
  )).length, 1, "Exact reserved buyer must retain transaction access");

  const transactionCartId = `listing-transaction-cart-${suffix}`;
  const transactionCartItemId = `listing-transaction-cart-item-${suffix}`;
  await database.query(
    `INSERT INTO public."Cart" (id, "userId", "createdAt", "updatedAt")
     VALUES ($1, $2, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp())`,
    [transactionCartId, buyerId],
  );
  await database.query(
    `INSERT INTO public."CartItem"
       (id, "cartId", "listingId", quantity, "priceCents", "priceVersion",
        "selectedVariantOptionIds", "variantKey", "createdAt")
     VALUES ($1, $2, $3, 1, 25500, 1, $4::text[], $5, pg_catalog.clock_timestamp())`,
    [
      transactionCartItemId,
      transactionCartId,
      transactionListingId,
      [transactionOptionId],
      transactionOptionId,
    ],
  );
  const activeCartSource = rowsOf(await runtimeQuery(
    database,
    buyerId,
    LISTING_CART_TRANSACTION_SOURCES_SQL,
    [transactionCartId],
  ));
  assert.equal(activeCartSource.length, 1);
  assert.equal(activeCartSource[0]?.cartItemId, transactionCartItemId);
  assert.equal(activeCartSource[0]?.id, transactionListingId);
  assert.equal(
    Object.hasOwn(activeCartSource[0]?.photos?.[0] ?? {}, "originalUrl"),
    false,
    "Cart transaction source must not expose pre-crop photo URLs",
  );
  await database.query(
    `UPDATE public."Listing"
        SET status = 'HIDDEN', "archivedAt" = pg_catalog.clock_timestamp()
      WHERE id = $1`,
    [transactionListingId],
  );
  assert.deepEqual(rowsOf(await runtimeQuery(
    database,
    buyerId,
    LISTING_TRANSACTION_SOURCE_SQL,
    [transactionListingId],
  )), [], "Archived listings must be absent from transaction source");
  const archivedCartSource = rowsOf(await runtimeQuery(
    database,
    buyerId,
    LISTING_CART_TRANSACTION_SOURCES_SQL,
    [transactionCartId],
  ));
  assert.equal(archivedCartSource.length, 1);
  assert.equal(archivedCartSource[0]?.status, "HIDDEN");
  assert.deepEqual(rowsOf(await runtimeQuery(
    database,
    seller.userId,
    LISTING_CART_TRANSACTION_SOURCES_SQL,
    [transactionCartId],
  )), [], "Another actor must not read the cart owner's listing sources");
  await assert.rejects(
    runtimeQuery(
      database,
      null,
      LISTING_CART_TRANSACTION_SOURCES_SQL,
      [transactionCartId],
    ),
    /Listing actor cart transaction-source input is invalid/u,
    "Cart transaction source must reject an absent actor",
  );

  const deletionUserId = `listing-deletion-user-${suffix}`;
  const deletionSellerId = `listing-deletion-seller-${suffix}`;
  const deletionListingId = `listing-deletion-listing-${suffix}`;
  const deletionPhotoId = `listing-deletion-photo-${suffix}`;
  const deletionReviewId = `listing-deletion-review-${suffix}`;
  const deletionGroupId = `listing-deletion-group-${suffix}`;
  const deletionOptionId = `listing-deletion-option-${suffix}`;
  const deletionEffectId = `listing-deletion-effect-${suffix}`;
  const deletionClaimToken = randomUUID();
  const deletionAt = new Date();
  await database.query(
    `INSERT INTO public."User"
       (id, "clerkId", email, name, "createdAt", "updatedAt",
        "termsAcceptedAt", "termsVersion", "ageAttestedAt")
     VALUES (
       $1, $2, $3, 'Listing deletion proof seller', $4, $4,
       $4, '2026-01-01', $4
     )`,
    [
      deletionUserId,
      `clerk_${deletionUserId}`,
      `${deletionUserId}@example.test`,
      deletionAt,
    ],
  );
  await database.query(
    `INSERT INTO public."SellerProfile"
       (id, "userId", "displayName", "displayNameNormalized", city, state,
        "chargesEnabled", "stripeAccountSupported", "ownerAccountActive",
        "createdAt", "updatedAt")
     VALUES (
       $1, $2, 'Listing deletion proof', $3, 'Austin', 'TX',
       true, true, true, $4, $4
     )`,
    [deletionSellerId, deletionUserId, deletionSellerId.toLowerCase(), deletionAt],
  );
  await database.query(
    `INSERT INTO public."Listing"
       (id, "sellerId", title, description, "priceCents", status,
        "listingType", "stockQuantity", "isPrivate", "createdAt", "updatedAt")
     VALUES (
       $1, $2, 'Sensitive seller title', 'Sensitive seller description', 4000,
       'ACTIVE', 'IN_STOCK', 3, false, $3, $3
     )`,
    [deletionListingId, deletionSellerId, deletionAt],
  );
  await database.query(
    `INSERT INTO public."Photo"
       (id, "listingId", url, "originalUrl", "altText", "sortOrder", "createdAt")
     VALUES ($1, $2, $3, $3, 'Sensitive seller photo', 0, $4)`,
    [deletionPhotoId, deletionListingId, "https://example.test/deletion.jpg", deletionAt],
  );
  await database.query(
    `INSERT INTO public."Review"
       (id, "listingId", "reviewerId", "reviewerAccountActive", "ratingX2",
        comment, "sellerReply", "sellerReplyAt", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, true, 10, 'Deletion proof review',
             'Sensitive seller reply', $4, $4, $4)`,
    [deletionReviewId, deletionListingId, buyerId, deletionAt],
  );
  await database.query(
    `INSERT INTO public."ListingVariantGroup" (id, "listingId", name, "sortOrder")
     VALUES ($1, $2, 'Sensitive option', 0)`,
    [deletionGroupId, deletionListingId],
  );
  await database.query(
    `INSERT INTO public."ListingVariantOption"
       (id, "groupId", label, "priceAdjustCents", "sortOrder", "inStock")
     VALUES ($1, $2, 'Sensitive value', 0, 0, true)`,
    [deletionOptionId, deletionGroupId],
  );
  await database.query(
    `INSERT INTO public."AccountDeletionSideEffect"
       (id, "userId", kind, "dedupKey", payload, status, attempts,
        "claimGeneration", "claimToken", "processingStartedAt",
        "createdAt", "updatedAt")
     VALUES (
       $1::text, $2::text, 'LOCAL_ANONYMIZE',
       'account-delete:local:' || $2::text,
       '{}'::jsonb, 'PROCESSING', 1, 1, $3::uuid,
       $4::timestamp, $4::timestamp, $4::timestamp
     )`,
    [deletionEffectId, deletionUserId, deletionClaimToken, deletionAt],
  );
  await assert.rejects(
    runtimeQuery(
      database,
      deletionUserId,
      LISTING_ACCOUNT_DELETION_SQL,
      [deletionEffectId, buyerId, 1, deletionClaimToken, deletionAt],
    ),
    (error) => error?.code === "42501",
    "Listing deletion authority must reject a mismatched claimed user",
  );
  const deletionResult = rowsOf(await runtimeQuery(
    database,
    deletionUserId,
    LISTING_ACCOUNT_DELETION_SQL,
    [deletionEffectId, deletionUserId, 1, deletionClaimToken, deletionAt],
  ));
  assert.deepEqual(deletionResult, [{
    seller_profile_id: deletionSellerId,
    listing_ids: [deletionListingId],
    photos_deleted: 1,
    variant_groups_deleted: 1,
    listings_redacted: 1,
  }]);
  assert.deepEqual(rowsOf(await database.query(
    `SELECT title, status::text AS status, "isPrivate" AS "isPrivate",
            description, "videoUrl" AS "videoUrl", tags,
            "metaDescription" AS "metaDescription", materials,
            "aiReviewFlags" AS "aiReviewFlags", "aiReviewScore" AS "aiReviewScore",
            "rejectionReason" AS "rejectionReason"
       FROM public."Listing"
      WHERE id = $1`,
    [deletionListingId],
  )), [{
    title: "Deleted listing",
    status: "HIDDEN",
    isPrivate: true,
    description: "[Listing removed]",
    videoUrl: null,
    tags: [],
    metaDescription: null,
    materials: [],
    aiReviewFlags: [],
    aiReviewScore: null,
    rejectionReason: "Seller account deleted",
  }], "Listing deletion authority must remove children and redact the parent");
  assert.deepEqual(rowsOf(await database.query(
    `SELECT
       (SELECT pg_catalog.count(*)::integer FROM public."Photo" WHERE "listingId" = $1) AS photos,
       (SELECT pg_catalog.count(*)::integer FROM public."ListingVariantGroup" WHERE "listingId" = $1) AS groups,
       (SELECT pg_catalog.count(*)::integer FROM public."ListingVariantOption" WHERE "groupId" = $2) AS options`,
    [deletionListingId, deletionGroupId],
  )), [{ photos: 0, groups: 0, options: 0 }]);
  assert.deepEqual(rowsOf(await database.query(
    `SELECT "sellerReply" AS "sellerReply", "sellerReplyAt" AS "sellerReplyAt"
       FROM public."Review"
      WHERE id = $1`,
    [deletionReviewId],
  )), [{ sellerReply: null, sellerReplyAt: null }],
  "Listing deletion authority must clear retained seller replies");

  await assert.rejects(
    runtimeQuery(
      database,
      seller.userId,
      UPDATE_SQL,
      updateArgs({
        listingId,
        listing,
        title: "This parent update must roll back",
        photos: [],
        variantGroups: replacementGroups,
      }),
    ),
    (error) => error?.code === "22023",
    "invalid child data must roll back the parent update atomically",
  );
  assert.deepEqual(rowsOf(await database.query(
    `SELECT title FROM public."Listing" WHERE id = $1`,
    [listingId],
  )), [{ title: "Updated full-chain listing authority proof" }]);

  const crossActor = rowsOf(await runtimeQuery(
    database,
    buyerId,
    UPDATE_SQL,
    updateArgs({
      listingId,
      listing,
      title: "Forbidden cross-owner update",
      photos: replacementPhotos,
      variantGroups: replacementGroups,
    }),
  ));
  assert.equal(crossActor[0]?.applied, false);

  const [userAId, userBId] = [seller.userId, buyerId].sort();
  await database.query(
    `INSERT INTO public."Conversation"
       (id, "userAId", "userBId", "createdAt", "updatedAt")
     VALUES (
       $1, $2, $3,
       pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp()
     )`,
    [conversationId, userAId, userBId],
  );
  const customListingId = `listing-custom-proof-${suffix}`;
  const customCreate = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    CREATE_SQL,
    createArgs({
      listingId: customListingId,
      status: "PENDING_REVIEW",
      isPrivate: true,
      reservedForUserId: buyerId,
      conversationId,
      title: "Reserved full-chain listing authority proof",
      photos: [],
    }),
  ));
  assert.equal(customCreate[0]?.created, true);
  assert.deepEqual(rowsOf(await database.query(
    `SELECT "reservedForUserId" AS "reservedForUserId",
            "customOrderConversationId" AS "customOrderConversationId",
            status::text AS status
       FROM public."Listing"
      WHERE id = $1`,
    [customListingId],
  )), [{
    reservedForUserId: buyerId,
    customOrderConversationId: conversationId,
    status: "PENDING_REVIEW",
  }]);
  assert.deepEqual(rowsOf(await database.query(
    `SELECT pg_catalog.count(*)::integer AS count
       FROM public."Photo"
      WHERE "listingId" = $1`,
    [customListingId],
  )), [{ count: 0 }]);

  const privateCore = rowsOf(await runtimeQuery(
    database,
    seller.userId,
    `SELECT NOT pg_catalog.has_function_privilege(
       current_user,
       'public.grainline_listing_children_replace_core(text,integer,jsonb,jsonb)',
       'EXECUTE'
     ) AS denied`,
  ));
  assert.equal(privateCore[0]?.denied, true);

  await proveCheckoutTypeChanges({ connectionString, database, seller });
  await proveCheckoutDeleteSerialization({
    connectionString,
    database,
    seller,
    buyerId,
    suffix,
  });
}
