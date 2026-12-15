import { createHash } from "node:crypto";
import { MAX_CHECKOUT_MAKERS } from "./cartCheckoutHold.ts";

const WINDOW_MS = 120_000;
const CAPACITY = 256;

type PaidShop = {
  groupId: string;
  sellerId: string;
  cartSellerCount: string;
  otherMakersInCart?: string;
  lockDigest?: string;
};

function digest(parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
}

// Only the cart resume route uses this short-lived index. One worker,
// no response caching, no raw session IDs, credentials or address data.
// A miss always takes the original provider path.
export function createCartHandoffIndex() {
  type Entry = { started: number; paid?: PaidShop };
  const entries = new Map<string, Entry>();

  return function observe(
    buyerId: string, cartId: string | null, sessionId: string, now: number,
    binding?: { groupId: string } | { lock: string[] },
  ) {
    if (!cartId) return;
    const key = digest([buyerId, cartId, sessionId]);
    const current = (entry: Entry, time: number) =>
      entries.get(key) === entry && time >= entry.started && time - entry.started < WINDOW_MS;
    const previous = entries.get(key);
    const lockDigest = binding && "lock" in binding ? digest(binding.lock) : undefined;
    if (binding && previous?.paid && current(previous, now)) {
      const prior = previous.paid;
      if ("groupId" in binding ? binding.groupId === prior.groupId : lockDigest === prior.lockDigest) {
        return { prior, current: (time: number) => current(previous, time) };
      }
    }

    // A fresh read, even from another tab, retires any earlier answer.
    // Only the latest reader can publish. Eviction also retires late replies.
    entries.delete(key);
    if (!binding) return;
    if (entries.size >= CAPACITY) {
      const oldest = entries.keys().next();
      if (!oldest.done) entries.delete(oldest.value);
    }
    const entry: Entry = { started: now };
    entries.set(key, entry);
    return {
      current: (time: number) => current(entry, time),
      paid(metadata: Record<string, string>) {
        if (entries.get(key) !== entry) return;
        const { checkoutGroupId, sellerId, cartSellerCount } = metadata;
        const count = Number(cartSellerCount);
        if (!Number.isInteger(count) || count < 2 || count > MAX_CHECKOUT_MAKERS ||
            String(count) !== cartSellerCount || typeof sellerId !== "string" || !sellerId.trim() ||
            sellerId.length > 191 || typeof checkoutGroupId !== "string" || !checkoutGroupId.trim() || checkoutGroupId.length > 100) return;
        entry.paid = {
          groupId: checkoutGroupId, sellerId, cartSellerCount, lockDigest,
          otherMakersInCart: metadata.otherMakersInCart === "true" ? "true" : undefined,
        };
      },
    };
  };
}
