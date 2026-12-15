import { isCheckoutSessionId } from "./checkoutStockReservationRepairState.ts";

// One session per maker. A single checkout must fit the creation window.
export const MAX_CHECKOUT_MAKERS = 10;

// A checkout session left open keeps holding the buyer's own stock, so the cart
// must not call that stock gone. Finished sessions are not a hold: they belong
// on the receipt, and must not take over an ordinary visit to the cart.
export type HeldCheckout = Readonly<{
  sellerIds: readonly string[];
  sessionIds: readonly string[];
  // A rollback can know that server-side cleanup must be retried without
  // knowing that its Checkout Session is still payable.
  cleanupOnly?: boolean;
  // A status check may resume a normal processing handoff. After a failed
  // cancellation it can only narrow the list of sessions left to cancel.
  cancellationPending?: boolean;
  // A local consistency check only. Fresh banners have no observed choice.
  pickupBySession?: ReadonlyMap<string, boolean>;
  // Stripe has completed the Session but has not confirmed payment. The hold
  // must remain non-payable and non-cancellable until that state resolves.
  processingSessionIds?: readonly string[];
  multipleCheckouts?: boolean;
  // A paid lock was also present. It might belong to another group.
  // This is never a receipt identity or a session to cancel.
  paymentSeen?: boolean;
  // Local draft retention only. Never use released shops as checkout participants.
  releasedGiftSellerIds?: readonly string[];
}>;

export function heldCheckoutFromResume(data: unknown): HeldCheckout | null {
  const candidate = data as {
    clientSecrets?: unknown;
    processingSessions?: unknown;
    verificationRequired?: unknown;
    paymentSeen?: unknown;
    separateCheckouts?: unknown;
    completedSessionIds?: unknown;
    shippingAddress?: unknown;
  } | null;
  const open = candidate?.clientSecrets;
  const processing = candidate?.processingSessions === undefined ? [] : candidate.processingSessions;
  if (!Array.isArray(open) || !Array.isArray(processing)) return null;
  const separate = candidate?.separateCheckouts;
  const multiple = separate !== undefined;
  if (multiple) {
    if (candidate?.verificationRequired !== true || open.length || !Array.isArray(candidate.processingSessions) ||
        processing.length ||
        candidate.shippingAddress !== null || !Array.isArray(candidate.completedSessionIds) ||
        candidate.completedSessionIds.length || !Array.isArray(separate) || separate.length < 2 ||
        !separate.every(entry => typeof entry?.processing === "boolean")) return null;
  } else if (candidate?.verificationRequired === true) return null;
  // Dropping one malformed entry could make a processing hold cancellable.
  const held = multiple ? separate : [...open, ...processing];
  const seen = new Set<string>();
  if (!held.length) return null;
  for (const entry of held) {
    if (typeof entry?.sellerId !== "string" || !entry.sellerId.trim() ||
        !isCheckoutSessionId(entry.sessionId) ||
        seen.has(entry.sessionId)) return null;
    seen.add(entry.sessionId);
  }
  if (multiple && new Set(held.map(entry => entry.sellerId)).size !== held.length) return null;
  const waiting = (multiple ? held.filter(entry => entry.processing) : processing)
    .map(entry => entry.sessionId as string);
  return Object.freeze({
    sellerIds: held.map((entry) => entry.sellerId),
    sessionIds: held.map((entry) => entry.sessionId),
    ...(candidate?.paymentSeen === true ? { paymentSeen: true } : {}),
    ...(multiple ? { multipleCheckouts: true, cleanupOnly: true } : {}),
    ...(waiting.length ? { cleanupOnly: true, processingSessionIds: waiting } : {}),
  });
}

// A shop's available stock excludes units held by this checkout. We know
// the cart quantity, not the reserved quantity per line. Allow a one-unit
// decrease without promising any additional units. The server checks the
// actual stock after releasing the hold.
export function cartQuantityLimit(quantity: number, available: number | undefined, held: boolean) {
  return Math.min(99, Math.max(1, available ?? 99, held ? quantity : 0));
}

// Preserve the shop/session pairing while retiring released and paid shops.
// Only a fresh lookup may make a session payable again.
export function remainingCheckoutHold(
  held: HeldCheckout,
  rollback: {
    processingSessionIds: readonly string[];
    retrySessionIds: readonly string[];
    restoredSessionIds?: readonly string[];
    // A lost creation reply may include reused forms that were never cancelled.
    recoveringCreation?: boolean;
  },
  forms: readonly { sessionId: string; pickup?: true }[] = [],
): HeldCheckout {
  const { processingSessionIds, retrySessionIds } = rollback;
  const remaining = new Set([...processingSessionIds, ...retrySessionIds]);
  const restored = new Set(rollback.restoredSessionIds);
  const pickupBySession = new Map(held.pickupBySession);
  for (const form of forms) pickupBySession.set(form.sessionId, form.pickup === true);
  for (const id of pickupBySession.keys()) {
    if (!retrySessionIds.includes(id)) pickupBySession.delete(id);
  }
  // A completion callback can contradict an expiry reply. A processing
  // session or an ambiguous shop pairing must never count as released.
  const released = new Set(held.releasedGiftSellerIds);
  const seen = new Set<string>();
  held.sellerIds.forEach((seller, i) => {
    const id = held.sessionIds[i];
    if (restored.has(id) && !remaining.has(id) && !seen.has(seller)) released.add(seller);
    else released.delete(seller);
    seen.add(seller);
  });
  return {
    ...(released.size ? { releasedGiftSellerIds: [...released] } : {}),
    sellerIds: held.sellerIds.filter((_, index) => remaining.has(held.sessionIds[index])),
    sessionIds: held.sessionIds.filter(id => remaining.has(id)),
    cleanupOnly: true,
    ...(pickupBySession.size ? { pickupBySession } : {}),
    ...(held.paymentSeen ? { paymentSeen: true } : {}),
    ...(held.multipleCheckouts ? { multipleCheckouts: true } : {}),
    ...(held.cancellationPending || (!rollback.recoveringCreation && retrySessionIds.length)
      ? { cancellationPending: true } : {}),
    ...(processingSessionIds.length ? { processingSessionIds } : {}),
  };
}

// A status check across purchases must account for every original hold.
// Extra paid locks can outlive an earlier check. They are never participants.
export function separatePaymentStatus(held: HeldCheckout, data: unknown) {
  const reply = data as Record<string, unknown> | null;
  const rows = reply?.separateStatus;
  if (!held.multipleCheckouts || !held.processingSessionIds?.length || !Array.isArray(rows) ||
      reply?.verificationRequired !== true || reply.shippingAddress !== null ||
      reply.separateCheckouts !== undefined ||
      ![reply.clientSecrets, reply.completedSessionIds, reply.processingSessions]
        .every(list => Array.isArray(list) && list.length === 0)) return null;
  const sellers = new Map(held.sessionIds.map((id, i) => [id, held.sellerIds[i]]));
  const seen = new Set<string>();
  const paid: string[] = [];
  const processing: string[] = [];
  const open: string[] = [];
  for (const row of rows) {
    if (!isCheckoutSessionId(row?.sessionId) || seen.has(row.sessionId) ||
        typeof row.sellerId !== "string" || !row.sellerId.trim()) return null;
    const { sessionId, sellerId, status } = row;
    seen.add(sessionId);
    if (!sellers.has(sessionId) && status === "paid" && !held.sellerIds.includes(sellerId)) continue;
    if (sellers.get(sessionId) !== sellerId) return null;
    if (status === "paid") paid.push(sellerId);
    else if (status === "processing") processing.push(sessionId);
    else if (status === "open" && !held.processingSessionIds.includes(sessionId)) open.push(sessionId);
    else return null;
  }
  // An already retired shop may still have a paid lock on the next
  // check. Keep waiting without claiming a second payment.
  if ((!paid.length && !held.paymentSeen) || !held.sessionIds.every(id => seen.has(id))) return null;
  const remaining = remainingCheckoutHold({ ...held, paymentSeen: true }, {
    processingSessionIds: processing, retrySessionIds: open, recoveringCreation: true,
  });
  // A fresh, explicit continue must verify the last shop's full form.
  // A failed cancellation stays cancellation-only.
  if (!processing.length && open.length === 1 && !held.cancellationPending) {
    return { paid, remaining: { ...remaining, multipleCheckouts: false, cleanupOnly: false } };
  }
  return { paid, remaining };
}

// A cancellation spanning separate attempts can finish one purchase while
// another remains unsettled. A subsequent lookup may describe just one
// group. Only reconcile the exact outstanding sessions, never adopt a new
// payment or make a processing session cancellable again.
export function reconcileSeparateCancellation(
  held: HeldCheckout,
  entries: readonly { sellerId: string; sessionId: string }[],
  processing: readonly string[],
  completed: readonly string[],
) {
  const sellers = new Map(held.sessionIds.map((id, i) => [id, held.sellerIds[i]]));
  const ids = new Set([...entries.map(entry => entry.sessionId), ...completed]);
  if (!held.multipleCheckouts || ids.size !== entries.length + completed.length ||
      ids.size !== sellers.size || entries.some(entry => sellers.get(entry.sessionId) !== entry.sellerId) ||
      completed.some(id => !sellers.has(id)) ||
      held.processingSessionIds?.some(id => !processing.includes(id) && !completed.includes(id))) return null;
  return remainingCheckoutHold(held, {
    processingSessionIds: processing,
    retrySessionIds: entries.map(entry => entry.sessionId).filter(id => !processing.includes(id)),
  });
}
