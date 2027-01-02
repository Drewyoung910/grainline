import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

async function render(allowed) {
  const page = loadWithStubs("src/app/admin/audit/page.tsx", {
    "@/components/LocalDate": loadWithStubs("src/components/LocalDate.tsx"),
    "@/components/AdminPinGate": { default: () => "PIN required" },
    "@/lib/adminPageAccess": { requireAdminPageAccess: async role => {
      assert.equal(role, "ADMIN");
      return allowed ? { id: "staff" } : null;
    } },
    "@/lib/queryParams": { parseBoundedPositiveIntParam: () => 1 },
    "@/lib/userStaffAccess": { userStaffAdminLabels: async () => [] },
    "@/lib/adminAuditLogAccess": {
      adminAuditLogStaffCount: async () => {
        assert.ok(allowed);
        return 2;
      },
      adminAuditLogStaffPage: async () => [
        { id: "first", adminId: "staff", action: "REMOVE_LISTING", targetType: "listing",
          createdAt: new Date("2026-11-01T06:30:00Z"), targetId: "listing-1",
          reason: "Recorded " + "a".repeat(700) + "\n<final detail>" },
        { id: "second", adminId: "staff", action: "REMOVE_LISTING", targetType: "listing",
          createdAt: new Date("2026-11-01T07:30:00Z"), targetId: "listing-2", reason: "Short reason" },
      ],
    },
  });
  return renderToStaticMarkup(await page.default({ searchParams: Promise.resolve({}) }));
}

test("audit logs distinguish both occurrences of a repeated local time", async () => {
  const html = await render(true);
  assert.match(html, /<time dateTime="2026-11-01T06:30:00.000Z">[^<]*1:30:00 AM CDT<\/time>/);
  assert.match(html, /<time dateTime="2026-11-01T07:30:00.000Z">[^<]*1:30:00 AM CST<\/time>/);
});

test("a long audit reason opens in full and remains plain text behind the admin gate", async () => {
  assert.equal(await render(false), "PIN required");
  const html = await render(true);
  assert.match(html, /<details[^>]*><summary[^>]*>[^<]*reason<\/summary>[^]*Recorded a{700}\n&lt;final detail&gt;[^]*<\/details>/);
  assert.match(html, /Short reason/);
  assert.equal(html.match(/<details/g)?.length, 1);
});
