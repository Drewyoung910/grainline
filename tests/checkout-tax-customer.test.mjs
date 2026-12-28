import assert from "node:assert/strict";
import { test } from "node:test";
import { createCheckoutTaxCustomer, TAX_ADDRESS_REJECTED_MESSAGE } from "../src/lib/checkoutTaxCustomer.ts";
import { checkoutRouteFixture } from "./helpers/checkout-route-fixture.mjs";

const address = { name: "Ada Buyer", line1: "1 Main St", line2: null, city: "Austin", state: "TX", postalCode: "78701", phone: "555" };
const input = (extra = {}) => ({ buyerId: "user_1", email: "ada@example.test", address, ...extra });

function fakeStripe(fail) {
  const made = new Map(); const calls = [];
  return { calls, made, customers: { create: async (params, options) => {
    calls.push({ params, options });
    if (fail) throw fail;
    if (!made.has(options.idempotencyKey)) made.set(options.idempotencyKey, { id: `cus_${made.size + 1}`, params });
    return made.get(options.idempotencyKey);
  } } };
}

test("Stripe is given the confirmed delivery address, checked at once", async () => {
  const stripe = fakeStripe();
  assert.equal(await createCheckoutTaxCustomer(input(), stripe), "cus_1");
  const { params } = stripe.calls[0];
  assert.deepEqual(params.shipping, { name: "Ada Buyer", address: {
    line1: "1 Main St", city: "Austin", state: "TX", postal_code: "78701", country: "US" } });
  assert.deepEqual(params.tax, { validate_location: "immediately" });
  // A billing address here would compete with the delivery address.
  assert.equal("address" in params, false);
  assert.doesNotMatch(JSON.stringify(params), /555/, "the phone number is not needed for tax");
});

test("one address reuses a customer, and any change gets a new one", async () => {
  const stripe = fakeStripe();
  const first = await createCheckoutTaxCustomer(input(), stripe);
  assert.equal(await createCheckoutTaxCustomer(input(), stripe), first);
  for (const other of [
    input({ address: { ...address, state: "OK", postalCode: "73102", city: "Oklahoma City" } }),
    input({ address: { ...address, line2: "Unit 4" } }),
    input({ buyerId: "user_2" }), input({ email: "new@example.test" }), input({ email: undefined }),
  ]) assert.notEqual(await createCheckoutTaxCustomer(other, stripe), first);
  assert.equal(stripe.made.size, 6);
  for (const { options } of stripe.calls) assert.doesNotMatch(options.idempotencyKey, /Main|ada|user_/i);
});

test("an address Stripe cannot place is refused, and other failures are not hidden", async () => {
  assert.equal(await createCheckoutTaxCustomer(input(), fakeStripe(Object.assign(new Error("x"), { code: "customer_tax_location_invalid" }))), null);
  await assert.rejects(createCheckoutTaxCustomer(input(), fakeStripe(new Error("timeout"))), /timeout/);
});

for (const target of ["checkout-seller", "checkout/single"]) {
  const run = async (options) => {
    const fixture = checkoutRouteFixture(`src/app/api/cart/${target}/route.ts`, options);
    const response = await fixture.post();
    return { state: fixture.state, status: response.status, body: await response.json() };
  };

  test(`${target} taxes the confirmed delivery address, not the card's`, async () => {
    const { state, status } = await run({});
    assert.equal(status, 200);
    assert.deepEqual(JSON.parse(JSON.stringify(state.taxCustomer.shipping.address)),
      { line1: "1 Main", city: "Austin", state: "TX", postal_code: "78701", country: "US" });
    assert.equal(state.sessionParams.customer, "cus_fixture");
    assert.equal(state.sessionParams.automatic_tax.enabled, true);
    for (const field of ["customer_email", "customer_update", "shipping_address_collection"]) {
      assert.equal(field in state.sessionParams, false, `${field} would change the tax address or be refused`);
    }
  });

  test(`${target} holds nothing when Stripe refuses the address or fails`, async () => {
    const refused = await run({ createCustomer: () => { throw Object.assign(new Error("x"), { code: "customer_tax_location_invalid" }); } });
    assert.deepEqual([refused.status, refused.body.code, refused.body.error], [400, "ADDRESS_REJECTED", TAX_ADDRESS_REJECTED_MESSAGE]);
    const down = await run({ createCustomer: () => { throw new Error("Stripe is down"); } });
    assert.equal(down.status, 500);
    assert.doesNotMatch(down.body.error, /Stripe/);
    for (const { state } of [refused, down]) {
      assert.deepEqual([state.lockAcquisitions, state.reservations, state.createCalls], [0, 0, 0]);
    }
  });
}
