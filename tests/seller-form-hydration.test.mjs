import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as states from "../src/lib/usStates.ts";

const Fulfillment = loadWithStubs("src/components/FulfillmentActionForm.tsx", {
  "@/components/SellerOrderActions": { useSellerOrderActions: () => ({ busy: false }) },
}).default;
const Wizard = loadWithStubs("src/app/dashboard/onboarding/OnboardingWizard.tsx", {
  "@/lib/usStates": states,
  "@/components/ProfileAvatarUploader": loadWithStubs("src/components/ProfileAvatarUploader.tsx"),
}).default;

for (const [name, component, props, fields, submitCount] of [
  ["shipping", Fulfillment, { action: "shipped" }, ["trackingCarrier", "trackingNumber"], 1],
  ["pickup", Fulfillment, { action: "ready_for_pickup" }, [], 1],
  ["profile", Wizard, { initialStep: 1 }, ["displayName", "tagline", "bio", "avatarImageUrl"], 1],
  ["shop", Wizard, { initialStep: 2, deliveryReady: false },
    ["city", "state", "yearsInBusiness", "returnPolicy", "shippingPolicy", "acceptsCustomOrders"], 2],
]) {
  test(name + " keeps the draft editable and prevents native submission before hydration", () => {
    const html = renderToStaticMarkup(createElement(component, { sellerId: "shop", displayName: "Fixture", ...props }));
    assert.doesNotMatch(html, /<dialog\b/);
    const forms = html.match(/<form\b[^>]*>/g) ?? [];
    assert.equal(forms.length, 1);
    assert.match(forms[0], / method="dialog"/);
    const buttons = (html.match(/<button\b[^>]*>/g) ?? []).filter(tag => !tag.includes('type="button"'));
    assert.equal(buttons.length, submitCount);
    for (const button of buttons) {
      assert.match(button, / disabled/);
      assert.doesNotMatch(button, / form(?:method|action)=/i);
    }
    const controls = html.match(/<(?:input|select|textarea)\b[^>]*>/g) ?? [];
    for (const name of fields) {
      const control = controls.find(tag => tag.includes('name="' + name + '"'));
      assert.ok(control, name);
      assert.doesNotMatch(control, / disabled/);
    }
  });
}
