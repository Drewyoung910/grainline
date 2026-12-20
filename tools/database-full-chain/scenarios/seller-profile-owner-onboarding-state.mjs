import assert from "node:assert/strict";
import pg from "pg";

function rowsOf(result) {
  return Array.isArray(result) ? result : result?.rows ?? [];
}

async function beginRuntime(client, userId, isolation = "READ COMMITTED") {
  assert.match(isolation, /^(?:READ COMMITTED|SERIALIZABLE)$/u);
  await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
  await client.query(
    "SET LOCAL statement_timeout = '8s'; SET LOCAL lock_timeout = '5s'",
  );
  await client.query("SET LOCAL ROLE grainline_app_runtime");
  await client.query(
    "SELECT pg_catalog.set_config('app.user_id', $1, true)",
    [userId],
  );
}

async function proveCompletionReadinessSerialization({
  connectionString,
  database,
  seller,
}) {
  const staleCompletion = new pg.Client({ connectionString });
  const settingsWriter = new pg.Client({ connectionString });
  const originalRows = rowsOf(await database.query(`
    SELECT seller."chargesEnabled" AS "chargesEnabled",
           seller."shippingFlatRateCents" AS "shippingFlatRateCents",
           seller."allowLocalPickup" AS "allowLocalPickup",
           private."onboardingStep" AS "onboardingStep",
           private."onboardingComplete" AS "onboardingComplete",
           private."shipFromLine1"::text AS "shipFromLine1",
           private."shipFromCity"::text AS "shipFromCity",
           private."shipFromState"::text AS "shipFromState",
           private."shipFromPostal"::text AS "shipFromPostal",
           private."shipFromCountry"::text AS "shipFromCountry",
           private."defaultPkgWeightGrams" AS "defaultPkgWeightGrams",
           private."defaultPkgLengthCm" AS "defaultPkgLengthCm",
           private."defaultPkgWidthCm" AS "defaultPkgWidthCm",
           private."defaultPkgHeightCm" AS "defaultPkgHeightCm",
           (
             SELECT pg_catalog.count(*)::integer
               FROM public."Listing" AS listing
              WHERE listing."sellerId" = seller.id
           ) AS "listingCount"
      FROM public."SellerProfile" AS seller
      JOIN public."SellerProfilePrivate" AS private
        ON private."sellerProfileId" = seller.id
     WHERE seller.id = $1
  `, [seller.sellerProfileId]));
  assert.equal(originalRows.length, 1);
  const original = originalRows[0];
  assert.equal(original.chargesEnabled, true);
  assert.equal(original.onboardingStep, 5);
  assert.ok(original.listingCount > 0);
  assert.equal(
    original.allowLocalPickup
      || original.shippingFlatRateCents !== null
      || (
        original.shipFromLine1
        && original.shipFromCity
        && original.shipFromState
        && original.shipFromPostal
        && original.shipFromCountry
        && original.defaultPkgWeightGrams
        && original.defaultPkgLengthCm
        && original.defaultPkgWidthCm
        && original.defaultPkgHeightCm
      )
      ? true
      : false,
    true,
    "fixture must begin with a delivery method",
  );

  await database.query(
    `UPDATE public."SellerProfilePrivate"
        SET "onboardingComplete" = false
      WHERE "sellerProfileId" = $1`,
    [seller.sellerProfileId],
  );
  try {
    await Promise.all([staleCompletion.connect(), settingsWriter.connect()]);
    await beginRuntime(staleCompletion, seller.userId, "SERIALIZABLE");
    const staleRead = (await staleCompletion.query(`
      SELECT settings."allowLocalPickup",
             settings."shippingFlatRateCents",
             private.state AS "privateState"
        FROM public.grainline_seller_owner_shop_settings_state($1) AS settings
        CROSS JOIN public.grainline_seller_owner_private_state($2) AS private
    `, [seller.sellerProfileId, seller.userId])).rows;
    assert.equal(staleRead.length, 1);

    // The exact runtime settings authority is exercised earlier in this
    // scenario. This second connection deterministically commits its same two
    // row writes after the completion transaction's readiness snapshot.
    await settingsWriter.query("BEGIN");
    await settingsWriter.query(
      "SET LOCAL statement_timeout = '8s'; SET LOCAL lock_timeout = '5s'",
    );
    await settingsWriter.query(`
      UPDATE public."SellerProfilePrivate"
         SET "shipFromLine1" = NULL,
             "shipFromCity" = NULL,
             "shipFromState" = NULL,
             "shipFromPostal" = NULL,
             "defaultPkgLengthCm" = NULL,
             "defaultPkgWidthCm" = NULL,
             "defaultPkgHeightCm" = NULL,
             "defaultPkgWeightGrams" = NULL
       WHERE "sellerProfileId" = $1
    `, [seller.sellerProfileId]);
    await settingsWriter.query(`
      UPDATE public."SellerProfile"
         SET "shippingFlatRateCents" = NULL,
             "allowLocalPickup" = false
       WHERE id = $1 AND "userId" = $2
    `, [seller.sellerProfileId, seller.userId]);
    await settingsWriter.query("COMMIT");

    const staleOutcome = await (async () => {
      try {
        const result = await staleCompletion.query(`
          SELECT public.grainline_seller_owner_onboarding_complete($1, $2)
            AS completed
        `, [seller.userId, seller.sellerProfileId]);
        await staleCompletion.query("COMMIT");
        return { result, error: null };
      } catch (error) {
        await staleCompletion.query("ROLLBACK").catch(() => {});
        return { result: null, error };
      }
    })();
    assert.equal(staleOutcome.result, null);
    assert.equal(
      staleOutcome.error?.code,
      "40001",
      "stale readiness must fail with a serialization error",
    );

    await beginRuntime(staleCompletion, seller.userId, "SERIALIZABLE");
    const retryRead = (await staleCompletion.query(`
      SELECT settings."allowLocalPickup",
             settings."shippingFlatRateCents",
             private.state AS "privateState"
        FROM public.grainline_seller_owner_shop_settings_state($1) AS settings
        CROSS JOIN public.grainline_seller_owner_private_state($2) AS private
    `, [seller.sellerProfileId, seller.userId])).rows;
    assert.equal(retryRead.length, 1);
    assert.equal(retryRead[0].allowLocalPickup, false);
    assert.equal(retryRead[0].shippingFlatRateCents, null);
    assert.equal(retryRead[0].privateState.shipFromLine1, null);
    assert.equal(retryRead[0].privateState.defaultPkgWeightGrams, null);
    await staleCompletion.query("COMMIT");

    assert.deepEqual(rowsOf(await database.query(`
      SELECT "onboardingComplete" AS complete
        FROM public."SellerProfilePrivate"
       WHERE "sellerProfileId" = $1
    `, [seller.sellerProfileId])), [{ complete: false }]);
  } finally {
    await Promise.allSettled([
      staleCompletion.query("ROLLBACK"),
      settingsWriter.query("ROLLBACK"),
    ]);
    await Promise.allSettled([staleCompletion.end(), settingsWriter.end()]);
    await database.query(`
      UPDATE public."SellerProfile"
         SET "shippingFlatRateCents" = $2,
             "allowLocalPickup" = $3
       WHERE id = $1
    `, [
      seller.sellerProfileId,
      original.shippingFlatRateCents,
      original.allowLocalPickup,
    ]);
    await database.query(`
      UPDATE public."SellerProfilePrivate"
         SET "shipFromLine1" = $2,
             "shipFromCity" = $3,
             "shipFromState" = $4,
             "shipFromPostal" = $5,
             "defaultPkgLengthCm" = $6,
             "defaultPkgWidthCm" = $7,
             "defaultPkgHeightCm" = $8,
             "defaultPkgWeightGrams" = $9,
             "onboardingComplete" = $10
       WHERE "sellerProfileId" = $1
    `, [
      seller.sellerProfileId,
      original.shipFromLine1,
      original.shipFromCity,
      original.shipFromState,
      original.shipFromPostal,
      original.defaultPkgLengthCm,
      original.defaultPkgWidthCm,
      original.defaultPkgHeightCm,
      original.defaultPkgWeightGrams,
      original.onboardingComplete,
    ]);
  }
}

export async function proveSellerProfileOwnerOnboardingState({
  connectionString,
  database,
  seller,
}) {
  assert.deepEqual(rowsOf(await database.query(`
    SELECT routine.oid::pg_catalog.regprocedure::text AS signature,
           routine.prosecdef AS "securityDefiner",
           routine.provolatile AS volatility,
           routine.proconfig AS config,
           pg_catalog.has_function_privilege(
             'grainline_app_runtime', routine.oid, 'EXECUTE'
           ) AS "runtimeExecute",
           EXISTS (
             SELECT 1
               FROM pg_catalog.aclexplode(
                 COALESCE(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
               ) AS acl
              WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
           ) AS "publicExecute"
      FROM pg_catalog.pg_proc AS routine
     WHERE routine.oid IN (
       pg_catalog.to_regprocedure('public.grainline_seller_owner_export_profile()'),
       pg_catalog.to_regprocedure('public.grainline_seller_owner_onboarding_step_one_update(text,text,text,text,text,text)'),
       pg_catalog.to_regprocedure('public.grainline_seller_owner_onboarding_step_two_update(text,integer,text,text,text,text,boolean)')
     )
     ORDER BY signature
  `)), [
    {
      signature: "grainline_seller_owner_export_profile()",
      securityDefiner: true,
      volatility: "s",
      config: ["search_path=pg_catalog"],
      runtimeExecute: true,
      publicExecute: false,
    },
    {
      signature: "grainline_seller_owner_onboarding_step_one_update(text,text,text,text,text,text)",
      securityDefiner: true,
      volatility: "v",
      config: ["search_path=pg_catalog"],
      runtimeExecute: true,
      publicExecute: false,
    },
    {
      signature: "grainline_seller_owner_onboarding_step_two_update(text,integer,text,text,text,text,boolean)",
      securityDefiner: true,
      volatility: "v",
      config: ["search_path=pg_catalog"],
      runtimeExecute: true,
      publicExecute: false,
    },
  ]);

  assert.deepEqual(rowsOf(await database.query(`
    SELECT routine.prosecdef AS "securityDefiner",
           routine.provolatile AS volatility,
           routine.proconfig AS config,
           pg_catalog.has_function_privilege(
             'grainline_app_runtime', routine.oid, 'EXECUTE'
           ) AS "runtimeExecute",
           pg_catalog.has_function_privilege(
             'grainline_staff_read_runtime', routine.oid, 'EXECUTE'
           ) AS "staffExecute",
           EXISTS (
             SELECT 1
               FROM pg_catalog.aclexplode(
                 COALESCE(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
               ) AS acl
              WHERE acl.grantee = 0
                AND acl.privilege_type = 'EXECUTE'
           ) AS "publicExecute"
      FROM pg_catalog.pg_proc AS routine
     WHERE routine.oid = pg_catalog.to_regprocedure(
       'public.grainline_seller_owner_onboarding_state(text)'
     )
  `)), [{
    securityDefiner: true,
    volatility: "s",
    config: ["search_path=pg_catalog"],
    runtimeExecute: true,
    staffExecute: false,
    publicExecute: false,
  }]);

  const expected = rowsOf(await database.query(`
    SELECT seller.id AS "sellerProfileId",
           seller."userId",
           seller."displayName"::text AS "displayName",
           seller.bio::text AS bio,
           seller.tagline::text AS tagline,
           seller."avatarImageUrl"::text AS "avatarImageUrl",
           seller."yearsInBusiness",
           seller.city::text AS city,
           seller.state::text AS state,
           seller."returnPolicy"::text AS "returnPolicy",
           seller."shippingPolicy"::text AS "shippingPolicy",
           seller."acceptsCustomOrders",
           seller."chargesEnabled",
           (
             SELECT pg_catalog.count(*)
               FROM public."Listing" AS counted_listing
              WHERE counted_listing."sellerId" = seller.id
           ) AS "totalListingCount",
           latest_listing.id AS "latestListingId",
           latest_listing.title::text AS "latestListingTitle",
           latest_listing.status::text AS "latestListingStatus"
      FROM public."SellerProfile" AS seller
      LEFT JOIN LATERAL (
        SELECT listing.id, listing.title, listing.status
          FROM public."Listing" AS listing
         WHERE listing."sellerId" = seller.id
         ORDER BY listing."createdAt" DESC, listing.id DESC
         LIMIT 1
      ) AS latest_listing ON true
     WHERE seller.id = $1
  `, [seller.sellerProfileId]));
  assert.equal(expected.length, 1);

  await database.query("SET ROLE grainline_app_runtime");
  try {
    await assert.rejects(
      database.query(
        `SELECT * FROM public.grainline_seller_owner_onboarding_state($1)`,
        [seller.sellerProfileId],
      ),
      /context is invalid/u,
    );

    await database.query(
      `SELECT pg_catalog.set_config('app.user_id', $1, false)`,
      [seller.userId],
    );
    assert.deepEqual(rowsOf(await database.query(
      `SELECT * FROM public.grainline_seller_owner_onboarding_state($1)`,
      [seller.sellerProfileId],
    )), expected);
    assert.deepEqual(rowsOf(await database.query(
      `SELECT * FROM public.grainline_seller_owner_onboarding_state(NULL)`,
    )), expected);
    assert.deepEqual(rowsOf(await database.query(
      `SELECT * FROM public.grainline_seller_owner_onboarding_state($1)`,
      [`${seller.sellerProfileId}_other`],
    )), []);

    const exportBefore = rowsOf(await database.query(
      "SELECT * FROM public.grainline_seller_owner_export_profile()",
    ));
    assert.equal(exportBefore.length, 1);
    assert.equal(exportBefore[0].id, seller.sellerProfileId);
    assert.equal(exportBefore[0].profile.id, seller.sellerProfileId);
    assert.equal(exportBefore[0].profile.displayName, expected[0].displayName);
    assert.equal(exportBefore[0].profile.userId, undefined);
    assert.equal(exportBefore[0].profile.ownerAccountActive, undefined);

    assert.deepEqual(rowsOf(await database.query(`
      SELECT public.grainline_seller_owner_onboarding_step_one_update(
        $1, 'Final Direct Workshop', 'final direct workshop',
        'Owner bio', 'Owner tagline', 'https://example.test/avatar.jpg'
      ) AS updated
    `, [seller.sellerProfileId])), [{ updated: true }]);
    assert.deepEqual(rowsOf(await database.query(`
      SELECT public.grainline_seller_owner_onboarding_step_two_update(
        $1, 12, 'Austin', 'TX', 'Returns accepted', 'Ships safely', true
      ) AS updated
    `, [seller.sellerProfileId])), [{ updated: true }]);
    const updatedState = rowsOf(await database.query(
      `SELECT * FROM public.grainline_seller_owner_onboarding_state($1)`,
      [seller.sellerProfileId],
    ));
    assert.equal(updatedState.length, 1);
    assert.deepEqual({
      displayName: updatedState[0].displayName,
      bio: updatedState[0].bio,
      tagline: updatedState[0].tagline,
      avatarImageUrl: updatedState[0].avatarImageUrl,
      yearsInBusiness: updatedState[0].yearsInBusiness,
      city: updatedState[0].city,
      state: updatedState[0].state,
      returnPolicy: updatedState[0].returnPolicy,
      shippingPolicy: updatedState[0].shippingPolicy,
      acceptsCustomOrders: updatedState[0].acceptsCustomOrders,
    }, {
      displayName: "Final Direct Workshop",
      bio: "Owner bio",
      tagline: "Owner tagline",
      avatarImageUrl: "https://example.test/avatar.jpg",
      yearsInBusiness: 12,
      city: "Austin",
      state: "TX",
      returnPolicy: "Returns accepted",
      shippingPolicy: "Ships safely",
      acceptsCustomOrders: true,
    });
    const privateState = rowsOf(await database.query(
      "SELECT * FROM public.grainline_seller_owner_private_state($1)",
      [seller.userId],
    ));
    assert.equal(privateState.length, 1);
    assert.equal(privateState[0].state.onboardingStep, 3);

    for (const [expectedStep, nextStep] of [[3, 4], [4, 5]]) {
      assert.deepEqual(rowsOf(await database.query(`
        SELECT public.grainline_seller_owner_onboarding_step_update(
          $1, $2, $3, $4
        ) AS updated
      `, [seller.userId, seller.sellerProfileId, expectedStep, nextStep])), [{ updated: true }]);
    }
    await database.query("BEGIN");
    try {
      assert.deepEqual(rowsOf(await database.query(`
        SELECT public.grainline_seller_owner_onboarding_step_update(
          $1, $2, 5, 5
        ) AS updated
      `, [seller.userId, seller.sellerProfileId])), [{ updated: true }]);
      assert.deepEqual(rowsOf(await database.query(`
        SELECT public.grainline_seller_owner_onboarding_step_one_update(
          $1, 'Revised Direct Workshop', 'revised direct workshop',
          'Revised bio', 'Revised tagline', 'https://example.test/revised.jpg'
        ) AS updated
      `, [seller.sellerProfileId])), [{ updated: true }]);
      assert.deepEqual(rowsOf(await database.query(`
        SELECT public.grainline_seller_owner_onboarding_step_update(
          $1, $2, 2, 5
        ) AS updated
      `, [seller.userId, seller.sellerProfileId])), [{ updated: true }]);
      assert.deepEqual(rowsOf(await database.query(`
        SELECT public.grainline_seller_owner_onboarding_step_update(
          $1, $2, 5, 5
        ) AS updated
      `, [seller.userId, seller.sellerProfileId])), [{ updated: true }]);
      assert.deepEqual(rowsOf(await database.query(`
        SELECT public.grainline_seller_owner_onboarding_step_two_update(
          $1, 13, 'Denver', 'CO', 'Revised returns', 'Revised shipping', false
        ) AS updated
      `, [seller.sellerProfileId])), [{ updated: true }]);
      assert.deepEqual(rowsOf(await database.query(`
        SELECT public.grainline_seller_owner_onboarding_step_update(
          $1, $2, 3, 5
        ) AS updated
      `, [seller.userId, seller.sellerProfileId])), [{ updated: true }]);
      await database.query("COMMIT");
    } catch (error) {
      await database.query("ROLLBACK");
      throw error;
    }
    const revisitedState = rowsOf(await database.query(
      `SELECT * FROM public.grainline_seller_owner_onboarding_state($1)`,
      [seller.sellerProfileId],
    ));
    assert.equal(revisitedState.length, 1);
    assert.equal(revisitedState[0].displayName, "Revised Direct Workshop");
    assert.equal(revisitedState[0].city, "Denver");
    const revisitedPrivateState = rowsOf(await database.query(
      "SELECT * FROM public.grainline_seller_owner_private_state($1)",
      [seller.userId],
    ));
    assert.equal(revisitedPrivateState.length, 1);
    assert.equal(revisitedPrivateState[0].state.onboardingStep, 5);

    await database.query(
      `SELECT pg_catalog.set_config('app.user_id', $1, false)`,
      [`${seller.userId}_other`],
    );
    assert.deepEqual(rowsOf(await database.query(
      `SELECT * FROM public.grainline_seller_owner_onboarding_state(NULL)`,
    )), []);
    assert.deepEqual(rowsOf(await database.query(
      "SELECT * FROM public.grainline_seller_owner_export_profile()",
    )), []);
    await assert.rejects(
      database.query(`
        SELECT public.grainline_seller_owner_onboarding_step_one_update(
          $1, NULL, NULL, NULL, NULL, NULL
        )
      `, [seller.sellerProfileId]),
      (error) => error?.code === "42501",
    );
  } finally {
    await database.query(`SELECT pg_catalog.set_config('app.user_id', '', false)`);
    await database.query("RESET ROLE");
  }
  await proveCompletionReadinessSerialization({
    connectionString,
    database,
    seller,
  });
}
