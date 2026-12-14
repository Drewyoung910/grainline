// A checkout session left open keeps holding the buyer's own stock, so the cart
// must not call that stock gone. Finished sessions are not a hold: they belong
// on the receipt, and must not take over an ordinary visit to the cart.
export type HeldCheckout = Readonly<{
  sellerIds: readonly string[];
  sessionIds: readonly string[];
  // A rollback can know that server-side cleanup must be retried without
  // knowing that its Checkout Session is still payable.
  cleanupOnly?: boolean;
  // Stripe has completed the Session but has not confirmed payment. The hold
  // must remain non-payable and non-cancellable until that state resolves.
  processing?: boolean;
}>;

export function heldCheckoutFromResume(data: unknown): HeldCheckout | null {
  const candidate = data as {
    clientSecrets?: unknown;
    processingSessions?: unknown;
    verificationRequired?: unknown;
  } | null;
  const open = candidate?.clientSecrets;
  const processing = candidate?.processingSessions === undefined ? [] : candidate.processingSessions;
  if (candidate?.verificationRequired === true || !Array.isArray(open) || !Array.isArray(processing)) return null;
  // Cancellation must include every session. Dropping a malformed processing
  // entry would also make a non-cancellable payment look safe to cancel.
  const held = [...open, ...processing];
  const seen = new Set<string>();
  if (!held.length) return null;
  for (const entry of held) {
    if (typeof entry?.sellerId !== "string" || !entry.sellerId.trim() ||
        typeof entry.sessionId !== "string" || !/^cs_[A-Za-z0-9_]{1,252}$/.test(entry.sessionId) ||
        seen.has(entry.sessionId)) return null;
    seen.add(entry.sessionId);
  }
  return Object.freeze({
    sellerIds: held.map((entry) => entry.sellerId),
    sessionIds: held.map((entry) => entry.sessionId),
    ...(processing.length > 0 ? { cleanupOnly: true, processing: true } : {}),
  });
}

// A shop's available stock excludes units held by this checkout. We know
// the cart quantity, not the reserved quantity per line. Allow a one-unit
// decrease without promising any additional units. The server checks the
// actual stock after releasing the hold.
export function cartQuantityLimit(quantity: number, available: number | undefined, held: boolean) {
  return Math.min(99, Math.max(1, available ?? 99, held ? quantity : 0));
}
