import { clearAnonymousCart, type CartStorage } from "./anonymousCart.ts";
import { clearCartGiftNotes, clearCartSessionStorage, type CartSessionStorage } from "./cartSessionStorage.ts";
import { clearRecentSearches, type RecentSearchStorage } from "./recentSearches.ts";
import { clearRecentlyViewed } from "./recentlyViewed.ts";

export const LOCAL_ACCOUNT_STATE_CLEARED_EVENT = "grainline:local-account-state-cleared";

// A checkout can finish after its component unmounts. Capture this signal
// once per checkout UI so even detached work sees the next account change.
// This is a local lifetime only. Server authorization still applies to every call.
let accountLifetime = new AbortController();
export function localAccountSignal(): AbortSignal {
  return accountLifetime.signal;
}

export function clearSignedOutLocalAccountState({
  anonymousCartStorage,
  cartSessionStorage,
  recentSearchStorage,
}: {
  anonymousCartStorage?: CartStorage | null;
  cartSessionStorage?: CartSessionStorage | null;
  recentSearchStorage?: RecentSearchStorage | null;
} = {}): void {
  const previous = accountLifetime;
  accountLifetime = new AbortController();
  try {
    clearRecentlyViewed();
  } catch {
    // A blocked cookie must not prevent clearing checkout data.
  }
  clearRecentSearches(recentSearchStorage);
  clearAnonymousCart(anonymousCartStorage);
  clearCartSessionStorage({ includeAddress: true, storage: cartSessionStorage });
  clearCartGiftNotes(cartSessionStorage);
  previous.abort();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(LOCAL_ACCOUNT_STATE_CLEARED_EVENT));
  }
}

/**
 * Whether the page must reload because a different account is now signed in.
 * `documentAccount` is the last account signed in during this page's life, kept
 * through a signed-out gap; a fresh page starts with null, so a first sign-in
 * never reloads.
 */
export function documentAccountTransition(
  documentAccount: string | null,
  currentAccount: string | null,
): { reload: boolean; documentAccount: string | null } {
  if (!currentAccount) return { reload: false, documentAccount };
  return {
    reload: Boolean(documentAccount) && documentAccount !== currentAccount,
    documentAccount: currentAccount,
  };
}
