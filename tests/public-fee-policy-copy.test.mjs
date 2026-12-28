import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("public fee-policy copy", () => {
  it("keeps public fee and refund copy aligned with the manual transfer model", () => {
    const termsState = source("src/lib/termsAcceptance.ts");
    const terms = source("src/app/terms/page.tsx");
    const handbook = source("src/app/seller-handbook/page.tsx");
    const whySell = source("src/app/why-sell-on-grainline/page.tsx");
    const checkoutAmounts = source("src/lib/checkoutAmounts.ts");
    const claude = source("CLAUDE.md");

    assert.match(termsState, /CURRENT_TERMS_VERSION = "2026-06-14"/);
    assert.match(terms, /Last Updated: December 29, 2026/);
    assert.match(checkoutAmounts, /sellerTransferBeforeMinimumCents = preTaxTotalCents - platformFeeCents/);

    assert.match(terms, /The Maker also pays the amount Stripe charges Grainline to process the order&apos;s payment/);
    assert.match(terms, /Grainline adds no markup to them/);
    assert.doesNotMatch(terms, /processing fees are\s+paid by/);
    assert.match(terms, /excluding shipping, gift wrapping, and taxes/);
    assert.match(terms, /gift wrapping is not included in the platform-fee base/);
    assert.match(terms, /waives\s+the corresponding platform-fee portion on the refunded amount/);
    assert.doesNotMatch(terms, /platform fee is\s+not refunded/);
    assert.doesNotMatch(terms, /gift wrapping[\s\S]{0,220}subject to the same platform\s+fee as the underlying item/);
    assert.doesNotMatch(terms, /not refunded to the Maker/);
    assert.doesNotMatch(terms, /after deduction of the platform fee and\s+Stripe/);

    assert.match(handbook, /what Stripe charges us for the order, with no markup/);
    assert.match(handbook, /minus our 5% fee and Stripe&apos;s costs\)/);
    assert.match(handbook, /We waive our fee on refunded amounts/);
    assert.match(handbook, /take-rate can rise\s+materially above the headline marketplace fee/);
    assert.doesNotMatch(handbook, /minus Stripe processing/);
    assert.doesNotMatch(handbook, /non-refundable \(their policy, not ours\)/);
    assert.doesNotMatch(handbook, /up to 3× more views/);
    assert.doesNotMatch(handbook, /20% to 30%\+/);
    assert.doesNotMatch(handbook, /10%\+ of revenue going to ads just to stay visible in search/);

    assert.match(whySell, /You also pay what Stripe charges for the payment/);
    assert.match(whySell, /leaves you about \$60 after our \$2\.50 fee/);
    for (const page of [terms, handbook, whySell]) assert.doesNotMatch(page, /absorb/i);
    assert.match(whySell, /Offsite Ads applies only to attributed orders/);
    assert.match(whySell, /attributed Offsite Ads fees/);
    assert.doesNotMatch(whySell, /platform fees on top of Stripe/);
    assert.doesNotMatch(whySell, /nets you about \$61/);
    assert.doesNotMatch(whySell, /after our 5% and Stripe\s+processing/);
    assert.doesNotMatch(whySell, /closer to 22% to 28% of every order/);
    assert.doesNotMatch(whySell, /you don&apos;t show up in search/);
    assert.match(claude, /these costs are passed on without a markup/);
    assert.match(claude, /must not say gift wrapping is included in the platform-fee base/);
  });
});
