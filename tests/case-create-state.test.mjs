import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const {
  CASE_WINDOW_DAYS,
  caseEstimatedDeliveryBlockMessage,
  caseWindowClosedMessage,
  caseWindowClosesAt,
  caseWindowReferenceDate,
  isOrderCaseWindowClosed,
} = await import("../src/lib/caseCreateState.ts");
const route = readFileSync("src/app/api/cases/route.ts", "utf8");
const buyerOrderPage = readFileSync("src/app/dashboard/orders/[id]/page.tsx", "utf8");

describe("case create state", () => {
  it("keeps the case deadline and payment dispute guidance consistent across public pages", () => {
    // The Terms keep their current wording until the attorney's review; add
    // "terms" here when that text is approved.
    for (const file of ["help/shipping-and-returns", "help/trust-and-safety", "seller-handbook"]) {
      const copy = readFileSync("src/app/" + file + "/page.tsx", "utf8")
        .replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
      assert.match(copy, /30(?: days|-day case window) after (?:the )?recorded delivery or pickup/i, file);
      assert.match(copy, /If neither is recorded, [^.]*estimated delivery date/i, file);
    }
  });

  it("includes the estimated delivery date in early case-block errors", () => {
    assert.equal(
      caseEstimatedDeliveryBlockMessage(new Date("2026-05-12T16:30:00.000Z")),
      "You can open a case after the estimated delivery date (May 12, 2026) if the order still has not arrived.",
    );
  });

  it("uses a shared 30-day case window from the current delivery reference date", () => {
    assert.equal(CASE_WINDOW_DAYS, 30);

    const estimatedOnlyOrder = {
      fulfillmentStatus: "SHIPPED",
      estimatedDeliveryDate: "2026-05-01T12:00:00.000Z",
    };
    assert.equal(
      caseWindowReferenceDate(estimatedOnlyOrder)?.toISOString(),
      "2026-05-01T12:00:00.000Z",
    );
    assert.equal(
      caseWindowClosesAt(estimatedOnlyOrder)?.toISOString(),
      "2026-05-31T12:00:00.000Z",
    );
    assert.equal(isOrderCaseWindowClosed(estimatedOnlyOrder, new Date("2026-05-30T12:00:00.000Z")), false);
    assert.equal(isOrderCaseWindowClosed(estimatedOnlyOrder, new Date("2026-06-01T12:00:00.000Z")), true);

    const deliveredOrder = {
      fulfillmentStatus: "DELIVERED",
      estimatedDeliveryDate: "2026-05-01T12:00:00.000Z",
      deliveredAt: "2026-05-04T12:00:00.000Z",
    };
    assert.equal(
      caseWindowReferenceDate(deliveredOrder)?.toISOString(),
      "2026-05-04T12:00:00.000Z",
    );

    const pickedUpOrder = {
      fulfillmentStatus: "PICKED_UP",
      estimatedDeliveryDate: "2026-05-01T12:00:00.000Z",
      pickedUpAt: "2026-05-03T12:00:00.000Z",
    };
    assert.equal(
      caseWindowReferenceDate(pickedUpOrder)?.toISOString(),
      "2026-05-03T12:00:00.000Z",
    );

    assert.equal(
      caseWindowClosedMessage(new Date("2026-05-31T12:00:00.000Z")),
      "The case window for this order closed on May 31, 2026.",
    );
  });

  it("returns a friendly conflict for exact Case-open replays", () => {
    assert.match(route, /if \(result\.action === "replay"\)/);
    assert.match(route, /A case is already open for this order\./);
    assert.match(route, /status: 409/);
  });

  it("delegates race-safe eligibility to the fixed authority and retains buyer-page guidance", () => {
    assert.match(route, /await openCaseWithFixedAuthority\(/);
    assert.doesNotMatch(route, /isOrderCaseWindowClosed\(order, now\)/);
    assert.doesNotMatch(route, /caseWindowClosedMessage\(caseWindowClosesAt\(order\)\)/);

    assert.match(
      buyerOrderPage,
      /const deauthorizedPendingCaseAccess =\s*order\.deauthorizedCaseAccess && status === "PENDING"/,
    );
    assert.match(
      buyerOrderPage,
      /const caseWindowClosed =\s*!deauthorizedPendingCaseAccess && isOrderCaseWindowClosed\(order, now\)/,
    );
    assert.match(buyerOrderPage, /\(deliveryPassed \|\| order\.deauthorizedCaseAccess \|\| order\.sellerUserId === null \|\| order\.reviewNeeded\)/);
    assert.match(buyerOrderPage, /!caseWindowClosed/);
    assert.match(buyerOrderPage, /!hasRefund/);
    assert.match(buyerOrderPage, /closed on <LocalDate date=\{caseWindowClosedAt\} precise/);
  });
});

it("shipping help tells buyers how to check returns if the maker left the policy blank", () => {
  const help = readFileSync("src/app/help/shipping-and-returns/page.tsx", "utf8")
    .replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  assert.match(help, /ask the maker before buying/i);
  assert.match(help, /open a case/i);
});
