import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";

const {
  CHECKOUT_SUCCESS_STRIPE_CONCURRENCY,
  CHECKOUT_SUCCESS_SESSION_LIMIT,
  checkCheckoutSessionGroup,
  receiptGroupSource,
  checkoutReceiptPath,
  checkoutSuccessParams,
  checkoutSuccessSessionIds,
} = await import("../src/lib/checkoutSuccessState.ts");

const checkoutSuccessSource = fs.readFileSync(
  new URL("../src/app/checkout/success/page.tsx", import.meta.url),
  "utf8",
);

describe("checkout success session parsing", () => {
  it("survives a repeated session parameter instead of returning a 500", () => {
    assert.deepEqual(
      checkoutSuccessSessionIds(checkoutSuccessParams({
        session_id: ["cs_first", "cs_second"],
        session_ids: ["cs_first,cs_third", "cs_fourth"],
      })),
      { sessionIds: ["cs_first", "cs_third", "cs_fourth"], truncatedCount: 0 },
    );
    assert.deepEqual(checkoutSuccessParams({ session_id: "cs_one" }), { sessionId: "cs_one", sessionIds: undefined, partial: false });
    assert.deepEqual(checkoutSuccessParams(null), { sessionId: undefined, sessionIds: undefined, partial: false });
  });

  it("drops session ids with characters Stripe never uses, such as NUL", () => {
    assert.deepEqual(
      checkoutSuccessSessionIds({
        sessionId: "cs_test_a1B2",
        sessionIds: "cs_\u0000,cs_bad id,cs_test_a1B2,cs_live_c3",
      }),
      { sessionIds: ["cs_test_a1B2", "cs_live_c3"], truncatedCount: 0 },
    );
  });

  it("dedupes comma-separated checkout session ids while preserving order", () => {
    assert.deepEqual(
      checkoutSuccessSessionIds({
        sessionId: "cs_last",
        sessionIds: "cs_first,not-a-session, cs_last, cs_second",
      }),
      {
        sessionIds: ["cs_first", "cs_last", "cs_second"],
        truncatedCount: 0,
      },
    );
  });

  it("does not silently truncate legitimate carts after ten sessions", () => {
    const ids = Array.from({ length: 12 }, (_, index) => `cs_${index}`);
    assert.deepEqual(
      checkoutSuccessSessionIds({
        sessionId: ids[11],
        sessionIds: ids.slice(0, 11).join(","),
      }),
      {
        sessionIds: ids,
        truncatedCount: 0,
      },
    );
  });

  it("returns a truncation count only past the explicit receipt limit", () => {
    const ids = Array.from({ length: CHECKOUT_SUCCESS_SESSION_LIMIT + 2 }, (_, index) => `cs_${index}`);
    const result = checkoutSuccessSessionIds({
      sessionId: ids.at(-1),
      sessionIds: ids.slice(0, -1).join(","),
    });

    assert.equal(result.sessionIds.length, CHECKOUT_SUCCESS_SESSION_LIMIT);
    assert.deepEqual(result.sessionIds, [...ids.slice(0, CHECKOUT_SUCCESS_SESSION_LIMIT - 1), ids.at(-1)]);
    assert.equal(result.truncatedCount, 2);
  });

  it("bounds provider group checks and preserves same, foreign and unknown outcomes", async () => {
    const sessionIds = Array.from({ length: 8 }, (_, index) => `cs_${index}`);
    let active = 0;
    let peak = 0;
    const checked = await checkCheckoutSessionGroup({
      sessionIds,
      buyerId: "buyer",
      source: receiptGroupSource({
        id: "cs_primary", mode: "payment", livemode: false, status: "complete", payment_status: "paid",
        metadata: { buyerId: "buyer", checkoutGroupId: "group" },
      }),
      livemode: false,
      retrieveSession: async (id) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setImmediate(resolve));
        active -= 1;
        if (id === "cs_6") throw new Error("controlled provider failure");
        return {
          mode: "payment", status: "complete", livemode: false,
          id: id === "cs_5" ? "cs_different" : id,
          payment_status: id === "cs_4" ? "unpaid" : "paid",
          metadata: { buyerId: id === "cs_7" ? "other" : "buyer", checkoutGroupId: "group" },
        };
      },
    });

    assert.ok(peak <= CHECKOUT_SUCCESS_STRIPE_CONCURRENCY);
    assert.equal(checked.find(({ id }) => id === "cs_4")?.status, "unknown");
    assert.equal(checked.find(({ id }) => id === "cs_5")?.status, "unknown");
    assert.equal(checked.find(({ id }) => id === "cs_6")?.status, "unknown");
    assert.equal(checked.find(({ id }) => id === "cs_7")?.status, "foreign");
    assert.equal(checked.find(({ id }) => id === "cs_0")?.status, "same");
  });

  it("keeps client secrets out of receipt links and the sign-in return path", () => {
    const secret = "cs_test_one_secret_abc";
    const params = checkoutSuccessParams({ session_id: "cs_a", session_ids: "cs_b," + secret });
    assert.equal(params.partial, true);
    assert.deepEqual(checkoutSuccessSessionIds(params).sessionIds, ["cs_b", "cs_a"]);
    assert.equal(checkoutReceiptPath(secret, ["cs_a"]), "/account/orders");
    assert.equal(checkoutReceiptPath("cs_a", [secret, "cs_b"]), "/checkout/success?session_id=cs_a&session_ids=cs_b&partial=1");
  });

  it("rejects overlong checkout session ids before the database boundary", () => {
    const overlongSessionId = `cs_${"x".repeat(253)}`;
    assert.deepEqual(
      checkoutSuccessSessionIds({
        sessionId: "cs_current",
        sessionIds: `${overlongSessionId},cs_prior`,
      }),
      {
        sessionIds: ["cs_prior", "cs_current"],
        truncatedCount: 0,
      },
    );
  });

  it("keeps the success page read-only after Stripe payment", () => {
    assert.doesNotMatch(checkoutSuccessSource, /\b(?:prisma|tx)\.order\.create\s*\(/);
    assert.doesNotMatch(checkoutSuccessSource, /prisma\.\$transaction/);
    assert.match(checkoutSuccessSource, /webhook is the only order writer/);
    assert.match(checkoutSuccessSource, /sessionMetadata\.buyerId/);
    assert.match(checkoutSuccessSource, /readBuyerCheckoutReceipts\(me\.id, sessionIds\)/);
    assert.match(checkoutSuccessSource, /readBuyerCheckoutReceipts\(me\.id, \[sessionId\]\)/);
    assert.doesNotMatch(checkoutSuccessSource, /\b(?:prisma|tx|client)\.order\b/);
  });
});

it("keeps secrets and invalid primary handles out of receipt lookups", () => {
  for (const id of ["cs_bad id", "cs_test_secret_private", "cs_" + "x".repeat(253)]) {
    const parsed = checkoutSuccessParams({ session_id: [id, "cs_other"], session_ids: [id, "cs_good"] });
    assert.equal(parsed.sessionId, undefined);
    assert.deepEqual(checkoutSuccessSessionIds(parsed).sessionIds, ["cs_good"]);
  }
});
