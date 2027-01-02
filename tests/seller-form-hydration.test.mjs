import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { sellerOrderActions } from "./helpers/seller-order-actions.mjs";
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

for (const outcome of ["lost", "conflict", "mismatched", "saved", "pickup"]) {
  test(`manual shipment tracking after a ${outcome} reply`, async t => {
    const action = outcome === "pickup" ? "ready_for_pickup" : "shipped";
    const actions = sellerOrderActions();
    const slots = [], requests = [], prompts = [];
    let accept = false;
    const oldWindow = globalThis.window;
    globalThis.window = { confirm(message) { prompts.push(message); return accept; } };
    t.after(() => {
      if (oldWindow === undefined) delete globalThis.window;
      else globalThis.window = oldWindow;
    });
    let index, refreshes = 0, number = "OLD123";
    t.mock.method(globalThis, "FormData", class extends FormData {
      constructor() {
        super();
        if (action === "shipped") {
          this.set("trackingCarrier", "UPS");
          this.set("trackingNumber", number);
        }
      }
    });
    t.mock.method(globalThis, "fetch", async (_url, init) => {
      requests.push(JSON.parse(init.body));
      if (outcome === "lost" && requests.length === 1) {
        return Response.json({ error: "Check the number." }, { status: 422 });
      }
      if (outcome === "lost" || outcome === "pickup") throw new Error("Reply lost");
      if (outcome === "conflict") return Response.json({ error: "Order changed." }, { status: 409 });
      return Response.json({ ok: true, action, packageId: null, orderId: outcome === "saved" ? "order" : "other" });
    });
    const Form = loadWithStubs("src/components/FulfillmentActionForm.tsx", {
      "@/components/SellerOrderActions": actions,
      "@/lib/apiError": await import("../src/lib/apiError.ts"),
      "next/navigation": { useRouter: () => ({ refresh() { refreshes++; } }) },
      react: {
        useSyncExternalStore: (_, snapshot) => snapshot(),
        useRef: current => ({ current }), useId: () => "hint",
        useState(value) {
          const i = index++;
          if (!(i in slots)) slots[i] = value;
          return [slots[i], next => { slots[i] = next; }];
        },
      },
    }).default;
    function render(orderId = "order") {
      index = 0;
      return Form({ orderId, action });
    }
    const submit = render().props.onSubmit;
    if (action === "shipped") {
      for (const malformed of ["", "1234", "BAD\nCODE", "7".repeat(101)]) {
        number = malformed;
        await submit({ preventDefault() {} });
        assert.equal(prompts.length, 0);
        assert.deepEqual(requests, []);
      }
      number = "  OLD123  ";
    }
    // Declining must leave the inputs usable and release the refund and label controls.
    await submit({ preventDefault() {} });
    assert.deepEqual(requests, []);
    assert.equal(actions.useSellerOrderActions().busy, false);
    assert.equal(prompts.length, 1);
    if (action === "shipped") {
      assert.match(prompts[0], /UPS.*OLD123/);
      assert.match(prompts[0], /can’t change/i);
    } else {
      assert.match(prompts[0], /ready for pickup/i);
      assert.doesNotMatch(prompts[0], /tracking|OLD123|UPS/i);
    }
    accept = true;
    if (outcome === "lost") {
      await submit({ preventDefault() {} });
      const refused = renderToStaticMarkup(render());
      assert.match(refused, /Check the number/);
      assert.doesNotMatch(refused, /<(?:input|button|select)[^>]*disabled|Entered tracking/);
    }
    number = "NEW456";
    // Two events before React repaints must still issue just one request.
    await Promise.all([submit({ preventDefault() {} }), submit({ preventDefault() {} })]);
    const html = renderToStaticMarkup(render());
    assert.equal(prompts.length, outcome === "lost" ? 3 : 2);
    if (action === "shipped") {
      assert.match(prompts.at(-1), /UPS.*NEW456/);
      assert.doesNotMatch(prompts.at(-1), /OLD123/);
    }
    assert.equal(requests.length, outcome === "lost" ? 2 : 1);
    assert.deepEqual(requests.at(-1), action === "shipped"
      ? { action, trackingCarrier: "UPS", trackingNumber: number } : { action });
    assert.equal(refreshes, outcome === "saved" ? 1 : 0);
    assert.doesNotMatch(html, /<form|OLD123/);
    if (outcome === "saved" || outcome === "pickup") {
      assert.doesNotMatch(html, /Entered tracking|NEW456/);
      assert.match(html, /Check order status<\/button>/);
      assert.match(html, outcome === "saved" ? /Update saved/ : /couldn’t confirm/);
      return;
    }
    assert.match(html, outcome === "conflict" ? /Order changed/ : /couldn’t confirm/);
    assert.match(html, /Entered tracking.*UPS.*NEW456/);
    assert.match(html, /href="\/dashboard\/sales\/order" target="_blank" rel="noopener noreferrer"/);
    assert.match(html, /Check order status \(opens in a new tab\)/);
    assert.doesNotMatch(renderToStaticMarkup(render("other")), /NEW456/);
  });
}
