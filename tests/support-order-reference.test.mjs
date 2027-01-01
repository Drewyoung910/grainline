import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as reference from "../src/lib/supportReference.ts";
import * as paths from "../src/lib/publicPaths.ts";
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

async function orderReference(orderId) {
  return staffCard({ topic: "order", message: "When is pickup?", orderId });
}

async function staffCard(fields, kind = "SUPPORT") {
  const result = support.normalizeSupportRequest(kind.toLowerCase(), {
    email: "requester@example.test", topic: "other", ...fields,
  });
  assert.equal(result.ok, true);
  assert.equal(result.request.orderId, fields.orderId ?? null);
  const request = {
    ...result.request, id: "request", kind, status: "OPEN",
    createdAt: new Date("2026-11-01T00:00:00Z"), slaDueAt: new Date("2026-11-04T00:00:00Z"),
  };
  const page = loadWithStubs("src/app/admin/support/page.tsx", {
    "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => ({ id: "staff", role: "EMPLOYEE" }) },
    "@/lib/queryParams": { parseBoundedPositiveIntParam },
    "@/lib/supportRequest": support,
    "@/lib/supportReference": reference,
    "@/lib/publicPaths": paths,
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

const uuid = "5cd488ad-34ca-44cd-8cc0-efaeab23c4f6";
const cuid = "cm3z321ab0001t48fd70v391b";
const concern = "Please check this description.";

test("staff can open just the supplied commission ID from the current and legacy Support handoffs", async () => {
  for (const [id, gap] of [[uuid, "\n\n"], [cuid, "\r\n\r\n"]]) {
    const message = `Commission request ID ${id}${gap}${concern}`;
    const html = await staffCard({ message });
    assert.ok(html.includes(`href="/commission/${id}"`));
    assert.ok(html.includes(`>${id}</a>`));
    assert.ok(html.includes(message));
    assert.doesNotMatch(html, /href="[^"]*(?:requester|description|preview=)/);
  }
});

test("unrelated, ambiguous and edited text remains a message without a commission link", async () => {
  const line = `Commission request ID ${uuid}`;
  const message = `${line}\n\n${concern}`;
  for (const fields of [
    { orderId: "order_123" }, { listingId: cuid }, { topic: "seller" },
    { message: line }, { message: "See below\n" + message }, { message: message + "\n" + line },
    ...["new", "denver-co", "guest@example.test", uuid + "?photo=1", uuid + " extra"]
      .map(id => ({ message: message.replace(uuid, id) })),
  ]) {
    const html = await staffCard({ message, ...fields });
    assert.doesNotMatch(html, /href="\/commission\//);
    assert.ok(html.includes(fields.message ?? message));
  }
  assert.doesNotMatch(await staffCard({ message }, "DATA_REQUEST"), /href="\/commission\//);
});

test("staff can preview exact listing IDs but free text does not become a listing URL", async () => {
  for (const listingId of [uuid, cuid]) {
    const html = await staffCard({ message: concern, listingId });
    assert.ok(html.includes(`href="${paths.publicListingPath(listingId)}?preview=admin"`));
  }
  for (const listingId of ["guest@example.test", "5555555555", uuid + "--different", uuid + "?buyer=none"]) {
    const html = await staffCard({ message: concern, listingId });
    assert.ok(html.includes(listingId));
    assert.doesNotMatch(html, /href="\/listing\//);
  }
});
