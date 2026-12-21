import assert from "node:assert/strict";
import test from "node:test";
import { presentNotificationText } from "../src/lib/notificationText.ts";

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

test("refund notifications describe the recorded event even on a delayed read", () => {
  const samples = [
    ["Payment refunded", "Refund started"],
    ["This payment was refunded because the checkout was no longer eligible to complete.", "We started a refund because checkout could not be completed."],
    ["Your maker issued a refund of 69.28 USD for your order.", "Your maker started a refund of $69.28 for your order."],
    ["Full refund issued", "Full refund approved"],
    ["Partial refund issued", "Partial refund approved"],
    ["A full refund has been issued to your original payment method.", "A full refund was approved for your case."],
    ["A partial refund of $12.25 has been issued to your original payment method.", "A partial refund of $12.25 was approved for your case."],
    ["A partial refund has been issued to your original payment method.", "A partial refund was approved for your case."],
  ];
  for (const [stored, display] of samples) {
    assert.equal(presentNotificationText(stored, "REFUND_ISSUED"), display);
    assert.equal(presentNotificationText(stored, "CASE_MESSAGE"), presentNotificationText(stored));
  }
});

test("checkout and fulfillment notifications describe recorded events without guessing current state", () => {
  const checkout = "Your order from Oak Works is being prepared";
  assert.equal(
    presentNotificationText(checkout, "NEW_ORDER"),
    "Your order from Oak Works was confirmed.",
  );
  assert.equal(presentNotificationText(checkout, "NEW_MESSAGE"), checkout);
  assert.equal(
    presentNotificationText("Bea purchased Your order is being prepared", "NEW_ORDER"),
    "Bea purchased Your order is being prepared",
  );

  assert.equal(
    presentNotificationText("Ready for pickup!", "ORDER_SHIPPED"),
    "Order marked ready for pickup",
  );
  assert.equal(
    presentNotificationText("Your order is ready for pickup.", "ORDER_SHIPPED"),
    "Message your maker to arrange a pickup time.",
  );
  assert.equal(
    presentNotificationText("Your piece is on its way!", "ORDER_SHIPPED"),
    "Order marked as shipped",
  );
  assert.equal(
    presentNotificationText("Your order has been shipped", "ORDER_SHIPPED"),
    "Check your order for shipping updates.",
  );
  assert.equal(
    presentNotificationText("View your order to track each package.", "ORDER_SHIPPED"),
    "Check your order for package tracking.",
  );
  assert.equal(
    presentNotificationText("Shipped via UPS", "ORDER_SHIPPED"),
    "Carrier: UPS",
  );
  assert.equal(
    presentNotificationText("Ready for pickup!", "NEW_MESSAGE"),
    "Ready for pickup!",
  );
});
