import type { CartGiftSelection } from "./cartGiftSelection.ts";

export const CART_ADDRESS_KEY = "grainline_cart_shipping_address";
export const CART_RATES_KEY = "grainline_cart_selected_rates";
export const CART_CHECKOUTS_KEY = "grainline_checkouts";
export const CART_GIFTS_KEY = "grainline_cart_gifts";

export type CartSessionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function getBrowserSessionStorage(): CartSessionStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function readCartSessionJson<T>(
  key: string,
  fallback: T,
  storage: CartSessionStorage | null = getBrowserSessionStorage(),
): T {
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function writeCartSessionJson(
  key: string,
  value: unknown,
  storage: CartSessionStorage | null = getBrowserSessionStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function clearCartSessionStorage({
  includeAddress = true,
  storage = getBrowserSessionStorage(),
}: {
  includeAddress?: boolean;
  storage?: CartSessionStorage | null;
} = {}): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(CART_CHECKOUTS_KEY);
    storage.removeItem(CART_RATES_KEY);
    if (includeAddress) storage.removeItem(CART_ADDRESS_KEY);
    return true;
  } catch {
    return false;
  }
}

export function clearCartCheckoutSecrets(
  storage: CartSessionStorage | null = getBrowserSessionStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(CART_CHECKOUTS_KEY);
    return true;
  } catch {
    return false;
  }
}

// Gift notes survive a reload, so clearCartSessionStorage (which runs on every
// cart load and change) leaves them. They go at sign-out and after payment.
export function clearCartGiftNotes(
  storage: CartSessionStorage | null = getBrowserSessionStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(CART_GIFTS_KEY);
    return true;
  } catch {
    return false;
  }
}

type GiftDrafts = Record<string, CartGiftSelection>;

export function saveCartGifts(owner: string | null, drafts: GiftDrafts) {
  if (!Object.keys(drafts).length || !writeCartSessionJson(CART_GIFTS_KEY, { owner, drafts })) {
    clearCartGiftNotes();
  }
}

// A tab can reload after another tab updated the shared sign-in marker.
// Only an explicitly anonymous draft can transfer to a new account.
export function restoreCartGifts(owner: string | null): GiftDrafts {
  const saved = readCartSessionJson<{ owner?: unknown; drafts?: GiftDrafts } | null>(CART_GIFTS_KEY, null);
  if (saved === null) return {};
  const drafts = saved?.drafts;
  if ((saved.owner !== owner && saved.owner !== null) ||
      !drafts || typeof drafts !== "object" || Array.isArray(drafts)) {
    clearCartGiftNotes();
    return {};
  }
  const valid = Object.fromEntries(Object.entries(drafts).filter(([, gift]) =>
    typeof gift?.giftNote === "string" && gift.giftNote.length <= 200 &&
    typeof gift.giftWrapping === "boolean",
  ));
  if (saved.owner !== owner || Object.keys(valid).length !== Object.keys(drafts).length) {
    saveCartGifts(owner, valid);
  }
  return valid;
}
