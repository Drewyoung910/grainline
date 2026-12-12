import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("PR E onboarding summary follow-ups", () => {
  it("keeps final summary copy conditional on completing Stripe and listing requirements", () => {
    const wizard = source("src/app/dashboard/onboarding/OnboardingWizard.tsx");

    assert.match(wizard, /const stripeReady = hasStripeAccount && chargesEnabled/);
    assert.match(wizard, /const canComplete = stripeReady && listingCount > 0 && deliveryReady/);
    // "Ready" also needs a delivery option buyers can choose at checkout.
    assert.match(wizard, /canComplete \? "Ready to finish setup" : "Finish your shop setup"/);
    assert.match(wizard, /Choose a flat rate or pickup, or check your ship-from address and package details."/);
    assert.match(wizard, /You can still manage existing orders in the Workshop/);
  });

  it("keeps every summary section revisitable and keeps saved listings reachable", () => {
    const wizard = source("src/app/dashboard/onboarding/OnboardingWizard.tsx");
    const page = source("src/app/dashboard/onboarding/page.tsx");
    const ownerAccess = source("src/lib/sellerOwnerPrivateAccess.ts");

    for (const step of [1, 2, 3, 4]) {
      assert.match(wizard, new RegExp(`setStep\\(${step}\\)`));
    }
    assert.match(page, /sellerOwnerOnboardingState\(seller\.id, seller\.userId\)/);
    assert.match(
      ownerAccess,
      /grainline_seller_owner_onboarding_state/,
    );
    assert.match(ownerAccess, /latestListingStatus/);
    assert.match(page, /latestListing=\{delivery\.hasListing \? sp\.listings\[0\] \?\? null : null\}/);
    assert.match(wizard, /href=\{`\/dashboard\/listings\/\$\{latestListing\.id\}\/edit`\}/);
    assert.match(wizard, /Open draft/);
  });

  it("does not reintroduce duplicate create-listing actions in the listing step", () => {
    const wizard = source("src/app/dashboard/onboarding/OnboardingWizard.tsx");
    const listingStep = wizard.slice(
      wizard.indexOf("{/* ── Step 4: Your First Listing"),
      wizard.indexOf("{/* ── Step 5: All set!"),
    );

    assert.equal((listingStep.match(/Create a Listing/g) ?? []).length, 1);

    // The previous disabled secondary button labelled "Create a listing first" was
    // visually indistinguishable from a real action. The secondary button must read
    // "Skip for now" so its disabled-vs-enabled state matches buyer expectation.
    assert.equal(listingStep.includes("Create a listing first"), false);
    assert.match(listingStep, /Skip for now/);
  });
});
