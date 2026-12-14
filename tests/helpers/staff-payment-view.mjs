import * as queryParams from "../../src/lib/queryParams.ts";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as money from "../../src/lib/money.ts";
import * as totals from "../../src/lib/orderTotals.ts";
import * as labels from "../../src/lib/orderPaymentEventLabels.ts";
import * as refunds from "../../src/lib/refundRouteState.ts";
import * as cases from "../../src/lib/caseLabels.ts";
import { loadWithStubs } from "./load-with-stubs.mjs";

export async function staffPaymentView({ order, events = [], caseRecord = null, access = true,
  path = "src/app/admin/orders/[id]/page.tsx", rows = [order], role = "ADMIN", searchParams = {}, packagesEnabled = false, readPostagePanel }) {
  const guard = value => {
    if (!access) throw new Error("Read before PIN");
    return value;
  };
  const Page = loadWithStubs(path, {
    "@/components/StaffPackageTracking": loadWithStubs("src/components/StaffPackageTracking.tsx"),
    "next/link": { default: ({ children }) => React.createElement("a", null, children) },
    "@/lib/adminPageAccess": { requireAdminPageAccess: () => access ? { id: "admin", role } : null },
    "@/lib/queryParams": queryParams,
    "@/lib/shipping-token": { PACKAGE_FULFILLMENT: packagesEnabled },
    "@/lib/postageStaff": { readPostagePanel },
    "./PostageReview": { default: () => "Postage panel" },
    "@/components/AdminPinGate": { default: () => "PIN required" },
    "@/lib/orderStaffReadAuthority": {
      readStaffOrderDetail: () => guard(order),
      readStaffOrderPage: () => guard({ totalCount: rows.length, safePage: 1, orders: rows }),
    },
    "@/lib/orderPaymentEventReadAuthority": { staffOrderPaymentTimeline: () => guard(events) },
    "@/lib/caseReadAuthority": {
      getVisibleCaseByOrderId: () => guard(caseRecord), getVisibleCaseById: () => guard(caseRecord),
    },
    "@/lib/caseMessageHistory": { findCaseMessageHistoryPage: () => guard({ messages: [], isHistoricalPage: false }) },
    "@/components/CaseResolutionPanel": path.includes("/cases/") ? loadWithStubs("src/components/CaseResolutionPanel.tsx", {
      "@/lib/money": money,
    }) : undefined,
    "@/lib/money": money, "@/lib/orderTotals": totals, "@/lib/orderPaymentEventLabels": labels,
    "@/lib/refundRouteState": refunds, "@/lib/caseLabels": cases,
  }).default;
  const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: order.id }), searchParams: Promise.resolve(searchParams) }));
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}
