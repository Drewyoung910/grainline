import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { buildAccountExportPayload } = await import("../src/lib/accountExportPayload.ts");

function user(overrides = {}) {
  return {
    id: "user_123",
    email: "buyer@example.com",
    name: "Buyer",
    imageUrl: "https://cdn.example.com/avatar.jpg",
    role: "USER",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-02-01T00:00:00.000Z"),
    termsAcceptedAt: new Date("2026-01-02T00:00:00.000Z"),
    termsVersion: "2026-01",
    ageAttestedAt: new Date("2026-01-02T00:00:00.000Z"),
    shippingName: "Buyer Name",
    shippingLine1: "123 Main",
    shippingLine2: null,
    shippingCity: "Austin",
    shippingState: "TX",
    shippingPostalCode: "78701",
    shippingPhone: "555-0100",
    notificationPreferences: { EMAIL_NEW_MESSAGE: false },
    ...overrides,
  };
}

function collections(overrides = {}) {
  return {
    sellerProfile: null,
    accountEmailAddresses: [],
    listings: [],
    buyerOrders: [],
    sellerOrders: [],
    messagesSent: [],
    messagesReceived: [],
    caseRows: [],
    reviews: [],
    blogPosts: [],
    blogComments: [],
    cart: null,
    favorites: [],
    savedSearches: [],
    follows: [],
    savedBlogPosts: [],
    commissionRequests: [],
    commissionInterests: [],
    notifications: [],
    blocks: [],
    userReportsSubmitted: [],
    userReportsReceived: [],
    supportRequests: [],
    emailSuppressions: [],
    emailOutboxRows: [],
    emailFailureCounts: [],
    stockNotifications: [],
    checkoutStockReservations: [],
    makerVerification: null,
    sellerFaqs: [],
    newsletterSubscriptions: [],
    sellerBroadcasts: [],
    sellerPayoutEvents: [],
    directUploads: [],
    reviewVotes: [],
    ...overrides,
  };
}

describe("account export payload", () => {
  it("exports only blocks initiated by the account, even when two users blocked each other", () => {
    const createdAt = new Date("2026-01-14T08:00:00Z");
    const outgoing = { blockerId: "user_123", blockedId: "peer", createdAt };
    const incoming = { blockerId: "peer", blockedId: "user_123", createdAt };
    const blocks = [incoming, { ...outgoing, internal: "omit" }];
    const payload = buildAccountExportPayload(user(), collections({ blocks }));
    assert.deepEqual(payload.blocks, [outgoing]);
    assert.equal(blocks.length, 2);
    assert.deepEqual(buildAccountExportPayload(user(), collections({ blocks: [incoming] })).blocks, []);
  });

  it("keeps a submitter's own thread reference and separates it from received report summaries", () => {
    const common = {
      id: "report", reason: "OTHER", resolved: true, targetType: "MESSAGE_THREAD",
      createdAt: new Date("2026-01-14T08:00:00Z"), resolvedAt: new Date("2026-01-16T08:00:00Z"),
      resolutionNote: "Review complete.",
    };
    const submitted = { ...common, id: "mine", reportedId: "peer", details: "My note", targetId: "mine" };
    const received = Object.freeze({ ...common, targetId: "thread", reporterId: "other", internalResolutionNote: "staff" });
    const publicReport = { ...common, id: "second", targetType: "LISTING", targetId: "piece" };
    const payload = buildAccountExportPayload(user(), collections({
      userReportsSubmitted: [submitted],
      userReportsReceived: [received, publicReport],
    }));
    assert.deepEqual(payload.userReportsSubmitted, [submitted]);
    assert.deepEqual(payload.userReportsReceived, [{ ...common, targetId: null }, publicReport]);
    assert.equal(received.targetId, "thread");
  });

  it("keeps only known public target references on received reports", () => {
    for (const targetType of ["REVIEW", "BLOG_COMMENT", "SELLER_PROFILE", "SELLER", "LISTING", null, "FUTURE"]) {
      const payload = buildAccountExportPayload(user(), collections({
        userReportsReceived: [{ targetType, targetId: "reference" }],
      }));
      assert.equal(payload.userReportsReceived[0].targetId,
        targetType && targetType !== "FUTURE" ? "reference" : null);
    }
  });

  it("builds a stable top-level export shape", () => {
    const payload = buildAccountExportPayload(
      user(),
      collections({
        buyerOrders: [{ id: "order_1" }],
        caseRows: [{ id: "case_1" }],
        notifications: [{ id: "notif_1" }],
      }),
      new Date("2026-04-28T12:00:00.000Z"),
    );

    assert.deepEqual(Object.keys(payload), [
      "generatedAt",
      "account",
      "accountEmailAddresses",
      "sellerProfile",
      "listings",
      "buyerOrders",
      "sellerOrders",
      "messagesSent",
      "messagesReceived",
      "cases",
      "reviews",
      "blogPosts",
      "blogComments",
      "cart",
      "favorites",
      "savedSearches",
      "follows",
      "savedBlogPosts",
      "commissionRequests",
      "commissionInterests",
      "notifications",
      "blocks",
      "userReportsSubmitted",
      "userReportsReceived",
      "supportRequests",
      "emailSuppressions",
      "emailOutboxRows",
      "emailFailureCounts",
      "stockNotifications",
      "checkoutStockReservations",
      "makerVerification",
      "sellerFaqs",
      "newsletterSubscriptions",
      "sellerBroadcasts",
      "sellerPayoutEvents",
      "directUploads",
      "reviewVotes",
    ]);
    assert.equal(payload.generatedAt, "2026-04-28T12:00:00.000Z");
    assert.deepEqual(payload.buyerOrders, [{ id: "order_1" }]);
    assert.deepEqual(payload.cases, [{ id: "case_1" }]);
    assert.deepEqual(payload.notifications, [{ id: "notif_1" }]);
  });

  it("includes only the intended account fields", () => {
    const payload = buildAccountExportPayload(
      user({ banned: true, deletedAt: new Date("2026-03-01T00:00:00.000Z") }),
      collections(),
      new Date("2026-04-28T12:00:00.000Z"),
    );

    assert.deepEqual(Object.keys(payload.account), [
      "id",
      "email",
      "name",
      "imageUrl",
      "role",
      "createdAt",
      "updatedAt",
      "termsAcceptedAt",
      "termsVersion",
      "ageAttestedAt",
      "shippingName",
      "shippingLine1",
      "shippingLine2",
      "shippingCity",
      "shippingState",
      "shippingPostalCode",
      "shippingPhone",
      "notificationPreferences",
    ]);
    assert.equal("banned" in payload.account, false);
    assert.equal("deletedAt" in payload.account, false);
  });

  it("marks UTC on the shop and private profile timestamps returned as JSON", () => {
    const times = {
      createdAt: "2026-11-01T01:30:00",
      updatedAt: "2026-11-01T01:30:00.5",
      foundingMakerAt: "2026-11-01T01:30:00.12",
      vacationReturnDate: "2026-11-01T00:00:00",
      verifiedAt: "2026-11-01T01:30:00.123",
      guildMemberApprovedAt: "2026-11-01T01:30:00.123",
      guildMasterAppliedAt: "2026-11-01T01:30:00.123",
      guildMasterApprovedAt: "2026-11-01T01:30:00.123",
      lastMetricCheckAt: "2026-11-01T01:30:00.123",
      metricWarningSentAt: "2026-11-01T01:30:00.123",
      listingsBelowThresholdSince: "2026-11-01T01:30:00.123",
      publicMapExactConsentAt: "2026-11-01T01:30:00.123",
    };
    const sellerProfile = Object.freeze({ id: "shop", ...times, bio: times.createdAt });
    const payload = buildAccountExportPayload(user(), collections({ sellerProfile }));
    assert.deepEqual(Object.keys(payload.sellerProfile), Object.keys(sellerProfile));
    assert.equal(payload.sellerProfile.bio, sellerProfile.bio);
    for (const [key, value] of Object.entries(times)) {
      assert.equal(payload.sellerProfile[key], `${value}Z`, key);
    }
  });

  it("keeps explicit zones, Date objects, nulls and free text unchanged", () => {
    const sellerProfile = {
      verifiedAt: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: "2026-01-01T00:00:00Z",
      lastMetricCheckAt: "2026-03-01T00:00:00.000+00:00",
      vacationReturnDate: "2026-05-01",
      storyBody: "2026-01-01T00:00:00",
    };
    const payload = buildAccountExportPayload(user(), collections({ sellerProfile }));
    assert.deepEqual(payload.sellerProfile, sellerProfile);
  });

  it("keeps empty optional collections explicit", () => {
    const payload = buildAccountExportPayload(user(), collections(), new Date("2026-04-28T12:00:00.000Z"));

    assert.equal(payload.sellerProfile, null);
    assert.equal(payload.cart, null);
    assert.equal(payload.makerVerification, null);
    assert.deepEqual(payload.listings, []);
    assert.deepEqual(payload.savedSearches, []);
    assert.deepEqual(payload.sellerBroadcasts, []);
    assert.deepEqual(payload.sellerPayoutEvents, []);
    assert.deepEqual(payload.directUploads, []);
    assert.deepEqual(payload.checkoutStockReservations, []);
  });

  it("keeps structured email payloads visible in the account export", () => {
    const structuredEmail = {
      id: "outbox_structured",
      subject: null,
      payloadVersion: 1,
      payload: {
        orderId: "order_1",
        buyerName: "Buyer",
        refundAmountCents: 2500,
        currency: "usd",
      },
    };
    const payload = buildAccountExportPayload(
      user(),
      collections({ emailOutboxRows: [structuredEmail] }),
      new Date("2026-04-28T12:00:00.000Z"),
    );

    assert.deepEqual(payload.emailOutboxRows, [structuredEmail]);
  });
});
