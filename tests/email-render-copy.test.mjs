import assert from "node:assert/strict";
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

  it("identifies the shop before a staff-like alias on fresh follower notices", async () => {
    const { htmlToText } = await import("../src/lib/emailText.ts");
    const shop = { to: "buyer@example.test", makerName: "Grainline Staff", namedShop: true };
    const listing = email.renderNewListingFromFollowedMakerEmail({
      ...shop, listingTitle: "Desk", listingPrice: "$80", listingUrl: "https://example.test/listing/desk",
    });
    const update = email.renderSellerBroadcastEmail({ ...shop, message: "Shop hours" });
    assert.equal(listing.subject, "New listing from the shop Grainline Staff on Grainline");
    assert.equal(update.subject, "Update from the shop Grainline Staff on Grainline");
    for (const mail of [listing, update]) {
      assert.match(htmlToText(mail.html), /The shop Grainline Staff/);
      assert.equal(mail.to, shop.to);
    }
    const escaped = email.renderSellerBroadcastEmail({ ...shop, makerName: stored, message: "Shop hours" });
    assert.equal(escaped.subject, "Update from the shop O'Brien & Daughters on Grainline");
    assert.match(escaped.html, /O&#039;Brien &amp; Daughters/);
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

  it("uses the same eight characters for buyer and maker while leaving full links intact", () => {
    const common = {
      order: { ...order, id: "full-aB17xq94", processingDeadline: new Date("2026-12-01T12:00:00Z") },
      seller: { displayName: "Shop", email: "maker@example.test" },
      buyer: { name: "Bea", email: "buyer@example.test" },
      items, isPickup: false,
    };
    const buyer = email.renderOrderConfirmedBuyerEmail(common);
    const maker = email.renderOrderConfirmedSellerEmail(common);
    for (const message of [buyer, maker]) {
      assert.match(message.subject, /Order #AB17XQ94/);
      assert.match(message.html, /#AB17XQ94/);
      assert.doesNotMatch(message.subject, /#17XQ94|full-/);
    }
    assert.ok(buyer.html.includes("/dashboard/orders/full-aB17xq94"));
    assert.ok(maker.html.includes("/dashboard/sales/full-aB17xq94"));
  });

  it("shows the recipient and apartment, with no comma before the ZIP", () => {
    const { html } = email.renderOrderConfirmedBuyerEmail({
      order,
      buyer: { email: "a@example.com" },
      seller: { displayName: "Shop" },
      items,
    });
    assert.match(html, /Bea Buyer, 1 Main St, Apt 4B, Round Rock, TX 78664/);
    assert.match(html, /we confirmed your order/);
    assert.doesNotMatch(html, /is being prepared/);
  });

  it("distinguishes a late first confirmation from a current checkout estimate", () => {
    const render = (recordedAt, isPickup = false) => email.renderOrderConfirmedBuyerEmail({
      order,
      buyer: { email: "a@example.com" },
      seller: { displayName: "Shop" },
      items,
      isPickup,
      recordedAt,
    }).html;
    const onTime = new Date("2026-12-01T23:59:59.999Z");
    const late = new Date("2026-12-02T00:00:00.000Z");
    assert.match(render(onTime), /Estimated delivery:/);
    assert.match(render(late), /Original estimate:/);
    assert.doesNotMatch(render(late), /Estimated delivery:/);
    assert.doesNotMatch(render(late, true), /Estimated delivery:|Original estimate:/);
    // Structured v1 omits the initial-render timestamp and retains its original label.
    assert.match(render(undefined), /Estimated delivery:/);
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
    assert.match(buyer, /check your order for pickup status/);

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
    assert.match(maker, /placed an order with your shop/);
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
  function shipped(carrier, trackingNumber) {
    return email.renderOrderShippedEmail({
      order: { id: "order-1" }, buyer: { email: "a@example.com" }, carrier, trackingNumber,
    }).html;
  }

  it("keeps other carriers' tracking as text with a link to the order", () => {
    for (const carrier of ["Other", "Not UPS", null, undefined]) {
      const html = shipped(carrier, "PKG 12345");
      assert.match(html, /PKG 12345/);
      assert.match(html, /href="[^"]*\/dashboard\/orders\/order-1"[^>]*>View order</);
      assert.doesNotMatch(html, /Track your package|google\.com|href="[^"]*PKG/);
    }
  });

  it("keeps direct tracking links for all four supported carriers", () => {
    for (const [carrier, url] of [
      ["UPS", "https://www.ups.com/track?tracknum="],
      ["USPS", "https://tools.usps.com/go/TrackConfirmAction?tLabels="],
      ["FedEx", "https://www.fedex.com/apps/fedextrack/?trknbr="],
      ["DHL", "https://www.dhl.com/en/express/tracking.html?AWB="],
    ]) {
      const html = shipped(carrier, "PKG 12345");
      assert.ok(html.includes('href="' + url + 'PKG%2012345"'));
      assert.match(html, /Track your package/);
    }
  });

  it("keeps the order available without a tracking number", () => {
    for (const number of [null, undefined, "  "]) {
      const html = shipped("UPS", number);
      assert.match(html, /View order/);
      assert.doesNotMatch(html, /Track your package|Tracking number:|first carrier scan/);
    }
  });

  it("keeps the order available when the tracking number cannot be URL-encoded", () => {
    const html = shipped("UPS", "PKG\ud800");
    assert.match(html, /View order/);
    assert.match(html, /Tracking number:<\/strong> PKG/);
    assert.doesNotMatch(html, /Track your package|google\.com/);
  });

  it("asks a buyer to confirm delivery, which starts their Case window", () => {
    const { html, subject } = email.renderOrderShippedEmail({
      order: { id: "order-1" },
      buyer: { email: "a@example.com" },
      carrier: "UPS",
      trackingNumber: "1Z999AA10123456784",
    });
    assert.match(subject, /Order marked as shipped/);
    assert.match(html, /marked your order as shipped/);
    assert.match(html, /Tracking updates may start after the first carrier scan/);
    assert.doesNotMatch(html, /is on its way/);
    assert.match(html, /confirm delivery on your order page/);
  });

  it("does not point a pickup buyer at details the order page does not have", () => {
    const { html } = email.renderReadyForPickupEmail({
      order: { id: "order-1" },
      buyer: { email: "a@example.com" },
      seller: { displayName: "Shop" },
    });
    assert.match(html, /marked your order ready for pickup/);
    assert.match(html, /Message Shop to arrange a pickup time/);
    assert.doesNotMatch(html, /before traveling/);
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
      buyer: { email: "a@example.com" },
      refundAmountCents: 6170,
      currency: "usd",
      orderId: "order-1",
      checkoutNotCompleted: true,
    });
    assert.match(subject, /could not be completed/);
    assert.match(html, /started a full refund/);
    assert.doesNotMatch(html, /refunded you|weren't charged/i);
    assert.match(html, /61\.70/);
  });

  it("describes the start of an ordinary refund without promising settlement", () => {
    const { subject } = email.renderRefundIssuedEmail({
      buyer: { email: "a@example.com" },
      refundAmountCents: 6170,
      currency: "usd",
      orderId: "order-1",
    });
    assert.match(subject, /Refund started/);
  });
});

describe("first-render sender labels", () => {
  const recipient = {
    recipientEmail: "reader@example.test", caseLink: "https://example.test/dashboard/orders/abc123",
    orderId: "abc123", messageSnippet: "private text", senderName: "Grainline Staff",
  };

  it("distinguishes participants from staff even with identical display names", async () => {
    const { htmlToText } = await import("../src/lib/emailText.ts");
    for (const participantRole of ["maker", "buyer"]) {
      const mail = email.renderCaseMessageEmail({ ...recipient, participantRole });
      assert.equal(mail.subject, "New message in your case (Order #ABC123)");
      assert.ok(htmlToText(mail.html).includes("the " + participantRole + " Grainline Staff"));
      assert.doesNotMatch(mail.html, /private text/);
      assert.match(mail.html, /orders\/abc123#case-thread/);
    }
    const staff = email.renderCaseMessageEmail({ ...recipient, fromStaff: true });
    assert.equal(staff.subject, "Grainline Staff sent a message in your case (Order #ABC123)");
  });

  it("labels the custom request buyer without putting their name in the subject", async () => {
    const { htmlToText } = await import("../src/lib/emailText.ts");
    const mail = email.renderCustomOrderRequestEmail({
      seller: { email: "maker@example.test" }, buyerName: "Oak &amp; Iron <Staff>",
      description: "private design", conversationId: "thread",
    });
    assert.equal(mail.subject, "New custom order request");
    assert.equal(mail.to, "maker@example.test");
    assert.ok(htmlToText(mail.html).includes("the buyer Oak & Iron wants something made"));
    assert.match(mail.html, /Oak &amp; Iron &lt;Staff&gt;/);
    assert.doesNotMatch(mail.html, /private design/);
    assert.match(mail.html, /\/messages\/thread/);
  });
});
