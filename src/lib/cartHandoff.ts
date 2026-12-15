import { createHash } from "node:crypto";
import { receiptGroupSource } from "./checkoutSuccessState.ts";
import { MAX_CHECKOUT_MAKERS } from "./cartCheckoutHold.ts";

const WINDOW_MS = 120_000;
const CAPACITY = 256;

type PaidShop = ReturnType<typeof cartGroupMember> & { lockDigest?: string };

function digest(parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
}

// Keep the same evidence for a fresh read and a warm handoff. Reservation
// equality needs only a digest. Never retain the provider object or address.
export function cartGroupMember(
  metadata: Record<string, string>,
  session: Parameters<typeof receiptGroupSource>[0],
) {
  const { checkoutGroupId, sellerId, cartSellerCount, checkoutReservationId, multiSellerCheckout } = metadata;
  const count = Number(cartSellerCount);
  // A session carrying the current cart flag must also be usable by the
  // receipt page. Older holds can lack that flag and the associated fields.
  const modern = multiSellerCheckout !== undefined;
  const invalid = modern ? receiptGroupSource(session)?.kind !== "cart" :
    (cartSellerCount !== undefined && (!Number.isSafeInteger(count) || count < 1 || String(count) !== cartSellerCount)) ||
    (checkoutReservationId !== undefined && (typeof checkoutReservationId !== "string" || !checkoutReservationId ||
      checkoutReservationId.trim() !== checkoutReservationId || checkoutReservationId.length > 191));
  return {
    groupId: checkoutGroupId, sellerId, count: cartSellerCount === undefined ? undefined : count,
    invalid, modern, created: session.created, livemode: session.livemode,
    reservationId: !invalid && checkoutReservationId ? digest([checkoutReservationId]) : undefined,
    otherMakersInCart: metadata.otherMakersInCart === "true",
  };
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
      paid(member: ReturnType<typeof cartGroupMember>) {
        if (entries.get(key) !== entry) return;
        const { count, sellerId, groupId } = member;
        if (member.invalid || count === undefined || count < 2 || count > MAX_CHECKOUT_MAKERS ||
            typeof sellerId !== "string" || !sellerId.trim() || sellerId.length > 191 ||
            typeof groupId !== "string" || !groupId.trim() || groupId.length > 100) return;
        entry.paid = { ...member, lockDigest };
      },
    };
  };
}
