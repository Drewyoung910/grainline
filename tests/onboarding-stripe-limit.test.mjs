import React from "react";
import * as delivery from "../src/lib/sellerDeliveryReadiness.ts";
import * as shipping from "../src/lib/shippingQuoteState.ts";
import * as states from "../src/lib/usStates.ts";
import * as versions from "../src/lib/stripeConnectV2State.ts";
import { renderToStaticMarkup } from "react-dom/server";
import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

async function renderOnboarding({ shop, allowed, localChargesEnabled = false, fail = false, version = "v2", accountId = "acct_1", matched = true, sellerId = "seller-1" }) {
  let stripeCalls = 0;
  const rateLimitKeys = [];
  const page = loadWithStubs("src/app/dashboard/onboarding/page.tsx", {
    "next/navigation": { redirect: (path) => { throw new Error(`redirect:${path}`); } },
    "@/lib/ensureSeller": { ensureSeller: async () => ({ seller: { id: "seller-1", userId: "user-1" } }) },
    "@/lib/sellerOwnerPrivateAccess": {
      sellerOwnerOnboardingState: async () => ({
        onboardingComplete: false,
        stripeAccountId: accountId, stripeAccountVersion: version,
        chargesEnabled: localChargesEnabled,
        _count: { listings: 0 },
        listings: [],
      }),
      sellerOwnerShopSettingsState: async () => shop ?? { allowLocalPickup: true, shippingFlatRateCents: null },
    },
    "@/lib/sellerDeliveryReadiness": delivery,
    "@/lib/shippingQuoteState": shipping,
    "@/lib/stripeConnectV2State": versions,
    "@/lib/stripe": {
      stripe: { accounts: { retrieve: async () => { stripeCalls += 1; if (fail) throw new Error("unavailable"); return { id: "acct_1", charges_enabled: true }; } } },
    },
    "@/lib/stripeWebhookMirror": {
      mirrorStripeChargesEnabled: async ({ account }) => ({ matched, sellerId, chargesEnabled: account.charges_enabled }),
    },
    "@/lib/ratelimit": {
      stripeConnectRatelimit: "stripe-connect",
      safeRateLimit: async (_limiter, key) => {
        rateLimitKeys.push(key);
        return { success: allowed };
      },
    },
  });
  const element = await page.default({ searchParams: Promise.resolve({}) });
  return { stripeCalls, rateLimitKeys, props: element.props };
}

test("onboarding asks Stripe when within the limit", async () => {
  const { stripeCalls, rateLimitKeys, props } = await renderOnboarding({ allowed: true });
  assert.equal(stripeCalls, 1);
  // The page passes the shared delivery check's answer to the wizard.
  assert.equal(props.deliveryReady, true);
  assert.deepEqual(rateLimitKeys, ["onboarding:user-1"]);
  assert.equal(props.chargesEnabled, true);
});

test("repeated onboarding loads over the limit use the saved status and do not call Stripe", async () => {
  const { stripeCalls, props } = await renderOnboarding({ allowed: false, localChargesEnabled: true });
  assert.equal(stripeCalls, 0);
  assert.equal(props.chargesEnabled, true);
  assert.equal(props.hasStripeAccount, true);
});

test("a refresh failure preserves the linked account without claiming it is ready", async () => {
  const { props } = await renderOnboarding({ allowed: true, fail: true, localChargesEnabled: true });
  assert.equal(props.hasStripeAccount, true);
  assert.equal(props.refreshUnavailable, true);
  assert.equal(props.chargesEnabled, false);
});

test("linked shops distinguish an unavailable check from incomplete setup and confirmed payments", () => {
  const Wizard = loadWithStubs("src/app/dashboard/onboarding/OnboardingWizard.tsx", {
    "next/navigation": { useRouter: () => ({}) },
    "next/link": { default: ({ children }) => children },
    "@/components/icons": { ChevronRight: () => null, Store: () => null },
  }).default;
  const render = (chargesEnabled, refreshUnavailable) => renderToStaticMarkup(React.createElement(Wizard, {
    sellerId: "seller", initialStep: 3, hasStripeAccount: true, listingCount: 1, chargesEnabled, refreshUnavailable,
  }));
  const unavailable = render(false, true);
  assert.match(unavailable, /Stripe status unavailable/);
  assert.doesNotMatch(unavailable, /Stripe Setup Incomplete|Stripe Connected/);
  assert.match(render(false, false), /Stripe Setup Incomplete/);
  const ready = render(true, false);
  assert.match(ready, /Your shop can accept payments through Stripe/);
  assert.doesNotMatch(ready, /can receive payouts/);
});

test("the final setup summary separates saved drafts, payment readiness and delivery", () => {
  const Wizard = loadWithStubs("src/app/dashboard/onboarding/OnboardingWizard.tsx", {
    "next/navigation": { useRouter: () => ({}) },
    "next/link": { default: "a" },
    "@/components/icons": { ChevronRight: () => null, Store: () => null },
  }).default;
  const show = (status, overrides = {}) => renderToStaticMarkup(React.createElement(Wizard, {
    sellerId: "seller", initialStep: 5, hasStripeAccount: true, listingCount: status ? 1 : 0,
    latestListing: status ? { id: "chair", title: "Chair", status } : null, chargesEnabled: true,
    deliveryReady: true, ...overrides,
  }));
  assert.match(show("DRAFT", { reviewPackages: true }), /href="\/dashboard\/listings\/chair\/edit\?setup=draft-package#package"/);
  assert.match(show("ACTIVE", { reviewPackages: true }), /href="\/dashboard\/listings\?status=active&amp;setup=packages"/);
  assert.match(show("DRAFT", { listingCount: 2, reviewPackages: true }), /href="\/dashboard\/listings\?setup=packages"/);
  assert.doesNotMatch(show("SOLD", { reviewPackages: true }), /Check (draft|listing) package/);
  const draft = show("DRAFT");
  assert.doesNotMatch(draft, /#package/);
  assert.doesNotMatch(draft, /Your shop is ready|First listing created/);
  assert.match(draft, /Latest draft: Chair/);
  assert.match(draft, /href="\/dashboard\/listings\/chair\/edit"/);
  assert.match(draft, /Open draft/);
  assert.doesNotMatch(show("ACTIVE", { chargesEnabled: false }), /draft listing|Open draft/i);
  assert.match(show("ACTIVE", { deliveryReady: false }), /Choose a flat rate or pickup/);
  assert.match(show(null), /Create your first listing/);
  assert.doesNotMatch(show(null), /First listing created/);
});

test("unsupported or blank Stripe links cannot enable onboarding or trigger retrieval", async () => {
  for (const link of [{ version: "future" }, { accountId: "   " }]) {
    const result = await renderOnboarding({ allowed: true, localChargesEnabled: true, ...link });
    assert.equal(result.stripeCalls, 0);
    assert.deepEqual(result.rateLimitKeys, []);
    assert.equal(result.props.chargesEnabled, false);
    assert.equal(result.props.hasStripeAccount, false);
  }
  assert.equal((await renderOnboarding({ allowed: true, version: null })).stripeCalls, 1);
});

test("a successful browser check requests fresh server state without enabling a disconnected shop", async (t) => {
  const calls = [];
  const state = [];
  let index, effect;
  const Wizard = loadWithStubs("src/app/dashboard/onboarding/OnboardingWizard.tsx", {
    react: {
      useSyncExternalStore: (_, snapshot) => snapshot(),
      useRef: current => ({ current }),
      useState(initial) {
        const slot = index++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], next => { state[slot] = typeof next === "function" ? next(state[slot]) : next; }];
      },
      useEffect(fn) { effect = fn; },
    },
    "next/navigation": { useRouter: () => ({
      refresh: () => calls.push("refresh"), replace: path => calls.push(path),
    }) },
    "@/components/icons": { ChevronRight: () => null, Store: () => null },
  }).default;
  const show = (linked, ready, stripeReturn = false) => {
    index = 0;
    return renderToStaticMarkup(React.createElement(Wizard, {
      sellerId: "seller", initialStep: 3, hasStripeAccount: linked, chargesEnabled: ready, stripeReturn, listingCount: 1,
    }));
  };
  t.mock.method(globalThis, "fetch", async () => Response.json({ hasStripeAccount: true, chargesEnabled: true }));
  show(true, false);
  assert.equal(effect(), undefined, "no duplicate Stripe call on an ordinary visit");
  show(true, false, true);
  const cleanup = effect();
  await new Promise(resolve => setImmediate(resolve));
  cleanup();
  assert.doesNotMatch(show(false, false), /Stripe Connected/);
  assert.deepEqual(calls, ["/dashboard/onboarding"]);
  assert.match(show(true, true), /Stripe Connected/);
});

test("a stale Stripe reply cannot confirm a different shop", async () => {
  for (const result of [{ matched: false }, { sellerId: "seller-2" }]) {
    const { props } = await renderOnboarding({ allowed: true, localChargesEnabled: true, ...result });
    assert.equal(props.chargesEnabled, false);
    assert.equal(props.refreshUnavailable, true);
  }
});

test("package setup offers a review for live rates with backup without sharing the origin", async () => {
  const shop = { shipFromLine1: "1 Private St", shippingFlatRateCents: 800, useCalculatedShipping: true };
  const { props } = await renderOnboarding({ allowed: false, shop });
  assert.equal(props.reviewPackages, true);
  assert.equal(props.deliveryReady, true);
  assert.doesNotMatch(JSON.stringify(props), /Private St/);
  const flat = await renderOnboarding({ allowed: false, shop: { ...shop, useCalculatedShipping: false } });
  assert.equal(flat.props.reviewPackages, false);
});

test("setup can review the package before the ship-from address is complete", async () => {
  const shop = { useCalculatedShipping: true, shipFromCity: null, shippingFlatRateCents: null, allowLocalPickup: false };
  const { props } = await renderOnboarding({ shop, allowed: false });
  assert.equal(props.deliveryReady, false);
  assert.equal(props.reviewPackages, true);
  assert.equal((await renderOnboarding({ shop: { ...shop, useCalculatedShipping: false }, allowed: false })).props.reviewPackages, false);
});

test("a valid backup keeps setup ready while live rates still need a ship-from address", async () => {
  const Wizard = loadWithStubs("src/app/dashboard/onboarding/OnboardingWizard.tsx", {
    "next/navigation": { useRouter: () => ({}) },
    "next/link": { default: ({ children, href }) => React.createElement("a", { href }, children) },
    "@/lib/usStates": states,
    "@/components/icons": { ChevronRight: () => null, Store: () => null },
  }).default;
  const shop = {
    useCalculatedShipping: true, shippingFlatRateCents: 800, allowLocalPickup: false,
    shipFromLine1: "1 Private St", shipFromCity: "  ", shipFromState: "TX", shipFromPostal: "77777", shipFromCountry: null,
    defaultPkgWeightGrams: 500, defaultPkgLengthCm: 40, defaultPkgWidthCm: 25, defaultPkgHeightCm: 10,
  };
  const show = async (changes, { hasListing = true, ready = true } = {}) => {
    const { props } = await renderOnboarding({ shop: { ...shop, ...changes }, allowed: false, localChargesEnabled: true });
    assert.equal(props.deliveryReady, ready);
    assert.doesNotMatch(JSON.stringify(props), /Private St|77777|defaultPkg|shipFromLine1/);
    const step = initialStep => renderToStaticMarkup(React.createElement(Wizard, {
      ...props, initialStep, listingCount: hasListing ? 1 : 0,
      latestListing: hasListing ? { id: "chair", title: "Chair", status: "DRAFT" } : null,
    }));
    return [step(2), step(5)];
  };
  const [setup, summary] = await show({});
  assert.match(setup, /For live rates, complete your ship-from address and check the packed weight and dimensions/);
  assert.match(setup, /Save and review delivery options/);
  assert.match(summary, /Delivery method selected.*complete your ship-from address/i);
  assert.match(summary, /Ready to finish setup/);
  assert.match(summary, /Check draft package/);
  const guidance = /Defaults in Shop settings apply only to blank package fields\. To change a saved measurement, edit the listing\./;
  const free = await show({ shippingFlatRateCents: 0 });
  const noBackup = await show({ shippingFlatRateCents: null }, { ready: false });
  for (const step of [setup, summary, ...free, ...noBackup]) {
    assert.match(step, guidance);
  }
  const unconfigured = { shippingFlatRateCents: null, useCalculatedShipping: false };
  const [start, finish] = await show(unconfigured, { ready: false });
  assert.match(start, guidance);
  assert.match(start, /add a ship-from address in Shop settings and check the packed weight and dimensions on each listing/);
  assert.match(start, /Save and set delivery options/);
  assert.doesNotMatch(finish, /Ready to finish setup/);
  const [firstPiece] = await show(unconfigured, { ready: false, hasListing: false });
  assert.match(firstPiece, /You can set package defaults in Shop settings/);
  assert.doesNotMatch(firstPiece, guidance);
  const empty = await show({}, { hasListing: false });
  assert.match(empty[0], /You can set package defaults in Shop settings/);
  assert.doesNotMatch(empty.join(" "), guidance);
  const [restored, restoredSummary] = await show({ shipFromCity: "Sample" });
  assert.match(restored, guidance);
  assert.match(restoredSummary, guidance);
  assert.match(restored, /For live rates, check the packed weight and dimensions/);
  assert.doesNotMatch(restored, /complete your ship-from address|Save and review delivery options/i);
  for (const change of [
    { useCalculatedShipping: false },
    { shippingFlatRateCents: null, allowLocalPickup: true },
  ]) {
    const steps = (await show(change)).join(" ");
    assert.doesNotMatch(steps, guidance);
    assert.doesNotMatch(steps, /complete your ship-from address|Save and review delivery options/i);
  }
});
