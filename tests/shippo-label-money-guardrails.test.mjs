import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { shippoJson } from "../src/lib/shippoHttp.ts";
import {
  consistentShippoRate,
  isDefinitiveLabelRejection,
  matchesShippoRateId,
  providerTrackingNumber,
} from "../src/lib/shippoRateEvidence.ts";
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

async function shippoClient(request, key = "shippo_test_fixture") {
  return loadWithStubs("src/lib/shippo.ts", {
    "./env.ts": { requiredProductionEnv: () => key },
    "./shippoHttp.ts": { shippoJson: (url, init, limits) => shippoJson(url, init, limits, request) },
    "./textLength.ts": await import("../src/lib/textLength.ts"),
    "./shippingQuoteState.ts": await import("../src/lib/shippingQuoteState.ts"),
  });
}

describe("Shippo label money guardrails", () => {
  it("binds the smoke check to the test credential that will actually send the request", async () => {
    const client = await shippoClient(assert.fail);
    const live = await shippoClient(assert.fail, "shippo_live_fixture");
    client.assertShippoTestCredential("shippo_test_fixture");
    assert.throws(() => client.assertShippoTestCredential("shippo_test_other"), /configured test-mode/);
    assert.throws(() => live.assertShippoTestCredential("shippo_test_fixture"), /configured test-mode/);
    assert.throws(() => live.assertShippoTestCredential("shippo_live_fixture"), /configured test-mode/);
  });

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

  it("binds carrier transaction evidence to the claimed rate and claim id", () => {
    const claim = { claimId: "claim_1", rateObjectId: "rate_1" };
    const rejected = {
      status: "ERROR",
      metadata: claim.claimId,
      object_id: "transaction_1",
      rate: claim.rateObjectId,
      label_url: null,
      tracking_number: null,
    };

    assert.equal(isDefinitiveLabelRejection(rejected, claim), true);
    for (const changed of [
      { metadata: "other" },
      { object_id: "bad id" },
      { rate: "rate_2" },
      { label_url: "https://example.test/label.pdf" },
      { tracking_number: "tracking_1" },
    ]) {
      assert.equal(isDefinitiveLabelRejection({ ...rejected, ...changed }, claim), false);
    }

    assert.equal(matchesShippoRateId("rate_1", "rate_1"), true);
    assert.equal(matchesShippoRateId("/rates/rate_1/", "rate_1"), true);
    assert.equal(matchesShippoRateId("https://api.goshippo.com/rates/rate_1", "rate_1"), true);
    assert.equal(matchesShippoRateId("https://example.test/rates/rate_1", "rate_1"), false);
  });

  it("rejects contradictory rate fields and malformed tracking before persistence", () => {
    const expected = { rateObjectId: "rate_1", amountCents: 875, currency: "usd" };
    const rate = {
      object_id: expected.rateObjectId,
      amount: "8.75",
      currency: "USD",
      provider: "UPS",
      test: true,
    };

    assert.equal(consistentShippoRate(rate, expected, true), true);
    assert.equal(consistentShippoRate({ ...rate, amount: "8.76" }, expected, true), false);
    assert.equal(consistentShippoRate({ ...rate, currency: "cad" }, expected, true), false);
    assert.equal(consistentShippoRate({ ...rate, test: false }, expected, true), false);
    assert.equal(consistentShippoRate({ ...rate, provider: "FedEx" }, expected, true, "UPS"), false);
    assert.equal(providerTrackingNumber(" tracking_1 "), "tracking_1");
    assert.equal(providerTrackingNumber("   "), null);
    assert.throws(() => providerTrackingNumber("bad\0tracking"), /tracking number is invalid/);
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
    const { shippoRatesMultiPiece } = await shippoClient(async () => Response.json(payload));
    const rates = [{ object_id: "ok", currency: "USD", provider: "UPS", amount: "8.75" }];
    const request = () => shippoRatesMultiPiece({ from: {}, to: {}, parcels: [] });
    for (payload of [null, { rates }, { rates, object_id: 42 }, { rates, object_id: "not valid" }]) {
      assert.deepEqual(await request(), { shipmentId: null, rates: [] });
    }
    payload = { rates: rates.map(rate => ({ ...rate, shipment: "shipment" })), status: "SUCCESS", object_id: "shipment" };
    assert.deepEqual(await request(), { shipmentId: "shipment", rates: normalizeShippoShipmentRates(rates) });
  });

  it("binds selectable postage to the completed shipment and credential mode", async () => {
    let payload;
    const { shippoRatesMultiPiece } = await shippoClient(async () => Response.json(payload));
    const request = () => shippoRatesMultiPiece({ from: {}, to: {}, parcels: [] });
    const rate = { object_id: "ground", currency: "USD", amount: "8.75", provider: "UPS", test: true, shipment: "box" };
    const good = { object_id: "box", status: "SUCCESS", test: true, rates: [rate] };
    for (payload of [
      { ...good, status: "QUEUED" }, { ...good, test: false }, { ...good, test: "true" },
      { ...good, rates: [{ ...rate, shipment: "other" }] },
      { ...good, rates: [{ ...rate, shipment: null }] },
      { ...good, rates: [{ ...rate, test: false }, rate] },
      { ...good, rates: [rate, { ...rate, shipment: "other" }, rate] },
    ]) assert.deepEqual((await request()).rates, [], JSON.stringify(payload));
    payload = { ...good, rates: [rate, { ...rate, object_id: "other", shipment: "old" }] };
    assert.deepEqual((await request()).rates, normalizeShippoShipmentRates([rate]));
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
    assert.match(labelRoute, /isDefinitiveLabelRejection\(transaction, claim\)/);
    assert.match(labelRoute, /transaction\.metadata !== claim\.claimId/);
    assert.match(labelRoute, /providerTrackingNumber\(transaction\.tracking_number\)/);
    assert.match(
      labelRoute,
      /providerOutcome === "REJECTED" && providerRecord\.outcome === "released"/,
    );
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

describe("Complete carrier responses", () => {
  it("does not accept a late label body after cancellation or repeat the purchase", async () => {
    const caller = new AbortController();
    let attempts = 0;
    let cancelled = false;
    const request = async () => {
      attempts++;
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"status":"SUCCESS"}'));
        },
        cancel() { cancelled = true; },
      }));
    };
    const { shippoRequest } = await shippoClient(request);
    const response = shippoRequest("/transactions/", { method: "POST", signal: caller.signal });
    await new Promise(resolve => setImmediate(resolve));
    caller.abort();
    // The aborted stream must settle even if the carrier never closes it.
    await assert.rejects(response, { name: "AbortError" });
    assert.equal(cancelled, true);
    assert.equal(attempts, 1);
  });

  it("bounds decoded bytes for both quote paths and rejects partial or malformed success", async () => {
    let reply;
    const request = async () => reply();
    const { shippoRequest, shippoRatesMultiPiece } = await shippoClient(request);
    for (reply of [
      () => new Response('{"object_id":"shipment"}' + " ".repeat(2 * 1024 * 1024)),
      () => new Response("{}", { status: 206 }),
      () => new Response(new Uint8Array([34, 255, 34])),
      () => new Response("{}", { headers: { "content-length": "9999999" } }),
    ]) {
      await assert.rejects(shippoRequest("/shipments/", { method: "POST" }));
      await assert.rejects(shippoRatesMultiPiece({ from: {}, to: {}, parcels: [] }));
    }
  });

  it("enforces the deadline through the last byte and stops reading on overflow", async () => {
    const url = "https://api.goshippo.com/transactions/";
    for (const bytes of [2, 3]) {
      let cancelled = false;
      const response = new Response(new ReadableStream({
        start(c) { c.enqueue(new TextEncoder().encode("{}".padEnd(bytes))); },
        cancel() { cancelled = true; },
      }));
      const watchdog = setTimeout(() => {}, 1000);
      try {
        await assert.rejects(shippoJson(url, {}, { timeoutMs: 30, maxBytes: 2 }, async () => response),
          bytes === 2 ? { name: "TimeoutError" } : /size bound/);
        assert.equal(cancelled, true);
      } finally {
        clearTimeout(watchdog);
      }
    }
  });

  it("accepts complete 201 purchases with split Unicode and keeps secrets and addresses out of errors", async () => {
    const encoder = new TextEncoder();
    const json = encoder.encode('{"name":"🪵"}');
    const { shippoRequest } = await shippoClient(async (url, init) => {
      assert.equal(url, "https://api.goshippo.com/transactions/");
      assert.equal(init.headers.get("Authorization"), "ShippoToken shippo_test_fixture");
      assert.equal(init.cache, "no-store");
      assert.equal(init.redirect, "error");
      return new Response(new ReadableStream({
        start(c) { c.enqueue(json.slice(0, 11)); c.enqueue(json.slice(11)); c.close(); },
      }), { status: 201 });
    });
    assert.deepEqual(await shippoRequest("/transactions/", { method: "POST" }), { name: "🪵" });
    const bad = await shippoClient(async () => new Response('{"address":"private","email":"sample@example.test"}',
      { status: 500, statusText: "private" }));
    await assert.rejects(bad.shippoRequest("/shipments/"), { message: "Shippo request failed with HTTP 500" });
  });
});
