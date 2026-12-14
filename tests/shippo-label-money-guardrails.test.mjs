import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const {
  classifyShippoTransactionStatus,
  normalizeShippoRateCurrency,
  normalizeShippoShipmentRates,
  shippoCredentialTestMode,
} = await import("../src/lib/shippo.ts");

function source(path) {
  return readFileSync(path, "utf8");
}

describe("Shippo label money guardrails", () => {
  it("releases only terminal provider errors and fences every unknown status", () => {
    assert.equal(classifyShippoTransactionStatus("SUCCESS"), "SUCCESS");
    assert.equal(classifyShippoTransactionStatus("ERROR"), "REJECTED");
    assert.equal(classifyShippoTransactionStatus("WAITING"), "AMBIGUOUS");
    assert.equal(classifyShippoTransactionStatus("QUEUED"), "AMBIGUOUS");
    assert.equal(classifyShippoTransactionStatus(null), "AMBIGUOUS");
  });

  it("derives one explicit provider mode from the credential prefix", () => {
    assert.equal(shippoCredentialTestMode("shippo_test_example"), true);
    assert.equal(shippoCredentialTestMode("shippo_live_example"), false);
    assert.throws(
      () => shippoCredentialTestMode("legacy_example"),
      /does not declare a reviewed test\/live mode/,
    );
  });

  it("keeps a valid label quote without coercing neighboring provider fields", () => {
    const good = { object_id: "valid", currency: "USD", provider: "UPS", amount: "8.75", servicelevel: { name: "Ground" } };
    const result = normalizeShippoShipmentRates([
      null, { ...good, provider: {} }, { ...good, servicelevel: { name: [] } },
      { ...good, currency: ["USD"] }, { ...good, object_id: 1 }, good,
    ]);
    assert.deepEqual(result, normalizeShippoShipmentRates([good]));
    assert.equal(result.length, 1);
    assert.equal(result[0].amount, 875);
    assert.equal(normalizeShippoRateCurrency(["USD"]), null);
    assert.equal(normalizeShippoRateCurrency([]), null);
    assert.equal(normalizeShippoRateCurrency("  "), null);
  });

  it("drops rates that would invalidate a whole seller quote before selecting the top four", () => {
    const good = { object_id: "good", currency: "USD", provider: "UPS", amount: "8.75", servicelevel: { name: "Ground" } };
    const long = "a".repeat(100);
    const nearLimit = { ...good, object_id: "near", provider: "🪵".repeat(100), servicelevel: { name: long.slice(1) } };
    const rows = normalizeShippoShipmentRates([
      { ...good, object_id: "." }, { ...good, object_id: ".." },
      { ...good, object_id: "bad id" }, { ...good, object_id: "x".repeat(256) },
      { ...good, object_id: "null", currency: null }, { ...good, object_id: "spaces", currency: " " },
      { ...good, object_id: "dup" }, { ...good, object_id: "dup", provider: "FedEx", amount: "1.00" },
      { ...good, object_id: "nul", provider: "UP\0S" },
      { ...good, object_id: "combined", provider: long, servicelevel: { name: long } },
      { ...good, object_id: "oversize", servicelevel: { name: long + "a" } },
      nearLimit, good, good,
    ]);
    assert.deepEqual(rows.map(r => r.objectId), ["near", "good"]);
    assert.deepEqual(normalizeShippoShipmentRates({}), []);
  });

  it("keeps carrier and service aliases on labels and refuses contradictory ETA or service for one ID", () => {
    const alias = { object_id: "rate", carrier: "UPS", service: "Ground", amount: "8.50", currency: "usd", estimated_days: 3 };
    const canonical = { ...alias, provider: "UPS", servicelevel: { name: "Ground" } };
    const [rate] = normalizeShippoShipmentRates([alias]);
    assert.equal(rate.provider, "UPS");
    assert.equal(rate.servicelevel_name, "Ground");
    assert.deepEqual(normalizeShippoShipmentRates([alias, canonical]), [rate]);
    for (const change of [{ service: "Air" }, { estimated_days: 2 }, { carrier: "USPS" }]) {
      const different = { ...alias, ...change };
      assert.deepEqual(normalizeShippoShipmentRates([alias, different, alias]), []);
      assert.deepEqual(normalizeShippoShipmentRates([different, alias]), []);
    }
  });

  it("does not offer seller rates without a usable shipment ID", async () => {
    let payload;
    const { shippoRatesMultiPiece } = loadWithStubs("src/lib/shippo.ts", {
      "./env.ts": { requiredProductionEnv: () => "test" },
      "./fetchWithTimeout.ts": { fetchWithTimeout: async () => Response.json(payload) },
      "./textLength.ts": await import("../src/lib/textLength.ts"),
      "./shippingQuoteState.ts": await import("../src/lib/shippingQuoteState.ts"),
    });
    const rates = [{ object_id: "ok", currency: "USD", provider: "UPS", amount: "8.75" }];
    const request = () => shippoRatesMultiPiece({ from: {}, to: {}, parcels: [] });
    for (payload of [null, { rates }, { rates, object_id: 42 }, { rates, object_id: "not valid" }]) {
      assert.deepEqual(await request(), { shipmentId: null, rates: [] });
    }
    payload = { rates, object_id: "shipment" };
    assert.deepEqual(await request(), { shipmentId: "shipment", rates: normalizeShippoShipmentRates(rates) });
  });

  it("normalizes provider shipment rates before label re-quote persistence", () => {
    assert.equal(normalizeShippoRateCurrency(" USD "), "usd");
    assert.equal(normalizeShippoRateCurrency(null), "usd");
    assert.equal(normalizeShippoRateCurrency("US"), null);

    assert.deepEqual(
      normalizeShippoShipmentRates([
        { object_id: "rate_valid", provider: "UPS", servicelevel: { name: "Ground" }, amount: "8.50", currency: "USD", estimated_days: 3 },
        { object_id: "rate_legacy_field", provider: "UPS", servicelevel: { name: "Legacy field" }, amount: "9.00", currency: "USD", est_days: 4 },
        { object_id: "rate_zero", provider: "USPS", servicelevel: { name: "Promo" }, amount: "0", currency: "usd" },
        { object_id: "", provider: "UPS", servicelevel: { name: "Missing id" }, amount: "7.00", currency: "USD" },
        { object_id: "rate_null", provider: "UPS", amount: null, currency: "USD" },
        { object_id: "rate_empty", provider: "UPS", amount: "  ", currency: "USD" },
        { object_id: "rate_nan", provider: "UPS", servicelevel: { name: "NaN" }, amount: "NaN", currency: "USD" },
        { object_id: "rate_negative", provider: "UPS", servicelevel: { name: "Negative" }, amount: "-1.00", currency: "USD" },
        { object_id: "rate_huge", provider: "UPS", servicelevel: { name: "Huge" }, amount: "5000.01", currency: "USD" },
        { object_id: "rate_bad_currency", provider: "UPS", servicelevel: { name: "Bad currency" }, amount: "8.50", currency: "US" },
      ]),
      [
        {
          objectId: "rate_valid",
          provider: "UPS",
          servicelevel_name: "Ground",
          amount: 850,
          currency: "usd",
          est_days: 3,
        },
        {
          objectId: "rate_legacy_field",
          provider: "UPS",
          servicelevel_name: "Legacy field",
          amount: 900,
          currency: "usd",
          est_days: null,
        },
        {
          objectId: "rate_zero",
          provider: "USPS",
          servicelevel_name: "Promo",
          amount: 0,
          currency: "usd",
          est_days: null,
        },
      ],
    );
  });

  it("keeps label purchase costs currency-scoped before Stripe reversal", () => {
    const labelRoute = source("src/app/api/orders/[id]/label/route.ts");
    const authority = source(
      "prisma/migrations/20260901140000_prepare_order_label_authority/migration.sql",
    );

    assert.match(labelRoute, /safeProviderShippingCents\(rate\.amount\)/);
    assert.match(labelRoute, /amountCents !== claim\.amountCents/);
    assert.match(labelRoute, /normalizedCurrency !== claim\.currency/);
    assert.match(labelRoute, /transaction\.test !== shippoCredentialTestMode\(\)/);
    assert.match(labelRoute, /source: "shippo_label_mode_mismatch"/);
    assert.match(labelRoute, /source: "shippo_label_nonterminal_status"/);
    assert.match(authority, /p_amount_cents IS DISTINCT FROM locked_order\."labelClaimExpectedAmountCents"/);
    assert.match(authority, /pg_catalog\.lower\(COALESCE\(p_currency, ''\)\) IS DISTINCT FROM locked_order\."labelClaimCurrency"/);
    assert.doesNotMatch(labelRoute, /Math\.round\(Number\(.*rate.*amount/);
  });

  it("uses the platform address for Shippo label sender email", () => {
    const shippo = source("src/lib/shippo.ts");

    assert.match(
      shippo,
      /const SHIPPO_LABEL_SENDER_EMAIL = "support@thegrainline\.com";/,
    );
    assert.match(
      shippo,
      /address_from:\s*\{[\s\S]*?email:\s*SHIPPO_LABEL_SENDER_EMAIL,[\s\S]*?street1:\s*from\.street1/,
    );
    assert.doesNotMatch(shippo, /address_from:\s*\{[\s\S]*?email:\s*from\.email/);
  });

  it("uses the physical seller's shipping phone for the Shippo sender", () => {
    const shippo = source("src/lib/shippo.ts");
    assert.match(
      shippo,
      /address_from:\s*\{[\s\S]*?phone:\s*from\.phone,[\s\S]*?street1:\s*from\.street1/,
    );
    assert.doesNotMatch(shippo, /SHIPPO_LABEL_SENDER_PHONE/);
  });
});
