import * as Sentry from "@sentry/nextjs";
import type Stripe from "stripe";
import { assertSweepResolution, assertSweepSession } from "@/lib/checkoutStockReservationRepairState";
import { stripe } from "@/lib/stripe";
import {
  restoreBuyerExpiredCheckoutStockOnce,
  restoreSellerExpiredCheckoutStockOnce,
} from "@/lib/checkoutStockRestore";
import { checkoutSessionMetadataReferencesListing } from "@/lib/checkoutSessionExpiryState";
import { expireClosedSellerAccountSessions } from "@/lib/orderSellerClosureSessions";
import { expireBlockedPairCheckoutSessions } from "@/lib/blockedPairCheckoutSessions";
import { blockedPairCheckoutTargets } from "@/lib/sellerProfileServiceAccess";
export { checkoutSessionMetadataReferencesListing } from "@/lib/checkoutSessionExpiryState";

export type ExpireOpenCheckoutSessionsResult = {
  checked: number;
  expired: number;
  failed: number;
};

// Unlike the best-effort seller/listing sweeps below, signed terminal account
// closure must preserve account identity and propagate unresolved failures.
export async function expireCheckoutSessionsForClosedAccount(input: {
  sellerId: string;
  stripeAccountId: string;
}) {
  return expireClosedSellerAccountSessions<Stripe.Checkout.Session>({
    sellerId: input.sellerId,
    accountId: input.stripeAccountId,
    nowSeconds: Math.floor(Date.now() / 1000),
  }, {
    list: async (params) => stripe.checkout.sessions.list(params),
    expire: async (id) => stripe.checkout.sessions.expire(id),
    retrieve: async (id) => stripe.checkout.sessions.retrieve(id),
    restore: async (session) => restoreSellerExpiredCheckoutStockOnce({
      sellerProfileId: input.sellerId,
      sessionId: session.id,
      metadata: session.metadata ?? {},
    }),
  });
}

export async function expireOpenCheckoutSessionsForBlockedPair(input: {
  firstUserId: string;
  secondUserId: string;
  source: string;
}) {
  const targets = await blockedPairCheckoutTargets(input);

  return expireBlockedPairCheckoutSessions<Stripe.Checkout.Session>({
    targets,
    nowSeconds: Math.floor(Date.now() / 1000),
  }, {
    list: async (params) => stripe.checkout.sessions.list(params),
    expire: async (id) => stripe.checkout.sessions.expire(id),
    restore: async (session, sellerId) => restoreSellerExpiredCheckoutStockOnce({
      sellerProfileId: sellerId,
      sessionId: session.id,
      metadata: session.metadata ?? {},
    }),
    report: (error, context) => {
      Sentry.captureException(error, {
        tags: {
          source: `${input.source}_checkout_session_${context.stage}`,
        },
        extra: context,
      });
    },
  });
}

type Sweep = {
  source: string;
  lookbackSeconds?: number;
} & (
  | { kind: "buyer"; buyerId: string }
  | { kind: "seller"; sellerId: string }
  | { kind: "listing"; sellerId: string; listingId: string }
);

async function checkoutSessionBelongsToListing(session: Stripe.Checkout.Session, listingId: string) {
  if (checkoutSessionMetadataReferencesListing(session.metadata, listingId)) return true;

  // A retrieve expands only the first 10 lines, and a cart can hold 50 pieces.
  const lineItems = await stripe.checkout.sessions.listLineItems(session.id, {
    limit: 100,
    expand: ["data.price.product"],
  });
  return lineItems.data.some((lineItem) => {
    const product = typeof lineItem.price?.product === "object" ? lineItem.price.product : null;
    return (product as Stripe.Product | null)?.metadata?.listingId === listingId;
  });
}

async function sweepOpenSessions(input: Sweep): Promise<ExpireOpenCheckoutSessionsResult> {
  const createdAfter = Math.floor(Date.now() / 1000) - (input.lookbackSeconds ?? 2 * 60 * 60);
  const result = { checked: 0, expired: 0, failed: 0 };
  const source = input.kind === "buyer" ? `${input.source}_buyer` : input.source;
  const seen = new Set<string>();
  let startingAfter: string | undefined;
  try {
    for (let page = 0; page < 10; page++) {
      const sessions = await stripe.checkout.sessions.list({
        created: { gte: createdAfter },
        limit: 100,
        status: "open",
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
      if (!Array.isArray(sessions.data) || sessions.data.length > 100 ||
          typeof sessions.has_more !== "boolean" || (sessions.has_more && !sessions.data.length)) {
        throw new Error("Incomplete checkout session page");
      }
      for (const session of sessions.data) {
        if (!/^cs_[A-Za-z0-9_]{1,252}$/.test(session.id) || seen.has(session.id)) {
          throw new Error("Checkout session pagination did not advance");
        }
        seen.add(session.id);
        if (input.kind === "buyer") {
          if (session.metadata?.buyerId !== input.buyerId) continue;
        } else {
          // Older carts can identify a listing by its line items alone.
          const seller = session.metadata?.sellerId;
          if (seller ? seller !== input.sellerId : input.kind !== "listing") continue;
          if (input.kind === "listing") {
            try {
              if (!await checkoutSessionBelongsToListing(session, input.listingId)) continue;
            } catch (error) {
              result.failed++;
              Sentry.captureException(error, { tags: { source: "listing_checkout_session_line_items_retrieve" } });
              continue;
            }
          }
        }

        result.checked++;
        let expired: Stripe.Checkout.Session;
        try {
          assertSweepSession(session, session, "open");
          expired = await stripe.checkout.sessions.expire(session.id);
          assertSweepSession(session, expired, "expired");
        } catch (error) {
          result.failed++;
          Sentry.captureException(error, { tags: { source: `${source}_checkout_session_expire` } });
          continue;
        }
        try {
          const evidence = { sessionId: expired.id, metadata: expired.metadata ?? {} };
          const transition = input.kind === "buyer"
            ? await restoreBuyerExpiredCheckoutStockOnce({ buyerId: input.buyerId, ...evidence })
            : await restoreSellerExpiredCheckoutStockOnce({ sellerProfileId: input.sellerId, ...evidence });
          assertSweepResolution(transition);
          result.expired++;
        } catch (error) {
          result.failed++;
          Sentry.captureException(error, { tags: { source: `${source}_checkout_session_restore` } });
        }
      }
      if (!sessions.has_more) return result;
      startingAfter = sessions.data.at(-1)?.id;
    }
    throw new Error("Checkout session page budget exhausted");
  } catch (error) {
    result.failed++;
    Sentry.captureException(error, { tags: { source: `${source}_checkout_session_list` } });
    return result;
  }
}

export function expireOpenCheckoutSessionsForSeller(input: {
  sellerId: string;
  stripeAccountId?: string | null;
  source: string;
  lookbackSeconds?: number;
}) {
  return sweepOpenSessions({ ...input, kind: "seller" });
}

export function expireOpenCheckoutSessionsForBuyer(input: {
  buyerId: string;
  source: string;
  lookbackSeconds?: number;
}) {
  return sweepOpenSessions({ ...input, kind: "buyer" });
}

export function expireOpenCheckoutSessionsForListing(input: {
  listingId: string;
  sellerId: string;
  source: string;
  lookbackSeconds?: number;
}) {
  return sweepOpenSessions({ ...input, kind: "listing" });
}
