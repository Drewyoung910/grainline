import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const {
  DEFAULT_FALLBACK_SHIPPING_CENTS,
  MAX_FALLBACK_SHIPPING_CENTS,
  MAX_PROVIDER_SHIPPING_CENTS,
  MIN_FALLBACK_SHIPPING_CENTS,
  SELLER_FLAT_RATE_OBJECT_ID,
  SELLER_FREE_RATE_OBJECT_ID,
  carrierMatchesPreference,
  filterShippoRatesForCheckout,
  isQuoteOnlyRateObjectId,
  preferredAutomaticShippingRate,
  quoteOnlyRateObjectId,
  resolveSellerCheckoutShippingPolicy,
  safeFallbackShippingCents,
  safeProviderShippingCents,
  safeShippingEstimatedDays,
} = await import("../src/lib/shippingQuoteState.ts");
const { SHIPPING_ESTIMATED_DAYS_MAX, shippingServiceTitle } = await import("../src/lib/shippingRateBounds.ts");

const normalizeShippoRatesForCheckout = rates => filterShippoRatesForCheckout({ rates, currency: "usd" }).rates;

describe("shipping quote state helpers", () => {
  it("clamps configured fallback shipping to the minimum buyer-visible amount", () => {
    assert.equal(safeFallbackShippingCents(null), DEFAULT_FALLBACK_SHIPPING_CENTS);
    assert.equal(safeFallbackShippingCents(undefined), DEFAULT_FALLBACK_SHIPPING_CENTS);
    assert.equal(safeFallbackShippingCents(0), MIN_FALLBACK_SHIPPING_CENTS);
    assert.equal(safeFallbackShippingCents(499), MIN_FALLBACK_SHIPPING_CENTS);
    assert.equal(safeFallbackShippingCents(999.6), 1000);
    assert.equal(safeFallbackShippingCents(5001), MAX_FALLBACK_SHIPPING_CENTS);
    assert.equal(safeFallbackShippingCents(99999999), MAX_FALLBACK_SHIPPING_CENTS);
  });

  it("requires an explicit amount, including for free shipping", () => {
    for (const amount of [undefined, null, "", "  ", false, [], "0x10", "1e2", "-0.001", "0.001", 0.001]) {
      assert.equal(safeProviderShippingCents(amount), null, JSON.stringify(amount));
    }
    assert.equal(safeProviderShippingCents(" 0.00 "), 0);
    assert.equal(safeProviderShippingCents(" 8.50 "), 850);
  });

  it("drops malformed or extreme provider shipping amounts before signing", () => {
    assert.equal(safeProviderShippingCents("12.345"), 1235);
    assert.equal(safeProviderShippingCents("1.005"), 101);
    assert.equal(safeProviderShippingCents(1.005), 101);
    assert.equal(safeProviderShippingCents(" 1.005 "), 101);
    assert.equal(safeProviderShippingCents("1.004999999999999999"), 100);
    assert.equal(safeProviderShippingCents("0.005"), 1);
    assert.equal(safeProviderShippingCents("0.004"), null);
    assert.equal(safeProviderShippingCents("4999.995"), 500000);
    assert.equal(safeProviderShippingCents("5000.005"), null);
    assert.equal(safeProviderShippingCents(0), 0);
    assert.equal(safeProviderShippingCents("0"), 0);
    assert.equal(safeProviderShippingCents("-1"), null);
    assert.equal(safeProviderShippingCents("NaN"), null);
    assert.equal(safeProviderShippingCents(Infinity), null);
    assert.equal(safeProviderShippingCents((MAX_PROVIDER_SHIPPING_CENTS / 100) + 0.01), null);
  });

  it("honors seller flat and free-shipping settings without breaking legacy calculated shops", () => {
    assert.deepEqual(resolveSellerCheckoutShippingPolicy({
      useCalculatedShipping: false,
      flatRateCents: 1200,
      freeShippingOverCents: 5000,
      itemsSubtotalCents: 4900,
    }), {
      useCalculatedShipping: false,
      configuredRate: {
        objectId: SELLER_FLAT_RATE_OBJECT_ID,
        amountCents: 1200,
        label: "Flat shipping",
        carrier: "seller-flat",
        service: "flat",
      },
      ignoredStandaloneFreeThreshold: false,
    });

    assert.equal(resolveSellerCheckoutShippingPolicy({
      useCalculatedShipping: false,
      flatRateCents: 1200,
      freeShippingOverCents: 5000,
      itemsSubtotalCents: 5000,
    }).configuredRate?.objectId, SELLER_FREE_RATE_OBJECT_ID);
    assert.equal(resolveSellerCheckoutShippingPolicy({
      useCalculatedShipping: true,
      flatRateCents: 1200,
      freeShippingOverCents: 5000,
      itemsSubtotalCents: 5000,
    }).useCalculatedShipping, true);

    const legacyDefault = resolveSellerCheckoutShippingPolicy({
      useCalculatedShipping: false,
      flatRateCents: null,
      freeShippingOverCents: null,
      itemsSubtotalCents: 5000,
    });
    assert.equal(legacyDefault.useCalculatedShipping, true);
    assert.equal(legacyDefault.configuredRate, null);
  });

  it("describes the exact item subtotal where a flat rate becomes free, including backup rates", () => {
    for (const useCalculatedShipping of [false, true]) {
      const quote = itemsSubtotalCents => resolveSellerCheckoutShippingPolicy({
        useCalculatedShipping, flatRateCents: 700, freeShippingOverCents: 5000, itemsSubtotalCents,
      });
      assert.equal(quote(4999).configuredRate.amountCents, 700);
      assert.equal(quote(5000).configuredRate.amountCents, 0);
      assert.equal(quote(5001).configuredRate.amountCents, 0);
      assert.equal(quote(5000).useCalculatedShipping, useCalculatedShipping);
    }
    const settings = readFileSync("src/app/dashboard/seller/page.tsx", "utf8");
    assert.match(settings, />Free shipping threshold \(\$\)<\/label>/);
    assert.match(settings, /name="freeShippingOver"[^>]*aria-describedby="seller-free-shipping-help"/);
    assert.match(settings, /id="seller-free-shipping-help"[^>]*>[^<]*item subtotal from your shop reaches this amount/);
    for (const text of [settings, readFileSync("src/app/seller-handbook/page.tsx", "utf8")]) {
      assert.match(text.replace(/\s+/g, " "), /threshold applies only to the backup flat rate/i);
    }
  });

  it("does not treat a standalone free threshold or malformed seller money as a shipping mode", () => {
    const standaloneFree = resolveSellerCheckoutShippingPolicy({
      useCalculatedShipping: false,
      flatRateCents: null,
      freeShippingOverCents: 5000,
      itemsSubtotalCents: 9000,
    });
    assert.equal(standaloneFree.useCalculatedShipping, true);
    assert.equal(standaloneFree.configuredRate, null);
    assert.equal(standaloneFree.ignoredStandaloneFreeThreshold, true);

    for (const invalid of [-1, 1.5, MAX_PROVIDER_SHIPPING_CENTS + 1, Number.NaN]) {
      assert.equal(resolveSellerCheckoutShippingPolicy({
        useCalculatedShipping: false,
        flatRateCents: invalid,
        freeShippingOverCents: null,
        itemsSubtotalCents: 1000,
      }).configuredRate, null);
    }
  });

  it("keeps the singleton SiteConfig seed migration in place", () => {
    const migration = readFileSync(
      "prisma/migrations/20260521161000_seed_site_config_and_fallback_cap/migration.sql",
      "utf8",
    );

    assert.match(migration, /INSERT INTO "SiteConfig" \("id", "fallbackShippingCents"\)/);
    assert.match(migration, /VALUES \(1, 1500\)/);
    assert.match(migration, /ON CONFLICT \("id"\) DO NOTHING/);
  });

  it("matches preferred carriers exactly without substring false positives", () => {
    assert.equal(carrierMatchesPreference({ provider: "UPS" }, "ups"), true);
    assert.equal(carrierMatchesPreference({ provider: "UPS Ground" }, "UPS"), true);
    assert.equal(carrierMatchesPreference({ provider: "UPSERT Logistics" }, "UPS"), false);
    assert.equal(carrierMatchesPreference({ provider: "USPS" }, "UPS"), false);
  });

  it("marks Shippo checkout quotes as quote-only instead of purchasable label rates", () => {
    assert.equal(quoteOnlyRateObjectId(" rate_123 "), "quote-only:rate_123");
    assert.equal(quoteOnlyRateObjectId(""), "");
    assert.equal(quoteOnlyRateObjectId(null), "");
    assert.equal(quoteOnlyRateObjectId("rate id"), "");
    assert.equal(quoteOnlyRateObjectId("x".repeat(244)).length, 255);
    assert.equal(quoteOnlyRateObjectId("x".repeat(245)), "");
    assert.equal(quoteOnlyRateObjectId("x".repeat(256)), "");
    assert.equal(isQuoteOnlyRateObjectId("quote-only:rate_123"), true);
    assert.equal(isQuoteOnlyRateObjectId("rate_123"), false);
    assert.equal(isQuoteOnlyRateObjectId(" pickup "), false);
  });

  it("normalizes only provider rates that checkout can actually accept", () => {
    const rates = normalizeShippoRatesForCheckout([
      {
        object_id: "rate_1",
        amount: "12.34",
        currency: "USD",
        provider: "UPS",
        servicelevel: { name: "Ground" },
        estimated_days: 4,
      },
      {
        object_id: "rate_1",
        amount: "12.340",
        currency: "usd",
        carrier: "UPS",
        service: "Ground",
        estimated_days: 4,
      },
      { object_id: null, amount: "8.00", currency: "USD", provider: "USPS", service: "Ground" },
      { object_id: "rate_2", amount: "8.00", currency: "USD", provider: "", service: "Ground" },
    ]);

    assert.deepEqual(rates, [{
      objectId: "quote-only:rate_1",
      amountCents: 1234,
      carrier: "UPS",
      service: "Ground",
      estDays: 4,
      label: "UPS Ground (4d)",
    }]);
  });

  it("never chooses between contradictory terms for a reused carrier ID", () => {
    const offer = { object_id: "same", amount: "61.00", provider: "UPS", service: "Ground", currency: "USD", estimated_days: 4 };
    const other = { ...offer, object_id: "other", amount: "0" };
    for (const change of [
      { amount: "270.00" }, { amount: "0" }, { currency: "CAD" }, { provider: "FedEx" },
      { service: "Air" }, { estimated_days: 3 }, { estimated_days: null },
    ]) {
      const conflict = { ...offer, ...change, object_id: " same " };
      for (const rates of [[offer, conflict, offer], [conflict, offer], [offer, conflict]]) {
        assert.deepEqual(normalizeShippoRatesForCheckout(rates), []);
        assert.deepEqual(normalizeShippoRatesForCheckout([...rates, other]), normalizeShippoRatesForCheckout([other]));
      }
    }
  });

  it("keeps the cheapest eligible service even when it arrives after twelve expensive quotes", () => {
    const rate = { currency: "USD", provider: "UPS", service: "Express", amount: "270.00" };
    const response = [
      ...Array.from({ length: 12 }, (_, i) => ({ ...rate, object_id: String(i) })),
      { ...rate, object_id: "other", provider: "USPS", amount: "1.00" },
      { ...rate, object_id: "ground", service: "Ground", amount: "122.00" },
    ];
    const filtered = filterShippoRatesForCheckout({ currency: "usd", preferredCarriers: ["UPS"], rates: response });
    const shown = filtered.rates.slice(0, 12);
    assert.equal(shown.length, 12);
    assert.deepEqual(shown.slice(0, 3).map(r => r.objectId), ["quote-only:ground", "quote-only:0", "quote-only:1"]);
    assert.equal(preferredAutomaticShippingRate(shown).amountCents, 12200);
  });

  it("keeps usable rates when one carrier returns a malformed row", () => {
    const good = { currency: "USD", provider: "UPS", service: "Ground", amount: "8.75", object_id: "ok" };
    for (const invalid of [
      null, 3, [], { ...good, object_id: 19 }, { ...good, provider: {} },
      { ...good, servicelevel: { name: [] } }, { ...good, service: 1 },
      { ...good, carrier: ["UPS"], provider: null },
    ]) {
      assert.deepEqual(normalizeShippoRatesForCheckout([invalid, good, invalid]),
        normalizeShippoRatesForCheckout([good]));
    }
    for (const preferredCarriers of [[], ["UPS"]]) {
      const result = filterShippoRatesForCheckout({
        currency: "usd", preferredCarriers,
        rates: [null, { ...good, provider: {} }, { ...good, currency: ["USD"], object_id: "bad" }, good],
      });
      assert.deepEqual(result.rates.map(r => r.objectId), ["quote-only:ok"]);
      assert.equal(result.blockedByCarrierPreference, false);
    }
  });

  it("only removes the matching transit suffix and keeps service details", () => {
    const displayName = "Express (2d)";
    assert.equal(shippingServiceTitle({ displayName, estDays: null }), displayName);
    assert.equal(shippingServiceTitle({ displayName, estDays: 4 }), displayName);
    assert.equal(shippingServiceTitle({ displayName: displayName + " (4d)", estDays: 4 }), displayName);
  });

  it("bounds the signed label and carrier without splitting a character at checkout", () => {
    const rate = { currency: "USD", provider: "UPS", service: "Ground", amount: "8.75", object_id: "ok" };
    const long = "A".repeat(99) + "📦";
    for (const item of [
      { ...rate, provider: long },
      { ...rate, service: "B".repeat(95) + "📦" },
      { ...rate, provider: "U".repeat(98), service: "📦" },
    ]) {
      const [result] = normalizeShippoRatesForCheckout([item]);
      for (const value of [result.carrier, result.service, result.label]) {
        assert.ok(value.length <= 100);
        assert.ok(value.isWellFormed());
      }
    }
    assert.deepEqual(normalizeShippoRatesForCheckout([{ ...rate, service: "bad\ud800" }, rate]),
      normalizeShippoRatesForCheckout([rate]));
  });

  it("never coerces an array into a shipping currency", () => {
    const result = filterShippoRatesForCheckout({ currency: "usd", rates: [{ currency: ["USD"] }] });
    assert.deepEqual(result.rates, []);
  });

  it("normalizes malformed or out-of-contract delivery estimates to unknown", () => {
    assert.equal(safeShippingEstimatedDays(1), 1);
    assert.equal(safeShippingEstimatedDays(SHIPPING_ESTIMATED_DAYS_MAX), SHIPPING_ESTIMATED_DAYS_MAX);
    assert.equal(safeShippingEstimatedDays(0), null);
    assert.equal(safeShippingEstimatedDays(SHIPPING_ESTIMATED_DAYS_MAX + 1), null);
    assert.equal(safeShippingEstimatedDays(2.5), null);
    assert.equal(safeShippingEstimatedDays(null), null);
  });

  it("defaults to a shippable rate rather than silently selecting local pickup", () => {
    const pickup = { objectId: "pickup", amountCents: 0 };
    const ground = { objectId: "quote-only:ground", amountCents: 900 };
    const priority = { objectId: "quote-only:priority", amountCents: 1400 };

    assert.equal(preferredAutomaticShippingRate([pickup, priority, ground]), ground);
    assert.equal(preferredAutomaticShippingRate([pickup]), null);
    assert.equal(preferredAutomaticShippingRate([]), null);
  });

  it("keeps display cleanup from relaxing the maker's carrier preference", () => {
    const rate = { provider: "UPS\tGround", object_id: "a", currency: "USD", service: "Express", amount: "10" };
    const filter = rates => filterShippoRatesForCheckout({ currency: "usd", preferredCarriers: ["UPS"], rates });
    assert.equal(filter([rate]).blockedByCarrierPreference, true);
    const clean = { ...rate, provider: "UPS Ground" };
    assert.equal(filter([clean]).rates.length, 1);
    for (const pair of [[clean, rate], [rate, clean]]) {
      assert.deepEqual(filter(pair).rates, []);
      assert.equal(filter(pair).invalidResponse, true);
    }
  });

  it("reports when carrier preferences filtered out otherwise valid rates", () => {
    const result = filterShippoRatesForCheckout({
      currency: "usd",
      preferredCarriers: ["UPS"],
      rates: [
        { currency: "USD", provider: "USPS", amount: "8.50", object_id: "us", service: "Ground" },
        { currency: "CAD", provider: "UPS", amount: "10.00", object_id: "ca", service: "Ground" },
      ],
    });

    assert.deepEqual(result, {
      rates: [],
      invalidResponse: false,
      blockedByCarrierPreference: true,
    });
  });

  it("checks usable preferred prices independently of carrier order, currency and free shipping", () => {
    const good = { currency: "USD", provider: "UPS", service: "Ground", amount: "8.75", object_id: "ok" };
    const preferred = { ...good, provider: "FedEx", object_id: "preferred" };
    const blocked = rates => filterShippoRatesForCheckout({
      currency: "usd", preferredCarriers: ["FedEx"], rates,
    }).blockedByCarrierPreference;
    for (const amount of [null, "", -1, "5000.01", "0.001"]) {
      const bad = { ...preferred, amount };
      assert.equal(blocked([good, bad]), true);
      assert.equal(blocked([bad, good]), true);
      assert.equal(blocked([bad]), false);
      assert.equal(blocked([bad, { ...good, currency: "CAD" }]), false);
      assert.equal(blocked([bad, good, { ...preferred, amount: "0.00" }]), false);
    }
    assert.equal(blocked([good, { ...preferred, service: " " }]), true);
    assert.equal(blocked([good, { ...preferred, object_id: null }]), true);
  });

  it("does not mark empty carrier matches when no same-currency rates exist", () => {
    const result = filterShippoRatesForCheckout({
      currency: "usd",
      preferredCarriers: ["UPS"],
      rates: [{ currency: "CAD", provider: "UPS", amount: "10.00", object_id: "ca", service: "Ground" }],
    });

    assert.deepEqual(result, {
      rates: [],
      invalidResponse: false,
      blockedByCarrierPreference: false,
    });
  });

  it("keeps the quote route fallback and pickup paths behind shared quote helpers", () => {
    const route = readFileSync("src/app/api/shipping/quote/route.ts", "utf8");
    const sellerShippingAccess = readFileSync(
      "src/lib/sellerShippingPrivateAccess.ts",
      "utf8",
    );

    assert.match(route, /fallbackRate\(\{\s*amountCents: safeFallbackShippingCents\(fallbackShippingCents\)/s);
    assert.match(route, /const filtered = filterShippoRatesForCheckout\(\{/);
    assert.match(route, /filtered\.rates\.slice\(0, 12\)/);
    assert.match(route, /resolveSellerCheckoutShippingPolicy\(\{/);
    assert.match(route, /if \(!sellerShippingPolicy\.useCalculatedShipping\) \{/);
    assert.match(route, /sellerConfiguredRate\(\{/);
    assert.equal(route.split("sellerShippingQuoteState({").length - 1, 2);
    assert.match(route, /buyerUserId: me\.id,[\s\S]*cartId: cart\.id,[\s\S]*listingId: null/);
    assert.match(route, /buyerUserId: me\.id,[\s\S]*cartId: null,[\s\S]*listingId: listing\.id/);
    assert.match(sellerShippingAccess, /grainline_seller_shipping_quote_state/);
    assert.match(sellerShippingAccess, /shippingFlatRateCents: number \| null/);
    assert.match(sellerShippingAccess, /freeShippingOverCents: number \| null/);
    assert.match(sellerShippingAccess, /useCalculatedShipping: boolean/);
    assert.match(route, /preferredCarriers: sellerPreferredCarriers/);
    assert.match(route, /if \(filtered\.blockedByCarrierPreference\) \{/);
    assert.match(route, /if \(sellerAllowsPickup\) \{\s*return pickupOnlyResponse/s);
    assert.match(route, /No shipping rates matched this maker's carrier preferences\./);
    assert.match(route, /out\.unshift\(pickupRate\(\{ currency, contextId, buyerId: me\.id, subjectHash, \.\.\.signedDestination \}\)\)/);
  });

  it("keeps shipping quote provider fallback failures observable without raw console errors", () => {
    const route = readFileSync("src/app/api/shipping/quote/route.ts", "utf8");

    assert.match(route, /import \{ logServerError \} from "@\/lib\/serverErrorLogger"/);
    assert.match(route, /source: "shipping_quote_shippo_fallback"/);
    assert.match(route, /singleParcelFallback\("shipping_quote_fallback_config"\)/);
    assert.match(route, /singleParcelFallback\("shipping_quote_empty_rates_fallback_config"\)/);
    assert.match(route, /source: "shipping_quote_route"/);
    assert.match(route, /extra: \{ mode, sellerId, contextId \}/);
    assert.doesNotMatch(route, /console\.error\("Shippo quote failed; returning signed fallback rate:", err\)/);
    assert.doesNotMatch(route, /console\.error\("Site config fallback shipping lookup failed:", siteConfigError\)/);
    assert.doesNotMatch(route, /console\.error\("POST \/api\/shipping\/quote error:", err\)/);
  });

  it("minimizes Shippo quote destination payloads and keeps returned rate ids quote-only", () => {
    const route = readFileSync("src/app/api/shipping/quote/route.ts", "utf8");
    const provider = readFileSync("src/lib/shippingQuoteProvider.ts", "utf8");
    const selector = readFileSync("src/components/ShippingRateSelector.tsx", "utf8");

    assert.doesNotMatch(route, /toName|toLine1|toLine2/);
    assert.match(route, /buildShippoCheckoutQuoteShipment/);
    assert.match(provider, /street1: "Rate quote only"/);
    const addressToBlock = provider.match(/address_to:\s*\{([\s\S]*?)\n\s*\},\n\s*parcels:/)?.[1] ?? "";
    assert.match(addressToBlock, /city: input\.to\.city/);
    assert.match(addressToBlock, /state: input\.to\.state/);
    assert.match(addressToBlock, /zip: input\.to\.postal/);
    assert.match(addressToBlock, /country: input\.to\.country/);
    assert.doesNotMatch(addressToBlock, /\bname:/);
    assert.doesNotMatch(addressToBlock, /\bstreet2:/);
    assert.match(route, /filterShippoRatesForCheckout/);
    assert.doesNotMatch(route, /objectId: objectId \|\| null/);

    assert.doesNotMatch(selector, /toName|toLine1|toLine2/);
    assert.doesNotMatch(selector, /address\.line1|address\.line2|address\.name/);
    assert.doesNotMatch(selector, /`\$\{r\.carrier\}-\$\{r\.service\}-\$\{index\}`/);
    assert.match(selector, /preferredAutomaticShippingRate\(mapped\)/);
    assert.match(selector, />\s*Retry\s*</);
  });

  it("requires full-address re-quoting for every label request without a selected rate", () => {
    const labelRoute = readFileSync("src/app/api/orders/[id]/label/route.ts", "utf8");

    assert.match(labelRoute, /isPickupRateObjectId,[\s\S]*isQuoteOnlyRateObjectId,[\s\S]*from "@\/lib\/shippingQuoteState"/);
    assert.match(labelRoute, /!isQuoteOnlyRateObjectId\(value\)/);
    assert.match(labelRoute, /if \(!selectedRateId\) \{(?:(?!claimSellerLabelPurchase)[\s\S])*?const \{ rates, shipmentId \} = await shippoRatesMultiPiece\(/);
    assert.doesNotMatch(labelRoute, /preflight\.storedRateUsable/);
    assert.match(labelRoute, /replaceSellerLabelQuote\(\{/);
    assert.match(labelRoute, /to: \{[\s\S]*\.\.\.preflight\.shipTo/);
  });
});
