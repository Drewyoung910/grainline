import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const Review = loadWithStubs("src/components/CaseDecisionReview.tsx").default;
const at = new Date("2026-11-21T23:59:59Z");
const record = { status: "RESOLVED", resolution: "DISMISSED", resolvedAt: at };
const message = {
  id: "case_resolution_message_case_resolution_claim_00000000-0000-4000-8000-000000000001",
  authorKind: "STAFF", createdAt: new Date(at), body: "Private fixture",
};

test("a current staff decision gives the Terms 9.4 route without forwarding case data", () => {
  for (const resolution of ["DISMISSED", "REFUND_FULL", "REFUND_PARTIAL"]) {
    const html = renderToStaticMarkup(Review({ record: { ...record, resolution }, message }));
    assert.match(html, /one re-review/i);
    assert.match(html, /href="mailto:legal@thegrainline\.com"/);
    assert.match(html, /within 7 calendar days of the decision/i);
    assert.match(html, /new evidence or information/i);
    assert.doesNotMatch(html, /case_resolution_claim_|Private fixture/);
  }
});

test("omit guidance for ordinary replies, seller refunds and old or reopened decisions", () => {
  for (const [changes, row] of [
    [{ status: "CLOSED" }, {}],
    [{ status: "UNDER_REVIEW" }, {}],
    [{ resolvedAt: null }, {}],
    [{ resolution: null }, {}],
    [{}, { createdAt: new Date(at.getTime() - 1) }],
    [{}, { id: "ordinary-message" }],
    [{}, { authorKind: "SELLER" }],
    [{}, { authorKind: null }],
  ]) {
    assert.equal(Review({ record: { ...record, ...changes }, message: { ...message, ...row } }), null);
  }
});
