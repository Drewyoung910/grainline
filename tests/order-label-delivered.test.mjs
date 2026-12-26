import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import * as context from "../src/lib/dbUserContextState.ts";
import * as length from "../src/lib/textLength.ts";
import * as money from "../src/lib/money.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

test("late postage can commit the real delivery status without another shipment email", async () => {
  const authority = loadWithStubs("src/lib/orderLabelAuthority.ts", {
    "@prisma/client": { Prisma }, "@/lib/dbUserContextState": context,
    "@/lib/textLength": length, "@/lib/money": money,
  });
  const input = {
    actorUserId: "maker", orderId: "order", outcome: "SUCCESS",
    claimId: "order-label-claim:00000000-0000-0000-0000-000000000001",
    claimGeneration: 1, transactionId: "txn", rateObjectId: "rate", carrier: "UPS",
    trackingNumber: "LABEL123", amountCents: 100, currency: "usd", labelUrl: "https://example.test/label",
  };
  const row = {
    ...input, outcome: "recorded", fulfillmentStatus: "DELIVERED", clawbackStatus: "MANUAL_REVIEW",
    clawbackGeneration: 0, labelPurchasedAt: "2026-12-26T12:00:00Z", auditLogId: "label-audit",
    buyerUserId: "buyer", buyerEmail: "buyer@example.test",
  };
  const alerts = [];
  const { finalizeSellerLabelProviderResult } = loadWithStubs("src/lib/orderLabelFinalization.ts", {
    "@/lib/orderLabelAuthority": authority,
    "@/lib/db": { prisma: { $transaction: work => work({ $queryRaw: async () => [{ result: row }] }) } },
    "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { ORDER_FULFILLMENT: "order_fulfillment" } },
    "@/lib/email": { renderOrderShippedEmail: () => ({}) },
    "@/lib/emailOutbox": { async enqueueEmailOutboxOnce(email) { alerts.push(email); return { job: null }; } },
  });
  const result = await finalizeSellerLabelProviderResult(input);
  assert.equal(result.fulfillmentStatus, "DELIVERED");
  assert.equal(result.clawbackStatus, "MANUAL_REVIEW");
  assert.equal(alerts.length, 0);
  row.fulfillmentStatus = "SHIPPED";
  await finalizeSellerLabelProviderResult(input);
  assert.equal(alerts.length, 1);
  row.fulfillmentStatus = "READY_FOR_PICKUP";
  await assert.rejects(finalizeSellerLabelProviderResult(input), /fulfillment status is invalid/);
});
