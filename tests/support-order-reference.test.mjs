import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as support from "../src/lib/supportRequest.ts";
import { parseBoundedPositiveIntParam } from "../src/lib/queryParams.ts";

function intake(includeOrderField) {
  const Form = loadWithStubs("src/components/SupportRequestForm.tsx").default;
  return renderToStaticMarkup(React.createElement(Form, {
    endpoint: "/api/support", topics: [{ value: "order", label: "Order" }],
    submitLabel: "Send", includeOrderField,
  }));
}

test("order guidance points to the existing full-ID button without requiring an ID", () => {
  const html = intake(true);
  const field = html.match(/<input[^>]*name="orderId"[^>]*>/)?.[0];
  assert.match(field, /maxLength="80"/i);
  assert.doesNotMatch(field, /required|pattern=/);
  assert.match(field, /aria-describedby="support-order-id-hint"/);
  assert.match(html, /id="support-order-id-hint"[^>]*>[^<]*Copy full order ID/);
  assert.doesNotMatch(intake(false), /Copy full order ID|name="orderId"/);
});

async function orderReference(input) {
  const result = support.normalizeSupportRequest("support", {
    email: "requester@example.test", topic: "order", message: "When is pickup?", orderId: input,
  });
  assert.equal(result.ok, true);
  assert.equal(result.request.orderId, input);
  const request = {
    ...result.request, id: "request", kind: "SUPPORT", status: "OPEN",
    createdAt: new Date("2026-11-01T00:00:00Z"), slaDueAt: new Date("2026-11-04T00:00:00Z"),
  };
  const page = loadWithStubs("src/app/admin/support/page.tsx", {
    "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => ({ id: "staff", role: "EMPLOYEE" }) },
    "@/lib/queryParams": { parseBoundedPositiveIntParam },
    "@/lib/supportRequest": support,
    "@/lib/supportRequestAccess": { readSupportRequestStaffState: async () => ({ activeCount: 1, active: [request], recent: [] }) },
    "@/lib/userStaffAccess": { userStaffAdminLabels: async () => [] },
    "@/components/InlineActionButton": { default: () => null },
  });
  return renderToStaticMarkup(await page.default({ searchParams: Promise.resolve({}) }));
}

test("short email and order-page numbers and free text remain readable without a direct order link", async () => {
  for (const ref of ["#23C4F6", "23C4F6", "#ab23c4f6", "ab23c4f6", "Order from Tuesday"]) {
    const html = await orderReference(ref);
    assert.ok(html.includes(ref), ref);
    assert.doesNotMatch(html, /href="\/admin\/orders\//);
  }
});

test("full order references still link to the exact order", async () => {
  for (const ref of ["5cd488ad-34ca-44cd-8cc0-efaeab23c4f6", "cm3z321ab0001t48fd70v391b", "order_123"]) {
    const html = await orderReference(ref);
    assert.ok(html.includes('href="/admin/orders/' + ref + '"'), ref);
    assert.ok(html.includes(">" + ref + "</a>"), ref);
  }
});
