import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as queryParams from "../src/lib/queryParams.ts";
import { presentNotification, presentNotificationText } from "../src/lib/notificationText.ts";

test("database money wording renders like the rest of the site", () => {
  assert.equal(
    presentNotificationText("Your maker issued a refund of 69.28 USD for your order."),
    "Your maker issued a refund of $69.28 for your order.",
  );
  assert.equal(presentNotificationText("Refund 1234.50 USD issued"), "Refund $1,234.50 issued");
  assert.equal(presentNotificationText("Paid 10.00 CAD"), "Paid CA$10.00");
});

test("text without a coded amount is unchanged", () => {
  for (const text of ["A partial refund of $5.00 has been issued.", "Order 12.5 USD", "USD only", "v1.20 USDT"]) {
    assert.equal(presentNotificationText(text), text);
  }
});

test("formatted amounts are handled as a whole and partial numbers never become money", () => {
  assert.equal(presentNotificationText("Refund 1,250.00 USD and 1,002,005.50 CAD"), "Refund $1,250.00 and CA$1,002,005.50");
  for (const text of ["$1,250.00 USD", "1,25.00 USD", "01.23.45 USD", "1,250.00 USDT", "1234567890123.00 USD"]) {
    assert.equal(presentNotificationText(text), text);
  }
});

test("notification filters send only recognized values to the owner's page query", async () => {
  const calls = [];
  const read = async (userId, params) => {
    calls.push({ userId, ...params });
    return { notifications: [], page: 1, totalPages: 1, unreadCount: 0 };
  };
  const Page = loadWithStubs("src/app/dashboard/notifications/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "fixture" }) },
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: "owner" }) },
    "@/lib/notificationOwnerAccess": { ownerNotificationFilteredPageData: read, ownerNotificationPageData: read },
    "@/lib/queryParams": queryParams,
  }).default;
  for (const filter of ["constructor", "toString", "__proto__", ["unread", "orders"], "all", "orders"]) {
    await Page({ searchParams: Promise.resolve({ filter, page: "2" }) });
    assert.deepEqual(calls.splice(0), [{
      userId: "owner", requestedPage: 2, pageSize: 20,
      ...(filter === "orders" ? { filter: "ORDERS" } : {}),
    }]);
  }
});

test("legacy refund notifications retain the reason and amount without implying settlement", () => {
  for (const [title, body, expected] of [
    ["Refund from maker", "Your maker issued a refund of 69.28 USD for your order.", "$69.28"],
    ["Payment refunded", "This payment was refunded because the checkout was no longer eligible to complete.", "checkout"],
    ["Partial refund issued", "A partial refund of $19.99 has been issued to your original payment method.", "$19.99"],
    ["Partial refund issued", "A partial refund has been issued to your original payment method.", "partial"],
    ["Full refund issued", "A full refund has been issued to your original payment method.", "full"],
  ]) {
    const row = Object.freeze({ type: "REFUND_ISSUED", title, body });
    const shown = presentNotification(row);
    assert.ok(shown.body.toLowerCase().includes(expected));
    assert.doesNotMatch(shown.title + shown.body, /issued|refunded|original payment method/i);
    assert.match(shown.body, /order/);
    assert.deepEqual(presentNotification({ ...row, type: "MESSAGE" }), {
      title, body: presentNotificationText(body),
    });
  }
});

test("a newer refund message or a manual review notice is not overwritten", () => {
  for (const title of ["Refund submitted", "Refund needs review"]) {
    const body = "Please contact support to check the status.";
    assert.deepEqual(presentNotification({ type: "REFUND_ISSUED", title, body }), { title, body });
  }
});
