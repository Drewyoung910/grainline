import assert from "node:assert/strict";
import test from "node:test";

import { canOfferGiftWrapping, effectiveCartGiftSelection } from "../src/lib/cartGiftSelection.ts";

test("a seller disabling gift wrapping clears only the stale wrapping request", () => {
  assert.deepEqual(
    effectiveCartGiftSelection(
      { giftNote: "Happy birthday", giftWrapping: true },
      false,
    ),
    { giftNote: "Happy birthday", giftWrapping: false },
  );
});

test("an available gift-wrap choice remains selected", () => {
  assert.deepEqual(
    effectiveCartGiftSelection(
      { giftNote: "Happy birthday", giftWrapping: true },
      true,
    ),
    { giftNote: "Happy birthday", giftWrapping: true },
  );
});

test("an absent per-seller gift choice has stable defaults", () => {
  assert.deepEqual(effectiveCartGiftSelection(undefined, true), {
    giftNote: "",
    giftWrapping: false,
  });
});

test("the shopping surfaces and checkout require a supported stored wrap price", () => {
  for (const cents of [undefined, null, -1, 1.5, "0", 0, 450]) {
    const offer = { offersGiftWrapping: true, giftWrappingPriceCents: cents };
    assert.equal(canOfferGiftWrapping(offer), cents === 0 || cents === 450);
    assert.equal(canOfferGiftWrapping({ ...offer, offersGiftWrapping: false }), false);
  }
  assert.equal(canOfferGiftWrapping(null), false);
});
