import assert from "node:assert/strict";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { registerHooks } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const relative = specifier.slice(2);
      const filePath = path.join(
        process.cwd(),
        "src",
        relative.endsWith(".ts") ? relative : `${relative}.ts`,
      );
      return nextResolve(pathToFileURL(filePath).href, context);
    }
    return nextResolve(specifier, context);
  },
});

const email = await import("../src/lib/email.ts");

describe("names with an ampersand or apostrophe", () => {
  // Shop names reach email as stored: sanitize-html wrote "&" as "&amp;".
  const stored = "O'Brien &amp; Daughters";

  it("keeps them readable in subjects", () => {
    assert.equal(
      email.sellerBroadcastEmailSubject(stored),
      "Update from O'Brien & Daughters on Grainline",
    );
    assert.equal(
      email.renderNewListingFromFollowedMakerEmail({
        to: "a@example.com",
        makerName: stored,
        listingTitle: "Oak &amp; Iron Rack",
        listingPrice: "$10.00",
        listingUrl: "https://example.test/listing/1",
      }).subject,
      "O'Brien & Daughters just posted a new listing on Grainline",
    );
    assert.equal(
      email.renderWelcomeSellerEmail({ seller: { email: "a@example.com" } }).subject,
      "Welcome to Grainline - let's set up your shop",
    );
  });

  it("does not show a literal &amp; in the body", () => {
    const { html } = email.renderBackInStockEmail({
      buyer: { email: "a@example.com" },
      listingTitle: "Oak &amp; Iron Rack",
      listingId: "listing-1",
    });
    assert.match(html, /Oak &amp; Iron Rack/);
    assert.doesNotMatch(html, /&amp;amp;/);
  });
});

const orderTotals = {
  itemsSubtotalCents: 48000,
  shippingAmountCents: 1500,
  taxAmountCents: 3934,
  giftWrapping: false,
  giftWrappingPriceCents: 0,
  currency: "usd",
};

describe("order confirmation address and pickup", () => {
  const order = {
    id: "order-abc123",
    ...orderTotals,
    estimatedDeliveryDate: new Date("2026-12-01T12:00:00Z"),
    shipToName: "Bea Buyer",
    shipToLine1: "1 Main St",
    shipToLine2: "Apt 4B",
    shipToCity: "Round Rock",
    shipToState: "TX",
    shipToPostalCode: "78664",
  };
  const items = [{ title: "Bench", quantity: 1, priceCents: 48000 }];

  it("shows the recipient and apartment, with no comma before the ZIP", () => {
    const { html } = email.renderOrderConfirmedBuyerEmail({
      order,
      buyer: { email: "a@example.com" },
      seller: { displayName: "Shop" },
      items,
    });
    assert.match(html, /Bea Buyer, 1 Main St, Apt 4B, Round Rock, TX 78664/);
  });

  it("does not describe a pickup order as shipping, to the buyer or the maker", () => {
    const buyer = email.renderOrderConfirmedBuyerEmail({
      order,
      buyer: { email: "a@example.com" },
      seller: { displayName: "Shop" },
      items,
      isPickup: true,
    }).html;
    assert.doesNotMatch(buyer, /Shipping to/);
    assert.doesNotMatch(buyer, /Estimated delivery/);
    assert.match(buyer, /Local pickup/);

    const maker = email.renderOrderConfirmedSellerEmail({
      order: { ...order, processingDeadline: new Date("2026-12-01T12:00:00Z") },
      buyer: { name: "Bea" },
      seller: { displayName: "Shop", email: "m@example.com" },
      items,
      isPickup: true,
    }).html;
    assert.doesNotMatch(maker, /Ship by/);
    assert.match(maker, /Ready by/);
    assert.match(maker, /Local pickup/);
  });
});

describe("first sale amount", () => {
  it("shows what the piece sold for, not the buyer's total with tax and shipping", () => {
    const { html } = email.renderFirstSaleCongratsEmail({
      seller: { displayName: "Shop", email: "m@example.com" },
      order: { id: "order-1", ...orderTotals },
    });
    assert.match(html, /\$480\.00/);
    assert.doesNotMatch(html, /\$534\.34/);
  });
});

describe("what buyers are asked to do next", () => {
  it("asks a buyer to confirm delivery, which starts their Case window", () => {
    const { html } = email.renderOrderShippedEmail({
      order: { id: "order-1" },
      buyer: { email: "a@example.com" },
    });
    assert.match(html, /confirm delivery on your order page/);
  });

  it("does not point a pickup buyer at details the order page does not have", () => {
    const { html } = email.renderReadyForPickupEmail({
      order: { id: "order-1" },
      buyer: { email: "a@example.com" },
      seller: { displayName: "Shop" },
    });
    assert.match(html, /Message Shop to arrange a time/);
    assert.doesNotMatch(html, /pickup location/);
  });
});

describe("custom piece ready", () => {
  it("links to the signed-in thread, because the private listing is a 404 when signed out", () => {
    const { html, subject } = email.renderCustomOrderReadyEmail({
      buyer: { email: "a@example.com" },
      sellerName: "Shop",
      listingTitle: "Walnut Desk",
      priceCents: 90000,
      currency: "usd",
      conversationId: "conversation-1",
    });
    assert.match(html, /href="[^"]*\/messages\/conversation-1"/);
    assert.doesNotMatch(html, /\/listing\//);
    assert.match(subject, /Walnut Desk/);
  });
});

describe("plain text and narrow screens", () => {
  it("keeps each table row on one line in the plain-text version", async () => {
    const { htmlToText } = await import("../src/lib/emailText.ts");
    const { html } = email.renderOrderConfirmedBuyerEmail({
      order: { id: "order-1", ...orderTotals },
      buyer: { email: "a@example.com" },
      seller: { displayName: "Shop" },
      items: [{ title: "Bench", quantity: 2, priceCents: 24000 }],
    });
    const text = htmlToText(html);
    assert.match(text, /Bench \| ×2 \| \$480\.00/);
    assert.match(text, /Total \| \$534\.34/);
  });

  it("lets a long unbroken link wrap instead of widening the page", () => {
    const { html } = email.renderSellerBroadcastEmail({
      to: "a@example.com",
      makerName: "Shop",
      message: `https://example.com/${"x".repeat(200)}`,
    });
    assert.match(html, /overflow-wrap:anywhere/);
  });
});

describe("Guild emails", () => {
  it("names the right badge when a Guild Master is approved", () => {
    const { subject, html } = email.renderVerificationApprovedEmail({
      seller: { displayName: "Shop", email: "m@example.com" },
      profileId: "seller-1",
      level: "GUILD_MASTER",
    });
    assert.equal(subject, "You are now a Guild Master!");
    assert.match(html, /Guild Master/);
    assert.doesNotMatch(html, /Guild Member/);
  });

  it("does not blame metrics when staff removed a Guild Master badge", () => {
    const { html } = email.renderGuildMasterRevokedEmail({
      seller: { displayName: "Shop", email: "m@example.com" },
      byStaff: true,
    });
    assert.doesNotMatch(html, /two consecutive monthly reviews/);
    assert.match(html, /Grainline staff/);
  });

  it("still explains metrics when the monthly review removed it", () => {
    const { html } = email.renderGuildMasterRevokedEmail({
      seller: { displayName: "Shop", email: "m@example.com" },
    });
    assert.match(html, /two consecutive monthly reviews/);
  });

  it("names the application that was declined", () => {
    const { subject, html } = email.renderVerificationRejectedEmail({
      seller: { displayName: "Shop", email: "m@example.com" },
      level: "GUILD_MASTER",
    });
    assert.match(subject, /Guild Master/);
    assert.match(html, /Guild Master application/);
  });

  it("tells a reinstated member their badge is back", () => {
    const { subject, html } = email.renderVerificationApprovedEmail({
      seller: { displayName: "Shop", email: "m@example.com" },
      profileId: "seller-1",
      level: "GUILD_MEMBER",
      reinstated: true,
    });
    assert.match(subject, /reinstated/);
    assert.match(html, /reinstated/);
  });
});

describe("refund after a checkout we could not complete", () => {
  it("explains why, for an order the buyer was never told about", () => {
    const { subject, html } = email.renderRefundIssuedEmail({
      refundConfirmed: true,
      buyer: { email: "a@example.com" },
      refundAmountCents: 6170,
      currency: "usd",
      orderId: "order-1",
      checkoutNotCompleted: true,
    });
    assert.match(subject, /could not be completed/);
    assert.match(html, /refunded you in full/);
    assert.doesNotMatch(html, /charged for anything else/);
  });

  it("leaves an ordinary refund alone", () => {
    const { subject } = email.renderRefundIssuedEmail({
      refundConfirmed: true,
      buyer: { email: "a@example.com" },
      refundAmountCents: 6170,
      currency: "usd",
      orderId: "order-1",
    });
    assert.match(subject, /Your refund has been issued/);
  });
});

describe("Case decisions without a settlement status", () => {
  for (const resolution of ["REFUND_FULL", "REFUND_PARTIAL", "DISMISSED"]) {
    it(resolution + " tells both parties the decision without claiming settlement", async () => {
      const notices = [], jobs = [];
      const result = {
        resolution, refundAmountCents: resolution === "DISMISSED" ? null : 6170,
        currency: "usd", orderId: "order", claimId: "claim", caseId: "case",
        buyerUserId: "buyer", sellerUserId: "maker", resolutionMessageId: "message",
      };
      const actions = loadWithStubs("src/lib/caseStaffResolutionFinalization.ts", {
        "@/lib/db": { prisma: { $transaction: run => run({}) } },
        "@/lib/caseReadAuthority": { getVisibleCaseById: () => ({ reason: "OTHER", description: "buyer report" }) },
        "@/lib/caseStaffResolutionAuthority": { finalizeCaseStaffResolution: () => result },
        "@/lib/caseResolutionCopy": await import("../src/lib/caseResolutionCopy.ts"),
        "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { CASE: "case", CASE_MESSAGE: "case_message" } },
        "@/lib/notifications": { createNotificationOrThrow: input => notices.push(input) },
        "@/lib/userEmailDeliveryAccess": { userEmailDeliveryRecipient: (_, { userId }) => ({ email: `${userId}@example.test` }) },
        "@/lib/email": email,
        "@/lib/emailOutbox": { enqueueEmailOutboxOnce: input => { jobs.push(input); return { job: null }; } },
      });
      await actions.finalizeCaseStaffResolutionWithSideEffects("staff", { resolution, caseId: "case" });
      assert.deepEqual(jobs.map(job => job.dedupKey), ["case-resolution:claim", "case-resolution-seller:claim"]);
      assert.deepEqual(notices.map(n => n.userId), ["buyer", "maker"]);
      for (const [index, user] of ["buyer", "maker"].entries()) {
        const job = jobs[index], notice = notices[index];
        assert.equal(job.to, `${user}@example.test`);
        assert.match(job.html, index ? /dashboard\/sales\/order/ : /dashboard\/orders\/order/);
        const copy = [notice.title, notice.body, job.subject, job.html].join(" ");
        assert.doesNotMatch(copy, /refund issued|has been issued|refunded|5–10 business days/i);
        for (const message of [notice.body, job.html]) {
          if (resolution === "DISMISSED") {
            assert.match(message, /dismissed/i);
            assert.doesNotMatch(message, /refund/i);
          } else {
            assert.match(message, resolution === "REFUND_FULL" ? /full refund/i : /partial refund of \$61\.70/i);
            assert.match(message, /approved/i);
          }
        }
      }
    });
  }
});

describe("refund notices follow the evidence at recording time", () => {
  for (const checkout of [false, true]) {
    it((checkout ? "blocked checkout" : "seller refund") + " tells the buyer when completion is unknown", async () => {
      const notices = [], jobs = [];
      const record = async () => ({ refundId: "re_test", orderId: "order", refundAmountCents: 6170, buyerUserId: "buyer" });
      const actions = loadWithStubs("src/lib/orderRefundFinalization.ts", {
        "@/lib/db": { prisma: { $transaction: run => run({}) } },
        "@/lib/orderRefundRecordAuthority": { recordSellerOrderRefund: record, recordBlockedCheckoutOrderRefund: record },
        "@/lib/localRefundEvidence": { localRefundEvidenceEventId: () => "test-event" },
        "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { ORDER_PAYMENT: "order_payment" } },
        "@/lib/notifications": { createNotificationOrThrow: input => notices.push(input) },
        "@/lib/userEmailDeliveryAccess": { userEmailDeliveryRecipient: () => ({ email: "buyer@example.test" }) },
        "@/lib/email": email,
        "@/lib/emailOutbox": { enqueueEmailOutboxOnce: input => { jobs.push(input); return { job: null }; } },
      });
      for (const refundStatus of ["pending", "requires_action", null, "succeeded"]) {
        const finalize = checkout ? actions.finalizeBlockedCheckoutOrderRefund : actions.finalizeSellerOrderRefund;
        await finalize({ actorUserId: "maker", orderId: "order", claim: { currency: "usd" }, evidence: { refundStatus } });
        const job = jobs.pop(), notice = notices.pop();
        const copy = [notice.title, notice.body, job.html, job.subject].join(" ");
        assert.match(job.html, /\$61\.70/);
        assert.equal(job.dedupKey, "refund-issued:test-event");
        if (checkout) assert.match(job.subject, /could not be completed/);
        if (refundStatus === "succeeded") assert.match(copy, /issued|refunded you in full/i);
        else {
          assert.match(notice.title, /refund/i);
          assert.match(notice.body, /awaiting confirmation/i);
          assert.match(job.html, /awaiting confirmation/i);
          assert.doesNotMatch(copy, /issued|refunded|5–10 business days/i);
        }
      }
    });
  }
});

describe("buyer shipment tracking", () => {
  for (const label of [false, true]) {
    it((label ? "purchased" : "manual") + " postage sends only the final shipment email and keeps tracking on the order", async () => {
      const events = [], jobs = [], notices = [];
      const purchase = {
        orderId: "order-1", claimId: "order-label-claim:311bdd68-3e39-4474-8d23-485d4387db6b",
        claimGeneration: 1, transactionId: "transaction", rateObjectId: "rate", amountCents: 6100, currency: "usd",
      };
      const shipment = { ...purchase, carrier: "UPS", trackingNumber: "FINAL123", action: "shipped",
        buyerUserId: "buyer", buyerEmail: "buyer@example.com", auditLogId: "audit",
        trackingCarrier: "UPS", previousStatus: "PENDING", newStatus: "SHIPPED", labelPurchasedAt: "2026-12-12",
        clawbackGeneration: 0, clawbackStatus: "NOT_REQUIRED" };
      let result;
      const tx = { $queryRaw: async () => [{ result }] };
      const port = {
        "@prisma/client": { Prisma: { sql: () => ({}) } },
        "@/lib/dbUserContextState": { normalizeDbUserContextUserId: id => id },
        "@/lib/money": await import("../src/lib/money.ts"),
        "@/lib/textLength": await import("../src/lib/textLength.ts"),
      };
      const services = {
        "@/lib/db": { prisma: { $transaction: async run => {
          const value = await run(tx);
          events.push("commit");
          return value;
        } } },
        "@/lib/email": email,
        "@/lib/shippoRateEvidence": await import("../src/lib/shippoRateEvidence.ts"),
        "@/lib/orderLabelAuthority": loadWithStubs("src/lib/orderLabelAuthority.ts", port),
        "@/lib/orderFulfillmentAuthority": loadWithStubs("src/lib/orderFulfillmentAuthority.ts", port),
        "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { ORDER_FULFILLMENT: "ORDER_FULFILLMENT" } },
        "@/lib/notifications": { createNotificationOrThrow: async (notice, client) => {
          assert.equal(client, tx);
          notices.push(notice);
        } },
        "@/lib/emailOutbox": {
          enqueueEmailOutboxOnce: async (job, client) => {
            assert.equal(client, tx);
            jobs.push(job);
            events.push("reserve");
            return { job: { id: "mail" } };
          },
          processEmailOutboxJobById: async id => events.push(id),
        },
      };
      const finalize = label
        ? loadWithStubs("src/lib/orderLabelFinalization.ts", services).finalizeSellerLabelProviderResult
        : loadWithStubs("src/lib/orderFulfillmentFinalization.ts", services).finalizeSellerOrderFulfillment;
      const submit = packageId => finalize(label
        ? { ...purchase, actorUserId: "seller", outcome: "SUCCESS" }
        : { actorUserId: "seller", orderId: "order-1", packageId, action: "shipped", trackingCarrier: "UPS", trackingNumber: "FINAL123" });
      result = label ? { ...shipment, outcome: "recorded", fulfillmentStatus: "PENDING", multiplePackages: true }
        : { outcome: "package_recorded", packageId: "first", orderId: "order-1" };
      await submit("first");
      assert.deepEqual(events, ["commit"]);
      assert.equal(notices.length, 0);
      result = label ? { ...shipment, outcome: "recorded", fulfillmentStatus: "SHIPPED", multiplePackages: true }
        : { ...shipment, outcome: "changed" };
      await submit("last");
      assert.deepEqual(events, ["commit", "reserve", "commit", "mail"]);
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0].to, "buyer@example.com");
      assert.equal(jobs[0].templateName, "order_shipped");
      assert.match(jobs[0].html, /dashboard\/orders\/order-1/);
      assert.match(jobs[0].html, /confirm delivery only after/);
      assert.doesNotMatch(jobs[0].html, /FINAL123|Track your package/);
      if (!label) assert.equal(notices[0].body, "Your order has been shipped");

      // Legacy single-shipment receipts still include direct carrier tracking.
      result = { ...result, auditLogId: "legacy-audit", multiplePackages: false };
      await submit(undefined);
      assert.match(jobs[1].html, /tracknum=FINAL123/);
    });
  }

  const base = { order: { id: "order-1" }, buyer: { email: "buyer@example.com" } };
  it("keeps unknown carrier tracking readable without sending it to a search engine", () => {
    for (const carrier of [null, "Other", "Local UPS partner"]) {
      const { html } = email.renderOrderShippedEmail({ ...base, carrier, trackingNumber: "LOCAL123" });
      assert.match(html, /Tracking number:<\/strong> LOCAL123/);
      assert.match(html, /dashboard\/orders\/order-1/);
      assert.doesNotMatch(html, /google\.com|Track your package|href="[^"]*LOCAL123/);
    }
  });

  it("sends a package-managed order to current tracking without assuming multiple boxes", () => {
    const { html } = email.renderOrderShippedEmail({ ...base, multiplePackages: true, carrier: "UPS", trackingNumber: "FINAL123" });
    assert.doesNotMatch(html, /FINAL123|Track your package|Your items are shipping separately/);
    assert.match(html, /If your order has more than one package/);
    assert.match(html, /dashboard\/orders\/order-1/);
    assert.match(html, /confirm delivery only after/);
  });
});
