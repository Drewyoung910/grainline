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
  } | null;
  const entries = candidate?.clientSecrets;
  const processingEntries = Array.isArray(candidate?.processingSessions)
    ? candidate.processingSessions
    : [];
  if (!Array.isArray(entries)) return null;
  const open = entries.filter(
    (entry): entry is { sellerId: string; sessionId: string } =>
      typeof entry?.sellerId === "string" &&
      typeof entry?.sessionId === "string",
  );
  const processing = processingEntries.filter(
    (entry): entry is { sellerId: string; sessionId: string } =>
      typeof entry?.sellerId === "string" &&
      typeof entry?.sessionId === "string",
  );
  if (open.length === 0 && processing.length === 0) return null;
  const held = [...open, ...processing];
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
