import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as queryParams from "../src/lib/queryParams.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const source = (path) => readFileSync(path, "utf8");
const list = source("src/app/admin/orders/page.tsx");
const flagged = source("src/app/admin/flagged/page.tsx");
const detail = source("src/app/admin/orders/[id]/page.tsx");
const caseDetail = source("src/app/admin/cases/[id]/page.tsx");

describe("Order staff read application conversion", () => {
  it("routes both queues through the dedicated credential and fixed scopes", () => {
    for (const page of [list, flagged]) {
      assert.match(page, /requireAdminPageAccess/);
      assert.match(page, /getOrderStaffReadClient\(\)/);
      assert.match(page, /readStaffOrderPage\(/);
      assert.match(page, /chargedTotalCents: order\.chargedTotalCents/);
      assert.doesNotMatch(page, /prisma\.order|listingSnapshot|\.listing\.title/);
    }
    assert.match(list, /"ALL"/);
    assert.match(flagged, /"REVIEW_NEEDED"/);
    assert.match(list, /order\.items[\s\S]*item\.title/);
    assert.match(flagged, /order\.items[\s\S]*item\.title/);
  });

  it("routes detail through the fixed projection without provider-state inference", () => {
    assert.match(detail, /readStaffOrderDetail\(/);
    assert.match(detail, /getOrderStaffReadClient\(\)/);
    assert.match(detail, /sellerRefundState === "AMBIGUOUS"/);
    assert.match(detail, /refundClaimState === "AMBIGUOUS"/);
    assert.match(detail, /orderTotalCents\(order\)/);
    assert.match(detail, /it\.listingActive/);
    assert.doesNotMatch(detail, /prisma\.order|listingSnapshot|refundClaimId/);
  });

  it("composes the staff Case view from Case and corrected Order authorities", () => {
    assert.match(caseDetail, /getVisibleCaseById\(/);
    assert.match(caseDetail, /readStaffOrderDetail\(/);
    assert.match(caseDetail, /getOrderStaffReadClient\(\)/);
    assert.match(caseDetail, /order\.buyerId !== visibleCase\.buyerId/);
    assert.match(caseDetail, /order\.sellerUserId !== visibleCase\.sellerId/);
    assert.match(caseDetail, /item\.snapshot\.title/);
    assert.match(caseDetail, /item\.currentListingType !== "IN_STOCK"/);
    assert.match(caseDetail, /item\.snapshot\.listingType !== "IN_STOCK"/);
    assert.doesNotMatch(caseDetail, /prisma\.(?:order|user)/);
  });
});

it("keeps label review scoped and paginated behind the staff PIN and package gate", async () => {
  const reads = [];
  const client = {};
  const render = async (staff, enabled, filter = "labels") => {
    const Page = loadWithStubs("src/app/admin/orders/page.tsx", {
      "@/lib/adminPageAccess": { requireAdminPageAccess: async () => staff },
      "@/components/AdminPinGate": { default: () => "Enter PIN" },
      "@/lib/shipping-token": { PACKAGE_FULFILLMENT: enabled },
      "@/lib/queryParams": queryParams,
      "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => client },
      "@/lib/orderStaffReadAuthority": { readStaffOrderPage: async (...args) => {
        reads.push(args);
        return { safePage: 2, totalCount: 60, orders: [
          { id: "first", items: [], labelReview: "purchase" },
          { id: "second", items: [], labelReview: "cost" },
        ] };
      } },
      "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
      "next/navigation": { notFound() { throw new Error("unavailable"); } },
    }).default;
    return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ page: "2", filter }) }));
  };
  const agent = { id: "agent" };
  assert.match(await render(null, true), /Enter PIN/);
  await assert.rejects(render(agent, false), /unavailable/);
  assert.equal(reads.length, 0);
  const html = await render(agent, true);
  assert.deepEqual(reads.pop(), ["agent", "LABEL_REVIEW", 2, 25, client]);
  assert.match(html, /filter=labels&amp;page=1/);
  assert.match(html, /filter=labels&amp;page=3/);
  assert.match(html, /Label review/);
  assert.match(html, /Check purchase/);
  assert.match(html, /Check cost/);
  assert.match(html, /first\?labelPage=2/);
  assert.doesNotMatch(await render(agent, false, ""), /filter=labels/);
  assert.deepEqual(reads.pop(), ["agent", "ALL", 2, 25, client]);
});
