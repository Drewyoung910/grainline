import { clientSecretMatchesSession, isCheckoutSessionId } from "./checkoutSessionHandle.ts";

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
  processing?: readonly string[];
  // The server could not verify the group, so there are no safe cancel IDs.
  unverified?: boolean;
  // Evidence for the next status check only. Never offer these IDs for cancellation.
  reviewSessionIds?: readonly string[];
  recentReceipt?: string;
  shopStatus?: string;
  canReturnToCart?: boolean;
  // An unbound processing result cannot prove its own identity on retry.
  recentProcessing?: boolean;
}>;

type Session = { sellerId: string; sessionId: string };
type Form = Session & { sellerName: string; secret: string };

function isSession(entry: unknown): entry is Session {
  if (!entry || typeof entry !== "object") return false;
  const { sellerId, sessionId } = entry as Partial<Session>;
  return typeof sellerId === "string" && sellerId.trim().length > 0 && isCheckoutSessionId(sessionId);
}

function isForm(entry: unknown): entry is Form {
  if (!isSession(entry)) return false;
  const { sellerName, secret } = entry as Partial<Form>;
  return typeof sellerName === "string" && sellerName.trim().length > 0 &&
    clientSecretMatchesSession(entry.sessionId, secret);
}

// A partial group could show a charge without its processing sibling, or
// offer the same payment twice. Validate before choosing any recovery action.
export function cartResumeGroup(data: unknown) {
  if (!data || typeof data !== "object") return null;
  const {
    clientSecrets, completedSessionIds, processingSessions, expiredSessionIds = [],
    checkoutSource, error, code,
  } = data as Record<string, unknown>;
  if (error != null || code != null ||
      !Array.isArray(clientSecrets) || !clientSecrets.every(isForm) ||
      !Array.isArray(completedSessionIds) || !completedSessionIds.every(isCheckoutSessionId) ||
      !Array.isArray(expiredSessionIds) || !expiredSessionIds.every(isCheckoutSessionId) ||
      !Array.isArray(processingSessions) || !processingSessions.every(isSession)) return null;

  if (checkoutSource !== undefined &&
      ((!processingSessions.length && !completedSessionIds.length) ||
        (checkoutSource !== "active" && checkoutSource !== "history") ||
        (checkoutSource === "history" && clientSecrets.length))) return null;
  const held = [...clientSecrets, ...processingSessions];
  const ids = [...completedSessionIds, ...expiredSessionIds, ...held.map(entry => entry.sessionId)];
  if (new Set(ids).size !== ids.length ||
      new Set(held.map(entry => entry.sellerId)).size !== held.length) return null;
  return {
    clientSecrets, completedSessionIds, processingSessions,
    ...(expiredSessionIds.length ? { expiredSessionIds } : {}),
    ...(checkoutSource !== undefined ? { checkoutSource } : {}),
  };
}

export function heldCheckoutFromResume(data: unknown): HeldCheckout | null {
  const group = cartResumeGroup(data);
  if (!group) return null;
  const { clientSecrets: open, processingSessions: processing } = group;
  if (open.length === 0 && processing.length === 0) return null;
  const held = [...open, ...processing];
  return Object.freeze({
    sellerIds: held.map((entry) => entry.sellerId),
    sessionIds: held.map((entry) => entry.sessionId),
    ...(processing.length > 0 ? { cleanupOnly: true, processing: processing.map(entry => entry.sessionId) } : {}),
  });
}
