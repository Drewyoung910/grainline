import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { listingDomainPreparationMigrationPath } from "./helpers/listing-domain-preparation-migration-path.mjs";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("Round 8 fulfillment fraud-chain guardrails", () => {
  it("requires manual shipping tracking and moves shipped-order delivery confirmation to buyers", () => {
    const fulfillment = source("src/app/api/orders/[id]/fulfillment/route.ts");
    const buyerConfirm = source("src/app/api/orders/[id]/confirm-delivery/route.ts");
    const buyerReceiptForm = source("src/components/BuyerReceiptConfirmationForm.tsx");
    const salesPage = source("src/app/dashboard/sales/[orderId]/page.tsx");
    const buyerPage = source("src/app/dashboard/orders/[id]/page.tsx");

    assert.match(fulfillment, /Tracking carrier is required/);
    assert.match(fulfillment, /Tracking number is required/);
    assert.match(fulfillment, /TRACKING_NUMBER_RE\.test\(trackingNumber\)/);
    assert.doesNotMatch(fulfillment, /"picked_up"|"delivered"/);

    assert.match(buyerConfirm, /ensureUserByClerkId\(clerkId\)/);
    assert.match(buyerConfirm, /getExplicitCrossOriginPostRejection\(req\)/);
    assert.match(buyerConfirm, /safeRateLimit\([\s\S]*fulfillmentRatelimit,[\s\S]*`confirm-delivery:\$\{me\.id\}`/);
    assert.match(buyerConfirm, /finalizeBuyerOrderReceipt\(\{ actorUserId: me\.id, orderId: id \}\)/);
    assert.doesNotMatch(buyerConfirm, /prisma\.order\./);

    assert.doesNotMatch(salesPage, /name="action" value="delivered"/);
    assert.doesNotMatch(salesPage, /Mark delivered/);
    assert.doesNotMatch(salesPage, /name="action" value="picked_up"/);
    assert.match(salesPage, /Waiting for the buyer to confirm pickup/);
    assert.match(buyerPage, /<BuyerReceiptConfirmationForm orderId=\{order\.id\} method=\{method\} packageCount=\{packages\.length\} \/>/);
    assert.doesNotMatch(buyerPage, /action=\{`\/api\/orders\/\$\{order\.id\}\/confirm-delivery`\}/);
    assert.match(buyerReceiptForm, /event\.preventDefault\(\)/);
    assert.match(buyerReceiptForm, /if \(submittingRef\.current\) return/);
    assert.match(buyerReceiptForm, /redirect: "manual"/);
    assert.match(buyerReceiptForm, /"X-Grainline-Receipt": "1"/);
    assert.match(buyerReceiptForm, /receipt\.orderId !== orderId/);
    assert.match(buyerReceiptForm, /readApiErrorMessage\(response, "This order could not be updated\."\)/);
    assert.match(buyerReceiptForm, /router\.refresh\(\)/);
    assert.match(buyerReceiptForm, /disabled=\{pending\}/);
    assert.match(buyerReceiptForm, /role="alert"/);
    assert.match(buyerReceiptForm, /Confirm delivery/);
    assert.match(buyerReceiptForm, /Confirm pickup/);
  });

  it("blocks account deletion for recent terminal orders inside the case window", () => {
    const accountDeletion = source("src/lib/accountDeletion.ts");
    const authority = source(
      "prisma/migrations/20260905020000_prepare_order_account_deletion_authority/migration.sql",
    );

    assert.match(accountDeletion, /import \{ CASE_WINDOW_DAYS \} from "@\/lib\/caseCreateState"/);
    assert.match(accountDeletion, /ACCOUNT_DELETION_TERMINAL_ORDER_BLOCK_DAYS = CASE_WINDOW_DAYS/);
    assert.match(authority, /statement_timestamp\(\) AT TIME ZONE 'UTC'[\s\S]*INTERVAL '30 days'/);
    assert.match(authority, /source_order\."fulfillmentStatus" = 'DELIVERED'[\s\S]*source_order\."deliveredAt" IS NULL[\s\S]*source_order\."deliveredAt" >= terminal_cutoff/);
    assert.match(authority, /source_order\."fulfillmentStatus" = 'PICKED_UP'[\s\S]*source_order\."pickedUpAt" IS NULL[\s\S]*source_order\."pickedUpAt" >= terminal_cutoff/);
    assert.match(accountDeletion, /within the case window/);
  });

  it("blocks retained-history listing deletion for recent terminal orders inside the case window", () => {
    const listingDelete = source("src/lib/listingDelete.ts");
    const eligibility = source(
      "prisma/migrations/20260901040000_prepare_order_eligibility_authority/migration.sql",
    );
    const handbook = source("src/app/seller-handbook/page.tsx");

    assert.match(listingDelete, /import \{ CASE_WINDOW_DAYS \} from "@\/lib\/caseCreateState"/);
    assert.match(listingDelete, /LISTING_DELETE_TERMINAL_ORDER_BLOCK_DAYS = CASE_WINDOW_DAYS/);
    assert.match(listingDelete, /getListingOrderArchiveBlocked/);
    assert.match(eligibility, /"fulfillmentStatus" = 'DELIVERED'[\s\S]*"deliveredAt" >= terminal_cutoff/);
    assert.match(eligibility, /"fulfillmentStatus" = 'PICKED_UP'[\s\S]*"pickedUpAt" >= terminal_cutoff/);
    assert.match(listingDelete, /Cannot delete a listing with open, active, or recently fulfilled orders inside the case window/);
    assert.doesNotMatch(handbook, /within 90 days/);
    assert.match(handbook, /within the 30-day case window after/);
  });
});

describe("Round 8 public profile privacy guardrails", () => {
  it("keeps public SellerProfile RSC projections narrow and avoids seller email fallbacks", () => {
    const listing = source("src/app/listing/[id]/page.tsx");
    const seller = source("src/app/seller/[id]/page.tsx");
    const browse = source("src/app/browse/page.tsx");

    assert.doesNotMatch(listing, /seller:\s*\{\s*include:/);
    assert.doesNotMatch(seller, /include:\s*\{\s*user:/);
    assert.doesNotMatch(browse, /seller:\s*\{\s*include:/);
    assert.doesNotMatch(listing, /email: true/);
    assert.doesNotMatch(listing, /seller\.user\?\.email/);
    assert.doesNotMatch(listing, /clerkId: true/);
    assert.doesNotMatch(listing, /sellerClerkId/);
    assert.match(listing, /const sellerName = listing\.seller\.displayName \?\? "Maker"/);
  });

  it("applies viewer privacy filters to public structured data and customer photos", () => {
    const listing = source("src/app/listing/[id]/page.tsx");
    const listingDetailAccess = source("src/lib/sellerProfileListingDetailAccess.ts");
    const listingDetailAuthority = source(
      "prisma/migrations/20261020235986_prepare_seller_profile_listing_detail_authorities/migration.sql",
    );
    const seller = source("src/app/seller/[id]/page.tsx");
    const customerPhotos = source("src/app/seller/[id]/customer-photos/page.tsx");
    const customerPhotoAccess = source("src/lib/listingReviewHistoryAccess.ts");
    const listingAuthority = source(listingDomainPreparationMigrationPath());
    const similar = source("src/app/api/listings/[id]/similar/route.ts");

    assert.match(listing, /reviewerAccountActive: true/);
    assert.doesNotMatch(listing, /reviewer: \{ banned: false, deletedAt: null \}/);
    assert.match(listing, /reviewerId: \{ notIn: \[\.\.\.blockedUserIds\] \}/);
    assert.match(seller, /sellerPublicLocation\(meId, seller\.id, null\)/);
    assert.match(seller, /pickupMapPoint\?\.structuredGeoEligible/);
    assert.match(seller, /const showPickupMap = seller\.allowLocalPickup && pickupMapPoint != null/);
    assert.match(seller, /\{showPickupMap && pickupMapPoint && \(/);
    assert.match(listing, /sellerListingDetailProfile\(viewerUserId, listingId\)/);
    assert.match(listingDetailAccess, /allowLocalPickup: boolean/);
    assert.match(listingDetailAccess, /typeof row\.allowLocalPickup !== "boolean"/);
    assert.match(listingDetailAuthority, /"allowLocalPickup" boolean/);
    assert.match(listingDetailAuthority, /seller\."allowLocalPickup"/);
    assert.match(listing, /const showPickupMap = listing\.seller\.allowLocalPickup && pickupMapPoint != null/);
    assert.match(listing, /\{showPickupMap && pickupMapPoint && \(/);
    assert.match(seller, /listingPublicCustomerPhotoPage\(/);
    assert.match(seller, /new Set\(customerPhotos\.map\(\(p\) => p\.reviewerId\)\)\.size/);
    assert.doesNotMatch(seller, /prisma\.reviewPhoto\./);
    assert.match(customerPhotos, /listingPublicCustomerPhotoPage\(/);
    assert.doesNotMatch(customerPhotos, /prisma\.(?:review|reviewPhoto|listing)\./);
    assert.match(customerPhotoAccess, /grainline_listing_public_customer_photo_page/);
    assert.match(listingAuthority, /review\."reviewerAccountActive" = true/);
    assert.match(listingAuthority, /FROM public\."Block" AS relationship/);
    assert.match(seller, /function safeSellerSocialUrl/);
    assert.match(seller, /normalizePublicHttpsUrl\(value, 2048\)/);
    assert.match(seller, /const sameAs = socialLinks\.map\(\(link\) => link\.url\)/);
    assert.match(seller, /latestBroadcast\?\.imageUrl && isFirstPartyMediaUrl\(latestBroadcast\.imageUrl\)/);
    assert.match(seller, /src=\{latestBroadcastImageUrl\}/);
    assert.match(similar, /safeRateLimit\(searchRatelimit, getIP\(req\)\)/);
  });

  it("does not expose exact coordinates in the MapCard fallback for radius-protected maps", () => {
    const mapCard = source("src/components/MapCard.tsx");
    const mapFallback = source("src/components/MapFallback.tsx");

    assert.match(mapCard, /const privacyRadiusMeters = typeof radiusMeters === "number" && radiusMeters > 0 \? radiusMeters : null/);
    assert.match(mapCard, /lat=\{hasPrivacyRadius \? null : lat\}/);
    assert.match(mapCard, /lng=\{hasPrivacyRadius \? null : lng\}/);
    assert.match(mapCard, /Exact pickup details are private/);
    assert.match(mapFallback, /const hasCoordinates = typeof lat === "number" && typeof lng === "number"/);
    assert.match(mapFallback, /Approximate coordinates:/);
    assert.match(mapFallback, /Open in OpenStreetMap/);
  });
});

describe("Round 8 compliance copy guardrails", () => {
  it("does not claim unimplemented retention, GPC, or INFORM workflows as currently built", () => {
    const privacy = source("src/app/privacy/page.tsx");
    const notAvailable = source("src/app/not-available/page.tsx");
    const terms = source("src/app/terms/page.tsx");
    const strategy = source("STRATEGY.md");

    assert.doesNotMatch(privacy, /We honor GPC signals/);
    assert.doesNotMatch(privacy, /Messages between users are retained for <strong>3 years<\/strong>/);
    assert.doesNotMatch(privacy, /lifetime of the request plus 1 year/);
    assert.doesNotMatch(privacy, /seller analytics \(views, clicks, conversion data\), and Guild program data/);
    assert.match(privacy, /OpenFreeMap/);
    assert.match(privacy, /Cloudflare Email Routing/);
    assert.doesNotMatch(notAvailable, /United States and Canada/);
    assert.doesNotMatch(notAvailable, /Canadian maker or buyer/);
    assert.match(notAvailable, /only available in the United States/);

    assert.doesNotMatch(terms, /Grainline will verify this information within\s*10 days/);
    assert.doesNotMatch(terms, /currently 3 years/);
    assert.match(terms, /retained according to the\s+retention practices described in the Privacy Policy/);
    assert.match(terms, /may require additional verification, recertification, or\s*buyer-facing disclosures/);
    assert.match(strategy, /INFORM Consumers Act high-volume seller workflow/);
    assert.match(strategy, /has not built a dedicated high-volume seller threshold tracker/);
  });
});
