import assert from "node:assert/strict";
import test from "node:test";

const {
  CHECKOUT_TRANSFER_RETRY_DELAYS_MS,
  resolveCheckoutPaymentIntentRefs,
} = await import("../src/lib/checkoutPaymentIntentRefs.ts");

test("checkout payment refs return an already-visible destination transfer", async () => {
  let retrieveCount = 0;
  const result = await resolveCheckoutPaymentIntentRefs({
    payment_intent: {
      id: "pi_exact",
      latest_charge: {
        id: "ch_exact",
        application_fee: null,
        transfer: "tr_exact",
      },
    },
  }, {
    retrievePaymentIntent: async () => {
      retrieveCount += 1;
      throw new Error("provider retry must not run");
    },
    retrieveCharge: async () => {
      throw new Error("expanded Charge must not be re-retrieved");
    },
  });

  assert.deepEqual(result, {
    paymentIntentId: "pi_exact",
    stripeChargeId: "ch_exact",
    stripeApplicationFeeId: null,
    stripeTransferId: "tr_exact",
  });
  assert.equal(retrieveCount, 0);
});

test("checkout payment refs recover a destination transfer within the bounded consistency window", async () => {
  const waits = [];
  const expands = [];
  let retrieveCount = 0;
  const result = await resolveCheckoutPaymentIntentRefs({
    payment_intent: {
      id: "pi_delayed",
      latest_charge: { id: "ch_delayed", transfer: null },
    },
  }, {
    retryDelaysMs: [0, 7, 11],
    wait: async (milliseconds) => waits.push(milliseconds),
    retrievePaymentIntent: async (paymentIntentId, params) => {
      assert.equal(paymentIntentId, "pi_delayed");
      expands.push(params.expand);
      retrieveCount += 1;
      return {
        id: "pi_delayed",
        latest_charge: {
          id: "ch_delayed",
          application_fee: "fee_delayed",
          transfer: retrieveCount < 3 ? null : { id: "tr_delayed" },
        },
      };
    },
    retrieveCharge: async () => {
      throw new Error("expanded Charge must not be re-retrieved");
    },
  });

  assert.equal(retrieveCount, 3);
  assert.deepEqual(waits, [7, 11]);
  assert.deepEqual(expands, [
    ["latest_charge.transfer"],
    ["latest_charge.transfer"],
    ["latest_charge.transfer"],
  ]);
  assert.deepEqual(result, {
    paymentIntentId: "pi_delayed",
    stripeChargeId: "ch_delayed",
    stripeApplicationFeeId: "fee_delayed",
    stripeTransferId: "tr_delayed",
  });
});

test("checkout payment refs remain transfer-null after the bounded window", async () => {
  let retrieveCount = 0;
  const result = await resolveCheckoutPaymentIntentRefs({
    payment_intent: "pi_missing_transfer",
  }, {
    retryDelaysMs: [0, 1],
    wait: async () => {},
    retrievePaymentIntent: async () => {
      retrieveCount += 1;
      return {
        id: "pi_missing_transfer",
        latest_charge: "ch_missing_transfer",
      };
    },
    retrieveCharge: async (chargeId, params) => {
      assert.equal(chargeId, "ch_missing_transfer");
      assert.deepEqual(params.expand, ["transfer"]);
      return { id: chargeId, transfer: null };
    },
  });

  assert.equal(retrieveCount, 2);
  assert.deepEqual(result, {
    paymentIntentId: "pi_missing_transfer",
    stripeChargeId: "ch_missing_transfer",
    stripeApplicationFeeId: null,
    stripeTransferId: null,
  });
});

test("checkout transfer retry defaults stay short and bounded", () => {
  assert.deepEqual(CHECKOUT_TRANSFER_RETRY_DELAYS_MS, [0, 250, 750, 1_500]);
  assert.ok(CHECKOUT_TRANSFER_RETRY_DELAYS_MS.reduce((sum, value) => sum + value, 0) <= 3_000);
});

test("checkout transfer retries reject unbounded delay schedules", async () => {
  await assert.rejects(
    resolveCheckoutPaymentIntentRefs({ payment_intent: "pi_invalid" }, {
      retryDelaysMs: [6_000],
      retrievePaymentIntent: async () => ({}),
      retrieveCharge: async () => ({}),
    }),
    /retry delays are invalid/,
  );
});

const charge = { id: "ch_expected", payment_intent: "pi_expected", transfer: "tr_expected" };
for (const [caseName, intent, readCharge] of [
  ["different intent", { id: "pi_other", latest_charge: { ...charge, payment_intent: "pi_other" } }],
  ["unidentified intent", { latest_charge: charge }],
  ["charge lookup switched IDs", { id: "pi_expected", latest_charge: "ch_other" }, charge],
  ["charge belongs to a different intent", { id: "pi_expected", latest_charge: { ...charge, payment_intent: "pi_other" } }],
  ["transfer points to another charge", { id: "pi_expected", latest_charge: {
    ...charge, transfer: { id: "tr_expected", source_transaction: "ch_other" },
  } }],
]) {
  test("inconsistent checkout evidence remains retryable — " + caseName, async () => {
    await assert.rejects(resolveCheckoutPaymentIntentRefs({ payment_intent: "pi_expected" }, {
      retryDelaysMs: [0],
      retrievePaymentIntent: async () => intent,
      retrieveCharge: async () => readCharge,
    }), /Checkout payment reference mismatch/);
  });
}

test("a transfer retry cannot switch the previously observed charge", async () => {
  await assert.rejects(resolveCheckoutPaymentIntentRefs({
    payment_intent: { id: "pi_expected", latest_charge: { id: "ch_first", transfer: null } },
  }, {
    retryDelaysMs: [0],
    retrievePaymentIntent: async () => ({ id: "pi_expected", latest_charge: charge }),
    retrieveCharge: async () => charge,
  }), /Checkout payment reference mismatch/);
});

test("string and expanded references can identify the same payment", async () => {
  const result = await resolveCheckoutPaymentIntentRefs({ payment_intent: "pi_expected" }, {
    retrievePaymentIntent: async () => ({ id: "pi_expected", latest_charge: "ch_expected" }),
    retrieveCharge: async () => ({ ...charge, payment_intent: { id: "pi_expected" },
      transfer: { id: "tr_expected", source_transaction: { id: "ch_expected" } } }),
  });
  assert.equal(result.stripeTransferId, "tr_expected");
});
