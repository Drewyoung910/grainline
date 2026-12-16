# Order checkout receipt authority and product audit

The September audit records the original release design. The December changes below are a local candidate. Verify current deployment and RLS state separately.

Prepared: 2026-09-01

## Product decision

The checkout-success page remains a confirmation and receipt surface; it does
not become a second Order writer. The primary Checkout Session must belong to the signed-in buyer.
Every receipt requires its own verified, completed, paid session for that buyer.
An unfinished final payment can coexist with earlier paid orders. The Stripe webhook remains the only
Order creator.

A fresh product, privacy and failure-state audit found four defects in the
direct reader:

1. it displayed the buyer's current `User.name` or email rather than the
   checkout-time `Order.buyerName` or `buyerEmail`, so an old receipt could
   change when the account changed;
2. it linked every historical item even when the current Listing was private,
   hidden or otherwise unavailable to that actor;
3. its supposed webhook-race retry immediately repeated the same query without
   waiting, so it did not provide a meaningful race window; and
4. separate single- and multi-order render paths duplicated receipt line and
   total presentation.

The compatible application now uses one shared receipt renderer, checkout-time
buyer identity, actor-specific current Listing link availability, and one
bounded 250 ms retry after the verified Stripe payment. When a receipt is missing, the page links to order history and support. A delayed webhook and an intentionally detached order can both return an empty result.

The audit did not find a reason to redesign the primary Stripe verification,
one-seller-per-Order receipt structure, money formatting, gift-wrap line, or
Order total calculation in this slice.

## Database boundary

`20260901110000_prepare_order_checkout_receipt_authority` adds only
`grainline_order_buyer_receipts_by_sessions(text, text[])`.

The fixed function:

- requires an active actor and 1-50 unique, bounded `cs_` identifiers;
- binds the actor to `Order.buyerId` inside PostgreSQL;
- returns only paid Orders;
- returns no raw Stripe Checkout Session identifier or other provider ID;
- derives the buyer label from checkout-time Order fields and suppresses it
  after buyer-data purge;
- reuses corrected v3 participant details for bounded snapshot items and
  actor-visible current Listing links; and
- returns rows in deterministic newest-first `(createdAt,id)` order.

## December 15 buyer receipt update

The checkout page checks at most 20 sessions. Extra payments must have the same buyer, checkout group and mode as the primary payment. Foreign sessions contribute nothing. Unverified sessions can trigger a retry but cannot establish a charge.

The page compares each receipt with the amount, currency and available item count already retrieved for its payment. A combined total could hide opposite errors on two makers. The query uses input positions to associate payments and receipts even when an order is missing or rows arrive newest first. It calls the fixed receipt projection for each input and the buyer detail function for each matching row in one database request. Only the review flag and two seller refund fields are added from detail. A second bounded request reads buyer refund outcomes only for returned order IDs. These reads can observe different instants. Unsettled claims and conflicting results keep a conservative label. A missing detail or read failure withholds the totals.

The original charge remains visible on a valid receipt. The current refund projection excludes failed and canceled events. Show recorded, processing and needs-review notices, with no claim that a refund has settled. None of these states offers a route back to payment. An order detached during a block stays private even if the checkout session still has the original buyer metadata. The page never infers a block from missing data.

A recent direct payment return can now look up other makers through the existing reservation projection. The same 20-session cap includes these checks and the primary. A partial link never triggers discovery. No grants, migrations, payment writes or refund actions change.

## Historical-data gate

The application parser requires the retained item-price sum to equal
`Order.itemsSubtotalCents`. Silently accepting a mismatch would render a
receipt whose line items disagree with its subtotal. Before production
application, run an aggregate-only, engine-read-only inspection for:

- paid Orders with zero items;
- malformed or incomplete retained snapshots; and
- retained item-sum versus `itemsSubtotalCents` mismatches.

Any nonzero result must be classified explicitly. Do not weaken the parser or
silently substitute mutable live Listing data.

## Proof and sequencing

Disposable PostgreSQL proves paid-only actor isolation, inactive-user denial,
bounded input rejection, deterministic order, checkout-time buyer labels,
complete allowlisted snapshots, actor-specific listing links, and exact
runtime/PUBLIC function grants. Application tests prove the page has no direct
Order read or write and performs exactly one real bounded retry.

The v2 snapshot omission was found during this audit. Its bytes remain sealed;
`20260901105000_correct_order_participant_snapshot_projection` adds v3 buyer
and seller details and restores every key required by the strict historical
snapshot contract while excluding unknown JSON keys.

This release pair does not enable RLS, change table privileges, mutate rows,
deploy code, or touch production/provider state. The direct Order source
inventory falls from 22 to 21. Compatible migration application, historical
inspection, pooled-runtime proof, app deployment, predecessor drain and later
Order activation remain separate gates.
