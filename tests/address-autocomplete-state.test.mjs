import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("private address provider boundary", () => {
  it("keeps buyer shipping and seller ship-from street addresses on manual fields", () => {
    for (const path of [
      "src/components/ShippingAddressForm.tsx",
      "src/components/SellerShipFromAddressFields.tsx",
    ]) {
      const text = source(path);
      assert.doesNotMatch(text, /AddressAutocomplete|address\/autocomplete|Nominatim/u);
      assert.match(text, /autoComplete="address-line1"/u);
      assert.match(text, /autoComplete="address-level2"/u);
      assert.match(text, /autoComplete="address-level1"/u);
      assert.match(text, /autoComplete="postal-code"/u);
    }
  });

  it("does not expose the private-address autocomplete component or API", () => {
    assert.equal(existsSync("src/components/AddressAutocomplete.tsx"), false);
    assert.equal(existsSync("src/app/api/address/autocomplete/route.ts"), false);
    assert.doesNotMatch(source("src/middleware.ts"), /api\/address\/autocomplete/u);
  });

  it("limits the remaining Nominatim feature to broad workshop locality search", () => {
    const route = source("src/app/api/seller/location/search/route.ts");
    const state = source("src/lib/sellerLocationSearchState.ts");
    const privacy = source("src/app/privacy/page.tsx");

    assert.match(route, /normalizeSellerLocationSearchQuery/u);
    assert.match(state, /broad US locality or postal code/u);
    assert.match(state, /Street numbers, free-form places and precise coordinates are deliberately/u);
    assert.match(privacy, /private street addresses use manual entry and are not sent to\s+Nominatim/u);
    assert.doesNotMatch(privacy, /When you use address autocomplete/u);
  });
});
