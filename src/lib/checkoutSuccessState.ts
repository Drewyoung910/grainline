import { CHECKOUT_FORM_LIFETIME_SECONDS, isCheckoutSessionId, matchesPaymentSession } from "./checkoutStockReservationRepairState.ts";
import { mapWithConcurrency } from "./concurrency.ts";

// The reservation resume authority and rollback endpoint both cap a checkout
// group at 20 sessions. Keep receipt URLs on that same reviewed boundary.
export const CHECKOUT_SUCCESS_SESSION_LIMIT = 20;
export const CHECKOUT_SUCCESS_STRIPE_CONCURRENCY = 3;

export { isCheckoutSessionId };

export function checkoutSuccessSessionIds(input: {
  sessionId?: string | null;
  sessionIds?: string | null;
  limit?: number;
}) {
  const limit = input.limit ?? CHECKOUT_SUCCESS_SESSION_LIMIT;
  const orderedIds = [
    ...(input.sessionIds ?? "").split(","),
    input.sessionId ?? "",
  ]
    .map((id) => id.trim())
    // Stripe session ids are cs_ plus letters, digits and underscores. Anything
    // else (a NUL, for one) would reach the receipt query and fail as a 500.
    .filter(isCheckoutSessionId);
  const uniqueIds = [...new Set(orderedIds)];
  const sessionIds = uniqueIds.slice(0, limit);
  // The page always retrieves the primary. Reserve its place in the budget
  // even when a long list would otherwise push it past the last slot.
  if (limit > 0 && isCheckoutSessionId(input.sessionId) && !sessionIds.includes(input.sessionId)) {
    sessionIds[limit - 1] = input.sessionId;
  }
  return {
    sessionIds,
    truncatedCount: Math.max(0, uniqueIds.length - limit),
  };
}

// Keep the primary even on very large carts. A partial link limits discovery
// to the supplied IDs. Every payment still needs independent verification.
export function checkoutReceiptPath(sessionId: string, sessionIds: readonly string[], partial = false) {
  if (!isCheckoutSessionId(sessionId)) return "/account/orders";
  const handles = sessionIds.filter(isCheckoutSessionId);
  const bounded = checkoutSuccessSessionIds({ sessionId, sessionIds: handles.join(",") });
  const params = new URLSearchParams({ session_id: sessionId });
  const others = bounded.sessionIds.filter(id => id !== sessionId);
  if (others.length) params.set("session_ids", others.join(","));
  if (partial || handles.length !== sessionIds.length || bounded.truncatedCount > 0) params.set("partial", "1");
  return `/checkout/success?${params}`;
}

// A repeated query parameter reaches the page as an array.
export function checkoutSuccessParams(params: {
  session_id?: string | string[];
  session_ids?: string | string[];
  partial?: string | string[];
} | null | undefined) {
  const rawSessionId = params?.session_id;
  const rawSessionIds = params?.session_ids;
  const sessionId = Array.isArray(rawSessionId) ? rawSessionId[0] : rawSessionId;
  const sessionIds = Array.isArray(rawSessionIds) ? rawSessionIds.join(",") : rawSessionIds;
  // Repeated primaries never authorize extra reads. Preserve uncertainty
  // across sign-in if a link conflicts or drops an unreadable session.
  const partial = Array.isArray(params?.partial) ? params.partial.includes("1") : params?.partial === "1";
  const conflicting = Array.isArray(rawSessionId) && rawSessionId.some(id => id !== sessionId);
  const malformed = sessionIds?.split(",").some(id => id.trim() && !isCheckoutSessionId(id.trim()));
  return { sessionId, sessionIds, partial: partial || conflicting || Boolean(malformed) };
}

// Both the receipt page and the earlier authentication redirect must use
// the same primary, group budget and partial hint. Ownership is checked
// separately on the server after sign-in.
export function resolveCheckoutReceipt(params: Parameters<typeof checkoutSuccessParams>[0]) {
  const { sessionId, sessionIds, partial } = checkoutSuccessParams(params);
  if (!isCheckoutSessionId(sessionId)) return null;
  const bounded = checkoutSuccessSessionIds({ sessionId, sessionIds });
  const incomplete = partial || bounded.truncatedCount > 0;
  return {
    sessionId,
    ...bounded,
    partial: incomplete,
    path: checkoutReceiptPath(sessionId, bounded.sessionIds, incomplete),
  };
}

export type CheckoutSessionGroupCheck = { id: string; status: "same" | "foreign" | "unknown" | "conflict" };

type ReceiptSession = {
  id: string;
  mode: string;
  livemode: boolean;
  status: string | null;
  payment_status: string;
  ui_mode?: string | null;
  created?: number;
  metadata: Record<string, string | undefined> | null;
};

function receiptIdentity(value: unknown, max = 191): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && value === value.trim();
}

// Only a paid, unbound receipt can use the older group-only format.
// Never reinterpret incomplete cart metadata as a legacy receipt.
export function receiptGroupSource(session: ReceiptSession) {
  const meta = session.metadata;
  const groupId = meta?.checkoutGroupId;
  if (!meta) return null;
  const hasCart = meta.cartId !== undefined || meta.multiSellerCheckout !== undefined ||
    meta.cartSellerCount !== undefined || meta.otherMakersInCart !== undefined;
  const incomplete = { kind: "incomplete" } as const;
  if (!receiptIdentity(groupId, 100) || meta.listingId !== undefined) {
    return hasCart || groupId !== undefined ? incomplete : null;
  }
  if (!hasCart && meta.checkoutReservationId === undefined) {
    return session.status === "complete" && session.payment_status === "paid"
      ? { kind: "legacy", groupId } as const : incomplete;
  }
  const shops = Number(meta.cartSellerCount);
  const created = session.created;
  if (session.ui_mode !== "embedded" || meta.multiSellerCheckout !== String(shops > 1) ||
      !receiptIdentity(meta.cartId) || !receiptIdentity(meta.checkoutReservationId) || !receiptIdentity(meta.sellerId) ||
      !Number.isInteger(shops) || shops < 1 || shops > CHECKOUT_SUCCESS_SESSION_LIMIT ||
      String(shops) !== meta.cartSellerCount || typeof created !== "number" || !Number.isSafeInteger(created) ||
      created <= 0) return incomplete;
  return {
    kind: "cart", groupId, cartId: meta.cartId,
    sellerId: meta.sellerId, reservationId: meta.checkoutReservationId, shops, created,
  } as const;
}

export async function checkCheckoutSessionGroup(input: {
  sessionIds: readonly string[];
  buyerId: string;
  source: Extract<ReturnType<typeof receiptGroupSource>, { groupId: string }>;
  livemode: boolean;
  retrieveSession: (sessionId: string) => Promise<ReceiptSession>;
}): Promise<CheckoutSessionGroupCheck[]> {
  const { source } = input;
  const results = await mapWithConcurrency(
    input.sessionIds,
    CHECKOUT_SUCCESS_STRIPE_CONCURRENCY,
    async (id) => {
      const session = await input.retrieveSession(id);
      if (!matchesPaymentSession(session, id) || session.livemode !== input.livemode ||
          session.status !== "complete") return { id, status: "unknown" } as const;
      const { buyerId, checkoutGroupId, listingId } = session.metadata ?? {};
      if (listingId !== undefined || (buyerId?.trim() && buyerId !== input.buyerId) ||
          (checkoutGroupId?.trim() && checkoutGroupId !== source.groupId)) {
        return { id, status: "foreign" } as const;
      }
      if (buyerId !== input.buyerId || session.payment_status !== "paid" || checkoutGroupId !== source.groupId) {
        return { id, status: "unknown" } as const;
      }
      const sibling = receiptGroupSource(session);
      if (source.kind === "legacy") {
        return { id, status: sibling?.kind === "legacy" ? "same" : "conflict" } as const;
      }
      if (sibling?.kind !== "cart" || sibling.cartId !== source.cartId || sibling.shops !== source.shops ||
          sibling.sellerId === source.sellerId || sibling.reservationId === source.reservationId ||
          Math.abs(sibling.created - source.created) > CHECKOUT_FORM_LIFETIME_SECONDS) {
        return { id, status: "conflict" } as const;
      }
      return { id, status: "same", shop: sibling } as const;
    },
  );

  // Never pick a winner by row order when two payments claim one shop or hold.
  const shops = results.flatMap(r => r.status === "fulfilled" && r.value.shop ? [r.value.shop] : []);
  // The return session can be anywhere in the preparation sequence.
  // Compare the earliest and latest forms, including the primary.
  if (source.kind === "cart") shops.push(source);
  const created = shops.map(shop => shop.created);
  const ambiguous = source.kind === "cart" && (
    shops.length > source.shops ||
    Math.max(...created) - Math.min(...created) > CHECKOUT_FORM_LIFETIME_SECONDS ||
    new Set(shops.map(shop => shop.sellerId)).size !== shops.length ||
    new Set(shops.map(shop => shop.reservationId)).size !== shops.length
  );
  return results.map((result, index) => {
    const id = input.sessionIds[index]!;
    if (result.status === "rejected") return { id, status: "unknown" };
    if (ambiguous && result.value.status === "same") return { id, status: "conflict" };
    const { status } = result.value;
    // Preserve the legacy treatment of unrelated URL hints. Modern cart
    // mismatches leave the group incomplete regardless of the ID source.
    return { id, status: source.kind === "cart" && status === "foreign" ? "conflict" : status };
  });
}

// Splits the extra sessions from a success link. Only sessions Stripe
// confirmed as this buyer's same checkout are read into the paid receipt;
// unverified payments and lookup failures are shown as still confirming and
// never add an order to the total; confirmed-foreign ones are dropped.
export function checkoutReceiptSessionGroups(paidPrimaryId: string | null, checked: CheckoutSessionGroupCheck[]) {
  const sessionIds = checked.filter(entry => entry.status === "same").map(entry => entry.id);
  if (paidPrimaryId) sessionIds.unshift(paidPrimaryId);
  return {
    sessionIds,
    unconfirmedCount: checked.filter((entry) => entry.status === "unknown").length,
  };
}
