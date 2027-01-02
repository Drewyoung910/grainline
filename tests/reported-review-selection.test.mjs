import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const target = "old-review";
const createdAt = new Date("2026-01-02T00:00:00Z");
const rows = Array.from({ length: 51 }, (_, i) => ({
  id: i === 50 ? target : "new-" + i, ratingX2: 8, createdAt, photos: [],
  reviewerId: "reviewer", listingId: "same-listing", comment: "Text " + i,
}));
async function open(page, params, { staff = "ADMIN", removed = false } = {}) {
  const calls = [];
  const existing = removed ? rows.slice(0, 50) : rows;
  const Page = loadWithStubs(resolve("src/app/admin/" + page + "/page.tsx"), {
    "next/link": { default: ({ children, href }) => createElement("a", { href }, children) },
    "@/lib/adminPageAccess": { requireAdminPageAccess: () => staff && { id: "actor", role: staff } },
    "@/components/AdminPinGate": { default: () => "Need PIN" },
    "@/components/ExpandableText": { default: ({ text }) => text },
    "@/components/admin/DeleteReviewButton": { DeleteReviewButton: ({ reviewId }) => "Delete " + reviewId },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => calls.push("staff") },
    "@/lib/db": { prisma: { review: {
      count() { calls.push("count"); return existing.length; },
      findMany(query) {
        calls.push(query);
        const id = query.where?.id;
        if (id?.in) return existing.filter(r => id.in.includes(r.id));
        return existing.filter(r => id === undefined || r.id === id)
          .slice(query.skip, query.skip + query.take);
      },
    } } },
    "@/lib/userStaffAccess": { userStaffAdminLabels: () => [] },
    "@/lib/publicPaths": { publicListingPath: () => "/listing/item" },
    "@/lib/listingStaffAccess": { listingStaffReferenceTargets: (_, { listingIds }) =>
      [...new Set(listingIds)].map(id => ({ id, title: "Desk", updatedAt: createdAt })) },
    "@/lib/userReportAccess": {
      userReportStaffOpenCount: () => 1, userReportStaffTopReporters: () => [],
      userReportStaffOpenPage: () => [{
        id: "report", targetType: "REVIEW", targetId: target, reportedId: "reviewer",
        reporterId: "sender", createdAt, reason: "OTHER",
      }],
    },
    "@/lib/queryParams": { parseBoundedPositiveIntParam: (v, fallback) => Number(v) || fallback },
  }).default;
  return { html: renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) })), calls };
}

test("the report links directly to its review even beyond the first 50, alongside listing context", async () => {
  const { html } = await open("reports", {});
  assert.match(html, /\/admin\/reviews\?review=old-review/);
  assert.match(html, /\/listing\/item\?preview=admin#reviews/);
  const stale = await open("reports", {}, { removed: true });
  assert.doesNotMatch(stale.html, /\/admin\/reviews\?review=/);
});

test("only the selected review is read and only admins see its existing removal control", async () => {
  for (const staff of ["ADMIN", "EMPLOYEE"]) {
    const { html, calls } = await open("reviews", { review: target, page: "900" }, { staff });
    assert.deepEqual(calls[0].where, { id: target });
    assert.equal(calls.includes("count"), false);
    assert.match(html, /Text 50/);
    assert.doesNotMatch(html, /Text 0|Next|Previous/);
    assert.equal(html.includes("Delete old-review"), staff === "ADMIN");
    assert.match(html, /\/admin\/reviews/);
  }
});

test("a removed review or an ambiguous link never selects a different review", async () => {
  for (const review of [target, "", ["new-1", "new-2"], "../", "a".repeat(192)]) {
    const { html, calls } = await open("reviews", { review }, { removed: true });
    assert.match(html, /unavailable/i);
    assert.doesNotMatch(html, /Text \d|Delete new/);
    if (review !== target) assert.deepEqual(calls, []);
  }
});

test("the PIN still comes first and the unfiltered list still has page two", async () => {
  const locked = await open("reviews", { review: target }, { staff: null });
  assert.match(locked.html, /Need PIN/);
  assert.deepEqual(locked.calls, []);
  const list = await open("reviews", { page: "2" });
  assert.match(list.html, /51 total.*Page 2 of 2/);
  assert.match(list.html, /Text 50/);
  assert.equal(list.calls[1].skip, 50);
});
