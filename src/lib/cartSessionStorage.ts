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

export function saveCartGifts(
  owner: string | null,
  drafts: GiftDrafts,
  storage: CartSessionStorage | null = getBrowserSessionStorage(),
): void {
  if (
    Object.keys(drafts).length === 0
    || !writeCartSessionJson(CART_GIFTS_KEY, { owner, drafts }, storage)
  ) {
    clearCartGiftNotes(storage);
  }
}

// Gift notes are private account-local drafts. A legacy or differently owned
// value is not safe to display or submit. An explicitly anonymous draft may
// follow the guest cart into the first account that signs in in this tab.
export function restoreCartGifts(
  owner: string | null,
  storage: CartSessionStorage | null = getBrowserSessionStorage(),
): GiftDrafts {
  const saved = readCartSessionJson<{
    owner?: unknown;
    drafts?: unknown;
  } | null>(CART_GIFTS_KEY, null, storage);
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
    clearCartGiftNotes(storage);
    return {};
  }

  const savedOwner = saved.owner;
  const ownerIsValid = savedOwner === null
    || (typeof savedOwner === "string" && savedOwner.length > 0);
  const drafts = saved.drafts;
  if (
    !ownerIsValid
    || (savedOwner !== owner && savedOwner !== null)
    || !drafts
    || typeof drafts !== "object"
    || Array.isArray(drafts)
  ) {
    clearCartGiftNotes(storage);
    return {};
  }

  let changed = savedOwner !== owner;
  const entries: Array<[string, CartGiftSelection]> = [];
  for (const [sellerId, gift] of Object.entries(drafts)) {
    if (!gift || typeof gift !== "object" || Array.isArray(gift)) {
      changed = true;
      continue;
    }
    const candidate = gift as Record<string, unknown>;
    if (
      typeof candidate.giftNote !== "string"
      || candidate.giftNote.length > 200
      || typeof candidate.giftWrapping !== "boolean"
    ) {
      changed = true;
      continue;
    }
    if (
      Object.keys(candidate).length !== 2
      || !("giftNote" in candidate)
      || !("giftWrapping" in candidate)
    ) {
      changed = true;
    }
    entries.push([sellerId, {
      giftNote: candidate.giftNote,
      giftWrapping: candidate.giftWrapping,
    }]);
  }
  const valid = Object.fromEntries(entries) as GiftDrafts;
  if (changed) {
    saveCartGifts(owner, valid, storage);
  }
  return valid;
}
