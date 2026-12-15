import * as Sentry from "@sentry/nextjs";
import type Stripe from "stripe";
import { assertSweepResolution, assertSweepSession, checkoutRecoveryOptions } from "@/lib/checkoutStockReservationRepairState";
import { mapWithConcurrency } from "@/lib/concurrency";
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

// Each scan shares one deadline across pages and secondary reads. Provider
// timeouts are per operation and do not account for work already completed.
function sweepOptions(deadline: number) {
  const options = checkoutRecoveryOptions(deadline);
  if (!options) throw new Error("Checkout cleanup time limit reached");
  return options;
}

function reportFailure(source: string) {
  try {
    Sentry.captureMessage("Checkout cleanup incomplete", { level: "warning", tags: { source } });
  } catch {
    // Diagnostics cannot prevent cleanup of the other checkouts.
  }
}

// Unlike the best-effort seller/listing sweeps below, signed terminal account
// closure must preserve account identity and propagate unresolved failures.
export async function expireCheckoutSessionsForClosedAccount(input: {
  sellerId: string;
  stripeAccountId: string;
  deadline?: number;
}) {
  const deadline = input.deadline ?? Date.now() + 20_000;
  return expireClosedSellerAccountSessions<Stripe.Checkout.Session>({
    sellerId: input.sellerId,
    accountId: input.stripeAccountId,
    nowSeconds: Math.floor(Date.now() / 1000),
  }, {
    beforeSession: () => sweepOptions(deadline),
    list: async (params) => stripe.checkout.sessions.list(params, sweepOptions(deadline)),
    expire: async (id) => stripe.checkout.sessions.expire(id, {}, sweepOptions(deadline)),
    retrieve: async (id) => stripe.checkout.sessions.retrieve(id, {}, sweepOptions(deadline)),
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
  const deadline = Date.now() + 10_000;
  const targets = await blockedPairCheckoutTargets(input);

  return expireBlockedPairCheckoutSessions<Stripe.Checkout.Session>({
    targets,
    nowSeconds: Math.floor(Date.now() / 1000),
  }, {
    beforeSession: () => sweepOptions(deadline),
    list: async (params) => stripe.checkout.sessions.list(params, sweepOptions(deadline)),
    expire: async (id) => stripe.checkout.sessions.expire(id, {}, sweepOptions(deadline)),
    restore: async (session, sellerId) => restoreSellerExpiredCheckoutStockOnce({
      sellerProfileId: sellerId,
      sessionId: session.id,
      metadata: session.metadata ?? {},
    }),
    report: (_, context) => reportFailure(`${input.source}_checkout_session_${context.stage}`),
  });
}

type Sweep = {
  source: string;
  lookbackSeconds?: number;
  deadline?: number;
} & (
  | { kind: "buyer"; buyerId: string }
  | { kind: "seller"; sellerId: string; stripeAccountId?: string }
  | { kind: "listing"; sellerId: string; listingId: string }
);

async function checkoutSessionBelongsToListing(session: Stripe.Checkout.Session, listingId: string, deadline: number) {
  if (checkoutSessionMetadataReferencesListing(session.metadata, listingId)) return true;

  // A retrieve expands only the first 10 lines, and a cart can hold 50 pieces.
  const lineItems = await stripe.checkout.sessions.listLineItems(session.id, {
    limit: 100,
    expand: ["data.price.product"],
  }, sweepOptions(deadline));
  // One page covers the cart limit plus gift wrapping. An incomplete or
  // unexpanded page does not establish that the listing is absent.
  if (!Array.isArray(lineItems.data) || !lineItems.data.length || lineItems.data.length > 100 ||
      lineItems.has_more !== false) throw new Error("Incomplete checkout lines");
  let matched = false;
  for (const item of lineItems.data) {
    const product = item.price?.product;
    if (!product || typeof product === "string" || product.deleted) throw new Error("Missing checkout product");
    if (product.metadata?.listingId === listingId) matched = true;
  }
  return matched;
}

async function sweepOpenSessions(input: Sweep): Promise<ExpireOpenCheckoutSessionsResult> {
  const deadline = Math.min(input.deadline ?? Infinity, Date.now() + 10_000);
  const createdAfter = Math.floor(Date.now() / 1000) - (input.lookbackSeconds ?? 2 * 60 * 60);
  const result = { checked: 0, expired: 0, failed: 0 };
  const source = input.kind === "buyer" ? `${input.source}_buyer` : input.source;
  const seen = new Set<string>();
  let startingAfter: string | undefined;

  async function inspect(session: Stripe.Checkout.Session) {
    if (input.kind === "buyer") {
      if (session.metadata?.buyerId !== input.buyerId) return;
    } else {
      const seller = session.metadata?.sellerId;
      if (seller ? seller !== input.sellerId : input.kind !== "listing") return;
      if (input.kind === "seller" && input.stripeAccountId !== undefined) {
        // A notice about one account can race a maker reconnecting a new one.
        const destination = session.metadata?.sellerStripeAccountId;
        if (!destination) {
          result.failed++;
          reportFailure(`${source}_checkout_session_destination`);
          return;
        }
        if (destination !== input.stripeAccountId) return;
      }
    }

    // Stop the page without reporting one timeout for every remaining row.
    if (!checkoutRecoveryOptions(deadline)) return "incomplete";
    if (input.kind === "listing") {
      try {
        if (!await checkoutSessionBelongsToListing(session, input.listingId, deadline)) return;
      } catch {
        result.failed++;
        reportFailure("listing_checkout_session_line_items_retrieve");
        return;
      }
    }
    result.checked++;
    let expired: Stripe.Checkout.Session;
    try {
      assertSweepSession(session, session, "open");
      expired = await stripe.checkout.sessions.expire(session.id, {}, sweepOptions(deadline));
      assertSweepSession(session, expired, "expired");
    } catch {
      result.failed++;
      reportFailure(`${source}_checkout_session_expire`);
      return;
    }
    try {
      const evidence = { sessionId: expired.id, metadata: expired.metadata ?? {} };
      const transition = input.kind === "buyer"
        ? await restoreBuyerExpiredCheckoutStockOnce({ buyerId: input.buyerId, ...evidence })
        : await restoreSellerExpiredCheckoutStockOnce({ sellerProfileId: input.sellerId, ...evidence });
      assertSweepResolution(transition);
      result.expired++;
    } catch {
      result.failed++;
      reportFailure(`${source}_checkout_session_restore`);
    }
  }

  try {
    for (let page = 0; page < 10; page++) {
      const sessions = await stripe.checkout.sessions.list({
        created: { gte: createdAfter },
        limit: 100,
        status: "open",
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      }, sweepOptions(deadline));
      if (!Array.isArray(sessions.data) || sessions.data.length > 100 ||
          typeof sessions.has_more !== "boolean" || (sessions.has_more && !sessions.data.length)) {
        throw new Error("Incomplete checkout session page");
      }
      for (const session of sessions.data) {
        if (typeof session.id !== "string" || !/^cs_[A-Za-z0-9_]{1,252}$/.test(session.id) || seen.has(session.id)) {
          throw new Error("Checkout session pagination did not advance");
        }
        seen.add(session.id);
      }
      // A ban can run buyer and seller cleanup together. Keep their combined
      // concurrency within the four requests used for cart recovery.
      const inspected = await mapWithConcurrency(sessions.data, 2, inspect);
      if (inspected.some(r => r.status === "rejected" || r.value === "incomplete")) {
        throw new Error("Checkout session page incomplete");
      }
      if (!sessions.has_more) return result;
      startingAfter = sessions.data.at(-1)?.id;
    }
    throw new Error("Checkout session page budget exhausted");
  } catch {
    result.failed++;
    reportFailure(`${source}_checkout_session_list`);
    return result;
  }
}

export function expireOpenCheckoutSessionsForSeller(input: {
  sellerId: string;
  stripeAccountId?: string;
  deadline?: number;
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
