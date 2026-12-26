import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const { safeNotificationPath } = await import("../src/lib/notificationLinks.ts");

describe("notification links", () => {
  it("allows internal paths with query strings and hashes", () => {
    assert.equal(safeNotificationPath("/account?tab=notifications#latest"), "/account?tab=notifications#latest");
  });

  it("rejects external, scheme, protocol-relative, and backslash links", () => {
    assert.equal(safeNotificationPath("https://example.com/account"), null);
    assert.equal(safeNotificationPath("javascript:alert(1)"), null);
    assert.equal(safeNotificationPath("//example.com/account"), null);
    // URL normalization can turn this same-origin-looking input into a
    // protocol-relative path. Never return it to the client router.
    assert.equal(safeNotificationPath("/account/..//example.com/account"), null);
    assert.equal(safeNotificationPath("/\\example.com"), null);
  });

  it("routes only stored Case alerts to stable participant-page anchors", () => {
    for (const section of ["orders", "sales"]) {
      const path = `/dashboard/${section}/abc-1?casePage=2`;
      assert.equal(safeNotificationPath(path, "CASE_MESSAGE"), `${path}#case-thread`);
      assert.equal(safeNotificationPath(path, "CASE_RESOLVED"), `${path}#case-thread`);
      assert.equal(
        safeNotificationPath(path, "CASE_OPENED"),
        `${path}#${section === "sales" ? "case-status" : "case-thread"}`,
      );
      assert.equal(safeNotificationPath(path, "NEW_ORDER"), path);
      assert.equal(
        safeNotificationPath(`${path}#existing`, "CASE_MESSAGE"),
        `${path}#existing`,
      );
    }
    assert.equal(
      safeNotificationPath("/admin/cases/abc", "CASE_MESSAGE"),
      "/admin/cases/abc",
    );
  });

  it("keeps every generated Case target backed by a stable page anchor", () => {
    const buyer = readFileSync("src/app/dashboard/orders/[id]/page.tsx", "utf8");
    const seller = readFileSync("src/app/dashboard/sales/[orderId]/page.tsx", "utf8");

    assert.match(buyer, /<section id="case-thread" className="[^"]*scroll-mt-/);
    assert.match(seller, /<section id="case-thread" className="[^"]*scroll-mt-/);
    assert.match(seller, /id="case-status" className="[^"]*scroll-mt-/);
  });
});
