import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const {
  ANONYMOUS_CART_KEY,
  addAnonymousCartItem,
} = await import("../src/lib/anonymousCart.ts");
const {
  CART_ADDRESS_KEY,
  CART_CHECKOUTS_KEY,
  CART_GIFTS_KEY,
  CART_RATES_KEY,
  clearCartCheckoutSecrets,
  clearCartSessionStorage,
  readCartSessionJson,
  restoreCartGifts,
  saveCartGifts,
  writeCartSessionJson,
} = await import("../src/lib/cartSessionStorage.ts");
const {
  clearSignedOutLocalAccountState,
  documentAccountTransition,
} = await import("../src/lib/localAccountState.ts");

function memoryStorage() {
  const data = new Map();
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
  };
}

const snapshot = {
  title: "Walnut board",
  sellerId: "seller_1",
  sellerName: "North Thread",
  priceCents: 12000,
  listingType: "IN_STOCK",
  currency: "usd",
};

describe("local account state cleanup", () => {
  it("clears legacy checkout session state and address by default", () => {
    const storage = memoryStorage();
    writeCartSessionJson(CART_ADDRESS_KEY, { line1: "1 Main" }, storage);
    writeCartSessionJson(CART_CHECKOUTS_KEY, [{ secret: "cs_test_secret_x" }], storage);
    writeCartSessionJson(CART_RATES_KEY, { seller_1: { objectId: "rate_1" } }, storage);

    assert.equal(clearCartSessionStorage({ storage }), true);

    assert.equal(storage.getItem(CART_ADDRESS_KEY), null);
    assert.equal(storage.getItem(CART_CHECKOUTS_KEY), null);
    assert.equal(storage.getItem(CART_RATES_KEY), null);
  });

  it("keeps a gift note through cart cleanup, and clears it at sign-out", () => {
    const storage = memoryStorage();
    const note = { seller_1: { giftNote: "Happy birthday", giftWrapping: true } };
    writeCartSessionJson(CART_GIFTS_KEY, note, storage);

    clearCartSessionStorage({ includeAddress: true, storage });
    assert.deepEqual(readCartSessionJson(CART_GIFTS_KEY, {}, storage), note);

    clearSignedOutLocalAccountState({
      anonymousCartStorage: memoryStorage(),
      cartSessionStorage: storage,
    });
    assert.equal(storage.getItem(CART_GIFTS_KEY), null);
  });

  it("restores gift drafts only for their buyer and adopts an anonymous draft once", () => {
    const storage = memoryStorage();
    const valid = { giftNote: "Happy birthday", giftWrapping: true };

    // Legacy values have no trustworthy owner and are discarded.
    writeCartSessionJson(CART_GIFTS_KEY, { seller_1: valid }, storage);
    assert.deepEqual(restoreCartGifts("buyer_a", storage), {});
    assert.equal(storage.getItem(CART_GIFTS_KEY), null);

    saveCartGifts("buyer_a", { seller_1: valid }, storage);
    assert.deepEqual(restoreCartGifts("buyer_a", storage), { seller_1: valid });
    assert.deepEqual(restoreCartGifts("buyer_b", storage), {});
    assert.equal(storage.getItem(CART_GIFTS_KEY), null);

    saveCartGifts(null, { seller_1: valid }, storage);
    assert.deepEqual(restoreCartGifts("buyer_a", storage), { seller_1: valid });
    assert.deepEqual(restoreCartGifts("buyer_b", storage), {});
  });

  it("drops malformed gift choices without retaining invalid private text", () => {
    const storage = memoryStorage();
    const valid = { giftNote: "Keep", giftWrapping: false };
    writeCartSessionJson(CART_GIFTS_KEY, {
      owner: "buyer_a",
      drafts: {
        valid: { ...valid, ignoredPrivateText: "remove me" },
        missing: null,
        long: { giftNote: "x".repeat(201), giftWrapping: true },
        coerced: { giftNote: "No", giftWrapping: "false" },
      },
    }, storage);

    assert.deepEqual(restoreCartGifts("buyer_a", storage), { valid });
    assert.deepEqual(readCartSessionJson(CART_GIFTS_KEY, null, storage), {
      owner: "buyer_a",
      drafts: { valid },
    });

    saveCartGifts("buyer_a", {}, storage);
    assert.equal(storage.getItem(CART_GIFTS_KEY), null);
  });

  it("fails closed when tab storage is unavailable", () => {
    const blockedStorage = {
      getItem() { throw new Error("blocked"); },
      setItem() { throw new Error("blocked"); },
      removeItem() { throw new Error("blocked"); },
    };
    const draft = { seller_1: { giftNote: "Private", giftWrapping: false } };
    assert.doesNotThrow(() => saveCartGifts("buyer_a", draft, blockedStorage));
    assert.deepEqual(restoreCartGifts("buyer_a", blockedStorage), {});
  });

  it("clears anonymous cart and all cart session PII on sign-out cleanup", () => {
    const localStorage = memoryStorage();
    const sessionStorage = memoryStorage();
    addAnonymousCartItem({ listingId: "listing_1", snapshot }, localStorage);
    writeCartSessionJson(CART_ADDRESS_KEY, { name: "Buyer", line1: "1 Main", phone: "555-0100" }, sessionStorage);
    writeCartSessionJson(CART_CHECKOUTS_KEY, [{ secret: "cs_test_secret_x", sessionId: "cs_test" }], sessionStorage);
    writeCartSessionJson(CART_RATES_KEY, { seller_1: { objectId: "rate_1" } }, sessionStorage);

    clearSignedOutLocalAccountState({
      anonymousCartStorage: localStorage,
      cartSessionStorage: sessionStorage,
    });

    assert.equal(localStorage.getItem(ANONYMOUS_CART_KEY), null);
    assert.equal(sessionStorage.getItem(CART_ADDRESS_KEY), null);
    assert.equal(sessionStorage.getItem(CART_CHECKOUTS_KEY), null);
    assert.equal(sessionStorage.getItem(CART_RATES_KEY), null);
  });

  it("continues clearing storage-backed account data when cookie writes are blocked", t => {
    const previousDocument = globalThis.document;
    globalThis.document = {
      set cookie(_) {
        throw new Error("cookie writes blocked");
      },
    };
    t.after(() => {
      if (previousDocument === undefined) delete globalThis.document;
      else globalThis.document = previousDocument;
    });

    const localStorage = memoryStorage();
    const sessionStorage = memoryStorage();
    addAnonymousCartItem({ listingId: "listing_1", snapshot }, localStorage);
    writeCartSessionJson(CART_ADDRESS_KEY, { line1: "1 Main" }, sessionStorage);
    writeCartSessionJson(CART_GIFTS_KEY, { seller_1: { giftNote: "Private", giftWrapping: false } }, sessionStorage);

    assert.doesNotThrow(() => clearSignedOutLocalAccountState({
      anonymousCartStorage: localStorage,
      cartSessionStorage: sessionStorage,
    }));
    assert.equal(localStorage.getItem(ANONYMOUS_CART_KEY), null);
    assert.equal(sessionStorage.getItem(CART_ADDRESS_KEY), null);
    assert.equal(sessionStorage.getItem(CART_GIFTS_KEY), null);
  });

  it("does not persist Stripe client secrets from the cart page", () => {
    const cartPage = readFileSync(new URL("../src/app/cart/page.tsx", import.meta.url), "utf8");

    assert.doesNotMatch(cartPage, /readCartSessionJson<ClientSecretEntry/);
    assert.doesNotMatch(cartPage, /writeCartSessionJson\(CART_CHECKOUTS_KEY/);
    assert.doesNotMatch(cartPage, /sessionStorage\.setItem\(CART_CHECKOUTS_KEY/);
    assert.match(cartPage, /clearCartSessionStorage\(\{ includeAddress: true \}\)/);
  });

  it("does not persist checkout address or selected rates from the cart page", () => {
    const cartPage = readFileSync(new URL("../src/app/cart/page.tsx", import.meta.url), "utf8");

    assert.doesNotMatch(cartPage, /writeCartSessionJson\(CART_ADDRESS_KEY/);
    assert.doesNotMatch(cartPage, /writeCartSessionJson\(CART_RATES_KEY/);
    assert.doesNotMatch(cartPage, /readCartSessionJson<ShippingAddress/);
    assert.doesNotMatch(cartPage, /readCartSessionJson<Record<string, SelectedShippingRate>>/);
    assert.match(cartPage, /LOCAL_ACCOUNT_STATE_CLEARED_EVENT/);
    assert.match(cartPage, /addEventListener\(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, resetCart\)/);
    assert.ok(cartPage.includes('<CartPage key={`${accountRevision}:${viewerId ?? ""}`}'));
    assert.match(cartPage, /restoreCartGifts\(viewerId\)/);
    assert.match(cartPage, /saveCartGifts\(viewerId, drafts\)/);
    assert.doesNotMatch(cartPage, /readCartSessionJson<Record<string, CartGiftSelection>>/);
  });

  it("clears cart session state when the authenticated browser user changes", () => {
    const boundary = readFileSync(new URL("../src/components/RecentlyViewedAuthBoundary.tsx", import.meta.url), "utf8");

    assert.match(boundary, /recentlyViewedAuthTransition/);
    assert.match(boundary, /if \(transition\.shouldClear\) clearSignedOutLocalAccountState\(\)/);
    assert.doesNotMatch(boundary, /if \(transition\.shouldClear\) clearRecentlyViewed\(\)/);
  });

  it("can clear legacy persisted checkout secrets without dropping address or rates", () => {
    const storage = memoryStorage();
    writeCartSessionJson(CART_ADDRESS_KEY, { line1: "1 Main" }, storage);
    writeCartSessionJson(CART_CHECKOUTS_KEY, [{ secret: "cs_test_secret_x" }], storage);
    writeCartSessionJson(CART_RATES_KEY, { seller_1: { objectId: "rate_1" } }, storage);

    assert.equal(clearCartCheckoutSecrets(storage), true);

    assert.deepEqual(readCartSessionJson(CART_ADDRESS_KEY, null, storage), { line1: "1 Main" });
    assert.deepEqual(readCartSessionJson(CART_RATES_KEY, null, storage), { seller_1: { objectId: "rate_1" } });
    assert.equal(storage.getItem(CART_CHECKOUTS_KEY), null);
  });
});

describe("in-page account switch", () => {
  it("reloads only when a different account signs in during the same page", () => {
    // Fresh page: first sign-in never reloads.
    let state = documentAccountTransition(null, "user_a");
    assert.deepEqual(state, { reload: false, documentAccount: "user_a" });
    // Same account re-reported: no reload.
    state = documentAccountTransition(state.documentAccount, "user_a");
    assert.equal(state.reload, false);
    // Signed out: no reload, but the previous account is remembered.
    state = documentAccountTransition(state.documentAccount, null);
    assert.deepEqual(state, { reload: false, documentAccount: "user_a" });
    // A different account in the same page, even after a signed-out gap.
    state = documentAccountTransition(state.documentAccount, "user_b");
    assert.deepEqual(state, { reload: true, documentAccount: "user_b" });
  });

  it("the auth boundary reloads the page on a switch", () => {
    const boundary = readFileSync(new URL("../src/components/RecentlyViewedAuthBoundary.tsx", import.meta.url), "utf8");
    assert.match(boundary, /documentAccountTransition\(documentUserIdRef\.current, currentUserId\)/);
    assert.match(boundary, /if \(next\.reload\) window\.location\.reload\(\)/);
  });
});
