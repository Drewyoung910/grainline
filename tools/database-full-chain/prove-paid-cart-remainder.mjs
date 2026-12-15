import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { seedRepairOutcomeFixture, repairOutcomeState } from "../../scripts/checkout-repair-outcome-proof-scenarios.mjs";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import * as shippingToken from "../../src/lib/shipping-token.ts";
import { quote } from "../../tests/helpers/shipping-quote-route.mjs";
import { PrismaPg } from "@prisma/adapter-pg";
import { buyerPages } from "../../tests/helpers/buyer-order-page.mjs";
import { receiptPage } from "../../tests/helpers/checkout-receipt-page.mjs";
import { PrismaClient } from "@prisma/client";
import { checkoutSellers, delivery, resumeRoute } from "../../tests/helpers/cart-resume-route.mjs";
import { checkoutRouteFixture } from "../../tests/helpers/checkout-route-fixture.mjs";
import { inspectPaidCheckouts } from "../../scripts/paid-checkout-inventory.mjs";
import { fixture as paidFixture, session as paidSession } from "../../tests/helpers/paid-checkout-inventory.mjs";
import { deliver } from "../../tests/helpers/signed-webhook-fixture.mjs";
import { loadWithStubs } from "../../tests/helpers/load-with-stubs.mjs";

import { assertDisposablePostgresTarget } from "./postgres/adapter.mjs";
import { seedSellerProfilePrivateFixture } from "./scenarios/seller-profile-private-fixture.mjs";
import { seedBlockedPair } from "./scenarios/paid-checkout-block-race.mjs";
import { CART_MIGRATION, REFUND_MIGRATION } from "../../scripts/order-package-release.mjs";
import { deployReviewedTarget } from "../../scripts/order-package-deploy.mjs";

const { checkoutPayloadHash } = loadWithStubs("src/lib/checkoutSessionLock.ts", {
  crypto: { createHash },
  "@/lib/ratelimit": { redis: { createScript: () => ({}) } },
});
const { lockOwnerCart, lockOwnerCartItem } = loadWithStubs("src/lib/cartOwnerAccess.ts");
async function waitForLock(owner, pid, blocker) {
  for (let n = 0; n < 100; n++) {
    if ((await owner.query("SELECT $1::int=ANY(pg_blocking_pids($2)) AS waiting", [blocker, pid])).rows[0].waiting) return true;
    await delay(20);
  }
  return false;
}

// Reuse the marked shipping lab and its distinct runtime login. No provider calls.
// Exercise both HTTP handlers. The local provider maps the actual outgoing
// line items to their expanded shape without filling in missing product keys.
async function paidGiftInput(f, seller, cart, price) {
  const variantGroups = ["wood", "finish"].map((name, index) => ({
    id: name, name, options: [{ id: index ? "matte" : "oak", label: index ? "Matte" : "Oak",
      priceAdjustCents: index ? 0 : 100, inStock: true }],
  }));
  const selectedVariantOptionIds = ["oak", "matte"];
  const quantity = cart ? 2 : 1;
  const itemsCents = 600 * quantity;
  const route = cart ? "checkout-seller" : "checkout/single";
  const routePath = `src/app/api/cart/${route}/route.ts`;
  const options = {
    payloadHash: checkoutPayloadHash,
    buyerId: f.buyerId, reservationId: f.reservationId, sellerStripeAccountId: seller.stripeAccountId,
    listingOverrides: {
      id: f.listingId, sellerId: seller.sellerProfileId, priceCents: 500, stockQuantity: quantity, variantGroups,
      seller: { id: seller.sellerProfileId, userId: seller.userId, offersGiftWrapping: true, giftWrappingPriceCents: price },
    },
    itemOverrides: { id: "wrap_line", quantity, priceCents: 600, selectedVariantOptionIds, variantKey: "matte,oak" },
  };
  const fields = { sellerId: seller.sellerProfileId, listingId: f.listingId, quantity,
    selectedVariantOptionIds, giftWrapping: true, reviewedAmounts: { itemsCents, wrapCents: price ?? 0 } };
  const { state, post } = checkoutRouteFixture(routePath, options);
  const response = await post(fields);
  assert.equal(response.status, 200);
  const { sessionId, clientSecret } = await response.json();

  assert.match(state.formHash, /^[A-Za-z0-9_-]{43}$/);
  // Freeze the original shop projection to model a reconnect between the
  // first seller read and the last runtime check before returning the form.
  async function retry(destinationCheck, allowed) {
    const attempt = checkoutRouteFixture(routePath, {
      ...options, destinationCheck,
      existingLock: { state: "ready", sessionId, clientSecret, reservationId: f.reservationId,
        payloadHash: state.metadata.checkoutPayloadHash, formHash: state.formHash },
      retrieveSession: async current => ({
        ...current, currency: "usd", amount_subtotal: itemsCents + (price ?? 0),
        expires_at: state.expiresAt, metadata: state.metadata,
      }),
    });
    const result = await attempt.post(fields);
    const body = await result.json();
    assert.equal(result.status, allowed ? 200 : 409);
    if (allowed) assert.deepEqual(body, { sessionId, clientSecret, reused: true });
    else {
      assert.equal(body.code, "CHECKOUT_HELD");
      assert.equal(body.clientSecret, undefined);
    }
    assert.equal(attempt.state.lookups.length, 1);
    assert.equal(attempt.state.createCalls, 0);
    assert.equal(attempt.state.reservations, 0);
    assert.deepEqual(attempt.state.expired, []);
  }
  assert.equal(state.destination, seller.stripeAccountId);
  assert.equal(state.metadata.sellerStripeAccountId, state.destination);
  const input = await paidWebhookInput(f, state);
  assert.equal(input.provider.itemsSubtotalCents, itemsCents);
  assert.equal(input.provider.giftWrappingPriceCents, price ?? 0);
  assert.equal(input.provider.giftWrapping, true);
  assert.equal(input.provider.paidItems.length, 1);
  assert.equal(input.provider.paidItems[0].variantKey, "matte,oak");
  return { input, selectedVariantOptionIds, variantGroups, retry };
}

// Expand only the outgoing checkout fields. Do not reconstruct a missing
// shipping ID or line key from the expected database result.
async function paidWebhookInput(f, state) {
  const lines = state.lines.map(({ price_data: data, quantity }, index) => ({
    id: "li_" + index, quantity, price: { unit_amount: data.unit_amount, product: data.product_data },
  }));
  const subtotal = lines.reduce((sum, line) => sum + line.quantity * line.price.unit_amount, 0);
  const shipping = state.shippingOptions[0].shipping_rate_data;
  const payment = f.provider;
  const session = {
    id: f.sessionId, object: "checkout.session", mode: "payment", status: "complete", payment_status: "paid",
    currency: "usd", livemode: false, amount_subtotal: subtotal, metadata: state.metadata,
    shipping_cost: { amount_subtotal: shipping.fixed_amount.amount, shipping_rate: shipping },
    total_details: { amount_tax: 50 }, amount_total: subtotal + shipping.fixed_amount.amount + 50,
    customer_details: { email: payment.buyerEmail },
    payment_intent: { id: payment.stripePaymentIntentId, latest_charge: {
      id: payment.stripeChargeId, transfer: payment.stripeTransferId, application_fee: payment.stripeApplicationFeeId,
    } },
  };
  const result = await deliver({ type: "checkout.session.completed", id: f.eventId, object: "event",
    livemode: false, created: Math.floor(f.paidAt.getTime() / 1000), data: { object: session } }, { lines, claimGeneration: 1n });
  assert.equal(result.status, 200);
  assert.deepEqual(result.calls.map(([step]) => step), ["reserve", "write", "release", "complete"]);
  return result.calls[1][1];
}

// Feed the actual signed quote into checkout, then use the webhook's
// projection for the database writer. Two identical boxes share one rate.
async function paidPackageInput(f, seller, group, snapshot) {
  const items = snapshot.items.map(({ cartItemId, quantity, listing }) => ({
    id: cartItemId, listingId: listing.id, quantity, selectedVariantOptionIds: [], variantKey: "",
    priceCents: listing.priceCents, priceVersion: listing.priceVersion,
    listing: { ...listing, stockQuantity: quantity, photos: [], seller: {
      ...snapshot.seller, stripeAccountSupported: true, ownerAccountActive: true,
    } },
  }));
  const token = { ...shippingToken, PER_UNIT_SHIPPING: true, PACKAGE_QUOTES_PAUSED: false };
  const headers = { "X-Checkout-Viewer": "clerk" };
  const sellerId = seller.sellerProfileId;
  const response = await quote(items, { sellerId }, {
    token, headers, buyerId: f.buyerId,
    lookup: ({ width }) => ({ rates: [{
      object_id: "ground_" + width, amount: width === 10 ? "61" : "23.25",
      currency: "USD", provider: "UPS", servicelevel: { token: "ground", name: "Ground" },
    }] }),
  });
  assert.equal(response.status, 200, response.error);
  assert.equal(response.calls[0], "private");
  assert.deepEqual(response.calls.slice(1).flat().map(p => p.weight).sort((a, b) => a - b), [900, 45360]);
  const [rate] = response.rates;
  assert.equal(rate.amountCents, 14525);
  assert.match(rate.objectId, /^quote-only:unit-v1:[A-Za-z0-9_-]{32}$/);
  const { state, post } = checkoutRouteFixture("src/app/api/cart/checkout-seller/route.ts", {
    cartItems: items, listingOverrides: items[0].listing, buyerId: f.buyerId, reservationId: f.reservationId,
    sellerStripeAccountId: seller.stripeAccountId, shippingToken: token,
  });
  const checkout = await post({
    sellerId, checkoutGroupId: group, selectedRate: { ...rate, displayName: rate.label },
    reviewedAmounts: { itemsCents: 1500, wrapCents: 0 },
    shippingAddress: { name: "Blocked Pair Buyer", line1: "1 Main St", city: "Austin", state: "TX", postalCode: "78701" },
  }, headers);
  assert.equal(checkout.status, 200, (await checkout.json()).error);
  assert.equal(state.createCalls, 1);
  assert.equal(state.shippingOptions.length, 1);
  assert.equal(state.shippingOptions[0].shipping_rate_data.fixed_amount.amount, 14525);
  // Expanded provider pages need not follow reservation order.
  state.lines.reverse();
  const input = await paidWebhookInput(f, state);
  assert.equal(input.reservationId, f.reservationId);
  assert.equal(input.eventId, f.eventId);
  assert.equal(input.sessionId, f.sessionId);
  assert.equal(input.claimGeneration, 1n);
  const { provider } = input;
  assert.equal(provider.shippoRateObjectId, rate.objectId);
  assert.equal(provider.shippingAmountCents, 14525);
  assert.equal(provider.quotedShippingAmountCents, 14525);
  assert.equal(provider.chargedTotalCents, 16075);
  assert.deepEqual(provider.paidItems, f.provider.paidItems);
  return provider;
}

// Build the frozen seller terms with the real reservation projection. Only the
// fixture connection can change them. Create and replay run as the app login.
async function proveGiftWrapping(owner, pay, prisma) {
  const { createOrderFromPaidCheckout } = loadWithStubs("src/lib/orderPaidCheckoutAuthority.ts", {
    "@/lib/db": { prisma }, "./orderPaidCheckoutState": loadWithStubs("src/lib/orderPaidCheckoutState.ts"),
  });
  const seller = await seedSellerProfilePrivateFixture(owner, { suffix: "gift" });
  for (const cart of [false, true]) {
    const f = await seedBlockedPair(owner, seller, "buyer_blocks_seller", cart
      ? { fixtureSuffix: "wrapcart", cartItemId: "wrap_line", quantity: 2 }
      : { fixtureSuffix: "wrapsingle" });
    await owner.query('DELETE FROM "Block" WHERE "blockerId"=$1 AND "blockedId"=$2', [f.buyerId, seller.userId]);
    for (const [offered, price, paid, valid, omitPrice] of [
      [true, null, 0, true], [true, 0, 0, true], [true, 450, 450, true],
      [true, null, 450, false], [true, 450, 0, false], [true, 450, 449, false],
      [false, null, 0, false], [true, null, 0, false, true],
    ]) {
      await owner.query('UPDATE "SellerProfile" SET "offersGiftWrapping"=$1,"giftWrappingPriceCents"=$2 WHERE id=$3',
        [offered, price, seller.sellerProfileId]);
      await owner.query(`UPDATE "CheckoutStockReservation" SET "sourceSnapshot" =
        jsonb_set("sourceSnapshot", '{seller}', public.grainline_checkout_reservation_seller_witness($1))
        WHERE id=$2`, [seller.sellerProfileId, f.reservationId]);
      if (omitPrice) await owner.query(`UPDATE "CheckoutStockReservation" SET "sourceSnapshot" =
        "sourceSnapshot" #- '{seller,giftWrappingPriceCents}' WHERE id=$1`, [f.reservationId]);
      if (valid) {
        const { input, selectedVariantOptionIds, variantGroups, retry } = await paidGiftInput(f, seller, cart, price);
        const row = cart ? ["items", "0"] : ["item"];
        await owner.query(`UPDATE "CheckoutStockReservation" SET "sourceSnapshot" =
          jsonb_set(jsonb_set("sourceSnapshot", $1, $2), $3, $4) WHERE id=$5`,
        [[...row, "selectedVariantOptionIds"], JSON.stringify(selectedVariantOptionIds),
          [...row, "listing", "variantGroups"], JSON.stringify(variantGroups), f.reservationId]);
        // A buyer may have already opened a form before a reconnect.
        // Exercise the paid writer and refund authority, then roll back
        // this alternate outcome and replay the original happy path.
        if (price === 450) {
          const switchAccount = (id) => owner.query(
            'UPDATE "SellerProfilePrivate" SET "stripeAccountId"=$1 WHERE "sellerProfileId"=$2',
            [id, seller.sellerProfileId],
          );
          const { checkoutDestinationsMatch } = loadWithStubs("src/lib/sellerCheckoutPrivateAccess.ts", {
            "@/lib/db": { prisma },
          });
          await retry(checkoutDestinationsMatch, true);
          await switchAccount("acct_after_open");
          try {
            await retry(checkoutDestinationsMatch, false);
            const shop = { sellerId: seller.sellerProfileId, sellerStripeAccountId: seller.stripeAccountId, listingIds: [f.listingId] };
            assert.equal(await checkoutDestinationsMatch(f.buyerId, [shop]), false);
            assert.equal(await checkoutDestinationsMatch(f.buyerId, [{ ...shop, sellerStripeAccountId: "acct_after_open" }]), true);
            const discard = new Error("discard reconnected payment");
            await assert.rejects(prisma.$transaction(async tx => {
              const held = await createOrderFromPaidCheckout(input, tx);
              assert.equal(held.outcome, "created");
              assert.match(held.invalidReason, /Stripe account changed/);
              assert.deepEqual(held.invalidSellerUserIds, [seller.userId]);
              const replay = await createOrderFromPaidCheckout(input, tx);
              assert.equal(replay.outcome, "replayed");
              assert.equal(replay.orderId, held.orderId);
              const [row] = await tx.$queryRaw`
                SELECT public.grainline_blocked_checkout_refund_claim_resume(
                  ${f.eventId}, 1, ${f.sessionId}, ${held.orderId}, ${input.provider.chargedTotalCents}::integer
                ) AS claim`;
              assert.equal(row.claim.action, "claimed");
              throw discard;
            }), error => error === discard);
          } finally {
            await switchAccount(seller.stripeAccountId);
          }
          console.log("PG17 reconnect blocked stale retry, held one paid order and allowed refund claim for", cart ? "cart" : "Buy Now");
        }
        const rollback = new Error("discard successful gift replay");
        await assert.rejects(prisma.$transaction(async tx => {
          const first = await createOrderFromPaidCheckout(input, tx);
          assert.equal(first.outcome, "created");
          assert.equal(first.invalidReason, null);
          const retry = await createOrderFromPaidCheckout(input, tx);
          assert.equal(retry.outcome, "replayed");
          assert.equal(retry.orderId, first.orderId);
          throw rollback;
        }), error => error === rollback);
        await owner.query(`UPDATE "CheckoutStockReservation" SET "sourceSnapshot" =
          jsonb_set(jsonb_set("sourceSnapshot", $1, '[]'), $2, '[]') WHERE id=$3`,
        [[...row, "selectedVariantOptionIds"], [...row, "listing", "variantGroups"], f.reservationId]);
        continue;
      }
      const provider = { ...f.provider, giftWrapping: true, giftWrappingPriceCents: paid,
        chargedTotalCents: f.provider.chargedTotalCents + paid };
      const create = () => pay.query("SELECT * FROM public.grainline_stripe_checkout_order_create($1,1,$2,$3,$4::timestamp,$5::jsonb)",
        [f.eventId, f.reservationId, f.sessionId, f.paidAt, JSON.stringify(provider)]);
      await pay.query("BEGIN");
      try {
        await assert.rejects(create, { code: "23514", message: "Paid checkout gift-wrap source is invalid" });
      } finally {
        await pay.query("ROLLBACK");
      }
    }
  }
  console.log("PG17 Buy Now and cart POST to signed webhook and writer with variants, gift prices, mismatches and replay passed");
}

function comparePaid(owner, f) {
  const payment = paidSession(f.sessionId, { amount_total: f.provider.chargedTotalCents });
  payment.payment_intent.id = f.provider.stripePaymentIntentId;
  Object.assign(payment.payment_intent.latest_charge, {
    id: f.provider.stripeChargeId, payment_intent: payment.payment_intent.id,
  });
  return inspectPaidCheckouts({ ...paidFixture([payment]), database: owner });
}

// One payment across both writers. Only the webhook lease changes on retry.
// Never reconstruct a payment from a cart or use the inspector to authorize it.
async function failedLegacyGift(owner, pay, restored = false) {
  const suffix = restored ? "releasedgift" : "pregift";
  const seller = await seedSellerProfilePrivateFixture(owner, { suffix });
  const f = await seedBlockedPair(owner, seller, "buyer_blocks_seller", { fixtureSuffix: suffix });
  await owner.query('DELETE FROM "Block" WHERE "blockerId"=$1 AND "blockedId"=$2', [f.buyerId, seller.userId]);
  await owner.query(`UPDATE "SellerProfile" SET "offersGiftWrapping"=true, "giftWrappingPriceCents"=NULL WHERE id=$1`,
    [seller.sellerProfileId]);
  await owner.query(`UPDATE "CheckoutStockReservation" SET "sourceSnapshot" =
    jsonb_set("sourceSnapshot", '{seller}', public.grainline_checkout_reservation_seller_witness($1))
    WHERE id=$2`, [seller.sellerProfileId, f.reservationId]);
  const payment = JSON.stringify({ ...f.provider, giftWrapping: true, giftWrappingPriceCents: 0 });
  const write = async generation => (await pay.query(
    "SELECT * FROM public.grainline_stripe_checkout_order_create($1,$2,$3,$4,$5::timestamp,$6::jsonb)",
    [f.eventId, generation, f.reservationId, f.sessionId, f.paidAt, payment])).rows[0];
  await assert.rejects(write(1), { code: "23514", message: "Paid checkout gift-wrap source is invalid" });
  assert.equal((await pay.query("SELECT public.grainline_stripe_webhook_fail($1,1,'fixture') AS result",
    [f.eventId])).rows[0].result, "failed");
  const stock = async () => (await owner.query('SELECT "stockQuantity" FROM "Listing" WHERE id=$1',
    [f.listingId])).rows[0].stockQuantity;
  // Simulate conflicting history, never a recommendation to release paid stock.
  const restore = async () => (await pay.query(
    "SELECT result FROM public.grainline_checkout_reservation_buyer_expired_restore($1,$2)",
    [f.buyerId, f.sessionId])).rows[0].result;
  assert.equal(await stock(), 0);
  if (restored) assert.equal(await restore(), "restored");
  const gap = await comparePaid(owner, f);
  assert.equal(gap.stockRestored, Number(restored));
  assert.equal(gap.noOrder, 1);
  assert.equal(gap.noReservation, 0);
  return async () => {
    assert.deepEqual(await comparePaid(owner, f), gap);
    const claim = async () => (await pay.query(
      "SELECT * FROM public.grainline_stripe_webhook_begin($1,'checkout.session.completed',$2)",
      [f.eventId, f.sessionId])).rows[0];
    const lease = await claim();
    assert.equal(lease.action, "process");
    assert.equal(Number(lease.claim_generation), 2);
    await assert.rejects(write(1), { code: "23514", message: "Paid checkout event authority is invalid" });
    if (restored) {
      await assert.rejects(write(lease.claim_generation),
        { code: "23514", message: "Paid checkout reservation authority is invalid" });
      assert.equal(await restore(), "terminal");
      assert.equal(await stock(), 1);
      assert.deepEqual(await comparePaid(owner, f), gap);
      console.log("PG17 retained restored stock and refused automatic order creation");
      return;
    }
    const first = await write(lease.claim_generation);
    assert.equal(first.outcome, "created");
    assert.equal(first.invalid_reason, null);
    assert.equal((await comparePaid(owner, f)).matched, 1);
    const retry = await write(lease.claim_generation);
    assert.equal(retry.outcome, "replayed");
    assert.equal(retry.order_id, first.order_id);
    assert.equal(await restore(), "completed");
    assert.equal(await stock(), 0);
    assert.equal((await pay.query("SELECT public.grainline_stripe_webhook_complete($1,$2) AS result",
      [f.eventId, lease.claim_generation])).rows[0].result, "completed");
    assert.equal((await claim()).action, "processed");
    assert.equal((await comparePaid(owner, f)).matched, 1);
    console.log("PG17 recovered one legacy gift payment across the upgrade and refused the stale claim");
  };
}

// Use the real completed reservation and app login. Only the other
// shop, cart projection, Redis locks and provider responses are simulated.
async function proveCartHandoff(prisma, f, seller, group) {
  const { resumeCheckoutStockReservations } = loadWithStubs("src/lib/checkoutStockReservationAuthority.ts", {
    "@/lib/db": { prisma },
  });
  const rows = await resumeCheckoutStockReservations({ buyerId: f.buyerId, checkoutGroupId: group });
  assert.deepEqual(rows.map(row => row.stripeSessionId), [f.sessionId]);
  const actor = { buyerId: f.buyerId, cartId: f.buyerId };
  const created = Math.floor(Date.now() / 1000);
  const identity = { ...actor, checkoutGroupId: group, cartSellerCount: "2", multiSellerCheckout: "true", ...delivery };
  const sessionConfigs = checkoutSellers(1);
  Object.assign(sessionConfigs[0], { metadata: identity });
  const route = resumeRoute({
    actor, sessionConfigs, readCompleted: resumeCheckoutStockReservations, sessionOverrides: { created },
    pastSession: id => ({
      id, mode: "payment", ui_mode: "embedded", livemode: false, status: "complete", payment_status: "paid",
      created, metadata: { ...identity, sellerId: seller.sellerProfileId, checkoutReservationId: f.reservationId },
    }),
  });
  const check = () => route.get("", { "X-Checkout-Handoff": "1" });
  for (let i = 0; i < 2; i++) {
    const result = await (await check()).json();
    assert.deepEqual(result.completedSessionIds, [f.sessionId]);
    assert.deepEqual(result.completedSellerIds, [seller.sellerProfileId]);
    assert.deepEqual(result.clientSecrets.map(s => s.sessionId), ["cs_0"]);
    assert.equal(result.clientSecrets[0].secret, sessionConfigs[0].clientSecret);
    assert.equal(result.receiptMayBePartial, undefined);
  }
  assert.deepEqual(route.state.retrieved, ["cs_0", f.sessionId, "cs_0"]);
  assert.equal(route.state.completedLookups, 2);
  assert.deepEqual(await resumeCheckoutStockReservations({ buyerId: seller.userId, checkoutGroupId: group }), []);
  // The same open form must no longer be offered if its shop matches
  // the real completed reservation, on both fresh and cached reads.
  const openShop = sessionConfigs[0].sellerId;
  sessionConfigs[0].sellerId = seller.sellerProfileId;
  for (const headers of [{}, { "X-Checkout-Handoff": "1" }, { "X-Checkout-Handoff": "1" }]) {
    const conflict = await (await route.get("", headers)).json();
    assert.deepEqual(conflict.completedSessionIds, [f.sessionId]);
    assert.deepEqual(conflict.clientSecrets, [{ sellerId: seller.sellerProfileId, sessionId: "cs_0" }]);
    assert.equal(conflict.holdOnly, true);
    assert.equal(conflict.shippingAddress, null);
    assert.equal(conflict.receiptMayBePartial, true);
  }
  sessionConfigs[0].sellerId = openShop;
  sessionConfigs[0].metadata = { ...identity, checkoutGroupId: "another-group" };
  const other = await (await check()).json();
  assert.deepEqual(other.completedSessionIds, []);
  assert.equal(other.receiptMayBePartial, true);
  assert.equal(route.state.logged, 0);
  console.log("PG17 cart handoff refused a repeat shop, rechecked completed reservations, ignored other groups and refused cross-buyer history");
}

// Use the normal runtime login and the actual generation-fenced SQL. A
// cancellation can arrive as the repair job is handling the same session.
async function proveInterruptedReservations(owner, prisma) {
  const authority = loadWithStubs("src/lib/checkoutStockReservationAuthority.ts", {
    "@/lib/db": { prisma },
  });
  const first = await seedRepairOutcomeFixture(owner, { claimed: false });
  const lost = await seedRepairOutcomeFixture(owner, { claimed: false });
  const racing = await seedRepairOutcomeFixture(owner, { claimed: false });
  const holders = [first, lost, racing];
  const skipped = await seedRepairOutcomeFixture(owner, { claimed: true });
  const claims = (await Promise.all(holders.map(h =>
    authority.claimAccountCheckoutStockReservations(prisma, h.buyer, 1)))).flat();
  assert.equal(claims.length, 3);
  const sessions = new Map([...holders, skipped].map(h => [h.session, {
    id: h.session, mode: "payment", livemode: false, status: "open", payment_status: "unpaid",
    metadata: { checkoutReservationId: h.reservation, buyerId: h.buyer },
  }]));
  const stock = loadWithStubs("src/lib/checkoutStockRestore.ts", {
    "@/lib/concurrency": await import("../../src/lib/concurrency.ts"),
    "@/lib/checkoutStockReservationRepairState": await import("../../src/lib/checkoutStockReservationRepairState.ts"),
    "@/lib/checkoutStockReservationAuthority": authority,
    "@/lib/stripe": { stripe: { checkout: { sessions: {
      retrieve: async id => sessions.get(id),
      expire: async id => {
        if (id === lost.session) throw new Error("lost reply");
        if (id === racing.session) return { ...sessions.get(id), status: "complete", payment_status: "paid" };
        return { ...sessions.get(id), status: "expired" };
      },
    } } } },
  });
  const retry = () => stock.restoreBuyerExpiredCheckoutStockOnce({
    buyerId: first.buyer, sessionId: first.session, metadata: sessions.get(first.session).metadata,
  });
  const [result, cancellation] = await Promise.all([stock.repairClaimedCheckoutStockReservations(claims, "account"), retry()]);
  assert.equal(result.restored + Number(cancellation === "restored"), 1);
  assert.equal(result.expireFailed, 1);
  assert.equal(result.paidWithoutOrder, 1);
  assert.equal(result.failed, 1);
  assert.equal(await retry(), "terminal");
  for (const h of holders) {
    const { listing, reservation } = await repairOutcomeState(owner, h);
    assert.equal(listing.stockQuantity, h === first ? 1 : 0);
    assert.equal(reservation.status, h === first ? "RESTORED" : "SESSION_CREATED");
  }
  // Late proof of an unpaid expiry settles the original attempt just once.
  for (const expected of ["restored", "terminal"]) {
    assert.equal(await stock.restoreBuyerExpiredCheckoutStockOnce({
      buyerId: lost.buyer, sessionId: lost.session, metadata: sessions.get(lost.session).metadata,
    }), expected);
  }
  assert.equal((await repairOutcomeState(owner, lost)).listing.stockQuantity, 1);
  // A missed deadline leaves the claim available after the lease. The old
  // worker cannot finalize it once the next generation has taken over.
  const previous = { reservationId: skipped.reservation, stripeSessionId: skipped.session, repairGeneration: 1n };
  const before = await repairOutcomeState(owner, skipped);
  const deferred = await stock.repairClaimedCheckoutStockReservations([previous], "cron", Date.now() - 1);
  assert.equal(deferred.budgetSkipped, 1);
  assert.deepEqual(await repairOutcomeState(owner, skipped), before);
  const reclaim = () => authority.claimAccountCheckoutStockReservations(prisma, skipped.buyer, 1);
  assert.deepEqual(await reclaim(), []);
  await owner.query(`UPDATE public."CheckoutStockReservation"
    SET "repairClaimedAt" = timezone('UTC',now()) - interval '6 minutes' WHERE id = $1`, [skipped.reservation]);
  const next = await reclaim();
  assert.deepEqual(next, [{ ...previous, repairGeneration: 2n }]);
  const stale = await authority.finalizeCheckoutStockReservationRepair({ ...previous, outcome: "SESSION_EXPIRED_RESTORE" });
  assert.equal(stale.result, "superseded");
  assert.equal((await repairOutcomeState(owner, skipped)).listing.stockQuantity, 0);
  assert.equal((await stock.repairClaimedCheckoutStockReservations(next, "account")).restored, 1);
  assert.equal((await repairOutcomeState(owner, skipped)).listing.stockQuantity, 1);
  assert.deepEqual(await reclaim(), []);
  console.log("PG17 concurrent cancellation, lost expiry, paid hold, lease takeover and stock replay passed");
}

function createPaidOrder(pay, f) {
  return pay.query("SELECT * FROM public.grainline_stripe_checkout_order_create($1,1,$2,$3,$4::timestamp,$5::jsonb)",
    [f.eventId, f.reservationId, f.sessionId, f.paidAt, JSON.stringify(f.provider)]);
}

// Keep the second shop in this buyer's cart while the first webhook replays.
// Provider responses are simulated. Both orders, reservations, seller records,
// package snapshots and receipt reads use the staged PostgreSQL functions.
async function proveSecondShop({ owner, pay, prisma, first, second, group, firstOrderId }) {
  const created = Math.floor(Date.now() / 1000);
  const ids = [second.sessionId, first.sessionId];
  const buyer = first.buyerId;
  let paid = false;
  const receipt = receiptPage(prisma, async id => {
    assert.ok(ids.includes(id));
    const f = id === first.sessionId ? first : second;
    const complete = paid || f === first;
    return {
      id, created, mode: "payment", ui_mode: "embedded", livemode: false, currency: "usd",
      amount_total: f.provider.chargedTotalCents, status: complete ? "complete" : "open",
      payment_status: complete ? "paid" : "unpaid",
      metadata: { buyerId: buyer, cartId: buyer, checkoutGroupId: group, cartSellerCount: "2",
        multiSellerCheckout: "true", sellerId: f.shop.sellerProfileId, checkoutReservationId: f.reservationId },
    };
  });
  const partial = await receipt.render(buyer, ids);
  assert.match(partial, /still open/);
  assert.match(partial, /cents-16075/);
  assert.ok(partial.includes("/dashboard/orders/" + firstOrderId));
  assert.doesNotMatch(partial, /2 payments confirmed|cents-22725|Thanks for buying/);

  // The second charge settled before its order writer ran.
  paid = true;
  const direct = () => receipt.render(buyer, [second.sessionId]);
  const delayed = await direct();
  assert.match(delayed, /2 payments confirmed/);
  assert.match(delayed, /1 receipt is unavailable/);
  assert.match(delayed, /cents-16075/);
  assert.doesNotMatch(delayed, /cents-22725|Thanks for buying/);
  const result = (await createPaidOrder(pay, second)).rows[0];
  assert.equal(result.outcome, "created");
  assert.ok(!result.invalid_reason);
  assert.equal((await createPaidOrder(pay, second)).rows[0].outcome, "replayed");
  assert.equal((await comparePaid(owner, second)).matched, 1);
  for (const html of [await direct(), await receipt.render(buyer, ids)]) {
    assert.match(html, /2 payments confirmed/);
    assert.match(html, /cents-22725/);
    assert.ok(html.includes("/dashboard/orders/" + firstOrderId));
    assert.ok(html.includes("/dashboard/orders/" + result.order_id));
    assert.doesNotMatch(html, /unavailable|partial receipt|don’t pay again/);
  }
  for (const { shop } of [first, second]) assert.deepEqual(await receipt.read(shop.userId, ids), []);
  const rows = await owner.query(`SELECT o."sellerProfileId", o."chargedTotalCents", count(p.id)::int AS packages
    FROM public."Order" o LEFT JOIN public."OrderPackage" p ON p."orderId" = o.id
    WHERE o."stripeSessionId" = ANY($1::text[]) GROUP BY o.id ORDER BY o."chargedTotalCents" DESC`, [ids]);
  assert.deepEqual(rows.rows, [
    { sellerProfileId: first.shop.sellerProfileId, chargedTotalCents: 16075, packages: 3 },
    { sellerProfileId: second.shop.sellerProfileId, chargedTotalCents: 6650, packages: 0 },
  ]);
  // One unit ships with its existing order-level label. The three
  // additional package records belong exclusively to the other maker.
  const preflight = async (shop, id) => (await pay.query(
    "SELECT public.grainline_order_seller_label_preflight($1,$2) AS result", [shop.userId, id],
  )).rows[0].result;
  assert.equal(await preflight(first.shop, result.order_id), null);
  assert.equal(await preflight(second.shop, firstOrderId), null);
  const single = await preflight(second.shop, result.order_id);
  assert.equal(single.outcome, "ready", single.reason);
  assert.equal(single.packageId, null);
  assert.equal(single.packageSource, "CHECKOUT_SNAPSHOT");
  assert.deepEqual([single.packageWeightGrams, single.packageLengthCm, single.packageWidthCm, single.packageHeightCm],
    [45360, 20, 10, 5]);
  console.log("PG17 two shops kept distinct charges, four parcels and both receipts through delay and replay");
  return result.order_id;
}

export async function provePaidCartRemainder({ owner, direct, target, root, lab, inspect }) {
  assertDisposablePostgresTarget(direct, undefined, { expectedMajor: "17" });
  assert.equal(direct.host, "127.0.0.1:55191");
  assert.equal(target.username, "grainline_app_runtime");
  assert.equal(target.host, direct.host);
  assert.equal(target.pathname, direct.pathname);
  const clients = [];
  let prisma;
  const permissions = async () => (await owner.query(`SELECT oid, proacl, proowner, prosecdef, proconfig
    FROM pg_proc WHERE proname='grainline_stripe_checkout_order_create'`)).rows;
  async function runtime() {
    const client = new pg.Client({ connectionString: target.href });
    clients.push(client);
    await client.connect();
    await client.query("SET statement_timeout='10s'");
    const identity = (await client.query("SELECT current_user, session_user, rolbypassrls, rolsuper FROM pg_roles WHERE rolname=current_user")).rows[0];
    assert.deepEqual(identity, { current_user: target.username, session_user: target.username, rolbypassrls: false, rolsuper: false });
    return client;
  }

  try {
    const marker = (await owner.query("SELECT current_setting('grainline.disposable_lab') AS marker")).rows[0];
    assert.equal(marker.marker, "label_claims");
    const grants = await permissions();
    assert.equal(grants.length, 1);
    const patch = readFileSync(join(root, "prisma/staged", CART_MIGRATION, "migration.sql"), "utf8");
    const body = async () => (await owner.query("SELECT prosrc FROM pg_proc WHERE oid=$1", [grants[0].oid])).rows[0].prosrc;
    const definition = async () => (await owner.query("SELECT pg_get_functiondef($1) AS sql", [grants[0].oid])).rows[0].sql;
    const predecessor = await definition();
    const prior = await body();
    const pay = await runtime();
    const retryGift = await failedLegacyGift(owner, pay);
    const retryRestored = await failedLegacyGift(owner, pay, true);
    assert.match(patch, /COMMIT;\s*$/);
    await owner.query(patch.replace(/COMMIT;\s*$/, "ROLLBACK;"));
    assert.equal(await body(), prior);
    const reports = [];
    const release = () => deployReviewedTarget(owner, direct.href, root, lab, CART_MIGRATION,
      (phase, report) => reports.push([phase, report.state, report.target]));
    await release();
    assert.deepEqual(reports, [["before", "refunds-installed", CART_MIGRATION], ["after", "cart-installed", null]]);
    await assert.rejects(inspect(REFUND_MIGRATION), /superseded by cart/);
    const ledger = async () => (await owner.query('SELECT id, migration_name, checksum FROM "_prisma_migrations" ORDER BY id')).rows;
    const committed = await ledger();
    await release();
    assert.deepEqual(reports.slice(2), [["before", "cart-installed", null], ["after", "cart-installed", null]]);
    assert.deepEqual(await ledger(), committed);
    await owner.query('ALTER TABLE public."CartItem" NO FORCE ROW LEVEL SECURITY');
    try {
      await assert.rejects(inspect(CART_MIGRATION), /writer or RLS differs/);
    } finally {
      await owner.query('ALTER TABLE public."CartItem" FORCE ROW LEVEL SECURITY');
    }
    const installed = await definition();
    await owner.query(predecessor);
    try {
      await assert.rejects(release(), /writer or RLS differs/);
      assert.deepEqual(await ledger(), committed);
    } finally {
      await owner.query(installed);
    }
    const patched = await body();
    assert.notEqual(patched, prior);
    await assert.rejects(owner.query(patch), /predecessor differs/);
    await owner.query("ROLLBACK");
    assert.equal(await body(), patched);
    assert.deepEqual(await permissions(), grants);
    console.log("PG17 cart release, restart, rollback, grants and RLS drift checks passed");
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.href }) });
    const userContext = loadWithStubs("src/lib/dbUserContext.ts", {
      "@/lib/db": { prisma },
      "@/lib/dbUserContextState": loadWithStubs("src/lib/dbUserContextState.ts"),
    });
    const { ownerCartQuantity } = loadWithStubs("src/lib/cartOwnerAccess.ts", {
      "@/lib/dbUserContext": userContext,
    });
    await retryGift();
    await retryRestored();
    await proveGiftWrapping(owner, pay, prisma);
    const edit = await runtime();
    const { checkoutDestinationsMatch, sellerCheckoutPrivateState } = loadWithStubs(
      "src/lib/sellerCheckoutPrivateAccess.ts", { "@/lib/db": { prisma } },
    );
    const seller = await seedSellerProfilePrivateFixture(owner, { suffix: "remainder" });
    const receipt = receiptPage(prisma);
    const history = buyerPages(prisma);
    for (const blocked of [false, true]) {
      const line = "line_" + blocked;
      const quantity = blocked ? 1 : 2;
      const weightGrams = blocked ? 900 : 45360;
      const extraLine = blocked ? null : {
        cartItemId: "extra_line", listingId: "extra_piece", weightGrams: 900, widthCm: 14,
      };
      const f = await seedBlockedPair(owner, seller, blocked ? "buyer_blocks_seller" : "seller_blocks_buyer",
        { cartItemId: line, quantity, weightGrams, extraLine });
      const group = "36427b16-61fb-4056-9a1f-491071e62c08";
      let second;
      if (!blocked) {
        const shop = await seedSellerProfilePrivateFixture(owner, { suffix: "secondshop" });
        second = await seedBlockedPair(owner, shop, "seller_blocks_buyer", {
          existingBuyerId: f.buyerId, fixtureSuffix: "secondshop", cartItemId: "second_line", weightGrams,
        });
        second.shop = shop;
        Object.assign(second.provider, {
          buyerEmail: f.provider.buyerEmail, shippingAmountCents: 6100, quotedShippingAmountCents: 6100,
          chargedTotalCents: 6650, shippingCarrier: "UPS", shippingService: "Ground",
        });
        await owner.query('DELETE FROM "Block" WHERE "blockerId"=$1 AND "blockedId"=$2', [shop.userId, f.buyerId]);
        // The history window uses UTC timestamps without time zone.
        // Do not compare a pg fixture's machine-local wall clock to database UTC.
        await owner.query(`UPDATE public."CheckoutStockReservation"
          SET "checkoutGroupId"=$2, "createdAt"=timezone('UTC',now()),
              "expiresAt"=timezone('UTC',now()) + interval '30 minutes'
          WHERE id IN ($1, $3)`, [f.reservationId, group, second.reservationId]);
        const { sourceSnapshot } = (await owner.query(
          'SELECT "sourceSnapshot" FROM public."CheckoutStockReservation" WHERE id=$1', [f.reservationId],
        )).rows[0];
        // CI must never need a live shipping secret for this local proof.
        const previous = process.env.SHIPPING_RATE_SECRET;
        process.env.SHIPPING_RATE_SECRET = randomUUID();
        try {
          f.provider = await paidPackageInput(f, seller, group, sourceSnapshot);
        } finally {
          if (previous === undefined) delete process.env.SHIPPING_RATE_SECRET;
          else process.env.SHIPPING_RATE_SECRET = previous;
        }
        console.log("PG17 quote, checkout and signed webhook retained all three units and the package rate");
      }
      if (!blocked) await owner.query('DELETE FROM "Block" WHERE "blockerId"=$1 AND "blockedId"=$2', [seller.userId, f.buyerId]);
      await edit.query("SELECT set_config('app.user_id', $1, false)", [f.buyerId]);
      await edit.query('INSERT INTO "Cart" (id,"userId","updatedAt") VALUES ($1,$1,now())', [f.buyerId]);
      await edit.query('INSERT INTO "CartItem" (id,"cartId","listingId",quantity,"priceCents") VALUES ($1,$2,$3,$4,500)', [line, f.buyerId, f.listingId, quantity]);
      if (extraLine) {
        await edit.query('INSERT INTO "CartItem" (id,"cartId","listingId",quantity,"priceCents") VALUES ($1,$2,$3,1,500)',
          [extraLine.cartItemId, f.buyerId, extraLine.listingId]);
        await edit.query('INSERT INTO "CartItem" (id,"cartId","listingId",quantity,"priceCents") VALUES ($1,$2,$3,1,500)',
          ["second_line", f.buyerId, second.listingId]);
        // Maker edits after reservation must not change the label measurements.
        await owner.query('UPDATE public."Listing" SET "packagedWeightGrams"=1200, "packagedWidthCm"=22 WHERE id IN ($1,$2)',
          [f.listingId, extraLine.listingId]);
      }
      assert.equal((await pay.query('SELECT id FROM "CartItem" WHERE id=$1', [line])).rowCount, 0);
      const shop = {
        sellerId: seller.sellerProfileId, sellerStripeAccountId: seller.stripeAccountId,
        listingIds: extraLine ? [f.listingId, extraLine.listingId, f.listingId] : [f.listingId],
      };
      // Held stock is already zero. Re-running cart eligibility here would
      // reject the rightful buyer even before either party blocks the other.
      assert.equal(await sellerCheckoutPrivateState({
        buyerUserId: f.buyerId, sellerProfileId: seller.sellerProfileId, cartId: f.buyerId, listingId: null,
      }), null);
      assert.equal(await checkoutDestinationsMatch(f.buyerId, [shop]), !blocked);
      assert.equal(await checkoutDestinationsMatch(seller.userId, [shop]), false);
      assert.equal(await checkoutDestinationsMatch(f.buyerId, [{ ...shop, sellerStripeAccountId: "acct_old" }]), false);
      assert.equal(await checkoutDestinationsMatch(f.buyerId, [{ ...shop, listingIds: [f.listingId, "absent"] }]), false);
      if (!blocked) console.log("PG17 checkout payout verified for held final units, mismatched accounts and missing pieces");
      await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT set_config('app.user_id', ${seller.userId}, true)`;
        assert.equal(await lockOwnerCartItem(f.buyerId, f.buyerId, line, tx), null);
        await tx.$queryRaw`SELECT set_config('app.user_id', ${f.buyerId}, true)`;
        assert.equal(await lockOwnerCartItem(seller.userId, f.buyerId, line, tx), null);
      });
      // The header shows units, not distinct lines. Its transaction must
      // leave no actor behind for the next buyer or an unscoped read.
      assert.equal(await ownerCartQuantity(f.buyerId), quantity + Number(!!extraLine) + Number(!!second));
      assert.equal(await ownerCartQuantity(seller.userId), 0);
      assert.equal((await prisma.cartItem.aggregate({ _sum: { quantity: true } }))._sum.quantity, null);
      const create = () => createPaidOrder(pay, f);
      const compare = () => comparePaid(owner, f);
      const gap = await compare();
      assert.equal(gap.noOrder, 1);
      assert.equal(gap.noReservation, 0);
      assert.equal(gap.stockRestored, 0);
      let created;
      const setBuyer = async tx => {
        await tx.$queryRaw`SELECT set_config('app.user_id', ${f.buyerId}, true)`;
        await lockOwnerCart(f.buyerId, f.buyerId, tx);
        return (await tx.$queryRaw`SELECT pg_backend_pid() AS pid`)[0].pid;
      };
      if (!blocked) {
        let pending;
        await prisma.$transaction(async tx => {
          const pid = await setBuyer(tx);
          const initial = await lockOwnerCartItem(f.buyerId, f.buyerId, line, tx);
          assert.equal(initial.quantity, quantity);
          pending = create().then(r => r.rows[0], e => e);
          assert.ok(await waitForLock(owner, pay.processID, pid), "payment must wait before the quantity write");
          assert.equal((await tx.cartItem.updateMany({ where: { id: line }, data: { quantity: 3 } })).count, 1);
        });
        created = await pending;
      } else {
        await edit.query('UPDATE "CartItem" SET quantity=3 WHERE id=$1', [line]);
        await pay.query("BEGIN");
        created = (await create()).rows[0];
        let ready;
        const started = new Promise(resolve => { ready = resolve; });
        const pending = prisma.$transaction(async tx => {
          ready(await setBuyer(tx));
          return lockOwnerCartItem(f.buyerId, f.buyerId, line, tx);
        });
        const pid = await Promise.race([started, pending.then(() => assert.fail("missing edit session"))]);
        const waited = await waitForLock(owner, pid, pay.processID);
        await pay.query("COMMIT");
        assert.equal((await pending).quantity, 2);
        assert.ok(waited, "stale editor must wait for payment commit");
      }
      if (created instanceof Error) throw created;
      assert.equal(created.outcome, "created");
      assert.equal(Boolean(created.invalid_reason), blocked);
      assert.equal((await create()).rows[0].outcome, "replayed");
      // A matched checkout can still require a refund. The order writer
      // remains authoritative about the blocked buyer and pending work.
      assert.equal((await compare()).matched, 1);
      const existing = async () => (await pay.query("SELECT outcome FROM public.grainline_stripe_checkout_order_existing($1,1,$2)", [f.eventId, f.sessionId])).rows[0].outcome;
      assert.equal(await existing(), blocked ? "retry" : "complete");
      const render = () => receipt.render(f.buyerId, [f.sessionId], f.provider.chargedTotalCents);
      assert.deepEqual(await receipt.read(seller.userId, [f.sessionId]), []);
      const page = await render();
      const historyPage = () => history.render(f.buyerId, "src/app/account/orders/page.tsx");
      const initialHistory = await historyPage();
      if (blocked) {
        assert.doesNotMatch(initialHistory, new RegExp(created.order_id));
      } else {
        assert.ok(initialHistory.includes("/dashboard/orders/" + created.order_id));
        await proveCartHandoff(prisma, f, seller, group);
        assert.match(initialHistory, /Preparing/);
        assert.match(initialHistory, /\$160\.75/);
        assert.match(page, /Thanks for buying handmade/);
        assert.match(page, new RegExp("cents-" + f.provider.chargedTotalCents));
        assert.match(page, /Return to remaining makers/);
      }

      if (blocked) {
        const claim = async () => (await pay.query("SELECT public.grainline_blocked_checkout_refund_claim_resume($1,1,$2,$3,650) AS claim", [f.eventId, f.sessionId, created.order_id])).rows[0].claim;
        const first = await claim();
        assert.equal(first.action, "claimed");
        // The writer deliberately detaches blocked orders. Even a verified
        // paid session cannot recover private details or the reason.
        for (const hidden of [page, await render()]) {
          assert.match(hidden, /receipt is unavailable right now/);
          assert.match(hidden, /Please don’t pay again/);
          assert.doesNotMatch(hidden, /Thanks for buying|cents-|href="\/cart"|Blocked Pair|Refund processing/);
        }
        assert.equal(await existing(), "retry");
        const second = await claim();
        assert.equal(second.action, "replay");
        assert.equal(first.claimId, second.claimId);
      }
      const orderId = created.order_id;
      const items = await owner.query('SELECT "listingId", quantity FROM "OrderItem" WHERE "orderId"=$1 ORDER BY quantity DESC', [orderId]);
      const expected = [{ listingId: f.listingId, quantity }];
      if (extraLine) expected.push({ listingId: extraLine.listingId, quantity: 1 });
      assert.deepEqual(items.rows, expected);
      const parcels = await owner.query(`SELECT p.id, i."listingId", p.unit FROM public."OrderPackage" p
        JOIN public."OrderItem" i ON i.id=p."itemId" AND i."orderId"=p."orderId"
        WHERE p."orderId"=$1 ORDER BY p."itemId",p.unit`, [orderId]);
      if (blocked) assert.equal(parcels.rowCount, 0);
      else {
        assert.equal(await ownerCartQuantity(f.buyerId), 2);
        const secondOrderId = await proveSecondShop({
          owner, pay, prisma, first: { ...f, shop: seller }, second, group, firstOrderId: orderId,
        });
        assert.deepEqual((await edit.query('SELECT id, quantity FROM "CartItem" WHERE "cartId"=$1', [f.buyerId])).rows,
          [{ id: line, quantity: 1 }]);
        const order = await owner.query('SELECT "shippingAmountCents","chargedTotalCents" FROM "Order" WHERE id=$1', [orderId]);
        assert.deepEqual(order.rows, [{ shippingAmountCents: 14525, chargedTotalCents: 16075 }]);
        assert.equal(parcels.rowCount, 3);
        for (const item of expected) {
          assert.deepEqual(parcels.rows.filter(p => p.listingId === item.listingId).map(p => p.unit),
            Array.from({ length: item.quantity }, (_, i) => i + 1));
        }
        for (const [index, parcel] of parcels.rows.entries()) {
          const { result } = (await pay.query("SELECT public.grainline_order_seller_label_preflight($1,$2) AS result",
            [seller.userId, orderId])).rows[0];
          assert.equal(result.outcome, "ready", result.reason);
          assert.equal(result.packageId, parcel.id);
          assert.equal(result.packageSource, "CHECKOUT_SNAPSHOT");
          assert.deepEqual([result.packageWeightGrams, result.packageLengthCm, result.packageWidthCm, result.packageHeightCm],
            parcel.listingId === f.listingId ? [45360, 20, 10, 5] : [900, 20, 14, 5]);
          const shipped = (await pay.query("SELECT public.grainline_order_package_ship($1,$2,$3,'shipped','UPS',$4) AS result",
            [parcel.id, seller.userId, orderId, "PARCEL" + index])).rows[0].result;
          if (index < 2) assert.equal(shipped.outcome, "package_recorded");
          else assert.equal(shipped.newStatus, "SHIPPED");
        }
        assert.equal((await create()).rows[0].outcome, "replayed");
        const retained = await owner.query(`SELECT id, tracking FROM public."OrderPackage"
          WHERE "orderId"=$1 ORDER BY "itemId",unit`, [orderId]);
        assert.deepEqual(retained.rows, parcels.rows.map(({ id }, i) => ({ id, tracking: "PARCEL" + i })));
        // Only the disposable fixture mutates state. Every render uses the app connection.
        try {
          await owner.query('UPDATE "Order" SET "reviewNeeded"=true WHERE id=$1', [orderId]);
          const review = await render();
          assert.match(review, /Order under review/);
          await owner.query(`UPDATE "Order" SET "sellerRefundId"='pending',
            "sellerRefundLockedAt"=CURRENT_TIMESTAMP WHERE id=$1`, [orderId]);
          const held = await render();
          assert.match(held, /Refund processing/);
          // A post-shipment review cannot erase the three real handoffs.
          const shippedHistory = await historyPage();
          // Pair each header and action with its own order regardless of sort order.
          const orderText = id => shippedHistory.split(/<li\b/)
            .filter(part => part.includes("/dashboard/orders/" + id)).join(" ");
          const shippedCard = orderText(orderId);
          assert.match(shippedCard, /Shipped/);
          assert.match(shippedCard, /View order and tracking/);
          assert.doesNotMatch(shippedCard, /Preparing|Ready for pickup/);
          const preparingCard = orderText(secondOrderId);
          assert.match(preparingCard, /Preparing/);
          assert.match(preparingCard, /View details/);
          assert.doesNotMatch(preparingCard, /Shipped|View order and tracking|Ready for pickup/);
          for (const html of [review, held]) {
            assert.match(html, /Original charge/);
            assert.doesNotMatch(html, /Thanks for buying|has been paid|href="\/cart"/);
          }
        } finally {
          await owner.query(`UPDATE "Order" SET "reviewNeeded"=false, "sellerRefundId"=NULL,
            "sellerRefundLockedAt"=NULL WHERE id=$1`, [orderId]);
        }
        console.log("PG17 mixed cart replay, retained per-unit dimensions and three shipment steps passed");
      }
      assert.deepEqual((await edit.query('SELECT quantity FROM "CartItem" WHERE id=$1', [line])).rows, [{ quantity: 3 - quantity }]);
      assert.equal(await ownerCartQuantity(f.buyerId), 3 - quantity);
      assert.equal(await ownerCartQuantity(seller.userId), 0);
      console.log(blocked ? "Blocked checkout and refund claim replay passed" : "Paid checkout and replay passed");
    }
    await proveInterruptedReservations(owner, prisma);
  } finally {
    await prisma?.$disconnect();
    await Promise.allSettled(clients.map(client => client.end()));
  }
}
