import assert from "node:assert/strict";
import test from "node:test";
import * as zod from "zod";
import * as addressFields from "../src/lib/addressFields.ts";
import { addressFieldFits, addressLimits } from "../src/lib/checkoutAddress.ts";
import * as httpStatus from "../src/lib/httpStatus.ts";
import * as money from "../src/lib/money.ts";
import * as orderTotals from "../src/lib/orderTotals.ts";
import * as privateResponse from "../src/lib/privateResponse.ts";
import * as renderedAccount from "../src/lib/renderedAccountPrecondition.ts";
import * as requestBody from "../src/lib/requestBody.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import { US_STATES } from "../src/lib/usStates.ts";
import { checkoutRouteFixture } from "./helpers/checkout-route-fixture.mjs";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const address = { name: "Buyer", line1: "1 Main", city: "Austin", state: "TX", postalCode: "78701" };
// NFKC expands the fraction to three characters. The last character matters.
const apartment = (length) => "½" + "x".repeat(length - 9) + " Apt 4B9";

function accountFixture(viewer = "clerk", signedIn = "clerk") {
  const headers = viewer === null ? {} : { [renderedAccount.RENDERED_ACCOUNT_HEADER]: viewer };
  let lookups = 0;
  const writes = [];
  const { GET, PUT } = loadWithStubs("src/app/api/account/shipping-address/route.ts", {
    zod,
    "@/lib/renderedAccountPrecondition": renderedAccount,
    "@/lib/addressFields": addressFields,
    "@/lib/httpStatus": httpStatus,
    "@/lib/requestBody": requestBody,
    "@/lib/privateResponse": privateResponse,
    "@clerk/nextjs/server": { auth: async () => ({ userId: signedIn }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => {
      lookups++;
      return { id: "buyer", shippingState: writes.at(-1)?.state };
    } },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/userOwnerPrivateAccess": {
      updateUserOwnerShippingAddress: async (_, input) => { writes.push(input); return true; },
    },
  });
  return {
    writes,
    lookups: () => lookups,
    get: () => GET(new Request("https://example.test/address", { headers })),
    put: (input) => PUT(new Request("https://example.test/address", {
      method: "PUT", headers, body: JSON.stringify(input),
    })),
  };
}

for (const [who, viewer, current, status] of [
  ["previous checkout", "previous", "clerk", 409],
  ["older tab", null, "clerk", 409],
  ["unknown viewer", "", "clerk", 409],
  ["signed out", "clerk", null, 401],
]) {
  test("saved address reads and saves wait for a matching account · " + who, async () => {
    const account = accountFixture(viewer, current);
    for (const response of [await account.get(), await account.put(address)]) {
      assert.equal(response.status, status);
      assert.match(response.headers.get("cache-control"), /no-store/);
      assert.deepEqual(Object.keys(await response.json()), ["error"]);
    }
    assert.equal(account.lookups(), 0);
    assert.deepEqual(account.writes, []);
  });
}

test("account saves every supported state code and reads it back in uppercase", async () => {
  const account = accountFixture();
  for (const { code } of US_STATES) {
    for (const state of [code, ` ${code.toLowerCase()} `]) {
      assert.equal((await account.put({ ...address, state })).status, 200, state);
      assert.equal(account.writes.at(-1).state, code);
      const saved = await account.get();
      const data = await saved.json();
      assert.equal(data.accountConfirmed, true);
      assert.equal(data.state, code);
    }
  }
});

test("a longer state cannot replace a saved address with its first two letters", async () => {
  const account = accountFixture();
  assert.equal((await account.put(address)).status, 200);
  for (const state of ["New York", "Missouri", "Arizona", "Maine", "TX extra", "ﬂX", "ZZ"]) {
    const response = await account.put({ ...address, state });
    assert.equal(response.status, 400, state);
    assert.ok((await response.json()).details.some(issue => issue.path[0] === "state"));
  }
  assert.equal(account.writes.length, 1);
  const saved = await account.get();
  assert.equal((await saved.json()).state, "TX");
});

const { renderOrderConfirmedBuyerEmail } = loadWithStubs("src/lib/email.ts", {
  "@/lib/money": money,
  "@/lib/orderNumber": loadWithStubs("src/lib/orderNumber.ts"),
  "@/lib/orderTotals": orderTotals,
  "@/lib/sanitize": sanitize,
  "@/lib/emailBaseUrl": { EMAIL_APP_URL: "https://example.test" },
  "@/lib/env": { requiredProductionEnv: () => "" },
  "@/lib/emailSuppression": { normalizeEmailAddress: (value) => value },
});

test("shipping address limits match raw and normalized lengths", () => {
  assert.deepEqual(addressLimits, { name: 100, line1: 200, line2: 200, city: 100, phone: 20 });
  assert.equal(addressFieldFits(apartment(198), 200), true);
  assert.equal(addressFieldFits(apartment(199), 200), false);
  assert.equal(addressFieldFits("e\u0301".repeat(101), 200), false);
  const normalized = addressFields.normalizeCheckoutShippingAddress({ ...address, line2: apartment(198) });
  assert.equal(normalized.line2, apartment(198).normalize("NFKC"));
  assert.equal(normalized.line2.length, 200);
});

for (const target of ["account", "checkout-seller", "checkout/single"]) {
  test(`${target} refuses address overflow before saving or preparing payment`, async () => {
    const f = target === "account" ? accountFixture() : checkoutRouteFixture(`src/app/api/cart/${target}/route.ts`);
    for (const key of ["line2", "line1", "name", "city", "phone"]) {
      const limit = addressLimits[key];
      for (const value of [apartment(limit - 1), apartment(limit), "x".repeat(limit + 1)]) {
        const shippingAddress = { ...address, [key]: value };
        const response = f.put ? await f.put(shippingAddress) : await f.post({ shippingAddress });
        assert.equal(response.status, 400, key);
        const { details } = await response.json();
        assert.ok(details.some(issue => issue.path.at(-1) === key), key);
      }
    }
    if (f.put) assert.deepEqual(f.writes, []);
    else {
      assert.equal(f.state.lockReads, 0);
      assert.equal(f.state.reservations, 0);
      assert.equal(f.state.createCalls, 0);
    }
  });
}

test("a fitting apartment survives account save, both checkout paths and the buyer receipt", async () => {
  const account = accountFixture();
  const shippingAddress = { ...address, line2: apartment(198), phone: null };
  const expected = shippingAddress.line2.normalize("NFKC");
  assert.equal((await account.put(shippingAddress)).status, 200);
  assert.equal(account.writes[0].line2, expected);
  for (const target of ["checkout-seller", "checkout/single"]) {
    const f = checkoutRouteFixture(`src/app/api/cart/${target}/route.ts`);
    assert.equal((await f.post({ shippingAddress })).status, 200);
    const m = f.state.metadata;
    assert.equal(m.quotedToLine2, expected);
    const { html } = renderOrderConfirmedBuyerEmail({
      order: {
        id: "order", itemsSubtotalCents: 5000, shippingAmountCents: 500, taxAmountCents: 0,
        shipToName: m.quotedToName, shipToLine1: m.quotedToLine1, shipToLine2: m.quotedToLine2,
        shipToCity: m.quotedToCity, shipToState: m.quotedToState, shipToPostalCode: m.quotedToPostalCode,
      },
      buyer: { email: "buyer@example.test" }, seller: { displayName: "Shop" },
      items: [{ title: "Bench", quantity: 1, priceCents: 5000 }],
    });
    assert.ok(html.includes(`Buyer, 1 Main, ${expected}, Austin, TX 78701`));
  }
});
