import * as concurrency from "../src/lib/concurrency.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as policy from "../src/lib/checkoutStockReservationRepairState.ts";
import * as expiryState from "../src/lib/checkoutSessionExpiryState.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";

const { checkoutSessionMetadataReferencesListing } = expiryState;

function source(path) {
  return fs.readFileSync(path, "utf8");
}

describe("checkout session expiry hardening", () => {
  it("matches listing references from direct and reserved-stock session metadata", () => {
    assert.equal(
      checkoutSessionMetadataReferencesListing({ listingId: "listing_1" }, "listing_1"),
      true,
    );
    assert.equal(
      checkoutSessionMetadataReferencesListing({ reservedStock: "listing_1:2,listing_2:1" }, "listing_2"),
      true,
    );
    assert.equal(
      checkoutSessionMetadataReferencesListing({ reservedStock: "listing_10:2" }, "listing_1"),
      false,
    );
    assert.equal(checkoutSessionMetadataReferencesListing(null, "listing_1"), false);
  });

  it("expires seller checkout sessions when vacation mode is enabled", () => {
    const route = source("src/app/api/seller/vacation/route.ts");

    assert.match(route, /expireOpenCheckoutSessionsForSeller/);
    assert.match(route, /if \(vacationMode\)/);
    assert.match(route, /source: "seller_vacation"/);
  });

  it("expires seller checkout sessions when the profile stops accepting new orders", () => {
    const profile = source("src/app/dashboard/profile/page.tsx");

    assert.match(profile, /if \(!acceptingNewOrders\)/);
    assert.doesNotMatch(profile, /if \(!acceptingNewOrders && !duplicateDisplayName\)/);
    assert.match(profile, /after\(\(\) =>\s*expireOpenCheckoutSessionsForSeller\(\{/);
    assert.match(profile, /sellerId: seller\.id/);
    assert.match(profile, /source: "seller_profile_accepting_orders_disabled"/);
  });

  it("expires listing checkout sessions when an active listing leaves public availability", () => {
    const shopActions = source("src/app/seller/[id]/shop/actions.ts");
    const dashboard = source("src/app/dashboard/listings/actions.ts");
    const editPage = source("src/app/dashboard/listings/[id]/edit/page.tsx");

    assert.match(shopActions, /source,\s*\}\),/);
    assert.match(shopActions, /"listing_hide"/);
    assert.match(shopActions, /"listing_mark_sold"/);
    assert.match(shopActions, /"listing_delete_archive"/);
    assert.match(shopActions, /"listing_delete_hard"/);
    assert.match(shopActions, /"listing_ai_hold"/);

    assert.match(dashboard, /expireOpenCheckoutSessionsForListing/);
    assert.match(dashboard, /"listing_hide"/);
    assert.match(dashboard, /"listing_mark_sold"/);
    assert.match(dashboard, /"listing_delete_archive"/);
    assert.match(dashboard, /"listing_delete_hard"/);

    assert.match(editPage, /"listing_edit_ai_hold"/);
    assert.match(editPage, /"listing_edit_seller_disconnected"/);
    assert.match(editPage, /"listing_edit_ai_error"/);
  });

  it("keeps the Stripe webhook as the final state revalidation backstop", () => {
    const webhookState = source("src/lib/stripeWebhookState.ts");
    const expiry = source("src/lib/checkoutSessionExpiry.ts");

    assert.match(webhookState, /Seller entered vacation mode before payment completion/);
    assert.match(webhookState, /Seller stopped accepting new orders before payment completion/);
    assert.match(webhookState, /Listing was no longer active before payment completion/);
    assert.match(expiry, /restoreSellerExpiredCheckoutStockOnce/);
    assert.match(expiry, /sellerProfileId/);
    assert.match(expiry, /checkout_session_restore/);
  });
});

const example = {
  id: "cs_test_example", status: "open", payment_status: "unpaid", mode: "payment", livemode: false,
  metadata: { buyerId: "buyer", sellerId: "seller", listingId: "listing", checkoutReservationId: "reservation" },
};
const expired = { ...example, status: "expired" };
const scope = { sellerId: "seller", buyerId: "buyer", listingId: "listing", source: "test" };
function sweeps({ list = async () => ({ data: [example], has_more: false }), reply = expired, failRestore = false, transition = "restored" } = {}) {
  const calls = { expired: [], restored: [], reports: [] };
  const restore = async input => {
    if (failRestore) throw Error("database unavailable");
    calls.restored.push(input.sessionId);
    return transition;
  };
  const api = loadWithStubs("src/lib/checkoutSessionExpiry.ts", {
    "@sentry/nextjs": { captureMessage: (_, ctx) => calls.reports.push(ctx.tags.source) },
    "@/lib/stripe": { stripe: { checkout: { sessions: {
      list, expire: async id => { calls.expired.push(id); return reply; },
    } } } },
    "@/lib/checkoutSessionExpiryState": expiryState,
    "@/lib/checkoutStockReservationRepairState": policy,
    "@/lib/concurrency": concurrency,
    "@/lib/checkoutStockRestore": {
      restoreBuyerExpiredCheckoutStockOnce: restore,
      restoreSellerExpiredCheckoutStockOnce: restore,
    },
  });
  return { api, calls };
}

for (const kind of ["Buyer", "Seller", "Listing"]) {
  const sweep = `expireOpenCheckoutSessionsFor${kind}`;
  it(`${kind} cleanup needs a matching expired unpaid session`, async () => {
    for (const reply of [
      { ...expired, payment_status: "paid" }, { ...expired, payment_status: null },
      { ...expired, mode: "subscription" }, { ...expired, livemode: true },
      { ...expired, id: "cs_test_other" }, { ...expired, status: "complete" }, example, null,
      ...["buyerId", "sellerId", "checkoutReservationId"].map(key =>
        ({ ...expired, metadata: { ...expired.metadata, [key]: "other" } })),
    ]) {
      const { api, calls } = sweeps({ reply });
      const result = await api[sweep](scope);
      assert.deepEqual(calls.expired, [example.id]);
      assert.deepEqual(calls.restored, []);
      assert.deepEqual(result, { checked: 1, expired: 0, failed: 1 });
    }
    const { api, calls } = sweeps();
    assert.deepEqual(await api[sweep](scope), { checked: 1, expired: 1, failed: 0 });
    assert.deepEqual(calls.restored, [example.id]);
  });

  it(`${kind} cleanup reports failed scans, incomplete pages and failed restoration`, async () => {
    for (const list of [
      async () => { throw Error("offline"); },
      async () => ({ data: [], has_more: true }),
      async () => ({ data: [] }),
      async () => ({ data: [example], has_more: true }),
      async () => ({ data: [{ ...example, payment_status: "paid" }], has_more: false }),
    ]) {
      const { api, calls } = sweeps({ list });
      assert.equal((await api[sweep](scope)).failed, 1);
      assert.ok(calls.expired.length <= 1);
      assert.ok(calls.reports.length > 0);
    }
    for (const options of [{ failRestore: true }, { transition: "absent" }, { transition: "retained" }]) {
      const { api } = sweeps(options);
      assert.deepEqual(await api[sweep](scope), { checked: 1, expired: 0, failed: 1 });
    }
  });
}

it("ban repair only records a completed seller sweep after success", async () => {
  for (const failed of [1, 0]) {
    const actions = [];
    const repair = loadWithStubs("src/lib/banSideEffectRepair.ts", {
      "@/lib/adminAuditLogAccess": {
        adminAuditLogBanRepairState: async () => ({ latestSyncAction: "BAN_USER_CLERK_SYNC", checkoutExpired: false }),
        appendAdminAuditLogBanRepairEvent: async (_, input) => actions.push(input.action),
      },
      "@/lib/checkoutSessionExpiry": {
        expireOpenCheckoutSessionsForSeller: async () => ({ checked: 1, expired: 1 - failed, failed }),
      },
      "@/lib/userStaffAccess": {
        userBanRepairTarget: async () => ({ banned: true, sellerProfileId: "seller", stripeAccountId: "acct" }),
      },
    });
    const result = await repair.repairBanUserExternalSideEffects({ originalActionId: "ban", targetId: "seller-user" });
    assert.deepEqual(actions, failed ? [] : ["BAN_USER_CHECKOUT_SESSIONS_EXPIRED"]);
    assert.equal(result.status, failed ? "failed" : "repaired");
  }
});

it("the page cap reports partial coverage even if no target appeared in the first 1,000", async () => {
  let pages = 0;
  const { api, calls } = sweeps({ list: async ({ starting_after }) => {
    assert.equal(starting_after, pages ? `cs_test_${pages}x99` : undefined);
    pages++;
    return {
      data: Array.from({ length: 100 }, (_, i) => ({
        ...example, id: `cs_test_${pages}x${i}`, metadata: { sellerId: "different" },
      })),
      has_more: true,
    };
  } });
  const result = await api.expireOpenCheckoutSessionsForSeller(scope);
  assert.equal(pages, 10);
  assert.deepEqual(calls.expired, []);
  assert.deepEqual(result, { checked: 0, expired: 0, failed: 1 });
});
