import { isCheckoutSessionId } from "./checkoutSessionHandle.ts";
import { mapWithConcurrency } from "./concurrency.ts";

// The reservation resume authority and rollback endpoint both cap a checkout
// group at 20 sessions. Keep receipt URLs on that same reviewed boundary.
export const CHECKOUT_SUCCESS_SESSION_LIMIT = 20;
export const CHECKOUT_SUCCESS_STRIPE_CONCURRENCY = 3;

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
  // The page always retrieves the primary. Count it within the provider budget.
  const sessionIds = uniqueIds.slice(0, limit);
  const primary = input.sessionId?.trim();
  if (limit > 0 && isCheckoutSessionId(primary) && !sessionIds.includes(primary)) {
    sessionIds[sessionIds.length - 1] = primary;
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
  return { sessionId: isCheckoutSessionId(sessionId) ? sessionId : undefined, sessionIds, partial: partial || conflicting || Boolean(malformed) };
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

export type CheckoutSessionGroupCheck = { id: string; status: "same" | "foreign" | "unknown" };

export async function checkCheckoutSessionGroup(input: {
  sessionIds: readonly string[];
  buyerId: string;
  checkoutGroupId: string;
  retrieveMetadata: (sessionId: string) => Promise<Record<string, string | undefined>>;
}): Promise<CheckoutSessionGroupCheck[]> {
  const results = await mapWithConcurrency(
    input.sessionIds,
    CHECKOUT_SUCCESS_STRIPE_CONCURRENCY,
    async (id) => {
      const metadata = await input.retrieveMetadata(id);
      return {
        id,
        status: metadata.buyerId === input.buyerId
          && metadata.checkoutGroupId === input.checkoutGroupId
          ? "same"
          : "foreign",
      } as const;
    },
  );

  return results.map((result, index) => result.status === "fulfilled"
    ? result.value
    : { id: input.sessionIds[index]!, status: "unknown" });
}

// Splits the extra sessions from a success link. Only sessions Stripe
// confirmed as this buyer's same checkout are read into the paid receipt;
// unknown ones (Stripe couldn't be asked) are shown as still confirming and
// never add an order to the total; confirmed-foreign ones are dropped.
export function checkoutReceiptSessionGroups(primarySessionId: string, checked: CheckoutSessionGroupCheck[]) {
  return {
    sessionIds: [primarySessionId, ...checked.filter((entry) => entry.status === "same").map((entry) => entry.id)],
    unconfirmedCount: checked.filter((entry) => entry.status === "unknown").length,
  };
}
