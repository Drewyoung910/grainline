import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const { sellerFacingOrderBuyerLabel, sellerFacingUserLabel } = await import("../src/lib/sellerFacingUser.ts");

function source(path) {
  return readFileSync(path, "utf8");
}

describe("seller-facing user labels", () => {
  it("uses names or neutral labels without exposing email", () => {
    assert.equal(
      sellerFacingUserLabel({ name: null }, "Deleted user"),
      "Deleted user",
    );
    assert.equal(
      sellerFacingUserLabel({ name: "Buyer Name" }, "Deleted user"),
      "Buyer Name",
    );
    assert.equal(
      sellerFacingUserLabel({ name: null, deletedAt: new Date() }, "Deleted user"),
      "Deleted user",
    );
    assert.equal(
      sellerFacingUserLabel({ name: null, deletedAt: null }, "Deleted user"),
      "Deleted user",
    );
    assert.equal(
      sellerFacingOrderBuyerLabel({
        buyerName: "Former Buyer",
        buyerDeletedAt: new Date(),
      }, "Deleted user"),
      "Deleted user",
    );
  });

  it("lets Sales distinguish an absent name from deleted or purged data", () => {
    const sales = order => sellerFacingOrderBuyerLabel(order, "Deleted user", "Name unavailable");
    for (const buyerName of [undefined, null, "", "   "]) {
      assert.equal(sales({ buyerName }), "Name unavailable");
      assert.equal(sellerFacingOrderBuyerLabel({ buyerName }, "Buyer"), buyerName ?? "Buyer");
    }
    assert.equal(sales({ buyerName: " Rowan " }), " Rowan ");
    for (const removed of [
      { buyerDeletedAt: new Date() },
      { buyer: { deletedAt: new Date() } },
      { buyerDataPurgedAt: new Date() },
    ]) {
      assert.equal(sales({ ...removed, buyerName: null }), "Deleted user");
      assert.equal(sales({ ...removed, buyerName: "Former Buyer" }), "Deleted user");
    }
  });

  it("uses the helper on seller-facing buyer labels", () => {
    const sales = source("src/app/dashboard/sales/page.tsx");
    const saleDetail = source("src/app/dashboard/sales/[orderId]/page.tsx");
    const customListing = source("src/app/dashboard/listings/custom/page.tsx");
    const relationshipAccess = source("src/lib/userRelationshipAccess.ts");
    const recentSalesRoute = source("src/app/api/seller/analytics/recent-sales/route.ts");
    const sellerProjection = source(
      process.env.ORDER_SELLER_BUYER_EMAIL_PROJECTION_MIGRATION_PATH
        ?? "prisma/migrations/20260928213000_remove_seller_buyer_email_projection/migration.sql",
    );
    const analyticsPage = source("src/app/dashboard/analytics/page.tsx");

    for (const text of [customListing]) {
      assert.match(text, /import \{ sellerFacingUserLabel \} from "@\/lib\/sellerFacingUser"/);
      assert.match(text, /userConversationParticipants\(prisma, \{/);
      assert.doesNotMatch(text, /\?\.name \?\? [^.]+\.buyer\?\.email/);
      assert.doesNotMatch(text, /buyer\?\.name \|\| buyer\?\.email/);
    }

    assert.match(sales, /import \{ sellerFacingOrderBuyerLabel \} from "@\/lib\/sellerFacingUser"/);
    assert.match(sales, /sellerFacingOrderBuyerLabel\(o, "Deleted user", "Name unavailable"\)/);
    assert.doesNotMatch(sales, /buyer: \{ select: \{[^}]*email: true/s);
    assert.doesNotMatch(sales, /buyer: \{ select: \{[^}]*name: true/s);

    assert.match(saleDetail, /import \{ sellerFacingOrderBuyerLabel \} from "@\/lib\/sellerFacingUser"/);
    assert.match(saleDetail, /sellerFacingOrderBuyerLabel\(order, "Deleted user", "Name unavailable"\)/);
    assert.doesNotMatch(saleDetail, /buyer: \{ select: \{[^}]*email: true/s);
    assert.doesNotMatch(saleDetail, /buyer: \{ select: \{[^}]*name: true/s);

    assert.match(customListing, /sellerFacingUserLabel\(buyer, "the buyer"\)/);
    assert.match(relationshipAccess, /deletedAt: Date \| null/);
    assert.match(relationshipAccess, /nullableDate\(row\.deletedAt\)/);
    assert.doesNotMatch(customListing, /select: \{ name: true, email: true/);

    assert.match(recentSalesRoute, /import \{ sellerFacingOrderBuyerLabel \} from "@\/lib\/sellerFacingUser"/);
    assert.match(recentSalesRoute, /readSellerRecentSales\(me\.id\)/);
    assert.match(sellerProjection, /grainline_order_seller_detail_v5/);
    assert.match(sellerProjection, /grainline_order_seller_recent_sales_v2/);
    assert.doesNotMatch(sellerProjection, /detail\.buyer_email/);
    assert.doesNotMatch(sellerProjection, /sale\.buyer_email/);
    assert.match(recentSalesRoute, /buyerLabel: sellerFacingOrderBuyerLabel/);
    assert.doesNotMatch(recentSalesRoute, /buyerEmail|buyer_email/);
    assert.doesNotMatch(recentSalesRoute, /buyer: \{ select: \{[^}]*name: true/s);
    assert.doesNotMatch(recentSalesRoute, /buyer: \{ select: \{[^}]*email: true/s);
    assert.match(analyticsPage, /buyerLabel: string/);
    assert.match(analyticsPage, /order\.buyerLabel\.split\(" "\)\[0\] \|\| "Buyer"/);
    assert.doesNotMatch(analyticsPage, /order\.buyer\?\.name/);
  });

  it("keeps admin order views from bypassing purged order buyer identity", () => {
    const adminOrders = source("src/app/admin/orders/page.tsx");
    const adminOrderDetail = source("src/app/admin/orders/[id]/page.tsx");
    const staffReadState = source("src/lib/orderStaffReadState.ts");

    for (const text of [adminOrders, adminOrderDetail]) {
      assert.match(text, /readStaffOrder(?:Page|Detail)/);
      assert.doesNotMatch(text, /prisma\.order|order\.buyer\?\./);
    }

    assert.match(adminOrders, /const buyer = order\.buyerLabel/);
    assert.match(adminOrders, /buyerEmail && buyerEmail !== buyer/);
    assert.match(adminOrderDetail, /order\.buyerDataPurgedAt[\s\S]*?\? "Buyer data purged"/);
    assert.match(adminOrderDetail, /const buyerEmail = order\.buyerDataPurgedAt \? null : order\.buyerEmail/);
    assert.equal(adminOrderDetail.match(/order\.buyerEmail\b/g)?.length, 1);
    assert.match(adminOrderDetail, /<Field label="Email" value=\{buyerEmail \?\? "—"\} \/>/);
    assert.doesNotMatch(adminOrderDetail, /Stripe email/);
    assert.match(staffReadState, /Staff Order purged buyer data is inconsistent/);
  });

  it("uses retained order snapshots and hides purged buyer identity", () => {
    assert.equal(
      sellerFacingOrderBuyerLabel({
        buyerName: "Buyer Name",
        buyerDataPurgedAt: null,
        buyer: { deletedAt: null },
      }, "Deleted user"),
      "Buyer Name",
    );
    assert.equal(
      sellerFacingOrderBuyerLabel({
        buyerName: null,
        buyerDataPurgedAt: null,
        buyer: { deletedAt: null },
      }, "Deleted user"),
      "Deleted user",
    );
    assert.equal(
      sellerFacingOrderBuyerLabel({
        buyerName: "Buyer Name",
        buyerDataPurgedAt: new Date(),
        buyer: { deletedAt: null },
      }, "Deleted user"),
      "Deleted user",
    );
  });
});
