import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return fs.readFileSync(path, "utf8");
}

describe("checkout script inventory", () => {
  it("keeps the documented checkout script inventory aligned with Stripe checkout code", () => {
    const doc = source("docs/checkout-script-inventory.md");
    const embeddedCheckout = source("src/components/EmbeddedCheckoutPanel.tsx");

    assert.match(embeddedCheckout, /import \{ loadStripe, type Stripe \} from "@stripe\/stripe-js"/);
    assert.match(embeddedCheckout, /if \(!stripePublishableKey\) return null;\s*cachedStripe \?\?= loadStripe\(stripePublishableKey\)/);
    assert.match(embeddedCheckout, /<EmbeddedCheckoutProvider/);
    assert.match(embeddedCheckout, /<EmbeddedCheckout \/>/);

    assert.match(doc, /https:\/\/js\.stripe\.com/);
    assert.match(doc, /src\/components\/EmbeddedCheckoutPanel\.tsx/);
    assert.match(doc, /Do not self-host or bundle/);
    assert.match(doc, /Do not add stale SRI hashes/);
  });

  it("guards embedded checkout when the Stripe publishable key is missing", () => {
    const embeddedCheckout = source("src/components/EmbeddedCheckoutPanel.tsx");

    assert.match(embeddedCheckout, /const stripePublishableKey = process\.env\.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY/);
    assert.doesNotMatch(embeddedCheckout, /NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY!/);
    assert.match(embeddedCheckout, /if \(!stripePublishableKey\) \{/);
    assert.match(embeddedCheckout, /role="alert"/);
  });

  it("keeps a live payment session open and reports a Stripe form that never draws", () => {
    const modal = source("src/components/BuyNowCheckoutModal.tsx");
    const embeddedCheckout = source("src/components/EmbeddedCheckoutPanel.tsx");

    assert.match(modal, /e\.target === e\.currentTarget && step !== "payment"/);
    assert.match(modal, /overscroll-contain/);
    assert.match(embeddedCheckout, /const \[formMissing, setFormMissing\] = useState\(false\)/);
    assert.match(embeddedCheckout, /We couldn&apos;t load secure checkout/);
    assert.match(embeddedCheckout, /setFormMissing\(false\);\s*markDrawn\(\)/);
  });

  it("documents covered checkout surfaces and change-control rules", () => {
    const doc = source("docs/checkout-script-inventory.md");

    assert.match(doc, /\/cart/);
    assert.match(doc, /\/listing\/\[id\]/);
    assert.match(doc, /\/checkout\/success/);
    assert.match(doc, /Any new third-party script, iframe, analytics tool, tag manager/);
    assert.match(doc, /Do not add wildcard script\/frame\/connect hosts/);
  });

  it("keeps checkout surfaces free of direct next/script usage", () => {
    const files = [
      "src/app/cart/page.tsx",
      "src/components/BuyNowCheckoutModal.tsx",
      "src/components/EmbeddedCheckoutPanel.tsx",
      "src/app/checkout/success/page.tsx",
    ];

    for (const file of files) {
      assert.doesNotMatch(source(file), /from "next\/script"|<Script\b/, `${file} should not add direct scripts`);
    }
  });

  it("keeps checkout surfaces from loading Stripe.js before the payment step", () => {
    const modal = source("src/components/BuyNowCheckoutModal.tsx");
    const cart = source("src/app/cart/page.tsx");

    assert.match(modal, /dynamic\(\s*\(\) => import\("\.\/EmbeddedCheckoutPanel"\)/);
    assert.doesNotMatch(modal, /import EmbeddedCheckoutPanel from "\.\/EmbeddedCheckoutPanel"/);
    assert.match(cart, /dynamic\(\s*\(\) => import\("@\/components\/EmbeddedCheckoutPanel"\)/);
    assert.doesNotMatch(cart, /import EmbeddedCheckoutPanel from "@\/components\/EmbeddedCheckoutPanel"/);
  });

  it("keeps the security plan and launch checklist pointed at the inventory", () => {
    assert.match(source("docs/security-hardening-plan.md"), /docs\/checkout-script-inventory\.md/);
    assert.match(source("docs/launch-checklist.md"), /docs\/checkout-script-inventory\.md/);
  });
});
