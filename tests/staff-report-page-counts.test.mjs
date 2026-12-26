import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const after = { afterCreatedAt: "2026-12-01T00:00:00.000Z", afterId: "earlier" };
async function queue(count, returned, { cursor = false, staff = true } = {}) {
  const reads = [];
  const Page = loadWithStubs(resolve("src/app/admin/reports/page.tsx"), {
    "next/link": { default: "a" },
    "@/components/AdminPinGate": { default: () => "Staff PIN" },
    "@/lib/adminPageAccess": { requireAdminPageAccess: () => staff ? { id: "actor", role: "EMPLOYEE" } : null },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient() { reads.push("client"); return {}; } },
    "@/lib/userStaffAccess": { userStaffAdminLabels: () => [] },
    "@/lib/userReportAccess": {
      userReportStaffOpenCount(_, actorId) {
        assert.equal(actorId, "actor");
        reads.push("count");
        return count;
      },
      userReportStaffOpenPage(_, { actorUserId, cursor: position, limit }) {
        assert.equal(actorUserId, "actor");
        assert.equal(limit, 26);
        assert.equal(position?.id, cursor ? after.afterId : undefined);
        reads.push("page");
        return Array.from({ length: returned }, (_, i) => ({
          id: "item-" + (i + 1), reporterId: "sender", reportedId: "target", reason: "OTHER",
          targetType: null, targetId: null, details: "Report " + (i + 1), createdAt: new Date("2026-12-02T00:00:00Z"),
        }));
      },
      userReportStaffTopReporters() { reads.push("top"); return []; },
    },
  }).default;
  const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve(cursor ? after : {}) }));
  assert.deepEqual(reads, staff ? ["client", "count", "page", "top"] : []);
  return html;
}

for (const [count, returned] of [[0, 1], [1, 0], [2, 1], [0, 0], [25, 25]]) {
  test("complete first report page shows its exact size for separate count " + count + " and rows " + returned, async () => {
    const html = await queue(count, returned);
    assert.ok(html.includes("User Reports (" + returned + " open)"), html.match(/<h1.*?<\/h1>/)?.[0]);
    assert.equal(html.includes("No open reports."), returned === 0);
    assert.equal((html.match(/>Report \d+</g) ?? []).length, returned);
    assert.doesNotMatch(html, /Next 25/);
  });
}

test("a partial first page counts the lookahead as evidence without showing a 26th report", async () => {
  for (const [count, label] of [[25, "at least 26"], [45, "45"]]) {
    const html = await queue(count, 26);
    assert.ok(html.includes("User Reports (" + label + " open)"), html.match(/<h1.*?<\/h1>/)?.[0]);
    assert.match(html, /Next 25/);
    assert.match(html, /afterId=item-25"/);
    assert.doesNotMatch(html, />Report 26</);
  }
});

test("a cursor preserves a plausible global total, even past the end, and bounds an impossible one", async () => {
  for (const [count, returned, label] of [[28, 3, "28"], [22, 0, "22"], [0, 3, "at least 3"]]) {
    const html = await queue(count, returned, { cursor: true });
    assert.ok(html.includes("User Reports (" + label + " open)"), html.match(/<h1.*?<\/h1>/)?.[0]);
    assert.match(html, /Back to first/);
    assert.equal(html.includes("No more open reports past this point."), returned === 0);
  }
});

test("the staff PIN gate still precedes all report reads", async () => {
  assert.match(await queue(0, 0, { staff: false }), /Staff PIN/);
});
