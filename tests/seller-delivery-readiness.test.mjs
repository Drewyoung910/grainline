import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { checkoutShippingOrigin, safeSellerShippingCents } from "../src/lib/shippingQuoteState.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { workshopAttentionRows, workshopShopStatus } from "../src/lib/workshopQueue.ts";

test("delivery reads are owner-bound, bounded and distinguish unavailable from false", async () => {
  let rows = [];
  const { sellerOwnerDeliveryState } = loadWithStubs("src/lib/sellerDeliveryReadiness.ts", {
    "@/lib/dbUserContext": { withDbUserContext: (actor, run) => {
      assert.equal(actor, "owner");
      return run({ $queryRaw: (sql, ...values) => {
        assert.match(sql.join("?"), /grainline_seller_owner_delivery_state/);
        assert.deepEqual(values, ["seller"]);
        return rows;
      } });
    } },
  });
  const read = () => sellerOwnerDeliveryState("seller", "owner");
  assert.equal(await read(), null);
  const state = { deliveryReady: false, hasListing: true, hasPublicStock: false };
  rows = [state];
  assert.deepEqual(await read(), state);
  for (rows of [[state, state], [{ ...state, deliveryReady: null }], [{ ...state, hasPublicStock: true, hasListing: false }]]) {
    await assert.rejects(read(), /Invalid owner delivery/);
  }
});

test("the final wizard keeps the Workshop accessible and never presents a draft as live", () => {
  const { default: Wizard } = loadWithStubs("src/app/dashboard/onboarding/OnboardingWizard.tsx", {
    "next/link": { default: "a" },
    "@/components/icons": { Store: "span", ChevronRight: "span" },
  });
  for (const chargesEnabled of [true, false]) {
    for (const listingCount of [1, 0]) {
      for (const deliveryReady of [true, false]) {
        const html = renderToStaticMarkup(React.createElement(Wizard, {
          initialStep: 5, hasStripeAccount: true, chargesEnabled, listingCount, deliveryReady,
          latestListing: listingCount ? { id: "piece", title: "Box", status: "DRAFT" } : null,
        }));
        const enabled = chargesEnabled && listingCount === 1 && deliveryReady;
        const button = html.match(/<button[^>]*>Finish setup/);
        assert.ok(button, "finish control present");
        assert.equal(button[0].includes("disabled"), !enabled);
        assert.equal(html.includes('href="/dashboard"'), !enabled);
        assert.match(html, /href="\/dashboard\/seller\?section=shipping"/);
        assert.doesNotMatch(html, /Your shop is ready/);
        if (listingCount) assert.match(html, /href="\/dashboard\/listings\/piece\/edit"/);
      }
    }
  }
});

test("checkout preserves the legacy origin default and flat rate limits", () => {
  const address = { shipFromLine1: "1 Example", shipFromCity: "Austin", shipFromState: "TX",
    shipFromPostal: "78701", shipFromCountry: null };
  assert.equal(checkoutShippingOrigin(address).country, "US");
  for (const key of Object.keys(address)) {
    assert.equal(checkoutShippingOrigin({ ...address, [key]: " \t " }), null);
  }
  for (const price of [-1, 2.5, 500001, 500000]) {
    assert.equal(safeSellerShippingCents(price), price === 500000 ? price : null);
  }
});

test("the Workshop flags a missing delivery option but not an unknown one", () => {
  const base = {
    ordersToShip: 0, ordersToShipCapped: false, orderNames: [], unreadMessages: 0,
    underReview: 0, underReviewTitle: null, rejected: 0, lowStock: [],
    chargesEnabled: true, liveListingCount: 2,
  };
  assert.ok(workshopAttentionRows({ ...base, deliveryReady: false }).some((row) => row.key === "delivery"));
  assert.ok(!workshopAttentionRows({ ...base, deliveryReady: null }).some((row) => row.key === "delivery"));
  const status = { vacationMode: false, chargesEnabled: true, acceptingNewOrders: true, liveListingCount: 2 };
  assert.deepEqual(workshopShopStatus({ ...status, deliveryReady: false }), { label: "Check delivery settings", open: false });
  assert.equal(workshopShopStatus({ ...status, hasPublicStock: false, deliveryReady: true }).open, false);
  assert.equal(workshopShopStatus({ ...status, vacationMode: true, deliveryReady: true }).label, "On vacation");
  // A failed read is neither open nor closed.
  assert.deepEqual(workshopShopStatus({ ...status, deliveryReady: null }), { label: "Status unavailable", open: false, unknown: true });
});

test("a setup banner or an unknown payment state never suggests publishing", () => {
  const draft = { ordersToShip: 0, ordersToShipCapped: false, orderNames: [], unreadMessages: 0,
    underReview: 0, rejected: 0, lowStock: [], liveListingCount: 0, unpublishedCount: 1 };
  for (const chargesEnabled of [null, undefined, false, true]) {
    const rows = workshopAttentionRows({ ...draft, chargesEnabled });
    assert.equal(rows.some(row => row.key === "nothing-live"), chargesEnabled === true);
    assert.equal(rows.some(row => row.key === "payouts"), chargesEnabled === false);
  }
});
